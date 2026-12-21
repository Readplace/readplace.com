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

function rateLimitedLadderFailure(error: unknown): error is TransportLadderFailure {
	return error instanceof TransportLadderFailure &&
		error.escalatedStatuses.length > 0 &&
		error.escalatedStatuses.every(status => status === 429) &&
		[...error.previousErrors, error.cause].every(legError =>
			isRecoverableTransportError(legError) || (legError instanceof CurlFetchFailure && legError.exitCode !== undefined)) &&
		documentLandingPageFailure(error) === undefined;
}

export function withRateLimitRetry(
	innerFetch: LadderFetch,
	options: { delaysMs: readonly number[] },
): LadderFetch {
	return async (url, init) => {
		let response: Response | undefined;
		let rateLimitedFailure: TransportLadderFailure | undefined;
		try {
			response = await innerFetch(url, init);
		} catch (error) {
			if (!rateLimitedLadderFailure(error)) throw error;
			rateLimitedFailure = error;
		}
		for (const delayMs of options.delaysMs) {
			if (response !== undefined && response.status !== 429) return response;
			await sleepUnlessAborted(delayMs, init.budget.deadline.signal);
			init.budget.deadline.signal.throwIfAborted();
			try {
				response = await innerFetch(url, init);
			} catch (error) {
				init.budget.deadline.signal.throwIfAborted();
				if (response === undefined) throw rateLimitedFailure;
				if (!(error instanceof TransportLadderFailure) || error.retryDisposition !== "recoverable") throw error;
				if (documentLandingPageFailure(error) !== undefined) throw error;
				return response;
			}
		}
		if (response === undefined) throw rateLimitedFailure;
		return response;
	};
}
