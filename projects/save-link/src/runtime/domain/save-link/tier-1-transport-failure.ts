import { isProxyWorthyError } from "@packages/crawl-article";

export const CRAWL_FAILED_REASON = "crawl-failed";

export function isDeferrableTransportFailure(failure: { reason: string; cause?: unknown }): boolean {
	return failure.reason === CRAWL_FAILED_REASON && isProxyWorthyError(failure.cause);
}
