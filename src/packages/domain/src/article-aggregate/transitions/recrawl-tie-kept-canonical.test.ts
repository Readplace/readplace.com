import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import type { Article } from "../article.types";
import { CanonicalPublishedOnSchema } from "../canonical-published-on";
import {
	recrawlTieKeptCanonical,
	type RecrawlTieKeptCanonicalInput,
} from "./recrawl-tie-kept-canonical";

const NOW = "2026-05-13T12:00:00.000Z";

const saveAttemptId = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");

function buildArticle(overrides: Partial<Article> = {}): Article {
	return {
		url: "https://example.com/article",
		metadata: {
			title: "Title",
			siteName: "Example",
			excerpt: "Excerpt",
			wordCount: 100,
		},
		freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
		estimatedReadTime: 1,
		crawl: { kind: "pending", pendingSince: "2026-01-01T00:00:00.000Z" },
		summary: { kind: "ready", summary: "old" },
		summaryAutoHeal: { attempts: 0 },
		...overrides,
	};
}

function buildInput(overrides: Partial<RecrawlTieKeptCanonicalInput> = {}): RecrawlTieKeptCanonicalInput {
	return { now: NOW, publishedOn: undefined, display: { kind: "row" }, saveAttemptId, attemptOutcome: { kind: "kept", comparison: "compared" }, ...overrides };
}

describe("recrawlTieKeptCanonical", () => {
	const unchanged = { kind: "fresh", shown: { title: "Title", siteName: "Example", excerpt: "Excerpt" } } as const;

	it("takes this recrawl's fresh title, siteName and excerpt over the row's", () => {
		const before = buildArticle({ metadata: { title: "Article from link.mail.example", siteName: "link.mail.example", excerpt: "Content saved from link.mail.example.", wordCount: 100 } });

		const { article, writes } = recrawlTieKeptCanonical(
			before,
			buildInput({ display: { kind: "fresh", shown: { title: "Anthropic, PBC - S-1/A-1", siteName: "www.sec.gov", excerpt: "Filing excerpt" } } }),
		);

		assert.deepEqual(article.metadata, { title: "Anthropic, PBC - S-1/A-1", siteName: "www.sec.gov", excerpt: "Filing excerpt", wordCount: 100, publishedOn: undefined });
		assert.ok(writes.includes("metadata"));
	});

	it("writes no metadata when the fresh metadata matches the row's", () => {
		const before = buildArticle();

		const { article, writes } = recrawlTieKeptCanonical(before, buildInput({ display: unchanged }));

		assert.equal(article.metadata, before.metadata);
		assert.ok(!writes.includes("metadata"));
	});

	it.each([
		["title", { display: { ...unchanged, shown: { ...unchanged.shown, title: "Fresh title" } } }],
		["siteName", { display: { ...unchanged, shown: { ...unchanged.shown, siteName: "Fresh site" } } }],
		["excerpt", { display: { ...unchanged, shown: { ...unchanged.shown, excerpt: "Fresh excerpt" } } }],
		["publishedOn", { display: unchanged, publishedOn: CanonicalPublishedOnSchema.parse("2025-10-08") }],
	] as const)("rewrites the metadata when only %s differs", (_field, overrides) => {
		const { writes } = recrawlTieKeptCanonical(buildArticle(), buildInput(overrides));

		assert.ok(writes.includes("metadata"));
	});

	it("keeps the row's publish date when a title-only change resolves none", () => {
		const before = buildArticle({ metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 100, publishedOn: "2025-10-08" } });

		const { article } = recrawlTieKeptCanonical(before, buildInput({ display: { ...unchanged, shown: { ...unchanged.shown, title: "Fresh title" } }, publishedOn: undefined }));

		assert.equal(article.metadata.title, "Fresh title");
		assert.equal(article.metadata.publishedOn, "2025-10-08");
	});

	it("keeps the row's title, siteName and excerpt when there is no fresh tier-1 source to take them from", () => {
		const before = buildArticle();

		const { article, writes } = recrawlTieKeptCanonical(before, buildInput({ display: { kind: "row" } }));

		assert.equal(article.metadata, before.metadata);
		assert.ok(!writes.includes("metadata"));
	});

	it("flips crawl from pending to ready (unsticks the row admin/recrawl wrote pending)", () => {
		const { article } = recrawlTieKeptCanonical(buildArticle(), buildInput());

		assert.deepEqual(article.crawl, { kind: "ready" });
	});

	it("preserves the existing ready summary by not transitioning summary state at all", () => {
		const before = buildArticle({
			summary: { kind: "ready", summary: "kept", excerpt: "kept excerpt" },
		});

		const { article } = recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual(article.summary, {
			kind: "ready",
			summary: "kept",
			excerpt: "kept excerpt",
		});
	});

	it("does not emit generate-summary when summary is ready (identical canonical content does not burn DeepSeek tokens)", () => {
		const { effects } = recrawlTieKeptCanonical(
			buildArticle({ url: "https://example.com/post" }),
			buildInput(),
		);

		assert.ok(
			!effects.some((e) => e.kind === "generate-summary"),
			"generate-summary effect must not be emitted when canonical is unchanged",
		);
	});

	it("emits only publish-recrawl-completed when summary is healthy", () => {
		const { effects } = recrawlTieKeptCanonical(
			buildArticle({ url: "https://example.com/post" }),
			buildInput(),
		);

		assert.deepEqual(effects, [
			{ kind: "publish-recrawl-completed", url: "https://example.com/post" },
		]);
	});

	it("stamps readerAvailableAt when unsticking the crawl is what makes the body readable", () => {
		const { article, writes } = recrawlTieKeptCanonical(buildArticle(), buildInput());

		assert.equal(article.readerAvailableAt, NOW);
		assert.ok(writes.includes("readerAvailability"));
	});

	it("declares writes for crawl and reader availability when summary is healthy", () => {
		const { writes } = recrawlTieKeptCanonical(buildArticle(), buildInput());

		assert.deepEqual([...writes].sort(), ["crawl", "readerAvailability"]);
	});

	it("resets summary to pending when summary is failed(crawl-failed) — the cross-axis pairing from markCrawlExhausted is stale", () => {
		const before = buildArticle({
			summary: {
				kind: "failed",
				reason: { kind: "crawl-failed" },
			},
		});

		const { article } = recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual(article.summary, { kind: "pending", pendingSince: NOW });
	});

	it("emits generate-summary when summary is failed(crawl-failed)", () => {
		const before = buildArticle({
			url: "https://example.com/post",
			summary: {
				kind: "failed",
				reason: { kind: "crawl-failed" },
			},
		});

		const { effects } = recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual(effects, [
			{ kind: "generate-summary", url: "https://example.com/post" },
			{ kind: "publish-recrawl-completed", url: "https://example.com/post" },
		]);
	});

	it("includes summary in writes when summary is failed(crawl-failed)", () => {
		const before = buildArticle({
			summary: {
				kind: "failed",
				reason: { kind: "crawl-failed" },
			},
		});

		const { writes } = recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual([...writes].sort(), ["crawl", "readerAvailability", "summary"]);
	});

	it("preserves failed(exhausted-retries) summary — only crawl-failed is stale", () => {
		const existingSummary = {
			kind: "failed" as const,
			reason: { kind: "exhausted-retries" as const, receiveCount: 4 },
		};
		const before = buildArticle({ summary: existingSummary });

		const { article } = recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual(article.summary, existingSummary);
	});

	it("writes a publish date the row lacks, changing only that metadata field, with no tier flip or summary effect", () => {
		const before = buildArticle({ url: "https://example.com/post" });

		const { article, effects, writes } = recrawlTieKeptCanonical(
			before,
			buildInput({ publishedOn: CanonicalPublishedOnSchema.parse("2025-10-08") }),
		);

		assert.deepEqual(article.metadata, { ...before.metadata, publishedOn: "2025-10-08" });
		assert.deepEqual([...writes].sort(), ["crawl", "metadata", "readerAvailability"]);
		assert.deepEqual(effects, [{ kind: "publish-recrawl-completed", url: "https://example.com/post" }]);
		assert.deepEqual(article.contentSelection, before.contentSelection);
		assert.deepEqual(article.summary, before.summary);
	});

	it("writes no metadata when the resolved publish date is the row's own", () => {
		const before = buildArticle({
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 100, publishedOn: "2025-10-08" },
		});

		const { article, writes } = recrawlTieKeptCanonical(
			before,
			buildInput({ publishedOn: CanonicalPublishedOnSchema.parse("2025-10-08") }),
		);

		assert.deepEqual(article.metadata, before.metadata);
		assert.deepEqual([...writes].sort(), ["crawl", "readerAvailability"]);
	});

	it("keeps a stored publish date when no date is resolved, so keeping the canonical never clears it", () => {
		const before = buildArticle({
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 100, publishedOn: "2025-10-08" },
		});

		const { article, writes } = recrawlTieKeptCanonical(before, buildInput({ publishedOn: undefined }));

		assert.deepEqual(article.metadata, before.metadata);
		assert.deepEqual([...writes].sort(), ["crawl", "readerAvailability"]);
	});

	it("does not mutate the input article (pure function)", () => {
		const before = buildArticle();
		const snapshot = JSON.parse(JSON.stringify(before));

		recrawlTieKeptCanonical(before, buildInput());

		assert.deepEqual(before, snapshot);
	});

	it.each([
		{ kind: "kept", comparison: "compared" },
		{ kind: "kept", comparison: "uncomparable" },
		{ kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 3 } },
	] satisfies RecrawlTieKeptCanonicalInput["attemptOutcome"][])("ends the save attempt with the outcome it was given (%o)", (attemptOutcome) => {
		const { attempt } = recrawlTieKeptCanonical(buildArticle(), buildInput({ attemptOutcome }));

		assert.deepEqual(attempt, { saveAttemptId, outcome: attemptOutcome });
	});
});
