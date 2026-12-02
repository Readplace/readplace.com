import type { CrawlFailureReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";

export function failCrawlAndSkipSummary(
	article: Article,
	input: { reason: Extract<CrawlFailureReason, { kind: "blocked" | "not-found" }>; saveAttemptId: SaveAttemptId | undefined },
): AttemptEndingResult {
	const next: Article = {
		...article,
		crawl: { kind: "failed", reason: input.reason },
		summary: { kind: "skipped", reason: "crawl-failed" },
	};
	return {
		article: next,
		effects: [],
		writes: ["crawl", "summary"],
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "failed", reason: input.reason }, withdrawal: "unless-published" },
	};
}
