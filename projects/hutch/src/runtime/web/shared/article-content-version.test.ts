import assert from "node:assert/strict";
import type { ServedBody } from "@packages/domain/article";
import { siteLabel } from "../test-helpers/article-fixtures";
import { HighlightIdSchema } from "@packages/domain/article";
import { computeArticleContentVersion, withHighlightsVersion, withIssueLinksVersion, type ArticleContentVersionInput } from "./article-content-version";

function baseInput(overrides?: Partial<ArticleContentVersionInput>): ArticleContentVersionInput {
	return {
		article: {
			metadata: {
				title: "A Title",
				siteName: siteLabel("example.com"),
				excerpt: "An excerpt",
				wordCount: 500,
				imageUrl: "https://cdn.example.com/img.jpg",
			},
			contentFetchedAt: new Date("2026-03-26T14:32:00.000Z"),
			servedBody: { kind: "legacy" },
		},
		crawl: { status: "ready" },
		summary: { status: "ready", summary: "TL;DR", excerpt: "short" },
		...overrides,
	};
}

function withMetadata(
	metadata: ArticleContentVersionInput["article"]["metadata"],
): ArticleContentVersionInput {
	return baseInput({ article: { metadata, contentFetchedAt: undefined, servedBody: { kind: "legacy" } } });
}

function withServedBody(servedBody: ServedBody): ArticleContentVersionInput {
	return baseInput({ article: { ...baseInput().article, servedBody } });
}

const firstCandidate = "s3://content/articles/a/sources/tier-1.html.candidates/aaa/content.html";
const secondCandidate = "s3://content/articles/a/sources/tier-1.html.candidates/bbb/content.html";

describe("computeArticleContentVersion", () => {
	it("returns a stable 16-hex token for identical input", () => {
		const token = computeArticleContentVersion(baseInput());
		assert.match(token, /^[0-9a-f]{16}$/);
		assert.equal(token, computeArticleContentVersion(baseInput()));
	});

	it("keeps the token of a legacy body unchanged", () => {
		assert.equal(computeArticleContentVersion(baseInput()), "052e8226c4fee7b1");
	});

	it("changes when the committed body moves to another candidate", () => {
		const first = computeArticleContentVersion(withServedBody({ kind: "committed", location: firstCandidate }));
		const second = computeArticleContentVersion(withServedBody({ kind: "committed", location: secondCandidate }));
		assert.notEqual(first, second);
	});

	it("changes when a legacy body is replaced by a committed one", () => {
		const legacy = computeArticleContentVersion(withServedBody({ kind: "legacy" }));
		const committed = computeArticleContentVersion(withServedBody({ kind: "committed", location: firstCandidate }));
		assert.notEqual(legacy, committed);
	});

	it("changes when the served body is withheld", () => {
		const legacy = computeArticleContentVersion(withServedBody({ kind: "legacy" }));
		const committed = computeArticleContentVersion(withServedBody({ kind: "committed", location: firstCandidate }));
		const withheld = computeArticleContentVersion(withServedBody({ kind: "withheld" }));
		assert.notEqual(legacy, withheld);
		assert.notEqual(committed, withheld);
	});

	it("changes when the title changes", () => {
		const a = withMetadata({ title: "One", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 });
		const b = withMetadata({ title: "Two", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 });
		assert.notEqual(computeArticleContentVersion(a), computeArticleContentVersion(b));
	});

	it("changes when the excerpt changes", () => {
		const a = withMetadata({ title: "T", siteName: siteLabel("s.com"), excerpt: "one", wordCount: 1 });
		const b = withMetadata({ title: "T", siteName: siteLabel("s.com"), excerpt: "two", wordCount: 1 });
		assert.notEqual(computeArticleContentVersion(a), computeArticleContentVersion(b));
	});

	it("changes when the siteName changes", () => {
		const a = withMetadata({ title: "T", siteName: siteLabel("a.com"), excerpt: "e", wordCount: 1 });
		const b = withMetadata({ title: "T", siteName: siteLabel("b.com"), excerpt: "e", wordCount: 1 });
		assert.notEqual(computeArticleContentVersion(a), computeArticleContentVersion(b));
	});

	it("changes when the word count changes", () => {
		const a = withMetadata({ title: "T", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 });
		const b = withMetadata({ title: "T", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 2 });
		assert.notEqual(computeArticleContentVersion(a), computeArticleContentVersion(b));
	});

	it("changes when imageUrl is filled in where there was none", () => {
		const without = withMetadata({ title: "T", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 });
		const withImage = withMetadata({
			title: "T",
			siteName: siteLabel("s.com"),
			excerpt: "e",
			wordCount: 1,
			imageUrl: "https://cdn.example.com/i.jpg",
		});
		assert.notEqual(computeArticleContentVersion(without), computeArticleContentVersion(withImage));
	});

	it("changes when the crawl status changes, and treats an absent crawl distinctly", () => {
		const pending = computeArticleContentVersion(baseInput({ crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" } }));
		const ready = computeArticleContentVersion(baseInput({ crawl: { status: "ready" } }));
		const absent = computeArticleContentVersion(baseInput({ crawl: undefined }));
		assert.notEqual(pending, ready);
		assert.notEqual(ready, absent);
	});

	it("changes with a failed crawl reason and an unsupported crawl reason", () => {
		const failedA = computeArticleContentVersion(baseInput({ crawl: { status: "failed", outcomeRevision: 1, reason: "a" } }));
		const failedB = computeArticleContentVersion(baseInput({ crawl: { status: "failed", outcomeRevision: 1, reason: "b" } }));
		const unsupported = computeArticleContentVersion(
			baseInput({ crawl: { status: "unsupported", reason: "a" } }),
		);
		assert.notEqual(failedA, failedB);
		assert.notEqual(failedA, unsupported);
	});

	it("changes when the summary status changes, and treats an absent summary distinctly", () => {
		const pending = computeArticleContentVersion(baseInput({ summary: { status: "pending" } }));
		const absent = computeArticleContentVersion(baseInput({ summary: undefined }));
		assert.notEqual(pending, absent);
	});

	it("changes when the summary text changes while status stays ready", () => {
		const a = computeArticleContentVersion(baseInput({ summary: { status: "ready", summary: "one" } }));
		const b = computeArticleContentVersion(baseInput({ summary: { status: "ready", summary: "two" } }));
		assert.notEqual(a, b);
	});

	it("changes when the summary excerpt appears where there was none", () => {
		const without = computeArticleContentVersion(baseInput({ summary: { status: "ready", summary: "x" } }));
		const withExcerpt = computeArticleContentVersion(
			baseInput({ summary: { status: "ready", summary: "x", excerpt: "short" } }),
		);
		assert.notEqual(without, withExcerpt);
	});

	it("changes with a failed summary reason and a skipped summary reason", () => {
		const failed = computeArticleContentVersion(baseInput({ summary: { status: "failed", reason: "boom" } }));
		const skippedWith = computeArticleContentVersion(
			baseInput({ summary: { status: "skipped", reason: "too-short" } }),
		);
		const skippedWithout = computeArticleContentVersion(baseInput({ summary: { status: "skipped" } }));
		assert.notEqual(failed, skippedWith);
		assert.notEqual(skippedWith, skippedWithout);
	});

	it("changes when contentFetchedAt changes even if every metadata field is identical", () => {
		const metadata = { title: "T", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 } as const;
		const earlier = baseInput({
			article: { metadata: { ...metadata }, contentFetchedAt: new Date("2026-01-01T00:00:00.000Z"), servedBody: { kind: "legacy" } },
			crawl: { status: "ready" },
			summary: undefined,
		});
		const later = baseInput({
			article: { metadata: { ...metadata }, contentFetchedAt: new Date("2026-02-01T00:00:00.000Z"), servedBody: { kind: "legacy" } },
			crawl: { status: "ready" },
			summary: undefined,
		});
		assert.notEqual(computeArticleContentVersion(earlier), computeArticleContentVersion(later));
	});

	it("is stable for a legacy article that has no contentFetchedAt", () => {
		const legacy = baseInput({
			article: {
				metadata: { title: "T", siteName: siteLabel("s.com"), excerpt: "e", wordCount: 1 },
				contentFetchedAt: undefined,
				servedBody: { kind: "legacy" },
			},
		});
		assert.equal(computeArticleContentVersion(legacy), computeArticleContentVersion(legacy));
	});
});

describe("withHighlightsVersion", () => {
	const contentVersion = "0123456789abcdef";
	const row = {
		highlightId: HighlightIdSchema.parse("00000000-0000-4000-8000-000000000001"),
		updatedAt: new Date("2026-11-01T10:00:00.000Z"),
		anchorRevision: 0,
		anchorState: "anchored" as const,
	};
	const second = { ...row, highlightId: HighlightIdSchema.parse("00000000-0000-4000-8000-000000000002") };

	it("keeps the content version for an article without highlights", () => {
		assert.equal(withHighlightsVersion({ contentVersion, highlights: [] }), contentVersion);
	});

	it("answers a different 16-hex version once the article has a highlight", () => {
		const version = withHighlightsVersion({ contentVersion, highlights: [row] });

		assert.notEqual(version, contentVersion);
		assert.match(version, /^[0-9a-f]{16}$/);
	});

	it("is the same for the same rows in any order", () => {
		assert.equal(
			withHighlightsVersion({ contentVersion, highlights: [row, second] }),
			withHighlightsVersion({ contentVersion, highlights: [second, row] }),
		);
	});

	it("changes with the content version", () => {
		assert.notEqual(
			withHighlightsVersion({ contentVersion, highlights: [row] }),
			withHighlightsVersion({ contentVersion: "fedcba9876543210", highlights: [row] }),
		);
	});

	it.each([
		["a new row", [row, second]],
		["an edit", [{ ...row, updatedAt: new Date("2026-11-02T10:00:00.000Z") }]],
		["a re-anchor", [{ ...row, anchorRevision: 1 }]],
		["an anchor state change", [{ ...row, anchorState: "orphaned" as const }]],
	])("changes on %s", (_label, highlights) => {
		assert.notEqual(
			withHighlightsVersion({ contentVersion, highlights }),
			withHighlightsVersion({ contentVersion, highlights: [row] }),
		);
	});
});

describe("withIssueLinksVersion", () => {
	it("leaves the version of an article without issue links unchanged", () => {
		expect(withIssueLinksVersion({ contentVersion: "abc", issueLinksRevision: undefined })).toBe("abc");
	});

	it("changes the version when the issue-link revision changes", () => {
		const first = withIssueLinksVersion({ contentVersion: "abc", issueLinksRevision: "r1" });
		const second = withIssueLinksVersion({ contentVersion: "abc", issueLinksRevision: "r2" });
		expect(first).not.toBe("abc");
		expect(first).not.toBe(second);
		expect(withIssueLinksVersion({ contentVersion: "abc", issueLinksRevision: "r1" })).toBe(first);
	});
});
