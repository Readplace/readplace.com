import { ReaderArticleHashIdSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import {
	type DeleteArticleFromReadlistDependencies,
	initDeleteArticleFromAllReadlists,
	initDeleteArticleFromReadlist,
} from "./delete-article-from-readlist";

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const articleId = ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef");
const canonicalUrl = "https://example.com/post";

function makeDeps(overrides: Partial<DeleteArticleFromReadlistDependencies> = {}): {
	deps: DeleteArticleFromReadlistDependencies;
	dequeued: Array<{ url: string; userId: string }>;
	highlightsDeleted: Array<{ url: string; userId: string }>;
	placesDeleted: Array<{ url: string; userId: string }>;
	deleteCalls: number;
} {
	const dequeued: Array<{ url: string; userId: string }> = [];
	const highlightsDeleted: Array<{ url: string; userId: string }> = [];
	const placesDeleted: Array<{ url: string; userId: string }> = [];
	let deleteCalls = 0;
	const deps: DeleteArticleFromReadlistDependencies = {
		findArticleUrlById: async () => canonicalUrl,
		deleteArticle: async () => {
			deleteCalls += 1;
			return true;
		},
		publishLinkDequeued: async (params) => {
			dequeued.push(params);
		},
		deleteArticleHighlights: async (params) => {
			highlightsDeleted.push(params);
		},
		deleteReadingPlace: async (params) => {
			placesDeleted.push(params);
		},
		...overrides,
	};
	return {
		deps,
		dequeued,
		highlightsDeleted,
		placesDeleted,
		get deleteCalls() {
			return deleteCalls;
		},
	};
}

describe("deleteArticleFromReadlist", () => {
	it("announces the readlist row that left with the URL that row was keyed by", async () => {
		const tracker = makeDeps();

		const deleted = await initDeleteArticleFromReadlist(tracker.deps)({ articleId, userId });

		expect(deleted).toBe(true);
		expect(tracker.dequeued).toEqual([{ url: canonicalUrl, userId }]);
	});

	it("re-announces the departure when the row was already gone, so a retry after a failed publish still delivers the fact", async () => {
		const tracker = makeDeps({ deleteArticle: async () => false });

		const deleted = await initDeleteArticleFromReadlist(tracker.deps)({ articleId, userId });

		expect(deleted).toBe(false);
		expect(tracker.dequeued).toEqual([{ url: canonicalUrl, userId }]);
	});

	it("deletes nothing for an id that names no article", async () => {
		const tracker = makeDeps({ findArticleUrlById: async () => null });

		const deleted = await initDeleteArticleFromReadlist(tracker.deps)({ articleId, userId });

		expect(deleted).toBe(false);
		expect(tracker.deleteCalls).toBe(0);
		expect(tracker.dequeued).toEqual([]);
		expect(tracker.highlightsDeleted).toEqual([]);
		expect(tracker.placesDeleted).toEqual([]);
	});

	it("deletes the article's highlights and reading place with the URL its row was keyed by, after the row is gone", async () => {
		const order: string[] = [];
		const tracker = makeDeps({
			deleteArticle: async () => {
				order.push("deleteArticle");
				return true;
			},
		});
		const deps: DeleteArticleFromReadlistDependencies = {
			...tracker.deps,
			deleteArticleHighlights: async (params) => {
				order.push("deleteArticleHighlights");
				await tracker.deps.deleteArticleHighlights(params);
			},
			deleteReadingPlace: async (params) => {
				order.push("deleteReadingPlace");
				await tracker.deps.deleteReadingPlace(params);
			},
		};

		await initDeleteArticleFromReadlist(deps)({ articleId, userId });

		expect(tracker.highlightsDeleted).toEqual([{ url: canonicalUrl, userId }]);
		expect(tracker.placesDeleted).toEqual([{ url: canonicalUrl, userId }]);
		expect(order).toEqual(["deleteArticle", "deleteArticleHighlights", "deleteReadingPlace"]);
	});
});

describe("deleteArticleFromAllReadlists", () => {
	const work = ReadlistSlugSchema.parse("work");
	const research = ReadlistSlugSchema.parse("research");

	it("removes every filing before the default save and cleans up the last copy once", async () => {
		const order: string[] = [];
		const tracker = makeDeps({
			deleteArticle: async (id, owner) => {
				expect([id, owner]).toEqual([articleId, userId]);
				order.push("default");
				return true;
			},
		});
		const remove = initDeleteArticleFromAllReadlists({
			...tracker.deps,
			listUserSavesForUrl: async (params) => {
				expect(params).toEqual({ userId, url: canonicalUrl });
				return [{}, { readlist: work }, { readlist: research }];
			},
			deleteReadlistArticle: async ({ readlist, id, userId: owner }) => {
				expect([id, owner]).toEqual([articleId, userId]);
				order.push(readlist);
				return true;
			},
			publishLinkDequeued: async (params) => {
				order.push("dequeued");
				await tracker.deps.publishLinkDequeued(params);
			},
		});

		expect(await remove({ articleId, userId })).toBe(true);
		expect(order).toEqual([work, research, "default", "dequeued"]);
		expect(tracker.dequeued).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.highlightsDeleted).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.placesDeleted).toEqual([{ userId, url: canonicalUrl }]);
	});

	it("retries the holdings that remain after a partial failure, even without a default save", async () => {
		const remaining = new Set([work, research]);
		const tracker = makeDeps();
		let fail = true;
		const remove = initDeleteArticleFromAllReadlists({
			...tracker.deps,
			listUserSavesForUrl: async () => Array.from(remaining, (readlist) => ({ readlist })),
			deleteReadlistArticle: async ({ readlist }) => {
				if (readlist === research && fail) throw new Error("write failed");
				return remaining.delete(readlist);
			},
		});

		await expect(remove({ articleId, userId })).rejects.toThrow("write failed");
		expect([...remaining]).toEqual([research]);
		expect(tracker.dequeued).toEqual([]);
		expect(tracker.highlightsDeleted).toEqual([]);
		expect(tracker.placesDeleted).toEqual([]);

		fail = false;
		expect(await remove({ articleId, userId })).toBe(true);
		expect([...remaining]).toEqual([]);
		expect(tracker.deleteCalls).toBe(0);
		expect(tracker.dequeued).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.highlightsDeleted).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.placesDeleted).toEqual([{ userId, url: canonicalUrl }]);
	});

	it("can retry the final publish after every save has already gone", async () => {
		const tracker = makeDeps();
		let saved = true;
		let fail = true;
		const remove = initDeleteArticleFromAllReadlists({
			...tracker.deps,
			listUserSavesForUrl: async () => saved ? [{}] : [],
			deleteReadlistArticle: async () => {
				throw new Error("no named readlist holds this article");
			},
			deleteArticle: async () => {
				saved = false;
				return true;
			},
			publishLinkDequeued: async (params) => {
				if (fail) throw new Error("publish failed");
				await tracker.deps.publishLinkDequeued(params);
			},
		});

		await expect(remove({ articleId, userId })).rejects.toThrow("publish failed");
		expect(saved).toBe(false);
		fail = false;
		expect(await remove({ articleId, userId })).toBe(false);
		expect(tracker.dequeued).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.highlightsDeleted).toEqual([{ userId, url: canonicalUrl }]);
		expect(tracker.placesDeleted).toEqual([{ userId, url: canonicalUrl }]);
	});
});
