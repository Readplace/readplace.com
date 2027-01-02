import assert from "node:assert/strict";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, MinutesSchema, newSaveAttemptId, resolveArticleDiscovery } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, HAND_PICKED_SCOPE, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { readlistScopedStore, type ReadlistScopedStoreDependencies } from "./readlist-scoped-store";

const userId = UserIdSchema.parse("reader-1");
const named = ReadlistSlugSchema.parse("cooking");

function subject() {
	const store = initInMemoryArticleStore();
	const calls: Array<{ fn: string; query: object }> = [];
	const membership: Array<Parameters<typeof store.listUserSavesForUrls>[0]> = [];
	const lookups: string[] = [];
	const deps: ReadlistScopedStoreDependencies = {
		findArticlesByUser: query => { calls.push({ fn: "findArticlesByUser", query }); return store.findArticlesByUser(query); },
		countArticlesByUser: query => { calls.push({ fn: "countArticlesByUser", query }); return store.countArticlesByUser(query); },
		findReadlistArticles: query => { calls.push({ fn: "findReadlistArticles", query }); return store.findReadlistArticles(query); },
		countReadlistArticles: query => { calls.push({ fn: "countReadlistArticles", query }); return store.countReadlistArticles(query); },
		findArticleById: (id, user) => { lookups.push(id.value); return store.findArticleById(id, user); },
		listUserSavesForUrls: params => { membership.push(params); return store.listUserSavesForUrls(params); },
		deleteArticle: store.deleteArticle,
		markArticleViewed: store.markArticleViewed,
		findReadlistArticleById: store.findReadlistArticleById,
		deleteReadlistArticle: store.deleteReadlistArticle,
		markReadlistArticleViewed: store.markReadlistArticleViewed,
	};
	return { store, calls, membership, lookups, deps };
}

async function save(store: ReturnType<typeof initInMemoryArticleStore>, url: string, savedAt = new Date("2026-12-01T00:00:00.000Z"), excerpt = "") {
	const params = {
		userId, url,
		metadata: { title: url, siteName: "example.com", excerpt, wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "web" as const },
		savedAt,
		saveTrigger: "manual" as const,
	};
	await store.saveArticle(params);
	await store.createReadlistDefinition({ userId, slug: named, label: "Cooking", createdAt: savedAt });
	await store.saveReadlistArticle({ ...params, readlist: named });
}

let decisions = 0;
async function pick(store: ReturnType<typeof initInMemoryArticleStore>, url: string, picked = true, reader = userId) {
	decisions++;
	await store.changePersonalPick({ userId: reader, url, picked, request: { requestedAt: new Date(Date.UTC(2026, 11, 2) + decisions).toISOString(), attemptId: newSaveAttemptId() } });
}

/** Saves `count` URLs whose one-based position in the newest-first listing is their index plus one. */
async function seed(store: ReturnType<typeof initInMemoryArticleStore>, count: number, picks: readonly number[]) {
	for (let position = 1; position <= count; position++) {
		await save(store, `https://example.com/${position}`, new Date(Date.UTC(2026, 11, 1) - position * 60_000));
	}
	for (const position of picks) await pick(store, `https://example.com/${position}`);
}

function candidateBatches(calls: Array<{ fn: string; query: object }>) {
	return calls.filter(call => call.fn === "findReadlistArticles").map(call => ("page" in call.query ? call.query.page : undefined));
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
		for (const index of [3, 35]) await pick(store, `https://example.com/${index}`);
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

describe("readlistScopedStore picked in a named readlist", () => {
	for (const { order, cappedBatches } of [{ order: "desc" as const, cappedBatches: [1] }, { order: "asc" as const, cappedBatches: [1, 2] }]) {
		it(`stops reading candidates once the requested ${order} page and its Next link are known`, async () => {
			const { store, calls, membership, lookups, deps } = subject();
			for (let position = 1; position <= 97; position++) {
				const offset = order === "desc" ? -position : position;
				await save(store, `https://example.com/${position}`, new Date(Date.UTC(2026, 11, 1) + offset * 60_000));
			}
			for (const position of [32, 33, 65]) await pick(store, `https://example.com/${position}`);
			const scoped = readlistScopedStore(deps, named, "picked");
			const pageOf = async (page: number) => {
				calls.length = 0;
				const result = await scoped.findArticlesByUser({ userId, order, page, pageSize: 1, includeTotal: false });
				return { batches: candidateBatches(calls), urls: result.articles.map(article => article.url), total: result.total, hasMore: result.hasMore };
			};
			const countOf = async (countLimit?: number) => {
				calls.length = 0;
				const count = await scoped.countArticlesByUser({ userId, countLimit });
				return { batches: candidateBatches(calls), count };
			};

			assert.deepEqual(await pageOf(1), { batches: [1, 2], urls: ["https://example.com/32"], total: undefined, hasMore: true });
			assert.deepEqual(await pageOf(2), { batches: [1, 2, 3], urls: ["https://example.com/33"], total: undefined, hasMore: true });
			assert.deepEqual(await pageOf(3), { batches: [1, 2, 3, 4], urls: ["https://example.com/65"], total: 3, hasMore: false });
			assert.deepEqual(await countOf(1), { batches: cappedBatches, count: 1 });
			assert.deepEqual(await countOf(), { batches: [1, 2, 3, 4], count: 3 });
			assert.deepEqual(lookups, []);
			assert.ok(membership.every(call => call.userId === userId && call.urls.length > 0 && call.readlists?.length === 1 && call.readlists[0] === DEFAULT_READLIST_SLUG));
		});
	}

	it("reads candidates from page one in groups of 32 without asking the readlist for its total", async () => {
		const { store, calls, deps } = subject();
		await seed(store, 3, [2]);
		const discovery = { terms: [], generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, readTimeRanges: [], savedAtRanges: [] };
		const scoped = readlistScopedStore(deps, named, "picked");

		await scoped.findArticlesByUser({ userId, status: "unread", sort: "savedAt", order: "desc", page: 4, pageSize: 5, excludeContent: true, includeTotal: true, discovery });
		await scoped.countArticlesByUser({ userId, status: "unread", countLimit: 9, discovery });

		assert.deepEqual(calls, [
			{ fn: "findReadlistArticles", query: { userId, status: "unread", sort: "savedAt", order: "desc", excludeContent: true, discovery, page: 1, pageSize: 32, includeTotal: false, readlist: named } },
			{ fn: "findReadlistArticles", query: { userId, status: "unread", discovery, excludeContent: true, page: 1, pageSize: 32, includeTotal: false, readlist: named } },
		]);
	});

	describe("a word search", () => {
		const discovery = resolveArticleDiscovery({ q: "harbour", time: [], saved: [], now: new Date("2026-12-02T00:00:00.000Z"), generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });
		const seedDescribed = async (store: ReturnType<typeof initInMemoryArticleStore>, count: number) => {
			for (let position = 1; position <= count; position++) {
				await save(store, `https://example.com/${position}`, new Date(Date.UTC(2026, 11, 1) - position * 60_000), `Quay ${position} of the harbour`);
			}
		};

		it("keeps each row's match", async () => {
			const { store, deps } = subject();
			await seedDescribed(store, 40);
			for (const position of [2, 35]) await pick(store, `https://example.com/${position}`);
			const scoped = readlistScopedStore(deps, named, "picked");

			const page = await scoped.findArticlesByUser({ userId, discovery });

			assert.deepEqual(
				page.articles.map(article => page.searchMatches?.get(article.id.value)?.pieces.map(piece => piece.text).join("")),
				["Quay 2 of the harbour", "Quay 35 of the harbour"],
			);
		});

		it("asks where a row matched only for the rows it shows", async () => {
			const { store, deps } = subject();
			await seedDescribed(store, 40);
			for (const position of [2, 35]) await pick(store, `https://example.com/${position}`);
			const asked: string[] = [];
			const findReadlistArticles: typeof deps.findReadlistArticles = async query => {
				const { searchMatches, ...found } = await deps.findReadlistArticles(query);
				return { ...found, searchMatches: { get: id => { asked.push(id); return searchMatches?.get(id); } } };
			};
			const scoped = readlistScopedStore({ ...deps, findReadlistArticles }, named, "picked");

			assert.equal(await scoped.countArticlesByUser({ userId, discovery }), 2);
			assert.deepEqual(asked, []);
			const { articles } = await scoped.findArticlesByUser({ userId, discovery, page: 2, pageSize: 1 });

			assert.deepEqual(asked, articles.map(article => article.id.value));
			assert.deepEqual(articles.map(article => article.url), ["https://example.com/35"]);
		});

		it("asks the readlist once for a word search", async () => {
			const { store, calls, membership, deps } = subject();
			await seedDescribed(store, 65);
			for (const position of [1, 33, 65]) await pick(store, `https://example.com/${position}`);
			const scoped = readlistScopedStore(deps, named, "picked");
			const asked = async (ask: () => Promise<unknown>) => {
				calls.length = 0;
				membership.length = 0;
				const answer = await ask();
				return { answer, calls: calls.length, checked: membership.map(call => call.urls.length) };
			};

			assert.deepEqual(await asked(async () => (await scoped.findArticlesByUser({ userId, discovery })).total), { answer: 3, calls: 1, checked: [32, 32, 1] });
			assert.deepEqual(await asked(() => scoped.countArticlesByUser({ userId, discovery })), { answer: 3, calls: 1, checked: [32, 32, 1] });
			assert.deepEqual(await asked(() => scoped.countArticlesByUser({ userId, discovery, countLimit: 2 })), { answer: 2, calls: 1, checked: [32, 32] });
		});
	});

	it("answers a count limit of zero without reading anything", async () => {
		const { calls, membership, deps } = subject();
		const scoped = readlistScopedStore(deps, named, "picked");

		assert.equal(await scoped.countArticlesByUser({ userId, countLimit: 0 }), 0);
		assert.deepEqual([calls, membership], [[], []]);
	});

	it("serves an empty page and a zero count when nothing in the readlist is picked", async () => {
		const { store, calls, lookups, deps } = subject();
		await seed(store, 40, []);
		const scoped = readlistScopedStore(deps, named, "picked");

		const page = await scoped.findArticlesByUser({ userId, includeTotal: false });

		assert.deepEqual([page.articles, page.total, page.hasMore], [[], 0, false]);
		assert.deepEqual(candidateBatches(calls), [1, 2]);
		assert.equal(await scoped.countArticlesByUser({ userId }), 0);
		assert.deepEqual(lookups, []);
	});

	it("knows a full page has a Next link from the first batch when every row is picked", async () => {
		const { store, calls, deps } = subject();
		await seed(store, 40, Array.from({ length: 40 }, (_, index) => index + 1));
		const scoped = readlistScopedStore(deps, named, "picked");

		const page = await scoped.findArticlesByUser({ userId, includeTotal: false });

		assert.deepEqual([page.articles.length, page.total, page.hasMore], [20, undefined, true]);
		assert.deepEqual(candidateBatches(calls), [1]);
	});

	it("shows no Next link after a full page followed only by unpicked rows", async () => {
		const { store, deps } = subject();
		await seed(store, 60, Array.from({ length: 20 }, (_, index) => index + 1));
		const scoped = readlistScopedStore(deps, named, "picked");

		const page = await scoped.findArticlesByUser({ userId, includeTotal: false });

		assert.deepEqual([page.articles.length, page.total, page.hasMore], [20, 20, false]);
	});

	it("finds a 21st pick in a final partial batch, and answers pages beyond the last with an exact total", async () => {
		const { store, calls, deps } = subject();
		await seed(store, 70, [...Array.from({ length: 20 }, (_, index) => index + 1), 70]);
		const scoped = readlistScopedStore(deps, named, "picked");

		const first = await scoped.findArticlesByUser({ userId, includeTotal: false });
		const firstBatches = candidateBatches(calls);
		const second = await scoped.findArticlesByUser({ userId, page: 2, includeTotal: false });
		const beyond = await scoped.findArticlesByUser({ userId, page: 5 });
		const exact = await scoped.findArticlesByUser({ userId });

		assert.deepEqual([first.articles.length, first.hasMore, firstBatches], [20, true, [1, 2, 3]]);
		assert.deepEqual([second.articles.map(article => article.url), second.total, second.hasMore], [["https://example.com/70"], 21, false]);
		assert.deepEqual([beyond.articles, beyond.total, beyond.hasMore, beyond.page], [[], 21, false, 5]);
		assert.deepEqual([exact.articles.length, exact.total, exact.hasMore], [20, 21, true]);
	});

	it("keeps reading past a candidate batch that joined no articles while the readlist has more", async () => {
		const { store, membership, deps } = subject();
		await seed(store, 40, [35]);
		const scoped = readlistScopedStore({
			...deps,
			findReadlistArticles: async query => query.page === 1
				? { articles: [], hasMore: true, page: 1, pageSize: 32 }
				: deps.findReadlistArticles(query),
		}, named, "picked");

		const page = await scoped.findArticlesByUser({ userId, includeTotal: false });

		assert.deepEqual(page.articles.map(article => article.url), ["https://example.com/35"]);
		assert.equal(membership.length, 1);
	});

	it("lists a row by its custom readlist membership and only when the reader's own All save is picked", async () => {
		const { store, deps } = subject();
		await seed(store, 6, [1, 2, 3]);
		const readerOne = await store.findArticlesByUser({ userId });
		const first = readerOne.articles.find(article => article.url === "https://example.com/1");
		assert.ok(first);
		await store.updateArticleStatus(first.id, userId, "read");
		await pick(store, "https://example.com/2", false);
		const other = UserIdSchema.parse("reader-2");
		await store.saveArticle({ userId: other, url: "https://example.com/4", metadata: { title: "x", siteName: "example.com", excerpt: "", wordCount: 1 }, estimatedReadTime: MinutesSchema.parse(1), provenance: { kind: "web" }, savedAt: new Date(), saveTrigger: "manual" });
		await pick(store, "https://example.com/4", true, other);
		await store.saveReadlistArticle({ userId, url: "https://example.com/named-only", readlist: named, metadata: { title: "x", siteName: "example.com", excerpt: "", wordCount: 1 }, estimatedReadTime: MinutesSchema.parse(1), provenance: { kind: "web" }, savedAt: new Date("2026-11-01T00:00:00.000Z") });
		const scoped = readlistScopedStore(deps, named, "picked");

		const page = await scoped.findArticlesByUser({ userId });

		assert.deepEqual(page.articles.map(article => [article.url, article.status]), [["https://example.com/1", "unread"], ["https://example.com/3", "unread"]]);
	});

	it("matches each candidate by its requested URL whatever order the memberships come back in", async () => {
		const { store, deps } = subject();
		await seed(store, 10, [2, 7, 9]);
		const scoped = readlistScopedStore({
			...deps,
			listUserSavesForUrls: async params => new Map([...(await deps.listUserSavesForUrls(params))].reverse()),
		}, named, "picked");

		const page = await scoped.findArticlesByUser({ userId });

		assert.deepEqual(page.articles.map(article => article.url), ["https://example.com/2", "https://example.com/7", "https://example.com/9"]);
	});

	it("checks wrapper and bookmark rows by their route, in place among the batched rows", async () => {
		const { store, lookups, membership, deps } = subject();
		await save(store, "https://example.com/newest", new Date("2026-12-03T00:00:00.000Z"));
		await save(store, "https://archive.ph/wrapped", new Date("2026-12-02T00:00:00.000Z"));
		await save(store, "https://example.com/oldest", new Date("2026-11-30T00:00:00.000Z"));
		const bookmarked = {
			userId, url: "https://example.com/bookmarked",
			metadata: { title: "b", siteName: "example.com", excerpt: "", wordCount: 1 },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "web" as const },
			savedAt: new Date("2026-12-01T00:00:00.000Z"),
			saveTrigger: "manual" as const,
			bookmark: { submittedUrl: "https://example.com/bookmarked", attemptId: newSaveAttemptId(), status: "pending" as const },
			readlists: [named],
		};
		await store.saveArticle(bookmarked);
		for (const url of ["https://example.com/newest", "https://archive.ph/wrapped", "https://example.com/bookmarked", "https://example.com/oldest"]) await pick(store, url);
		const scoped = readlistScopedStore(deps, named, "picked");

		const page = await scoped.findArticlesByUser({ userId });

		assert.equal(page.articles.length, 4);
		assert.deepEqual(page.articles.map(article => article.savedAt.toISOString()), ["2026-12-03T00:00:00.000Z", "2026-12-02T00:00:00.000Z", "2026-12-01T00:00:00.000Z", "2026-11-30T00:00:00.000Z"]);
		assert.equal(lookups.length, 2);
		assert.deepEqual(membership.map(call => call.urls), [["https://example.com/newest", "https://example.com/oldest"]]);
	});

	it("rejects when the membership read fails", async () => {
		const { store, deps } = subject();
		await seed(store, 3, [1]);
		const scoped = readlistScopedStore({ ...deps, listUserSavesForUrls: async () => { throw new Error("unavailable"); } }, named, "picked");

		await assert.rejects(scoped.findArticlesByUser({ userId }), /unavailable/);
		await assert.rejects(scoped.countArticlesByUser({ userId }), /unavailable/);
	});
});
