import type { CrawlFailureReason } from "@packages/article-state-types";
import type { SaveAttemptId } from "@packages/domain/article";
import type { Article, AttemptEndingResult } from "@packages/domain/article-aggregate";

export function markNoReadableArticle(article: Article, input: { reason: CrawlFailureReason; saveAttemptId: SaveAttemptId }): AttemptEndingResult {
	return {
		article: {
			...article,
			crawl: { kind: "failed", reason: input.reason },
			summary: { kind: "skipped", reason: "crawl-failed" },
		},
		writes: ["crawl", "summary"],
		effects: [{ kind: "publish-crawl-article-completed", url: article.url }],
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "failed", reason: input.reason }, withdrawal: "verified-unpublished" },
	};
}
