import type { CrawlFailureReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";

export interface MarkCrawlFailedInput {
	reason: CrawlFailureReason;
	saveAttemptId: SaveAttemptId | undefined;
}

/* `writes` scoped to crawl only so a concurrent inline summary writer is not clobbered. */
export function markCrawlFailed(
	article: Article,
	input: MarkCrawlFailedInput,
): AttemptEndingResult {
	const next: Article = {
		...article,
		crawl: { kind: "failed", reason: input.reason },
	};
	return {
		article: next,
		effects: [],
		writes: ["crawl"],
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "failed", reason: input.reason }, withdrawal: "unless-published" },
	};
}
