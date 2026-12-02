import { SaveAttemptIdSchema } from "@packages/domain/article";
import type { Article } from "@packages/domain/article-aggregate";
import { keepUncomparableCanonical } from "./keep-uncomparable-canonical";

const URL = "https://example.com/article";
const ATTEMPT = SaveAttemptIdSchema.parse("attempt-1");
const FRESHNESS = { contentFetchedAt: "2026-10-21T00:00:00.000Z", etag: "E2", bodyHash: "H2", canonicalContentHash: "canonical-hash" };
const REFRESHED = { contentFetchedAt: "2026-10-22T00:00:00.000Z", etag: "E3", lastModified: "Thu, 22 Oct 2026 00:00:00 GMT", bodyHash: "H3" };
const KEPT = { saveAttemptId: ATTEMPT, outcome: { kind: "kept", comparison: "uncomparable" } };

function row(crawl: Article["crawl"]): Article {
	return {
		url: URL, metadata: { title: "Article", siteName: "example.com", excerpt: "", wordCount: 50 }, estimatedReadTime: 1,
		freshness: FRESHNESS, crawl, summary: { kind: "skipped", reason: "crawl-failed" }, summaryAutoHeal: { attempts: 0 },
	};
}

const READY = row({ kind: "ready" });
const FAILED = row({ kind: "failed", reason: { kind: "not-found", httpStatus: 404 } });
const PENDING = row({ kind: "pending", pendingSince: "2026-10-20T00:00:00.000Z" });

describe("keepUncomparableCanonical", () => {
	it("keeps a ready row on a recrawl without writing and reports the recrawl complete", () => {
		const kept = keepUncomparableCanonical(READY, { saveAttemptId: ATTEMPT, mode: "recrawl" });

		expect(kept.article.crawl).toEqual({ kind: "ready" });
		expect(kept.article.freshness).toEqual(FRESHNESS);
		expect(kept.writes).toEqual([]);
		expect(kept.effects).toEqual([{ kind: "publish-recrawl-completed", url: URL }]);
		expect(kept.attempt).toEqual(KEPT);
	});

	it("heals a failed row on a recrawl by writing its crawl ready", () => {
		const kept = keepUncomparableCanonical(FAILED, { saveAttemptId: ATTEMPT, mode: "recrawl" });

		expect(kept.article.crawl).toEqual({ kind: "ready" });
		expect(kept.article.freshness).toEqual(FRESHNESS);
		expect(kept.article.summary).toEqual({ kind: "skipped", reason: "crawl-failed" });
		expect(kept.writes).toEqual(["crawl"]);
		expect(kept.effects).toEqual([{ kind: "publish-recrawl-completed", url: URL }]);
		expect(kept.attempt).toEqual(KEPT);
	});

	it("reports a save complete", () => {
		const kept = keepUncomparableCanonical(PENDING, { saveAttemptId: ATTEMPT, mode: "save" });

		expect(kept.article.crawl).toEqual({ kind: "ready" });
		expect(kept.article.freshness).toEqual(FRESHNESS);
		expect(kept.writes).toEqual(["crawl"]);
		expect(kept.effects).toEqual([{ kind: "publish-crawl-article-completed", url: URL }]);
		expect(kept.attempt).toEqual(KEPT);
	});

	it("refreshes a ready row's validators and keeps its canonical hash", () => {
		const kept = keepUncomparableCanonical(READY, { saveAttemptId: ATTEMPT, mode: "refresh", refreshed: REFRESHED });

		expect(kept.article.crawl).toEqual({ kind: "ready" });
		expect(kept.article.freshness).toEqual({ ...REFRESHED, canonicalContentHash: "canonical-hash" });
		expect(kept.writes).toEqual(["freshness"]);
		expect(kept.effects).toEqual([]);
		expect(kept.attempt).toEqual(KEPT);
	});

	it("refreshes a failed row's validators and heals its crawl", () => {
		const kept = keepUncomparableCanonical(FAILED, { saveAttemptId: ATTEMPT, mode: "refresh", refreshed: REFRESHED });

		expect(kept.article.crawl).toEqual({ kind: "ready" });
		expect(kept.article.freshness).toEqual({ ...REFRESHED, canonicalContentHash: "canonical-hash" });
		expect(kept.writes).toEqual(["freshness", "crawl"]);
		expect(kept.effects).toEqual([]);
		expect(kept.attempt).toEqual(KEPT);
	});

	it("refreshes a pending row's validators and leaves its crawl pending", () => {
		const kept = keepUncomparableCanonical(PENDING, { saveAttemptId: ATTEMPT, mode: "refresh", refreshed: REFRESHED });

		expect(kept.article.crawl).toEqual({ kind: "pending", pendingSince: "2026-10-20T00:00:00.000Z" });
		expect(kept.article.freshness).toEqual({ ...REFRESHED, canonicalContentHash: "canonical-hash" });
		expect(kept.writes).toEqual(["freshness"]);
		expect(kept.effects).toEqual([]);
		expect(kept.attempt).toEqual(KEPT);
	});
});
