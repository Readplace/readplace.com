import type { CrawlAndFinalizeArticle, CrawlAndFinalizeResult } from "@packages/finalize-article";
import type { Logger } from "@packages/logger";

export const UNAVAILABLE_CAPTURE_RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 30_000];

function isUnavailable(result: CrawlAndFinalizeResult): boolean {
	if (result.status === "fetched") return result.httpStatus === 503;
	return result.status === "failed" && result.failure?.kind === "origin-unreachable" && result.failure.code === "ECONNREFUSED";
}

export function withUnavailableCaptureRetry(deps: {
	crawlAndFinalizeArticle: CrawlAndFinalizeArticle;
	delay: (milliseconds: number) => Promise<unknown>;
	logger: Logger;
}): CrawlAndFinalizeArticle {
	return async (params) => {
		let result = await deps.crawlAndFinalizeArticle(params);
		for (const [index, delayMs] of UNAVAILABLE_CAPTURE_RETRY_DELAYS_MS.entries()) {
			if (!isUnavailable(result)) return result;
			deps.logger.warn("[ArchiveCapture] archive unavailable, retrying", { url: params.url, fetchUrl: params.fetchUrl, retry: index + 1, delayMs });
			await deps.delay(delayMs);
			result = await deps.crawlAndFinalizeArticle(params);
		}
		return result;
	};
}
