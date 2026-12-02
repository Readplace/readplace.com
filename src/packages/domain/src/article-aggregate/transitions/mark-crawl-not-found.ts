import type { CrawlFailureReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";
import { failCrawlAndSkipSummary } from "./fail-crawl-and-skip-summary";

export interface MarkCrawlNotFoundInput {
	reason: Extract<CrawlFailureReason, { kind: "not-found" }>;
	saveAttemptId: SaveAttemptId | undefined;
}

export function markCrawlNotFound(
	article: Article,
	input: MarkCrawlNotFoundInput,
): AttemptEndingResult {
	return failCrawlAndSkipSummary(article, input);
}
