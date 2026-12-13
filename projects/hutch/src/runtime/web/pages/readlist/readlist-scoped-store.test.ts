import assert from "node:assert/strict";
import { MinutesSchema, newSaveAttemptId } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, HAND_PICKED_SCOPE, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { readlistScopedStore, type ReadlistScopedStoreDependencies } from "./readlist-scoped-store";

const userId = UserIdSchema.parse("reader-1");
const named = ReadlistSlugSchema.parse("cooking");

function subject() {
	const store = initInMemoryArticleStore();
	const calls: Array<{ fn: string; query: object }> = [];
	const deps: ReadlistScopedStoreDependencies = {
		findArticlesByUser: query => { calls.push({ fn: "findArticlesByUser", query }); return store.findArticlesByUser(query); },
		countArticlesByUser: query => { calls.push({ fn: "countArticlesByUser", query }); return store.countArticlesByUser(query); },
		findReadlistArticles: query => { calls.push({ fn: "findReadlistArticles", query }); return store.findReadlistArticles(query); },
		countReadlistArticles: query => { calls.push({ fn: "countReadlistArticles", query }); return store.countReadlistArticles(query); },
		findArticleById: store.findArticleById,
		deleteArticle: store.deleteArticle,
		markArticleViewed: store.markArticleViewed,
		findReadlistArticleById: store.findReadlistArticleById,
		deleteReadlistArticle: store.deleteReadlistArticle,
		markReadlistArticleViewed: store.markReadlistArticleViewed,
	};
	return { store, calls, deps };
}

async function save(store: ReturnType<typeof initInMemoryArticleStore>, url: string) {
	const params = {
		userId, url,
		metadata: { title: url, siteName: "example.com", excerpt: "", wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "web" as const },
		savedAt: new Date("2026-12-01T00:00:00.000Z"),
		saveTrigger: "manual" as const,
	};
	await store.saveArticle(params);
	await store.saveReadlistArticle({ ...params, readlist: named });
}

describe("readlistScopedStore managed sources", () => {
	it("serves an empty page for a sender filter with no senders selected, without calling the store", async () => {
		const { calls, deps } = subject();
		const scoped = readlistScopedStore(deps, DEFAULT_READLIST_SLUG, "sender", undefined);

		assert.deepEqual(await scoped.findArticlesByUser({ userId }), { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 });
		assert.deepEqual(await scoped.findArticlesByUser({ userId, page: 3, pageSize: 10 }), { articles: [], total: 0, hasMore: false, page: 3, pageSize: 10 });
		assert.equal(await scoped.countArticlesByUser({ userId }), 0);
		assert.deepEqual(calls, []);
	});

	const cases = [
		{ source: "sender" as const, senders: ["news@example.com"], expected: { senders: ["news@example.com"] } },
		{ source: "bulk" as const, senders: undefined, expected: { managedOrigin: "bulk" } },
		{ source: "unknown" as const, senders: undefined, expected: { managedOrigin: "unknown" } },
	];

	for (const { source, senders, expected } of cases) {
		it(`passes the ${source} source to the default readlist's store`, async () => {
			const { calls, deps } = subject();
			const scoped = readlistScopedStore(deps, DEFAULT_READLIST_SLUG, source, senders);

			await scoped.findArticlesByUser({ userId, status: "unread" });
			await scoped.countArticlesByUser({ userId });

			assert.deepEqual(calls, [
				{ fn: "findArticlesByUser", query: { userId, status: "unread", ...expected } },
				{ fn: "countArticlesByUser", query: { userId, ...expected } },
			]);
		});

		it(`passes the ${source} source to a named readlist's store`, async () => {
			const { calls, deps } = subject();
			const scoped = readlistScopedStore(deps, named, source, senders);

			await scoped.findArticlesByUser({ userId });
			await scoped.countArticlesByUser({ userId });

			assert.deepEqual(calls, [
				{ fn: "findReadlistArticles", query: { userId, ...expected, readlist: named } },
				{ fn: "countReadlistArticles", query: { userId, ...expected, readlist: named } },
			]);
		});

		it(`passes the ${source} source to the Hand Picked scope`, async () => {
			const { calls, deps } = subject();
			const scoped = readlistScopedStore(deps, HAND_PICKED_SCOPE, source, senders);

			await scoped.findArticlesByUser({ userId });
			await scoped.countArticlesByUser({ userId, status: "unread" });

			assert.deepEqual(calls, [
				{ fn: "findArticlesByUser", query: { userId, ...expected, personalScope: "picked" } },
				{ fn: "countArticlesByUser", query: { userId, status: "unread", ...expected, personalScope: "picked" } },
			]);
		});
	}

	it("serves picked in the default readlist from the Hand Picked scope", async () => {
		const { calls, deps } = subject();
		const scoped = readlistScopedStore(deps, DEFAULT_READLIST_SLUG, "picked");

		await scoped.findArticlesByUser({ userId });

		assert.deepEqual(calls, [{ fn: "findArticlesByUser", query: { userId, personalScope: "picked" } }]);
	});

	it("serves picked in Hand Picked from Hand Picked itself", async () => {
		const { calls, deps } = subject();
		const scoped = readlistScopedStore(deps, HAND_PICKED_SCOPE, "picked");

		await scoped.findArticlesByUser({ userId });

		assert.deepEqual(calls, [{ fn: "findArticlesByUser", query: { userId, personalScope: "picked" } }]);
	});

	it("serves picked in a named readlist as the readlist's rows that are picked", async () => {
		const { store, deps } = subject();
		for (let index = 0; index < 40; index++) await save(store, `https://example.com/${index}`);
		for (const index of [3, 35]) {
			await store.changePersonalPick({ userId, url: `https://example.com/${index}`, picked: true, request: { requestedAt: new Date().toISOString(), attemptId: newSaveAttemptId() } });
		}
		const scoped = readlistScopedStore(deps, named, "picked");

		const first = await scoped.findArticlesByUser({ userId, pageSize: 1 });
		const second = await scoped.findArticlesByUser({ userId, page: 2, pageSize: 1 });
		const fallback = await scoped.findArticlesByUser({ userId });

		assert.deepEqual([first.total, first.hasMore, second.hasMore, fallback.page, fallback.pageSize, fallback.articles.length], [2, true, false, 1, 20, 2]);
		assert.deepEqual([...first.articles, ...second.articles].map(article => article.url).sort(), ["https://example.com/3", "https://example.com/35"]);
		assert.equal(await scoped.countArticlesByUser({ userId }), 2);
		assert.equal(await scoped.countArticlesByUser({ userId, countLimit: 1 }), 1);
	});
});
