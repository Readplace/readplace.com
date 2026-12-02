import type { CrawlFailureReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";
import { failCrawlAndSkipSummary } from "./fail-crawl-and-skip-summary";

export interface MarkCrawlBlockedInput {
	reason: Extract<CrawlFailureReason, { kind: "blocked" }>;
	saveAttemptId: SaveAttemptId | undefined;
}

/* Cross-axis: pairs the blocked crawl with summary=skipped in one atomic save so
 * a partial terminalisation can't strand summary=pending. The comprehensive
 * queue is maxReceiveCount=1, so a throw between two separate writes routes the
 * message to a DLQ handler that only advances the crawl axis — leaving the
 * summary pending and paging the stuck-articles canary over a transient spend
 * cap. */
export function markCrawlBlocked(
	article: Article,
	input: MarkCrawlBlockedInput,
): AttemptEndingResult {
	return failCrawlAndSkipSummary(article, input);
}
