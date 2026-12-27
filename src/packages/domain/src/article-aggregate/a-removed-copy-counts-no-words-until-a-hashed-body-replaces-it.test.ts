import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "../article/article.schema";
import type { Article } from "./article.types";
import { CanonicalImageUrlSchema } from "./canonical-image-url";
import { CanonicalPublishedOnSchema } from "./canonical-published-on";
import { awaitFirstBodyAfterRemoval } from "./transitions/await-first-body-after-removal";
import { incrementSummaryAutoHealAttempt } from "./transitions/increment-summary-auto-heal-attempt";
import { markCrawlAwaitingReader } from "./transitions/mark-crawl-awaiting-reader";
import { markCrawlBlocked } from "./transitions/mark-crawl-blocked";
import { markCrawlExhausted } from "./transitions/mark-crawl-exhausted";
import { markCrawlFailed } from "./transitions/mark-crawl-failed";
import { markCrawlNotFound } from "./transitions/mark-crawl-not-found";
import { markCrawlUnsupported } from "./transitions/mark-crawl-unsupported";
import { markSummaryExhausted } from "./transitions/mark-summary-exhausted";
import { markSummaryPending } from "./transitions/mark-summary-pending";
import { markSummaryReady } from "./transitions/mark-summary-ready";
import { markSummarySkipped } from "./transitions/mark-summary-skipped";
import { promoteTier } from "./transitions/promote-tier";
import { recrawlPromoteTier } from "./transitions/recrawl-promote-tier";
import { recrawlTieKeptCanonical } from "./transitions/recrawl-tie-kept-canonical";
import { refreshContent } from "./transitions/refresh-content";
import { requestRecrawl } from "./transitions/request-recrawl";

type Exported = typeof import("./index");
type TransitionName = {
	[Name in keyof Exported]: Exported[Name] extends (article: Article, input: never) => { article: Article } ? Name : never;
}[keyof Exported];

const NOW = "2026-12-27T12:00:00.000Z";
const THIS_ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");

const { article: removed } = awaitFirstBodyAfterRemoval(
	{
		url: "https://example.com/article",
		metadata: { title: "The removed copy", siteName: "Example", excerpt: "The removed copy", wordCount: 1236 },
		freshness: { contentFetchedAt: "2026-11-01T00:00:00.000Z" },
		estimatedReadTime: 6,
		crawl: { kind: "ready" },
		summary: { kind: "ready", summary: "The summary of the removed copy." },
		summaryAutoHeal: { attempts: 0 },
		contentSelection: { revision: 3, contentLocation: "s3://content/removed.html", candidateId: CandidateIdSchema.parse("removed"), tier: "tier-0" },
	},
	{ now: "2026-12-26T12:00:00.000Z", hostname: "example.com" },
);

const newBody = {
	metadata: {
		title: "The new body",
		siteName: "Example",
		excerpt: "The new body",
		wordCount: 900,
		imageUrl: CanonicalImageUrlSchema.parse(undefined),
		publishedOn: CanonicalPublishedOnSchema.parse(undefined),
	},
	estimatedReadTime: 4,
	contentFetchedAt: NOW,
	now: NOW,
	canonicalContentHash: "hash-of-900-words",
};

const COUNTS_NOTHING = { wordCount: 0, canonicalContentHash: undefined };
const COUNTS_THE_NEW_BODY = { wordCount: 900, canonicalContentHash: "hash-of-900-words" };

const afterRemoval: Record<TransitionName, { article: Article; counts: { wordCount: number; canonicalContentHash: string | undefined } }> = {
	awaitFirstBodyAfterRemoval: { ...awaitFirstBodyAfterRemoval(removed, { now: NOW, hostname: "example.com" }), counts: COUNTS_NOTHING },
	requestRecrawl: { ...requestRecrawl(removed, { now: NOW }), counts: COUNTS_NOTHING },
	promoteTier: { ...promoteTier(removed, { ...newBody, tier: "tier-1", display: { kind: "candidate" }, canonicalChanged: true }), counts: COUNTS_THE_NEW_BODY },
	recrawlPromoteTier: { ...recrawlPromoteTier(removed, { ...newBody, winnerTier: "tier-1", saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_THE_NEW_BODY },
	refreshContent: { ...refreshContent(removed, { ...newBody, display: { kind: "candidate" }, freshness: { contentFetchedAt: NOW } }), counts: COUNTS_THE_NEW_BODY },
	recrawlTieKeptCanonical: {
		...recrawlTieKeptCanonical(removed, {
			now: NOW,
			publishedOn: undefined,
			display: { kind: "fresh", shown: { title: "The new body", siteName: "Example", excerpt: "The new body" } },
			saveAttemptId: THIS_ATTEMPT,
			attemptOutcome: { kind: "kept", comparison: "compared" },
		}),
		counts: COUNTS_NOTHING,
	},
	markCrawlAwaitingReader: { ...markCrawlAwaitingReader(removed, { deferredLeg: "comprehensive", saveAttemptId: THIS_ATTEMPT, withdrawal: "unless-published" }), counts: COUNTS_NOTHING },
	markCrawlBlocked: { ...markCrawlBlocked(removed, { reason: { kind: "blocked", cause: "edge-block" }, saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_NOTHING },
	markCrawlExhausted: { ...markCrawlExhausted(removed, { reason: { kind: "exhausted-retries", receiveCount: 3 }, receiveCount: 3, saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_NOTHING },
	markCrawlFailed: { ...markCrawlFailed(removed, { reason: { kind: "parse-error", detail: "no article" }, saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_NOTHING },
	markCrawlNotFound: { ...markCrawlNotFound(removed, { reason: { kind: "not-found", httpStatus: 404 }, saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_NOTHING },
	markCrawlUnsupported: { ...markCrawlUnsupported(removed, { reason: { kind: "content-too-large", bytes: 9 }, saveAttemptId: THIS_ATTEMPT }), counts: COUNTS_NOTHING },
	incrementSummaryAutoHealAttempt: { ...incrementSummaryAutoHealAttempt(removed, { now: NOW }), counts: COUNTS_NOTHING },
	markSummaryExhausted: { ...markSummaryExhausted(removed, { reason: { kind: "crawl-failed" }, receiveCount: 3 }), counts: COUNTS_NOTHING },
	markSummaryPending: { ...markSummaryPending(removed, { now: NOW }), counts: COUNTS_NOTHING },
	markSummaryReady: { ...markSummaryReady(removed, { summary: "Summary", excerpt: "Excerpt", inputTokens: 1, outputTokens: 1, now: NOW }), counts: COUNTS_NOTHING },
	markSummarySkipped: { ...markSummarySkipped(removed, { reason: "content-too-short", now: NOW }), counts: COUNTS_NOTHING },
};

describe("a removed copy counts no words until a hashed body replaces it", () => {
	it.each(Object.entries(afterRemoval))("after %s", (_name, { article, counts }) => {
		assert.deepEqual({ wordCount: article.metadata.wordCount, canonicalContentHash: article.freshness.canonicalContentHash }, counts);
	});
});
