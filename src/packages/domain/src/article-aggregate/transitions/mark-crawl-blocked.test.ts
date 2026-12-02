import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import type { Article } from "../article.types";
import { markCrawlBlocked } from "./mark-crawl-blocked";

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
		summary: { kind: "pending", pendingSince: "2026-01-01T00:00:00.000Z" },
		summaryAutoHeal: { attempts: 0 },
		...overrides,
	};
}

describe("markCrawlBlocked", () => {
	it("flips crawl to failed with the supplied blocked reason", () => {
		const { article } = markCrawlBlocked(buildArticle(), {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.deepEqual(article.crawl, {
			kind: "failed",
			reason: { kind: "blocked", cause: "rate-limited" },
		});
	});

	it("flips summary to skipped with reason 'crawl-failed' so the summary canary doesn't keep flagging the row", () => {
		const { article } = markCrawlBlocked(buildArticle(), {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.deepEqual(article.summary, {
			kind: "skipped",
			reason: "crawl-failed",
		});
	});

	it("emits no effects (a blocked crawl resolves to a failed reader view, not a succeeded one)", () => {
		const { effects } = markCrawlBlocked(buildArticle(), {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.deepEqual(effects, []);
	});

	it("declares writes for crawl and summary so both axes terminalise in one atomic save", () => {
		const { writes } = markCrawlBlocked(buildArticle(), {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.deepEqual([...writes].sort(), ["crawl", "summary"]);
	});

	it("preserves metadata and freshness so a concurrent inline writer's values are not clobbered on save", () => {
		const before = buildArticle({
			metadata: {
				title: "kept title",
				siteName: "kept site",
				excerpt: "kept excerpt",
				wordCount: 500,
			},
			freshness: {
				etag: '"kept-etag"',
				contentFetchedAt: "2026-05-10T12:00:00.000Z",
			},
			estimatedReadTime: 3,
		});

		const { article } = markCrawlBlocked(before, {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.equal(article.metadata.title, "kept title");
		assert.equal(article.freshness.etag, '"kept-etag"');
		assert.equal(article.estimatedReadTime, 3);
	});

	it("proposes the block even over a ready article and declares it a withdrawal the orchestrator may refuse", () => {
		const served = buildArticle({
			crawl: { kind: "ready" },
			summary: { kind: "ready", summary: "a summary a reader can already read" },
		});

		const { article, writes, attempt } = markCrawlBlocked(served, {
			saveAttemptId,
			reason: { kind: "blocked", cause: "edge-block" },
		});

		assert.deepEqual(article.crawl, { kind: "failed", reason: { kind: "blocked", cause: "edge-block" } });
		assert.deepEqual(writes, ["crawl", "summary"]);
		assert.equal(attempt.withdrawal, "unless-published");
	});

	it("ends the save attempt as failed with the blocked reason", () => {
		const { attempt } = markCrawlBlocked(buildArticle(), {
			saveAttemptId,
			reason: { kind: "blocked", cause: "rate-limited" },
		});

		assert.deepEqual(attempt, {
			saveAttemptId,
			outcome: { kind: "failed", reason: { kind: "blocked", cause: "rate-limited" } },
			withdrawal: "unless-published",
		});
	});

	it("does not mutate the input article (pure function)", () => {
		const before = buildArticle();
		const snapshot = JSON.parse(JSON.stringify(before));

		markCrawlBlocked(before, { saveAttemptId, reason: { kind: "blocked", cause: "rate-limited" } });

		assert.deepEqual(before, snapshot);
	});
});
