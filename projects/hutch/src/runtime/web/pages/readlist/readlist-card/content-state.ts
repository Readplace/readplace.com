import { isNonArticleHost, type SavedBookmark } from "@packages/domain/article";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";

export type ContentState = "available" | "processing" | "unavailable";

export function contentStateOf(params: {
	url: string;
	bookmark?: SavedBookmark;
	crawl: ArticleCrawl | undefined;
	summary: GeneratedSummary | undefined;
}): ContentState {
	const { url, bookmark, crawl, summary } = params;
	if (bookmark !== undefined) return bookmark.status === "pending" ? "processing" : "unavailable";
	if (isNonArticleHost(url)) return "unavailable";
	if (crawl === undefined) return summary === undefined ? "processing" : "available";
	switch (crawl.status) {
		case "ready":
			return "available";
		case "pending":
			return "processing";
		case "failed":
		case "unsupported":
			return "unavailable";
	}
}
