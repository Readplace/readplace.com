import type { CrawlUnsupportedReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";

export interface MarkCrawlUnsupportedInput {
	reason: CrawlUnsupportedReason;
	saveAttemptId: SaveAttemptId | undefined;
}

/* Cross-axis: pairs the unsupported crawl with summary=skipped so the summary
 * canary doesn't keep flagging the row forever waiting on a pending summary. */
export function markCrawlUnsupported(
	article: Article,
	input: MarkCrawlUnsupportedInput,
): AttemptEndingResult {
	const next: Article = {
		...article,
		crawl: { kind: "unsupported", reason: input.reason },
		summary: { kind: "skipped", reason: "crawl-unsupported" },
	};
	return {
		article: next,
		effects: [],
		writes: ["crawl", "summary"],
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "unsupported", reason: input.reason }, withdrawal: "unless-published" },
	};
}
