import assert from "node:assert";
import { type Dispatcher, ProxyAgent } from "undici";
import { initDefaultFetchAia, type PrimaryFetch, withAiaChasing } from "./aia-fetch";
import { defaultResolveAll, type IsBlockedAddress, type ResolveAll } from "./blocked-address-lookup";
import { createCrawlBudget, deadlineReason } from "./crawl-budget";
import { type CurlFetch, initGuardedCurlFetch } from "./curl-fetch";
import { rejectDocumentLandingPage } from "./document-landing-page";
import { type OnRedirect, redirectable } from "./follow-redirects";
import { createGuardedDispatcher } from "./guarded-dispatcher";
import { type FetchH2, initFetchH2 } from "./h2-fetch";
import { type Persona, withPersonaFallback } from "./persona-fallback";
import { withProxiedLadderFallback, withProxyOnlyLadder } from "./proxied-ladder-fallback";
import { RATE_LIMIT_RETRY_DELAYS_MS, withRateLimitRetry } from "./rate-limit-retry";
import { type LadderFailureDisposition, type LadderFetch, type Leg, type LegAttempt, runTransportLadder } from "./transport-ladder";

const PRIMARY_LEG_MAX_MS = 25_000;
const H2_LEG_MAX_MS = 2000;
const CURL_LEG_MAX_MS = 3000;
const WAYBACK_URL_PREFIX = "https://web.archive.org/";
/* An unlocker proxy solves the challenge before answering, so it is far slower
 * than a direct fetch: across the blocked-row set successes ran a 12.6s median
 * and a 37.2s 90th percentile, and a 1.4MB Stack Overflow answer page measured
 * 29s and 42s to first byte on consecutive fetches. The cap is sized past that
 * spread, because a proxied leg that times out discards a page the unlocker
 * actually delivered. */
const PROXY_PRIMARY_MAX_MILLISECONDS = 100_000;
const PROXY_RETRY_MIN_MILLISECONDS = 15_000;
const PROXY_RESERVE_MILLISECONDS = PROXY_PRIMARY_MAX_MILLISECONDS + PROXY_RETRY_MIN_MILLISECONDS;

/**
 * The header budget a crawl must be given when its ladder may run a proxied
 * second pass: the direct ladder's own ceiling plus the reserve held back for
 * the proxy. A smaller budget silently clamps the reserve — production ran a
 * 30s budget and the proxied legs aborted at ~14s, discarding fetches the
 * unlocker completes at a 12.6s median and a 37.2s 90th percentile.
 *
 * Sized so the direct pass still gets the 30s an unproxied crawl has always
 * had, and the reserve seats both proxied legs at their full cap.
 */
export const PROXIED_CRAWL_HEADERS_MILLISECONDS =
	PRIMARY_LEG_MAX_MS + H2_LEG_MAX_MS + CURL_LEG_MAX_MS + PROXY_RESERVE_MILLISECONDS;

export const TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS =
	PROXIED_CRAWL_HEADERS_MILLISECONDS + PROXY_PRIMARY_MAX_MILLISECONDS;

export type CrawlFetchInit = {
	headers?: Record<string, string>;
	budgetMs: number;
	signal?: AbortSignal;
	referer?: string;
	onRedirect?: OnRedirect;
};

export type CrawlFetch = (url: string, init: CrawlFetchInit) => Promise<Response>;

export type CrawlEgress =
	| { kind: "direct" }
	| { kind: "direct-then-proxy"; proxyUrl: string }
	| { kind: "proxy-only"; proxyUrl: string };

export function initCrawlFetch(deps: {
	fetch: typeof globalThis.fetch;
	personas: ReadonlyArray<Persona>;
	isBlocked: IsBlockedAddress;
	logInfo: (message: string) => void;
	resolve?: ResolveAll;
	fetchH2?: FetchH2;
	fetchCurl?: CurlFetch;
	egress: CrawlEgress;
	rateLimitRetryDelaysMs?: readonly number[];
}): CrawlFetch {
	const resolve = deps.resolve ?? defaultResolveAll;
	const { isBlocked, logInfo } = deps;
	const { dispatcher, lookup, assertHostAllowed } = createGuardedDispatcher({ resolve, isBlocked });
	function buildPrimaryFetch(primaryDispatcher: Dispatcher, opts: { chaseAia: boolean }): PrimaryFetch {
		const followRedirects = redirectable(
			(url, hopInit) =>
				deps.fetch(url, {
					headers: hopInit?.headers,
					signal: hopInit?.signal,
					dispatcher: primaryDispatcher,
					redirect: "manual",
				}),
			"fetchPrimary",
		);
		const guardedFetch: PrimaryFetch = (url, init) =>
			followRedirects(url, {
				headers: init.headers,
				signal: init.signal,
				onRedirect: init.onRedirect,
			});
		/* AIA chasing fetches the missing issuer cert directly, so it can't ride
		 * the proxy tunnel. */
		return opts.chaseAia
			? withAiaChasing(guardedFetch, initDefaultFetchAia({ lookup, assertHostAllowed }))
			: guardedFetch;
	}
	const fetchH2 = deps.fetchH2 ?? initFetchH2({ lookup, assertHostAllowed });
	const fetchCurl = deps.fetchCurl ?? initGuardedCurlFetch({ resolve, isBlocked });
	const primaryLeg = (fetchPrimary: PrimaryFetch, maxRunMs: number): Leg => ({
		name: "primary",
		maxRunMs,
		fetch: (url, init) =>
			fetchPrimary(url, { headers: init.headers, signal: init.deadline.signal, onRedirect: init.onRedirect }),
	});
	const curlLeg = (curlFetch: CurlFetch, maxRunMs: number): Leg => ({
		name: "curl",
		maxRunMs,
		fetch: (url, init) => curlFetch(url, { headers: init.headers, signal: init.deadline.signal, onRedirect: init.onRedirect }),
	});
	const directLegs: readonly Leg[] = [
		primaryLeg(buildPrimaryFetch(dispatcher, { chaseAia: true }), PRIMARY_LEG_MAX_MS),
		{
			name: "h2",
			maxRunMs: H2_LEG_MAX_MS,
			fetch: (url, init) => fetchH2(url, { headers: init.headers, signal: init.deadline.signal, onRedirect: init.onRedirect }),
		},
		curlLeg(fetchCurl, CURL_LEG_MAX_MS),
	];
	const logAttempt = (attempt: LegAttempt) => logInfo(JSON.stringify({ stream: "crawl-legs", ...attempt }));
	const logLadderFailure = (disposition: LadderFailureDisposition) =>
		logInfo(JSON.stringify({ stream: "crawl-ladder", outcome: "failed", ...disposition }));
	const buildDirectPipeline = (legs: readonly Leg[]): LadderFetch =>
		withRateLimitRetry(
			withPersonaFallback(
				runTransportLadder({ legs, logAttempt, logLadderFailure, now: Date.now, rejectDocumentLandingPage }),
				deps.personas,
			),
			{ delaysMs: deps.rateLimitRetryDelaysMs ?? RATE_LIMIT_RETRY_DELAYS_MS },
		);
	const everyLegPipeline = buildDirectPipeline(directLegs);
	const waybackPipeline = buildDirectPipeline([curlLeg(fetchCurl, PRIMARY_LEG_MAX_MS)]);
	const directPipeline: LadderFetch = (url, init) =>
		(url.startsWith(WAYBACK_URL_PREFIX) ? waybackPipeline : everyLegPipeline)(url, init);
	/* Node's http2 has no proxy path, so the proxied pass omits the h2 leg. */
	function buildProxyPipeline(proxyUrl: string): LadderFetch {
		const proxyDispatcher = new ProxyAgent({ uri: proxyUrl, requestTls: { rejectUnauthorized: false } });
		const proxyLegs: readonly Leg[] = [
			primaryLeg(buildPrimaryFetch(proxyDispatcher, { chaseAia: false }), PROXY_PRIMARY_MAX_MILLISECONDS),
		];
		const proxyLogAttempt = (attempt: LegAttempt) =>
			logInfo(JSON.stringify({ stream: "crawl-legs", via: "proxy", ...attempt }));
		const proxyLogLadderFailure = (disposition: LadderFailureDisposition) =>
			logInfo(JSON.stringify({ stream: "crawl-ladder", via: "proxy", outcome: "failed", ...disposition }));
		return withPersonaFallback(
			runTransportLadder({
				legs: proxyLegs,
				logAttempt: proxyLogAttempt,
				logLadderFailure: proxyLogLadderFailure,
				now: Date.now,
				rejectDocumentLandingPage,
			}),
			deps.personas,
		);
	}
	function buildLadder(egress: CrawlEgress): LadderFetch {
		if (egress.kind === "direct") return directPipeline;
		const proxyFetch = buildProxyPipeline(egress.proxyUrl);
		if (egress.kind === "proxy-only") return withProxyOnlyLadder({ proxyFetch, now: Date.now });
		return withProxiedLadderFallback({
			directFetch: directPipeline,
			proxyFetch,
			proxyReserveMilliseconds: PROXY_RESERVE_MILLISECONDS,
			now: Date.now,
		});
	}
	const fetchThroughEgress = buildLadder(deps.egress);
	return async (url, init) => {
		assert(
			!(init.referer && init.headers?.referer),
			"Pass referer via the `referer` field or `headers.referer`, not both",
		);
		const headers: Record<string, string> = { ...init.headers };
		if (init.referer) headers.referer = init.referer;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort(deadlineReason(`no response headers within ${init.budgetMs}ms`));
		}, init.budgetMs);
		const external = init.signal;
		if (external) {
			const forwardExternalAbort = () => {
				clearTimeout(timer);
				controller.abort(external.reason);
			};
			if (external.aborted) forwardExternalAbort();
			else external.addEventListener("abort", forwardExternalAbort, { once: true });
		}
		const budget = createCrawlBudget({ signal: controller.signal, totalMs: init.budgetMs, now: Date.now });
		return fetchThroughEgress(url, { headers, budget, onRedirect: init.onRedirect })
			.catch((error) => {
				if (controller.signal.aborted) throw controller.signal.reason;
				throw error;
			})
			.finally(() => clearTimeout(timer));
	};
}
