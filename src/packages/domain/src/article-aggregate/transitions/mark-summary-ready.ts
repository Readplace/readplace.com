import assert from "node:assert";
import { deriveReaderViewStatus, enteredReaderViewSucceeded } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { Effect } from "../effects.types";
import type { AggregateField } from "../storage.types";

export interface MarkSummaryReadyInput {
	summary: string;
	excerpt: string;
	inputTokens: number;
	outputTokens: number;
	/** Persist-moment timestamp, threaded from the caller's clock. Captured here so
	 * it is always ≤ any later poll's viewedAt. */
	now: string;
	/** Optional: hash of the canonical readable text the summary was generated
	 * against. Recorded on the ready summary so a future caller can detect
	 * "content unchanged since last summary" and skip regeneration. */
	sourceContentHash?: string;
}

/* `writes` covers summary + summaryAutoHeal so a successful regen resets the
 * auto-heal counter — a future failure starts with the full retry budget. */
export function markSummaryReady(
	article: Article,
	input: MarkSummaryReadyInput,
): {
	article: Article;
	effects: readonly Effect[];
	writes: readonly AggregateField[];
} {
	assert(isTrimmedNonempty(input.summary), "a ready summary must be trimmed, nonempty text");
	assert(isTrimmedNonempty(input.excerpt), "a ready summary's excerpt must be trimmed, nonempty text");
	const summary: Extract<Article["summary"], { kind: "ready" }> = {
		kind: "ready",
		summary: input.summary,
		excerpt: input.excerpt,
		inputTokens: input.inputTokens,
		outputTokens: input.outputTokens,
	};
	if (input.sourceContentHash !== undefined) {
		summary.sourceContentHash = input.sourceContentHash;
	}
	const next: Article = {
		...article,
		summary,
		summaryAutoHeal: { attempts: 0 },
	};
	const effects: Effect[] = [
		{
			kind: "publish-summary-generated",
			url: article.url,
			inputTokens: input.inputTokens,
			outputTokens: input.outputTokens,
		},
	];
	const prior = deriveReaderViewStatus({ crawl: article.crawl.kind, summary: article.summary.kind });
	const readerView = deriveReaderViewStatus({ crawl: next.crawl.kind, summary: next.summary.kind });
	if (enteredReaderViewSucceeded({ prior, next: readerView })) {
		effects.push({
			kind: "publish-reader-view-loading-succeeded",
			url: article.url,
			succeededAt: input.now,
			hasSummary: true,
		});
	}
	const writes: readonly AggregateField[] = ["summary", "summaryAutoHeal"];
	return { article: next, effects, writes };
}

function isTrimmedNonempty(text: string): boolean {
	return text !== "" && text === text.trim();
}
