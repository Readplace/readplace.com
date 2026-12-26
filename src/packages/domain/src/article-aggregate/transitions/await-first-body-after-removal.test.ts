import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "../../article/article.schema";
import type { Article } from "../article.types";
import { awaitFirstBodyAfterRemoval } from "./await-first-body-after-removal";

const NOW = "2026-12-27T00:00:00.000Z";
const REMOVED = CandidateIdSchema.parse("removed");

function articleShowingRemovedCopy(): Article {
	return {
		url: "https://example.com/article",
		metadata: {
			title: "Title of the removed copy",
			siteName: "Example",
			excerpt: "Extract of the removed copy",
			wordCount: 800,
			imageUrl: "https://cdn.example.com/removed.jpg",
			publishedOn: "2026-10-01",
		},
		freshness: {
			etag: '"kept-etag"',
			lastModified: "Thu, 01 Oct 2026 00:00:00 GMT",
			bodyHash: "kept-body-hash",
			contentFetchedAt: "2026-12-01T00:00:00.000Z",
			canonicalContentHash: "hash-of-the-removed-copy",
		},
		estimatedReadTime: 4,
		crawl: { kind: "ready" },
		summary: { kind: "ready", summary: "Summary of the removed copy", excerpt: "Short summary", sourceContentHash: "hash-of-the-removed-copy" },
		summaryAutoHeal: { attempts: 2, lastAttemptAt: "2026-12-02T00:00:00.000Z" },
		contentSelection: { revision: 3, tier: "tier-0", candidateId: REMOVED, contentLocation: "s3://content/removed.html", revokedCandidateIds: [REMOVED] },
		operatorRecrawl: { attemptId: SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001"), requestedAt: "2026-12-26T00:00:00.000Z", outcome: { kind: "pending" } },
	};
}

describe("awaitFirstBodyAfterRemoval", () => {
	it("leaves the row as a first save waiting for its first body, keeping only what is not derived from the removed copy", () => {
		const before = articleShowingRemovedCopy();

		const result = awaitFirstBodyAfterRemoval(before, { now: NOW, hostname: "example.com" });

		assert.deepEqual(result, {
			article: {
				url: before.url,
				metadata: { title: "Article from example.com", siteName: "example.com", excerpt: "Saved from example.com.", wordCount: 0 },
				freshness: { ...before.freshness, canonicalContentHash: undefined },
				estimatedReadTime: 1,
				crawl: { kind: "pending", pendingSince: NOW },
				summary: { kind: "pending", pendingSince: NOW },
				summaryAutoHeal: before.summaryAutoHeal,
				contentSelection: before.contentSelection,
				operatorRecrawl: before.operatorRecrawl,
			},
			effects: [],
			writes: ["metadata", "freshness", "crawl", "summary"],
		});
	});

	it("keeps an upload's name and kind and clears the rest", () => {
		const shown = articleShowingRemovedCopy();
		const before: Article = {
			...shown,
			url: "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef",
			metadata: { ...shown.metadata, title: "Dune.epub", siteName: "Book", wordCount: 90_000 },
			estimatedReadTime: 380,
		};

		const { article } = awaitFirstBodyAfterRemoval(before, { now: NOW, hostname: "uploads.readplace.invalid" });

		assert.deepEqual(article, {
			...before,
			metadata: { title: "Dune.epub", siteName: "Book", excerpt: "", wordCount: 0 },
			freshness: { ...before.freshness, canonicalContentHash: undefined },
			estimatedReadTime: 1,
			crawl: { kind: "pending", pendingSince: NOW },
			summary: { kind: "pending", pendingSince: NOW },
		});
	});
});
