import assert from "node:assert/strict";
import { initReadArticleContentOrThrow } from "@packages/article-store";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, MinutesSchema, viewerFor } from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { mintPrivateItemUrl, UploadIdSchema } from "@packages/media-contracts";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { DigestPageCursorSchema, type FindUnreadSavesForDigest } from "@packages/provider-contracts/article-store";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import type { RequestResolutionOnView } from "../domain/resolve-on-view/request-resolution-on-view";
import { CONSENT_SEED_ARTICLE_URL } from "../web/oauth/consent-seed-save";
import { initPickWeeklyBookArticles } from "./pick-weekly-book-articles";

const USER_ID = UserIdSchema.parse("user-1");
const NOW = new Date("2026-06-10T12:00:00.000Z");
const AWAITING_READER: ArticleCrawl = {
	status: "unsupported",
	reason: JSON.stringify({ kind: "awaiting-reader", deferredLeg: "comprehensive" }),
};

const minutesBefore = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

type FindPage = (
	query: Parameters<FindUnreadSavesForDigest>[0],
	findInStore: FindUnreadSavesForDigest,
) => ReturnType<FindUnreadSavesForDigest>;

function createSubject(findPage: FindPage = (query, findInStore) => findInStore(query)) {
	const articleStore = initInMemoryArticleStore();
	const readContent = initReadArticleContentOrThrow({
		findItemOwner: async () => undefined,
		storageProviderQueryOrder: [articleStore.readContent],
	});
	const crawls = new Map<string, ArticleCrawl>();
	const bodyReads: string[] = [];
	const pageLimits: number[] = [];
	const resolutionRequests: Parameters<RequestResolutionOnView>[0][] = [];
	const pick = initPickWeeklyBookArticles({
		findUnreadSavesForDigest: (query) => {
			pageLimits.push(query.limit);
			return findPage(query, articleStore.findUnreadSavesForDigest);
		},
		readArticleContent: (params) => {
			bodyReads.push(params.url);
			return readContent(params);
		},
		findArticleCrawlStatus: async (url) => crawls.get(url),
		requestResolutionOnView: async (params) => {
			resolutionRequests.push(params);
			return new Map();
		},
	});
	const pickedUrls = async () => (await pick({ userId: USER_ID, now: NOW })).map(({ article }) => article.url);
	return { articleStore, crawls, bodyReads, pageLimits, resolutionRequests, pick, pickedUrls };
}

type Subject = ReturnType<typeof createSubject>;

async function save(subject: Subject, input: { url: string; savedAt: Date }) {
	await subject.articleStore.saveArticle({
		userId: USER_ID,
		url: input.url,
		metadata: { title: input.url, siteName: "example.com", excerpt: "", wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "web" },
		savedAt: input.savedAt,
		saveTrigger: "manual",
	});
}

async function makeReadable(subject: Subject, input: { url: string; savedAt: Date }) {
	await subject.articleStore.setReaderAvailableAt({ url: input.url, at: input.savedAt });
	await subject.articleStore.writeContent({ url: input.url, content: `<p>Body of ${input.url}</p>` });
}

async function saveReadable(subject: Subject, input: { url: string; savedAt: Date }) {
	await save(subject, input);
	await makeReadable(subject, input);
}

async function saveUpload(subject: Subject, input: { id: string; kind: "book" | "audio"; savedAt: Date }) {
	const url = mintPrivateItemUrl(UploadIdSchema.parse(input.id.repeat(32)));
	await subject.articleStore.savePrivateItem({
		url,
		ownerUserId: USER_ID,
		media: { kind: input.kind, fileName: `upload-${input.id}` },
		savedAt: input.savedAt,
	});
	await makeReadable(subject, { url, savedAt: input.savedAt });
}

const issueUrl = (id: number) =>
	emailIssueArticleUrl({ userId: USER_ID, receivedAtMessageId: `2026-06-09T00:00:00.000Z#issue-${id}` });

describe("initPickWeeklyBookArticles", () => {
	it("picks the newest ten readable unread saves", async () => {
		const subject = createSubject();
		for (let i = 12; i >= 1; i--) {
			await saveReadable(subject, { url: `https://example.com/${i}`, savedAt: minutesBefore(i) });
		}

		const picked = await subject.pick({ userId: USER_ID, now: NOW });

		const newestTen = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `https://example.com/${i}`);
		expect(picked.map(({ article, contentHtml }) => ({ url: article.url, contentHtml }))).toEqual(
			newestTen.map((url) => ({ url, contentHtml: `<p>Body of ${url}</p>` })),
		);
		expect(subject.bodyReads).toEqual(newestTen);
		expect(subject.resolutionRequests).toEqual([]);
	});

	it("leaves out what cannot be in a book without reading its body", async () => {
		const subject = createSubject();
		await saveReadable(subject, { url: "https://example.com/purged", savedAt: minutesBefore(1) });
		await subject.articleStore.setPurgedAt({ url: "https://example.com/purged", at: NOW });
		await saveReadable(subject, { url: issueUrl(1), savedAt: minutesBefore(2) });
		await saveUpload(subject, { id: "a", kind: "audio", savedAt: minutesBefore(3) });
		await saveUpload(subject, { id: "b", kind: "book", savedAt: minutesBefore(4) });
		await saveReadable(subject, { url: CONSENT_SEED_ARTICLE_URL, savedAt: minutesBefore(5) });
		await save(subject, { url: "https://example.com/not-ready", savedAt: minutesBefore(6) });
		await saveReadable(subject, { url: "https://example.com/good", savedAt: minutesBefore(7) });

		expect(await subject.pickedUrls()).toEqual(["https://example.com/good"]);
		expect(subject.bodyReads).toEqual(["https://example.com/good"]);
	});

	it("passes over a save with no readable body", async () => {
		const subject = createSubject();
		await saveReadable(subject, { url: "https://mail.google.com/mail/u/0/", savedAt: minutesBefore(1) });
		await save(subject, { url: "https://example.com/no-content", savedAt: minutesBefore(2) });
		await subject.articleStore.setReaderAvailableAt({ url: "https://example.com/no-content", at: NOW });
		await saveReadable(subject, { url: "https://example.com/good", savedAt: minutesBefore(3) });

		expect(await subject.pickedUrls()).toEqual(["https://example.com/good"]);
	});

	it("stops after 200 returned rows", async () => {
		const subject = createSubject(async (query, findInStore) => {
			const { candidates } = await findInStore({ ...query, cursor: undefined });
			return { candidates, nextCursor: DigestPageCursorSchema.parse("more") };
		});
		for (let i = 1; i <= 50; i++) await save(subject, { url: `https://example.com/${i}`, savedAt: minutesBefore(i) });

		expect(await subject.pickedUrls()).toEqual([]);
		expect(subject.pageLimits).toEqual([50, 50, 50, 50]);
	});

	it("goes on after an empty page", async () => {
		const subject = createSubject(async (query, findInStore) =>
			query.cursor === undefined
				? { candidates: [], nextCursor: DigestPageCursorSchema.parse("more") }
				: findInStore({ ...query, cursor: undefined }),
		);
		await saveReadable(subject, { url: "https://example.com/good", savedAt: minutesBefore(1) });

		expect(await subject.pickedUrls()).toEqual(["https://example.com/good"]);
	});

	it("reaches an article behind 210 newer newsletter issues", async () => {
		const subject = createSubject();
		for (let i = 1; i <= 210; i++) await saveReadable(subject, { url: issueUrl(i), savedAt: minutesBefore(i) });
		await saveReadable(subject, { url: "https://example.com/good", savedAt: minutesBefore(500) });

		expect(await subject.pickedUrls()).toEqual(["https://example.com/good"]);
	});

	it("asks once for the ten newest saves that wait for a reader", async () => {
		const subject = createSubject();
		for (let i = 1; i <= 10; i++) {
			const url = `https://example.com/gone-${i}`;
			await save(subject, { url, savedAt: minutesBefore(i) });
			subject.crawls.set(url, { status: "failed", reason: "not-found", outcomeRevision: 1 });
		}
		await save(subject, { url: "https://example.com/purged", savedAt: minutesBefore(11) });
		await subject.articleStore.setPurgedAt({ url: "https://example.com/purged", at: NOW });
		subject.crawls.set("https://example.com/purged", AWAITING_READER);
		for (let i = 1; i <= 12; i++) {
			const url = `https://example.com/waiting-${i}`;
			await save(subject, { url, savedAt: minutesBefore(20 + i) });
			subject.crawls.set(url, AWAITING_READER);
		}

		expect(await subject.pickedUrls()).toEqual([]);
		expect(subject.bodyReads).toEqual([]);
		assert.equal(subject.resolutionRequests.length, 1);
		expect(subject.resolutionRequests[0]).toEqual({
			surface: "weekly-book",
			viewer: viewerFor(USER_ID),
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			viewerCanCapture: false,
			articles: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({
				url: `https://example.com/waiting-${i}`,
				crawl: AWAITING_READER,
				summary: undefined,
			})),
		});
	});
});
