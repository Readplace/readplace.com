import type { CrawlFailureReason, SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "../article.types";
import { crawlFailureReasonText } from "../crawl-failure-reason-text";
import type { Effect } from "../effects.types";
import type { AttemptEndingResult } from "../settle-crawl-attempt";
import type { AggregateField } from "../storage.types";

export interface MarkCrawlExhaustedInput {
	reason: CrawlFailureReason;
	receiveCount: number;
	saveAttemptId: SaveAttemptId | undefined;
}

export function markCrawlExhausted(
	article: Article,
	input: MarkCrawlExhaustedInput,
): AttemptEndingResult {
	const writes: AggregateField[] = [];
	let crawl = article.crawl;
	if (article.crawl.kind === "pending") {
		crawl = { kind: "failed", reason: input.reason };
		writes.push("crawl");
	}
	let summary = article.summary;
	if (article.summary.kind === "pending") {
		summary = { kind: "failed", reason: { kind: "crawl-failed" } };
		writes.push("summary");
	}

	const reasonForEffect =
		article.crawl.kind === "failed" ? article.crawl.reason : input.reason;
	const effects: readonly Effect[] = [
		{
			kind: "publish-crawl-article-failed",
			url: article.url,
			reason: crawlFailureReasonText(reasonForEffect),
			receiveCount: input.receiveCount,
		},
	];
	return {
		article: { ...article, crawl, summary },
		effects,
		writes,
		attempt: { saveAttemptId: input.saveAttemptId, outcome: { kind: "failed", reason: reasonForEffect }, withdrawal: "unless-published" },
	};
}
