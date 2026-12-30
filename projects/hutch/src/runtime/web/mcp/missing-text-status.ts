import { parseCrawlFailureReason } from "@packages/article-state-types";
import type { SavedArticle } from "@packages/domain/article";
import type { FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";

export type MissingTextStatus = "gone" | "unavailable" | "pending";

export function initFindMissingTextStatus(deps: {
	findArticleCrawlStatus: FindArticleCrawlStatus;
}): (article: Pick<SavedArticle, "url" | "bookmark">) => Promise<MissingTextStatus> {
	return async ({ url, bookmark }) => {
		if (bookmark) return bookmark.status === "exhausted" ? "unavailable" : "pending";
		const crawl = await deps.findArticleCrawlStatus(url);
		if (crawl?.status === "failed") {
			return parseCrawlFailureReason(crawl.reason)?.kind === "not-found" ? "gone" : "unavailable";
		}
		return crawl?.status === "unsupported" ? "unavailable" : "pending";
	};
}
