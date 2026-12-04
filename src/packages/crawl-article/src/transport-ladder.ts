import { documentLandingPageFailure, type RejectDocumentLandingPage } from "./document-landing-page";
import assert from "node:assert";
import { isAwsWafChallenge } from "./aws-waf-challenge";
import { callerHasGivenUp, type CrawlBudget, type LegDeadline } from "./crawl-budget";
import { type OnRedirect, withResolvedUrl } from "./follow-redirects";
import { CurlFetchFailure } from "./curl-fetch";
import { isBlockClassError } from "./persona-fallback";
import { describeLegFailure, type LegFailureDiagnostic } from "./leg-failure-diagnostic";
import { isHardCrawlFailure, TransportLadderFailure } from "./transport-ladder-failure";

/**
 * Edge vendors spell the same bot-deny verdict: Cloudflare as a 403 managed
 * challenge, and Cloudflare again as a 429 with no retry-after (observed on
 * linkedin.com from Lambda egress, hours apart, so not a real rate limit).
 * Neither is reliably what its status says.
 */
const ESCALATE_STATUS_CODES = new Set([400, 402, 403, 419, 429]);

export const TERMINAL_NETWORK_CODES = new Set([
	"ENOTFOUND",
	"ECONNREFUSED",
	"EHOSTUNREACH",
	"ENETUNREACH",
]);

const UNLOCKER_ERROR_HEADERS = ["x-brd-err-code", "x-brd-error-code"];

type LegName = "primary" | "h2" | "curl";

export type LegFetch = (
	url: string,
	init: { headers: Record<string, string>; deadline: LegDeadline; onRedirect?: OnRedirect },
) => Promise<Response>;

export type Leg = {
	readonly name: LegName;
	readonly maxRunMs: number;
	readonly fetch: LegFetch;
};

export type LegAttempt = {
	readonly leg: LegName;
	readonly outcome: "answered" | "escalated" | "abandoned";
	readonly elapsedMs: number;
	readonly status?: number;
	readonly error?: string;
	readonly unlockerError?: Readonly<Record<string, string>>;
	readonly failure?: LegFailureDiagnostic;
};

export type LadderDisposition = {
	readonly outcome: "exhausted";
	readonly disposition: "recoverable-block" | "recoverable" | "unclassified";
	readonly elapsedMs: number;
	readonly legsTried: number;
};

export type LadderFetch = (
	url: string,
	init: { headers: Record<string, string>; budget: CrawlBudget; onRedirect?: OnRedirect },
) => Promise<Response>;

function isTerminalNetworkError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return "code" in error && typeof error.code === "string" && TERMINAL_NETWORK_CODES.has(error.code);
}

function isRecoverableTransportError(error: unknown): boolean {
	if (isBlockClassError(error)) return true;
	let current = error;
	while (current instanceof Error) {
		if (current.name === "TimeoutError") return true;
		if (current instanceof CurlFetchFailure && current.exitCode === 7) return true;
		if ("code" in current && typeof current.code === "string" && (TERMINAL_NETWORK_CODES.has(current.code) || current.code === "UND_ERR_CONNECT_TIMEOUT")) return true;
		current = current.cause;
	}
	return false;
}

function unlockerErrorOf(headers: Headers): Record<string, string> | undefined {
	const captured: Record<string, string> = {};
	for (const name of UNLOCKER_ERROR_HEADERS) {
		const value = headers.get(name);
		if (value !== null) captured[name] = value;
	}
	return Object.keys(captured).length === 0 ? undefined : captured;
}

export async function bufferedCopyOf(response: Response): Promise<Response> {
	const copy = new Response(await response.arrayBuffer(), {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
	return withResolvedUrl(copy, response.url);
}

export function runTransportLadder(deps: {
	legs: readonly Leg[];
	rejectDocumentLandingPage: RejectDocumentLandingPage;
	logAttempt: (attempt: LegAttempt) => void;
	logDisposition: (disposition: LadderDisposition) => void;
	now: () => number;
}): LadderFetch {
	const { legs, logAttempt, logDisposition, now, rejectDocumentLandingPage } = deps;
	assert(legs.length > 0, "runTransportLadder requires at least one leg");
	assert(
		legs.every((leg) => leg.maxRunMs > 0),
		"every ladder leg needs a positive maxRunMs to earn a share of the budget",
	);
	return async (url, init) => {
		const { headers, budget, onRedirect } = init;
		const errors: unknown[] = [];
		let allFailuresRecoverable = true;
		const escalatedStatuses: number[] = [];
		let lastResponse: Response | undefined;
		const ladderStartedAt = now();
		let legsTried = 0;
		const failure = () => {
			const ladderFailure = new TransportLadderFailure({
				error: errors.at(-1), previousErrors: errors.slice(0, -1), escalatedStatuses,
				retryDisposition: allFailuresRecoverable ? "recoverable" : "unclassified",
			});
			logDisposition({
				outcome: "exhausted",
				disposition: !allFailuresRecoverable ? "unclassified" : isBlockClassError(ladderFailure) ? "recoverable-block" : "recoverable",
				elapsedMs: now() - ladderStartedAt,
				legsTried,
			});
			return ladderFailure;
		};
		for (const [index, leg] of legs.entries()) {
			budget.deadline.signal.throwIfAborted();
			const shareOfWeight = legs.slice(index).reduce((total, remaining) => total + remaining.maxRunMs, 0);
			const shareMs = Math.floor((budget.remainingMs() * leg.maxRunMs) / shareOfWeight);
			const lease = budget.leaseLeg(Math.min(leg.maxRunMs, shareMs));
			const startedAt = now();
			legsTried += 1;
			try {
				const response = await leg.fetch(url, { headers, deadline: lease.deadline, onRedirect });
				budget.deadline.signal.throwIfAborted();
				await rejectDocumentLandingPage(url, response);
				const unlockerError = unlockerErrorOf(response.headers);
				if (!ESCALATE_STATUS_CODES.has(response.status) && !isAwsWafChallenge(response)) {
					logAttempt({
						leg: leg.name,
						outcome: "answered",
						elapsedMs: now() - startedAt,
						status: response.status,
						unlockerError,
					});
					return response;
				}
				const buffered = await bufferedCopyOf(response);
				logAttempt({
					leg: leg.name,
					outcome: "escalated",
					elapsedMs: now() - startedAt,
					status: response.status,
					unlockerError,
				});
				escalatedStatuses.push(response.status);
				lastResponse = buffered;
			} catch (error) {
				const elapsedMs = now() - startedAt;
				const message = error instanceof Error ? error.message : String(error);
				if (callerHasGivenUp(budget.deadline) || isHardCrawlFailure(error)) {
					logAttempt({
						leg: leg.name, outcome: "abandoned", elapsedMs, error: message,
						failure: describeLegFailure({ error, classification: "hard-stop" }),
					});
					budget.deadline.signal.throwIfAborted();
					throw error;
				}
				const recoverable = isRecoverableTransportError(error);
				allFailuresRecoverable = recoverable && allFailuresRecoverable;
				errors.push(error);
				const legFailure = describeLegFailure({
					error,
					classification: isBlockClassError(error) ? "block-signal" : recoverable ? "recoverable" : "unknown",
				});
				if (isTerminalNetworkError(error) && !(lastResponse?.status === 429 && allFailuresRecoverable)) {
					logAttempt({ leg: leg.name, outcome: "abandoned", elapsedMs, error: message, failure: legFailure });
					throw failure();
				}
				logAttempt({ leg: leg.name, outcome: "escalated", elapsedMs, error: message, failure: legFailure });
			} finally {
				lease.release();
			}
		}
		budget.deadline.signal.throwIfAborted();
		if (!allFailuresRecoverable) throw failure();
		if (errors.some(error => documentLandingPageFailure(error) !== undefined)) throw failure();
		if (lastResponse !== undefined) return lastResponse;
		throw failure();
	};
}
