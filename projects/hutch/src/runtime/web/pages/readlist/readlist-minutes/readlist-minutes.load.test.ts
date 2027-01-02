import assert from "node:assert/strict";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, MinutesSchema, type SavedArticle } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { EnclosureSchema } from "@packages/media-contracts";
import { initInMemoryArticleCrawl } from "@packages/test-fixtures/providers/article-crawl";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import type { ReadlistUrlState } from "../readlist.url";
import { initFindMinutesToSpare, minutesToSpareOffered } from "./readlist-minutes.load";

const READER = UserIdSchema.parse("minutes-reader");
const NOW = new Date("2026-04-25T12:00:00.000Z");

function readerWithArticles() {
	const store = initInMemoryArticleStore();
	const crawl = initInMemoryArticleCrawl({ now: () => NOW });
	const articleReads: unknown[] = [];
	const crawlReads: string[][] = [];
	const findMinutesToSpare = initFindMinutesToSpare({
		findArticlesByUser: async (query) => {
			articleReads.push(query);
			return store.findArticlesByUser(query);
		},
		loadCrawls: async (articles: readonly SavedArticle[]) => {
			crawlReads.push(articles.map((article) => article.url));
			return new Map(
				await Promise.all(
					articles.map(async (article) => [article.url, await crawl.findArticleCrawlStatus(article.url)] as const),
				),
			);
		},
	});
	const save = async (article: { url: string; minutes: number }) => {
		await store.saveArticle({
			userId: READER,
			url: article.url,
			metadata: { title: article.url, siteName: "example.com", excerpt: "", wordCount: article.minutes * 238 },
			estimatedReadTime: MinutesSchema.parse(article.minutes),
			provenance: { kind: "web" },
			savedAt: new Date("2026-04-20T12:00:00.000Z"),
			saveTrigger: "manual",
		});
	};
	return { store, crawl, articleReads, crawlReads, findMinutesToSpare, save };
}

describe("minutesToSpareOffered", () => {
	const toRead: ReadlistUrlState = { readlist: ReadlistSlugSchema.parse("work"), tab: "queue", page: 1 };

	it.each<[string, { state: ReadlistUrlState; rowCount: number }, boolean]>([
		["three rows on To Read", { state: toRead, rowCount: 3 }, true],
		["the Read tab", { state: { ...toRead, tab: "done" }, rowCount: 3 }, false],
		["page 2", { state: { ...toRead, page: 2 }, rowCount: 3 }, false],
		["two rows", { state: toRead, rowCount: 2 }, false],
		["a search", { state: { ...toRead, discovery: { q: "tides", time: [], saved: [] } }, rowCount: 3 }, false],
		["a reading-time filter", { state: { ...toRead, discovery: { time: ["5-10"], saved: [] } }, rowCount: 3 }, false],
		["a saved-date filter", { state: { ...toRead, discovery: { time: [], saved: ["week"] } }, rowCount: 3 }, false],
		["a source", { state: { ...toRead, managedSource: "bulk" }, rowCount: 3 }, false],
	])("offers the row only on an unfiltered first page of To Read with more than two rows: %s", (_label, page, offered) => {
		expect(minutesToSpareOffered(page)).toBe(offered);
	});

	it("still offers the row when a dropped source left an empty filter", () => {
		expect(minutesToSpareOffered({ state: { ...toRead, discovery: { time: [], saved: [] } }, rowCount: 3 })).toBe(true);
	});
});

describe("initFindMinutesToSpare", () => {
	it("returns the two longest unread articles within the time", async () => {
		const { store, findMinutesToSpare, save } = readerWithArticles();
		await save({ url: "https://example.com/five", minutes: 5 });
		await save({ url: "https://example.com/twenty", minutes: 20 });
		await save({ url: "https://example.com/twelve", minutes: 12 });
		await save({ url: "https://example.com/twenty-one", minutes: 21 });
		await save({ url: "https://example.com/nineteen-read", minutes: 19 });
		const read = (await store.findArticlesByUser({ userId: READER })).articles.find(
			(article) => article.url === "https://example.com/nineteen-read",
		);
		assert(read, "the article to mark read must be saved");
		await store.updateArticleStatus(read.id, READER, "read");

		const offered = await findMinutesToSpare({ userId: READER, limit: 20, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(offered.map(({ article, minutes, time }) => [article.url, minutes, time.label])).toEqual([
			["https://example.com/twenty", 20, "20 min read"],
			["https://example.com/twelve", 12, "12 min read"],
		]);
	});

	it("leaves out an article whose body is withheld", async () => {
		const { store, findMinutesToSpare, save } = readerWithArticles();
		await save({ url: "https://example.com/withheld", minutes: 9 });
		await save({ url: "https://example.com/served", minutes: 8 });
		await store.setPurgedAt({ url: "https://example.com/withheld", at: NOW });

		const offered = await findMinutesToSpare({ userId: READER, limit: 10, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(offered.map(({ article }) => article.url)).toEqual(["https://example.com/served"]);
	});

	it("leaves out an article whose crawl failed, is unsupported or is pending, and keeps one that is ready and one with no status", async () => {
		const { crawl, findMinutesToSpare, save } = readerWithArticles();
		await save({ url: "https://example.com/failed", minutes: 10 });
		await save({ url: "https://example.com/unsupported", minutes: 9 });
		await save({ url: "https://example.com/pending", minutes: 8 });
		await save({ url: "https://example.com/ready", minutes: 7 });
		await save({ url: "https://example.com/no-status", minutes: 6 });
		await crawl.markCrawlFailed({ url: "https://example.com/failed", reason: "blocked" });
		await crawl.markCrawlUnsupported({ url: "https://example.com/unsupported", reason: "not a page" });
		await crawl.markCrawlPending({ url: "https://example.com/pending", measured: false, meteredLegs: "run" });
		await crawl.markCrawlReady({ url: "https://example.com/ready" });

		const offered = await findMinutesToSpare({ userId: READER, limit: 10, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(offered.map(({ article }) => article.url)).toEqual(["https://example.com/ready", "https://example.com/no-status"]);
	});

	it("leaves out a YouTube video that has words", async () => {
		const { findMinutesToSpare, save } = readerWithArticles();
		await save({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", minutes: 9 });
		await save({ url: "https://example.com/article", minutes: 8 });

		const offered = await findMinutesToSpare({ userId: READER, limit: 10, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(offered.map(({ article }) => article.url)).toEqual(["https://example.com/article"]);
	});

	it("counts audio by its listening time", async () => {
		const { store, findMinutesToSpare } = readerWithArticles();
		const short = { url: "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef", durationSeconds: 480 };
		const long = { url: "https://uploads.readplace.invalid/fedcba9876543210fedcba9876543210", durationSeconds: 2820 };
		for (const { url, durationSeconds } of [short, long]) {
			await store.savePrivateItem({ url, ownerUserId: READER, media: { kind: "audio", fileName: "talk.mp3" }, savedAt: NOW });
			await store.writeMetadata({
				url,
				metadata: { title: "A talk", siteName: "talk.mp3", excerpt: "", wordCount: 8 * 238 },
				estimatedReadTime: MinutesSchema.parse(8),
			});
			const enclosure = EnclosureSchema.parse({
				object: `objects/sha256/${"0123456789abcdef".repeat(4)}/1`,
				mediaType: "audio/mpeg",
				durationSeconds,
			});
			assert.equal(await store.setArticleEnclosure({ url, enclosure }), "recorded");
		}

		const offered = await findMinutesToSpare({ userId: READER, limit: 20, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(offered.map(({ article, time }) => [article.url, time.label])).toEqual([[short.url, "8 min listen"]]);
	});

	it("reads the articles once and asks for at most 20 crawl statuses", async () => {
		const { articleReads, crawlReads, findMinutesToSpare, save } = readerWithArticles();
		for (let index = 1; index <= 21; index++) await save({ url: `https://example.com/${index}`, minutes: index });

		await findMinutesToSpare({ userId: READER, limit: 40, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

		expect(articleReads).toHaveLength(1);
		expect(crawlReads.map((urls) => urls.length)).toEqual([20]);
	});
});
