import { documentLandingPageFailure } from "./document-landing-page";
import { CurlFetchFailure } from "./curl-fetch";
import { isRecoverableTransportError, type LadderFetch } from "./transport-ladder";
import { TransportLadderFailure } from "./transport-ladder-failure";

export const RATE_LIMIT_RETRY_DELAYS_MS: readonly number[] = [10_000];

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function rateLimitedResponseOf(error: unknown): Response | undefined {
	if (!(error instanceof TransportLadderFailure)) return undefined;
	const rateLimitedOnly = error.escalatedStatuses.every(status => status === 429) &&
		[...error.previousErrors, error.cause].every(legError =>
			isRecoverableTransportError(legError) || (legError instanceof CurlFetchFailure && legError.exitCode !== undefined)) &&
		documentLandingPageFailure(error) === undefined;
	return rateLimitedOnly ? error.escalatedResponse : undefined;
}

export function withRateLimitRetry(
	innerFetch: LadderFetch,
	options: { delaysMs: readonly number[] },
): LadderFetch {
	return async (url, init) => {
		const fetchKeepingRateLimit = async (): Promise<Response> => {
			try {
				return await innerFetch(url, init);
			} catch (error) {
				const rateLimited = rateLimitedResponseOf(error);
				if (rateLimited === undefined) throw error;
				return rateLimited;
			}
		};
		let response = await fetchKeepingRateLimit();
		for (const delayMs of options.delaysMs) {
			if (response.status !== 429) return response;
			await sleepUnlessAborted(delayMs, init.budget.deadline.signal);
			init.budget.deadline.signal.throwIfAborted();
			try {
				response = await fetchKeepingRateLimit();
			} catch (error) {
				init.budget.deadline.signal.throwIfAborted();
				if (!(error instanceof TransportLadderFailure) || error.retryDisposition !== "recoverable") throw error;
				if (documentLandingPageFailure(error) !== undefined) throw error;
				return response;
			}
		}
		return response;
	};
}
