import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import {
	articleDisplayMetadata,
	MinutesSchema,
	newSaveAttemptId,
	ReaderArticleHashId,
	storedArticleBody,
	shownSummary,
	viewerFor,
} from "@packages/domain/article";
import type { SavedArticle, SavedBookmark } from "@packages/domain/article";
import { destinationUrl, siteLabel } from "../test-helpers/article-fixtures";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { authenticatedUserIdFrom, type UserId } from "@packages/domain/user";
import type { ArticleCrawl, FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type {
	FindArticleById,
	FindArticlesAcrossReadlists,
	FindArticlesByUser,
	FindReadlistArticles,
	FindReadlistArticleById,
	ListReadlistDefinitions,
	ReadArticleContent,
	UpdateArticleStatusAcrossReadlists,
} from "@packages/provider-contracts/article-store";
import type { FindGeneratedSummary, GeneratedSummary } from "@packages/provider-contracts/article-summary";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import type { FindRelatedArticles } from "@packages/provider-contracts/related-articles";
import {
	initMcpArticleOperations,
	toMcpArticle,
	toSummaryResult,
} from "./article-operations";

import { initResolveOwnedArticle } from "./article-lookup";
import type { ResolveReadlistMembership } from "./readlist-membership";

const userId = authenticatedUserIdFrom("00000000000000000000000000000001");
const otherUserId = authenticatedUserIdFrom("00000000000000000000000000000002");
const PRIVATE_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const recordedAt = new Date("2026-10-01T10:00:00.000Z");

function buildArticle(overrides: Partial<SavedArticle> = {}): SavedArticle {
	const url = overrides.url ?? "https://example.com/a";
	return {
		id: ReaderArticleHashId.from(url),
		userId,
		url,
		destinationUrl: destinationUrl(url),
		metadata: {
			title: "Title",
			siteName: siteLabel("Example"),
			excerpt: "An excerpt",
			wordCount: 400,
			imageUrl: "https://example.com/i.png",
			publishedOn: "2025-10-08",
		},
		content: "<p>body</p>",
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(2),
		status: "unread",
		savedAt: new Date("2026-01-01T00:00:00.000Z"),
		...overrides,
	};
}

function failedCrawl(reason: string): ArticleCrawl {
	return { status: "failed", reason, outcomeRevision: 1 };
}

interface DepOverrides {
	recordEngagementActivity?: RecordEngagementActivity;
	findReadlistArticles?: FindReadlistArticles;
	findReadlistArticleById?: FindReadlistArticleById;
	listReadlistDefinitions?: ListReadlistDefinitions;
	resolveReadlistMembership?: ResolveReadlistMembership;
	findArticleById?: FindArticleById;
	findArticlesByUser?: FindArticlesByUser;
	findArticlesAcrossReadlists?: FindArticlesAcrossReadlists;
	readArticleContent?: ReadArticleContent;
	findArticleCrawlStatus?: FindArticleCrawlStatus;
	findGeneratedSummary?: FindGeneratedSummary;
	findRelatedArticles?: FindRelatedArticles;
	updateArticleStatusAcrossReadlists?: UpdateArticleStatusAcrossReadlists;
}

function buildOps(overrides: DepOverrides = {}) {
	return initMcpArticleOperations({
		recordEngagementActivity: overrides.recordEngagementActivity ?? (async () => {}),
		now: () => recordedAt,
		resolveOwnedArticle: initResolveOwnedArticle({
			findArticleById: overrides.findArticleById ?? (async () => null),
			findReadlistArticleById: overrides.findReadlistArticleById ?? (async () => null),
			listReadlistDefinitions: overrides.listReadlistDefinitions ?? (async () => []),
		}),
		resolveReadlistMembership: overrides.resolveReadlistMembership ?? (async ({ urls }) => new Map(urls.map((url) => [url, []]))),
		findReadlistArticles: overrides.findReadlistArticles ?? (async () => ({
			articles: [], total: 0, hasMore: false, page: 1, pageSize: 20,
		})),
		findArticlesByUser:
			overrides.findArticlesByUser ??
			(async () => ({
				articles: [],
				total: 0,
				hasMore: false,
				page: 1,
				pageSize: 20,
			})),
		findArticlesAcrossReadlists:
			overrides.findArticlesAcrossReadlists ??
			(async () => ({
				articles: [],
				total: 0,
				hasMore: false,
				page: 1,
				pageSize: 20,
			})),
		readArticleContent: overrides.readArticleContent ?? (async () => ({ kind: "missing" })),
		findArticleCrawlStatus: overrides.findArticleCrawlStatus ?? (async () => undefined),
		findGeneratedSummary:
			overrides.findGeneratedSummary ?? (async () => undefined),
		findRelatedArticles:
			overrides.findRelatedArticles ?? (async () => ({ status: "pending" })),
		updateArticleStatusAcrossReadlists:
			overrides.updateArticleStatusAcrossReadlists ?? (async () => null),
	});
}

describe("toMcpArticle", () => {
	it("maps every field, including optional imageUrl, publishedOn and readAt when present", () => {
		const article = buildArticle({
			status: "read",
			readAt: new Date("2026-02-02T00:00:00.000Z"),
		});
		expect(toMcpArticle(article, [])).toEqual({
			id: article.id.value,
			readlists: [],
			url: "https://example.com/a",
			title: "Title",
			siteName: "Example",
			excerpt: "An excerpt",
			wordCount: 400,
			imageUrl: "https://example.com/i.png",
			readTime: { value: "2", label: "2 min read" },
			status: "read",
			savedAt: "2026-01-01T00:00:00.000Z",
			publishedOn: "2025-10-08",
			readAt: "2026-02-02T00:00:00.000Z",
		});
	});

	it("returns the redirect destination as the url for a merged article", () => {
		const article = buildArticle({
			url: "https://example.com/a.html",
			destinationUrl: destinationUrl("https://example.com/a"),
		});
		expect(toMcpArticle(article, []).url).toBe("https://example.com/a");
	});

	it("omits imageUrl, publishedOn and readAt when they are absent", () => {
		const article = buildArticle({
			metadata: {
				title: "T",
				siteName: siteLabel("S"),
				excerpt: "E",
				wordCount: 1,
			},
		});
		const mapped = toMcpArticle(article, []);
		expect(mapped).not.toHaveProperty("imageUrl");
		expect(mapped).not.toHaveProperty("publishedOn");
		expect(mapped).not.toHaveProperty("readAt");
	});

	it("omits readTime while the crawl has not landed — an uncrawled stub's minutes are synthetic", () => {
		const article = buildArticle({
			metadata: {
				title: "T",
				siteName: siteLabel("S"),
				excerpt: "E",
				wordCount: 0,
			},
			estimatedReadTime: MinutesSchema.parse(1),
		});
		const mcpArticle = toMcpArticle(article, []);
		expect(Object.hasOwn(mcpArticle, "readTime")).toBe(false);
	});
});

describe("toSummaryResult", () => {
	it("treats a missing summary row as pending, mirroring the reader UI", () => {
		expect(toSummaryResult(undefined)).toEqual({ status: "pending" });
	});

	it("passes a pending summary through", () => {
		expect(toSummaryResult({ status: "pending" })).toEqual({ status: "pending" });
	});

	it("returns the summary and excerpt when ready", () => {
		expect(
			toSummaryResult({ status: "ready", summary: "TL;DR", excerpt: "ex" }),
		).toEqual({ status: "ready", summary: "TL;DR", excerpt: "ex" });
	});

	it("omits the excerpt when a ready summary has none", () => {
		expect(toSummaryResult({ status: "ready", summary: "TL;DR" })).toEqual({
			status: "ready",
			summary: "TL;DR",
		});
	});

	it("carries the reason for a failed summary", () => {
		expect(toSummaryResult({ status: "failed", reason: "too long" })).toEqual({
			status: "failed",
			reason: "too long",
		});
	});

	it("carries the reason for a skipped summary, and omits it when absent", () => {
		expect(toSummaryResult({ status: "skipped", reason: "too short" })).toEqual({
			status: "skipped",
			reason: "too short",
		});
		expect(toSummaryResult({ status: "skipped" })).toEqual({ status: "skipped" });
	});
});

describe("initMcpArticleOperations", () => {
	it("records successful content, summaries and status actions, while leaving metadata and listings out of engagement", async () => {
		const activity: Parameters<RecordEngagementActivity>[0][] = [];
		const article = buildArticle({
			suggestionAttribution: {
				campaignId: "hn-starter-v1",
				snapshotAt: "snapshot",
				hnItemId: 1,
				rank: 1,
			},
		});
		const ops = buildOps({
			findArticleById: async () => article,
			readArticleContent: async ({ url, viewer }) => storedArticleBody({ url, html: "<p>Article</p>", viewer, ownerUserId: undefined }),
			findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "ready", summary: "Summary" } }),
			updateArticleStatusAcrossReadlists: async ({ status }) => ({ ...article, status }),
			recordEngagementActivity: async (input) => {
				activity.push(input);
			},
		});
		const input = { userId, id: article.id.value, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST };
		await ops.getArticle(input);
		await ops.listReadlist({ userId });
		expect(activity).toEqual([]);
		await ops.getArticleContent(input);
		await ops.getArticleSummary(input);
		await ops.markAsRead(input);
		await ops.markAsUnread(input);
		expect(activity.map((input) => input.kind)).toEqual([
			"mcp-content",
			"mcp-summary",
			"read-status",
			"read-status",
		]);
		expect(
			activity.every((input) => input.articleId === article.id && input.userId === userId),
		).toBe(true);
		expect(activity.map((input) => input.at)).toEqual(Array(4).fill(recordedAt));
		expect(activity[2]).toMatchObject({ markedRead: true, campaignId: "hn-starter-v1" });
		expect(activity[3]?.markedRead).toBe(false);
	});
	it("records no engagement when the content or summary is not delivered", async () => {
		const activity: Parameters<RecordEngagementActivity>[0][] = [];
		const recordEngagementActivity: RecordEngagementActivity = async (input) => {
			activity.push(input);
		};
		const article = buildArticle();
		await buildOps({
			findArticleById: async () => article,
			readArticleContent: async () => ({ kind: "missing" }),
			recordEngagementActivity,
		}).getArticleContent({ userId, id: article.id.value });
		const undelivered: (GeneratedSummary | undefined)[] = [
			undefined,
			{ status: "pending" },
			{ status: "failed", reason: "too long" },
			{ status: "skipped" },
		];
		for (const summary of undelivered) {
			await buildOps({
				findArticleById: async () => article,
				findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary }),
				recordEngagementActivity,
			}).getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value });
		}
		const mailbox = buildArticle({ url: "https://mail.google.com/mail/u/0/" });
		const mailboxOps = buildOps({
			findArticleById: async () => mailbox,
			readArticleContent: async ({ url, viewer }) => storedArticleBody({ url, html: "<p>42 unread</p>", viewer, ownerUserId: undefined }),
			findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "ready", summary: "42 unread" } }),
			recordEngagementActivity,
		});
		await mailboxOps.getArticleContent({ userId, id: mailbox.id.value });
		await mailboxOps.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: mailbox.id.value });
		expect(activity).toEqual([]);
	});
	it("uses the saved URL for membership while displaying a merged article's destination URL", async () => {
		const article = buildArticle({ destinationUrl: destinationUrl("https://example.com/destination") });
		const readlist = { id: ReadlistSlugSchema.parse("work"), name: "Work" };
		const resolveReadlistMembership = jest.fn(async () => new Map([[article.url, [readlist]]]));
		const findReadlistArticles = jest.fn(async () => ({
			articles: [article], total: 1, hasMore: false, page: 1, pageSize: 20,
		}));
		const ops = buildOps({
			findArticleById: async () => article,
			findReadlistArticles,
			resolveReadlistMembership,
		});
		const listing = await ops.listReadlist({ userId, readlist: readlist.id });
		const fetched = await ops.getArticle({ userId, id: article.id.value });
		expect(listing.articles).toEqual([fetched]);
		expect(fetched).toMatchObject({ url: article.destinationUrl, readlists: [readlist] });
		expect(resolveReadlistMembership.mock.calls).toEqual([
			[{ userId, urls: [article.url] }],
			[{ userId, urls: [article.url] }],
		]);
		expect(findReadlistArticles).toHaveBeenCalledWith({
			userId, readlist: readlist.id, status: undefined, sort: undefined,
			order: undefined, page: undefined, pageSize: undefined,
			excludeContent: true, includeTotal: true,
		});
	});

	it("reaches an article removed from All through every by-id operation and writes to its owned readlist", async () => {
		const article = buildArticle();
		const earlier = ReadlistSlugSchema.parse("earlier");
		const work = ReadlistSlugSchema.parse("work");
		const findReadlistArticleById: FindReadlistArticleById = jest.fn(async ({ readlist }) =>
			readlist === work ? article : null);
		const updateArticleStatusAcrossReadlists = jest.fn(
			async ({ status }: { status: "read" | "unread" }) => ({ ...article, status }),
		);
		const ops = buildOps({
			listReadlistDefinitions: async () => [
				{ slug: earlier, label: "Earlier", createdAt: new Date("2026-01-01") },
				{ slug: work, label: "Work", createdAt: new Date("2026-01-02") },
			],
			findReadlistArticleById,
			resolveReadlistMembership: async () => new Map([[article.url, [{ id: work, name: "Work" }]]]),
			updateArticleStatusAcrossReadlists,
		});
		const params = { userId, id: article.id.value, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST };
		expect(await ops.getArticle(params)).toMatchObject({ id: article.id.value, readlists: [{ id: work, name: "Work" }] });
		expect(await ops.getArticleContent(params)).toEqual({ status: "pending" });
		expect(await ops.getArticleSummary(params)).toEqual({ status: "pending" });
		expect(await ops.getRelatedArticles(params)).toEqual({ status: "skipped" });
		expect(await ops.markAsRead(params)).toMatchObject({ status: "ok", article: { status: "read" } });
		expect(await ops.markAsUnread(params)).toMatchObject({ status: "ok", article: { status: "unread" } });
		expect(updateArticleStatusAcrossReadlists.mock.calls).toEqual([
			[{ userId, id: article.id, addressed: work, status: "read" }],
			[{ userId, id: article.id, addressed: work, status: "unread" }],
		]);
		expect(findReadlistArticleById).toHaveBeenNthCalledWith(1, { userId, id: article.id, readlist: earlier });
		expect(findReadlistArticleById).toHaveBeenNthCalledWith(2, { userId, id: article.id, readlist: work });
	});

	it("returns missing after checking only this reader's definitions", async () => {
		const work = ReadlistSlugSchema.parse("work");
		const article = buildArticle();
		const listReadlistDefinitions = jest.fn(async () => [
			{ slug: work, label: "Work", createdAt: new Date("2026-01-01") },
		]);
		const findReadlistArticleById = jest.fn(async () => null);
		const ops = buildOps({ listReadlistDefinitions, findReadlistArticleById });
		expect(await ops.getArticle({ userId, id: article.id.value })).toBeNull();
		expect(listReadlistDefinitions.mock.calls).toEqual([[userId]]);
		expect(findReadlistArticleById.mock.calls).toEqual([[{ userId, id: article.id, readlist: work }]]);
	});

	it("does not load named readlists when an article is found in All", async () => {
		const article = buildArticle();
		const listReadlistDefinitions = jest.fn();
		const findReadlistArticleById = jest.fn();
		const ops = buildOps({
			findArticleById: async () => article,
			listReadlistDefinitions,
			findReadlistArticleById,
		});
		expect(await ops.getArticle({ userId, id: article.id.value })).toMatchObject({ id: article.id.value });
		expect(listReadlistDefinitions.mock.calls).toEqual([]);
		expect(findReadlistArticleById.mock.calls).toEqual([]);
	});

	describe("listReadlist", () => {
		it("aggregates across every readlist (excluding content) when no readlist is given", async () => {
			const article = buildArticle();
			const findArticlesAcrossReadlists = jest.fn(async () => ({
				articles: [article],
				total: 1,
				hasMore: false,
				page: 2,
				pageSize: 5,
			}));
			const findArticlesByUser = jest.fn(async () => ({
				articles: [], total: 0, hasMore: false, page: 1, pageSize: 20,
			}));
			const ops = buildOps({ findArticlesAcrossReadlists, findArticlesByUser });

			const result = await ops.listReadlist({
				userId,
				status: "read",
				sort: "readAt",
				order: "asc",
				page: 2,
				pageSize: 5,
			});

			expect(findArticlesAcrossReadlists).toHaveBeenCalledWith({
				userId,
				status: "read",
				sort: "readAt",
				order: "asc",
				page: 2,
				pageSize: 5,
				excludeContent: true,
				includeTotal: true,
			});
			expect(findArticlesByUser).not.toHaveBeenCalled();
			expect(result).toEqual({
				total: 1,
				page: 2,
				pageSize: 5,
				articles: [toMcpArticle(article, [])],
			});
		});

		it("lists only All when All is selected explicitly", async () => {
			const article = buildArticle();
			const findArticlesByUser = jest.fn(async () => ({
				articles: [article],
				total: 1,
				hasMore: false,
				page: 1,
				pageSize: 20,
			}));
			const findArticlesAcrossReadlists = jest.fn(async () => ({
				articles: [], total: 0, hasMore: false, page: 1, pageSize: 20,
			}));
			const ops = buildOps({ findArticlesByUser, findArticlesAcrossReadlists });

			const result = await ops.listReadlist({ userId, readlist: DEFAULT_READLIST_SLUG });

			expect(findArticlesByUser).toHaveBeenCalledWith({
				userId,
				status: undefined,
				sort: undefined,
				order: undefined,
				page: undefined,
				pageSize: undefined,
				excludeContent: true,
				includeTotal: true,
			});
			expect(findArticlesAcrossReadlists).not.toHaveBeenCalled();
			expect(result.articles).toEqual([toMcpArticle(article, [])]);
		});

		it("throws when the store answers the includeTotal query without a total", async () => {
			const ops = buildOps({
				findArticlesAcrossReadlists: async () => ({
					articles: [],
					hasMore: false,
					page: 1,
					pageSize: 20,
				}),
			});

			await expect(ops.listReadlist({ userId })).rejects.toThrow(
				"includeTotal query must return a total",
			);
		});
	});

	describe("getArticle", () => {
		it("returns the mapped article when the owner's id resolves", async () => {
			const article = buildArticle();
			const ops = buildOps({ findArticleById: async () => article });
			expect(await ops.getArticle({ userId, id: article.id.value })).toEqual(
				toMcpArticle(article, []),
			);
		});

		function privateUploadFor(params: { reader: UserId; ownerUserId: UserId }): SavedArticle {
			const article = buildArticle({ url: PRIVATE_URL });
			return {
				...article,
				metadata: articleDisplayMetadata({
					url: PRIVATE_URL,
					destinationUrl: article.destinationUrl,
					title: "PRIVATE-BOOK-TITLE",
					siteName: "uploads.readplace.invalid",
					excerpt: "PRIVATE-BOOK-EXCERPT",
					wordCount: 400,
					imageUrl: undefined,
					publishedOn: undefined,
					viewer: viewerFor(params.reader),
					ownerUserId: params.ownerUserId,
				}),
			};
		}

		it("returns a private upload's stored title to its owner", async () => {
			const article = privateUploadFor({ reader: userId, ownerUserId: userId });
			const ops = buildOps({ findArticleById: async () => article });
			expect(await ops.getArticle({ userId, id: article.id.value })).toMatchObject({
				title: "PRIVATE-BOOK-TITLE",
				excerpt: "PRIVATE-BOOK-EXCERPT",
			});
		});

		it("returns the private stub to a reader who holds the link but does not own it", async () => {
			const article = privateUploadFor({ reader: userId, ownerUserId: otherUserId });
			const ops = buildOps({ findArticleById: async () => article });
			const result = await ops.getArticle({ userId, id: article.id.value });
			expect(result).toMatchObject({ title: "Private upload", siteName: "Readplace", excerpt: "" });
			expect(JSON.stringify(result)).not.toContain("PRIVATE-BOOK");
		});

		it("returns null when the id does not resolve to an owned article", async () => {
			const ops = buildOps({ findArticleById: async () => null });
			expect(
				await ops.getArticle({ userId, id: "0".repeat(32) }),
			).toBeNull();
		});

		it("returns null without hitting the store for a malformed id", async () => {
			const findArticleById = jest.fn(async () => null);
			const ops = buildOps({ findArticleById });
			expect(await ops.getArticle({ userId, id: "not-a-hash" })).toBeNull();
			expect(findArticleById).not.toHaveBeenCalled();
		});
	});

	describe("getArticleContent", () => {
		it("reports not_found when the id does not resolve", async () => {
			const ops = buildOps({ findArticleById: async () => null });
			expect(await ops.getArticleContent({ userId, id: "0".repeat(32) })).toEqual({
				status: "not_found",
			});
		});

		it("reports pending while the reader view is still being fetched", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async () => ({ kind: "missing" }),
			});
			expect(
				await ops.getArticleContent({ userId, id: article.id.value }),
			).toEqual({ status: "pending" });
		});

		const notFoundCrawl = failedCrawl(JSON.stringify({ kind: "not-found", httpStatus: 404 }));

		it.each<{ state: string; bookmark?: SavedBookmark["status"]; crawl: ArticleCrawl | undefined; expected: string }>([
			{ state: "its address was never resolved", bookmark: "exhausted", crawl: notFoundCrawl, expected: "unavailable" },
			{ state: "its address is still being resolved", bookmark: "pending", crawl: notFoundCrawl, expected: "pending" },
			{ state: "the site answered that it does not exist", crawl: notFoundCrawl, expected: "gone" },
			{ state: "the site blocked the fetch", crawl: failedCrawl(JSON.stringify({ kind: "blocked", cause: "edge-block" })), expected: "unavailable" },
			{ state: "the crawl failed for a reason nothing can read", crawl: failedCrawl("crawl failed"), expected: "unavailable" },
			{ state: "the page is of an unsupported kind", crawl: { status: "unsupported", reason: JSON.stringify({ kind: "paywall" }) }, expected: "unavailable" },
			{ state: "the crawl is running", crawl: { status: "pending", startedAt: "2026-12-26T00:00:00.000Z" }, expected: "pending" },
			{ state: "the crawl finished without a stored body", crawl: { status: "ready" }, expected: "pending" },
			{ state: "the row records no crawl", crawl: undefined, expected: "pending" },
		])("answers $expected for a page without text when $state", async ({ bookmark, crawl, expected }) => {
			const url = "https://example.com/a";
			const article = buildArticle({
				url,
				...(bookmark ? { bookmark: { submittedUrl: url, attemptId: newSaveAttemptId(), status: bookmark } } : {}),
			});
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async () => ({ kind: "missing" }),
				findArticleCrawlStatus: async (requested) => (requested === url ? crawl : undefined),
			});
			expect(await ops.getArticleContent({ userId, id: article.id.value })).toEqual({ status: expected });
		});

		it("returns the stored text even when the crawl failed", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async ({ url, viewer }) => storedArticleBody({ url, html: "<article>hi</article>", viewer, ownerUserId: undefined }),
				findArticleCrawlStatus: async () => notFoundCrawl,
			});
			expect(await ops.getArticleContent({ userId, id: article.id.value })).toEqual({
				status: "ready",
				content: "<article>hi</article>",
			});
		});

		it("returns the cleaned HTML when ready", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async ({ url, viewer }) => storedArticleBody({ url, html: "<article>hi</article>", viewer, ownerUserId: undefined }),
			});
			expect(
				await ops.getArticleContent({ userId, id: article.id.value }),
			).toEqual({ status: "ready", content: "<article>hi</article>" });
		});

		it("withholds the stored capture for a link whose host can never hold an article", async () => {
			const article = buildArticle({ url: "https://mail.google.com/mail/u/0/" });
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async ({ url, viewer }) => storedArticleBody({ url, html: "<article>Inbox (42)</article>", viewer, ownerUserId: undefined }),
			});
			expect(
				await ops.getArticleContent({ userId, id: article.id.value }),
			).toEqual({ status: "not_an_article" });
		});

		it("returns a private upload's body to its owner", async () => {
			const article = buildArticle({ url: PRIVATE_URL });
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async ({ url, viewer }) =>
					storedArticleBody({ url, html: "<article>PRIVATE-BOOK-BODY</article>", viewer, ownerUserId: userId }),
			});
			expect(
				await ops.getArticleContent({ userId, id: article.id.value }),
			).toEqual({ status: "ready", content: "<article>PRIVATE-BOOK-BODY</article>" });
		});

		it("withholds a private upload's body from a reader who holds its link but does not own it", async () => {
			const article = buildArticle({ url: PRIVATE_URL });
			const ops = buildOps({
				findArticleById: async () => article,
				readArticleContent: async ({ url, viewer }) =>
					storedArticleBody({ url, html: "<article>PRIVATE-BOOK-BODY</article>", viewer, ownerUserId: otherUserId }),
			});
			expect(
				await ops.getArticleContent({ userId, id: article.id.value }),
			).toEqual({ status: "not_an_article" });
		});
	});

	describe("getArticleSummary", () => {
		it("reports not_found when the id does not resolve", async () => {
			const ops = buildOps({ findArticleById: async () => null });
			expect(await ops.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: "0".repeat(32) })).toEqual({
				status: "not_found",
			});
		});

		it("maps the stored summary for an owned article", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "ready", summary: "TL;DR" } }),
			});
			expect(
				await ops.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "ready", summary: "TL;DR" });
		});

		it("withholds a stored summary for a link whose host can never hold an article", async () => {
			const article = buildArticle({ url: "https://mail.google.com/mail/u/0/" });
			const ops = buildOps({
				findArticleById: async () => article,
				findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "ready", summary: "42 unread" } }),
			});
			expect(
				await ops.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "not_an_article" });
		});

		it("returns a private upload's summary to its owner", async () => {
			const article = buildArticle({ url: PRIVATE_URL });
			const ops = buildOps({
				findArticleById: async () => article,
				findGeneratedSummary: async ({ url, viewer }) =>
					shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: userId, summary: { status: "ready", summary: "PRIVATE-BOOK-SUMMARY" } }),
			});
			expect(
				await ops.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "ready", summary: "PRIVATE-BOOK-SUMMARY" });
		});

		it("skips a private upload's summary for a reader who holds its link but does not own it", async () => {
			const article = buildArticle({ url: PRIVATE_URL });
			const ops = buildOps({
				findArticleById: async () => article,
				findGeneratedSummary: async ({ url, viewer }) =>
					shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: otherUserId, summary: { status: "ready", summary: "PRIVATE-BOOK-SUMMARY" } }),
			});
			expect(
				await ops.getArticleSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "skipped" });
		});
	});

	describe("getRelatedArticles", () => {
		it("reports unavailable relations for a named-only save without querying the All-only relation store", async () => {
			const article = buildArticle();
			const work = ReadlistSlugSchema.parse("work");
			const findRelatedArticles = jest.fn(async (): ReturnType<FindRelatedArticles> => ({ status: "pending" }));
			const ops = buildOps({
				listReadlistDefinitions: async () => [
					{ slug: work, label: "Work", createdAt: new Date("2026-01-01") },
				],
				findReadlistArticleById: async () => article,
				findRelatedArticles,
			});

			expect(await ops.getRelatedArticles({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value })).toEqual({ status: "skipped" });
			expect(findRelatedArticles.mock.calls).toEqual([]);
		});

		it("reports not_found when the id does not resolve", async () => {
			const ops = buildOps({ findArticleById: async () => null });
			expect(await ops.getRelatedArticles({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: "0".repeat(32) })).toEqual({
				status: "not_found",
			});
		});

		it("reports pending while the relations have not been worked out", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				findRelatedArticles: async () => ({ status: "pending" }),
			});
			expect(
				await ops.getRelatedArticles({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "pending" });
		});

		it("reports a skipped computation", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				findRelatedArticles: async () => ({ status: "skipped" }),
			});
			expect(
				await ops.getRelatedArticles({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({ status: "skipped" });
		});

		it("flattens each relation to the id an agent can look up again, tagged with how far the reader got", async () => {
			const article = buildArticle();
			const relatedId = ReaderArticleHashId.from("https://example.com/earlier");
			const laterId = ReaderArticleHashId.from("https://example.com/later");
			const ops = buildOps({
				findArticleById: async () => article,
				findRelatedArticles: async () => ({
					status: "ready",
					items: [
						{
							id: relatedId,
							title: "Earlier read",
							siteName: siteLabel("Example"),
							reason: "Same argument",
							status: "read",
							savedAt: new Date("2026-06-01T00:00:00.000Z"),
							readAt: new Date("2026-07-01T00:00:00.000Z"),
						},
						{
							id: laterId,
							title: "Still to read",
							siteName: siteLabel("Example"),
							reason: "Follow-up",
							status: "unread",
							savedAt: new Date("2026-05-01T00:00:00.000Z"),
						},
					],
				}),
			});
			expect(
				await ops.getRelatedArticles({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, userId, id: article.id.value }),
			).toEqual({
				status: "ready",
				articles: [
					{
						id: relatedId.value,
						title: "Earlier read",
						siteName: "Example",
						reason: "Same argument",
						status: "read",
						savedAt: "2026-06-01T00:00:00.000Z",
						readAt: "2026-07-01T00:00:00.000Z",
					},
					{
						id: laterId.value,
						title: "Still to read",
						siteName: "Example",
						reason: "Follow-up",
						status: "unread",
						savedAt: "2026-05-01T00:00:00.000Z",
					},
				],
			});
		});
	});

	describe("markAsRead / markAsUnread", () => {
		it("answers with the row the write itself returned, never a second read", async () => {
			const stored = buildArticle();
			const written = {
				...stored,
				status: "read" as const,
				readAt: new Date("2026-03-03T00:00:00.000Z"),
			};
			const findArticleById = jest.fn(async () => stored);
			const updateArticleStatusAcrossReadlists = jest.fn(async () => written);
			const ops = buildOps({ findArticleById, updateArticleStatusAcrossReadlists });

			const result = await ops.markAsRead({ userId, id: stored.id.value });

			expect(updateArticleStatusAcrossReadlists).toHaveBeenCalledWith({
				id: stored.id,
				userId,
				addressed: DEFAULT_READLIST_SLUG,
				status: "read",
			});
			expect(result).toEqual({ status: "ok", article: toMcpArticle(written, []) });
			expect(result).toMatchObject({
				article: { status: "read", readAt: "2026-03-03T00:00:00.000Z" },
			});
			expect(findArticleById).toHaveBeenCalledTimes(1);
		});

		it("writes the unread status and answers with the cleared read date", async () => {
			const stored = buildArticle({
				status: "read",
				readAt: new Date("2026-03-03T00:00:00.000Z"),
			});
			const written = { ...stored, status: "unread" as const, readAt: undefined };
			const updateArticleStatusAcrossReadlists = jest.fn(async () => written);
			const ops = buildOps({
				findArticleById: async () => stored,
				updateArticleStatusAcrossReadlists,
			});

			const result = await ops.markAsUnread({ userId, id: stored.id.value });

			expect(updateArticleStatusAcrossReadlists).toHaveBeenCalledWith({
				id: stored.id,
				userId,
				addressed: DEFAULT_READLIST_SLUG,
				status: "unread",
			});
			expect(result).toEqual({ status: "ok", article: toMcpArticle(written, []) });
			expect(result).toMatchObject({ article: { status: "unread" } });
			expect(result).not.toMatchObject({ article: { readAt: expect.anything() } });
		});

		it("re-marks an already-read article so every copy syncs, keeping the read date the store preserves", async () => {
			const stored = buildArticle({
				status: "read",
				readAt: new Date("2026-03-03T00:00:00.000Z"),
			});
			const updateArticleStatusAcrossReadlists = jest.fn(async () => stored);
			const ops = buildOps({
				findArticleById: async () => stored,
				updateArticleStatusAcrossReadlists,
			});

			const result = await ops.markAsRead({ userId, id: stored.id.value });

			expect(updateArticleStatusAcrossReadlists).toHaveBeenCalledWith({
				id: stored.id,
				userId,
				addressed: DEFAULT_READLIST_SLUG,
				status: "read",
			});
			expect(result).toEqual({ status: "ok", article: toMcpArticle(stored, []) });
			expect(result).toMatchObject({
				article: { readAt: "2026-03-03T00:00:00.000Z" },
			});
		});

		it("re-marks an already-unread article so every copy syncs", async () => {
			const stored = buildArticle();
			const updateArticleStatusAcrossReadlists = jest.fn(async () => stored);
			const ops = buildOps({
				findArticleById: async () => stored,
				updateArticleStatusAcrossReadlists,
			});

			const result = await ops.markAsUnread({ userId, id: stored.id.value });

			expect(updateArticleStatusAcrossReadlists).toHaveBeenCalledWith({
				id: stored.id,
				userId,
				addressed: DEFAULT_READLIST_SLUG,
				status: "unread",
			});
			expect(result).toEqual({ status: "ok", article: toMcpArticle(stored, []) });
		});

		it("reports not_found and writes nothing for an id the user does not own", async () => {
			const updateArticleStatusAcrossReadlists = jest.fn(async () => buildArticle());
			const ops = buildOps({
				findArticleById: async () => null,
				updateArticleStatusAcrossReadlists,
			});

			expect(
				await ops.markAsRead({ userId, id: "0".repeat(32) }),
			).toEqual({ status: "not_found" });
			expect(updateArticleStatusAcrossReadlists).not.toHaveBeenCalled();
		});

		it("reports not_found without hitting the store for a malformed id", async () => {
			const findArticleById = jest.fn(async () => null);
			const updateArticleStatusAcrossReadlists = jest.fn(async () => buildArticle());
			const ops = buildOps({ findArticleById, updateArticleStatusAcrossReadlists });

			expect(
				await ops.markAsRead({ userId, id: "not-a-hash" }),
			).toEqual({ status: "not_found" });
			expect(findArticleById).not.toHaveBeenCalled();
			expect(updateArticleStatusAcrossReadlists).not.toHaveBeenCalled();
		});

		it("reports not_found when the row is gone by the time the write runs", async () => {
			const article = buildArticle();
			const ops = buildOps({
				findArticleById: async () => article,
				updateArticleStatusAcrossReadlists: async () => null,
			});

			expect(
				await ops.markAsRead({ userId, id: article.id.value }),
			).toEqual({ status: "not_found" });
		});
	});
});
