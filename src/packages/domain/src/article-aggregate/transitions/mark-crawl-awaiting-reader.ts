import type { CrawlUnsupportedReason, DeferredMeteredLeg, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";

export interface MarkCrawlAwaitingReaderInput {
	deferredLeg: DeferredMeteredLeg;
	saveAttemptId: SaveAttemptId | undefined;
	withdrawal: "unless-published" | "verified-unpublished";
}

export function markCrawlAwaitingReader(
	article: Article,
	input: MarkCrawlAwaitingReaderInput,
): AttemptEndingResult {
	const reason: CrawlUnsupportedReason = { kind: "awaiting-reader", deferredLeg: input.deferredLeg };
	const next: Article = {
		...article,
		crawl: { kind: "unsupported", reason },
		summary: { kind: "skipped", reason: "awaiting-reader" },
	};
	return {
		article: next,
		effects: [],
		writes: ["crawl", "summary"],
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "unsupported", reason }, withdrawal: input.withdrawal },
	};
}
