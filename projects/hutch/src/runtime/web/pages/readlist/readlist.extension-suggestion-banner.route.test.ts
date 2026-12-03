import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { BROWSER_REQUEST_HEADERS, useTestServer, loginAgent } from "../../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createFakePublishRecrawlLinkInitiated,
	createFakePublishSaveAnonymousLink,
	createNoopLogError,
	initCrawlThenParse,
} from "@packages/test-fixtures";
import { initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import type { FindArticleCrawlStatus } from "@packages/test-fixtures/providers/article-crawl";
import type { FindGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { shownSummary } from "@packages/domain/article";

const DESKTOP_SAFARI_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

const useApp = useTestServer();

function bannerAttr(html: string): string | null {
	const doc = new JSDOM(html).window.document;
	const banner = doc.querySelector("[data-test-extension-suggestion-banner]");
	assert(banner, "extension suggestion banner element must always be present");
	return banner.getAttribute("data-show-extension-suggestion");
}

function noticeStatus(html: string): string | null {
	const notice = new JSDOM(html).window.document.querySelector("[data-test-reader-notice]");
	assert(notice, "the reader notice region must always be present");
	return notice.getAttribute("data-reader-status");
}

function oobIds(html: string): string[] {
	return Array.from(new JSDOM(html).window.document.querySelectorAll("[hx-swap-oob]")).map((el) => el.id);
}

async function saveAndFindId(
	agent: ReturnType<typeof loginAgent> extends Promise<infer A> ? A : never,
	url: string,
): Promise<string> {
	await agent.post("/queue/save").type("form").send({ url });
	const readlistResponse = await agent.get("/queue");
	const readlistDoc = new JSDOM(readlistResponse.text).window.document;
	const id = readlistDoc
		.querySelector("[data-test-article-list] .readlist-article")
		?.getAttribute("data-test-article");
	assert(id, "saved article must appear in the readlist listing with an id");
	return id;
}

describe("GET /queue — extension suggestion banner", () => {
	/** The banner's trigger is the reader views (public /view and owner /queue/:id/view).
	 * The readlist listing never computes the banner state itself — covered here so a
	 * future change that re-introduces a /queue trigger surfaces as a failing test
	 * instead of silently re-coupling the listing to article parse state. */
	it("never triggers the banner on the listing, even when the most recent save is pending", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "pending", startedAt: "2026-11-05T10:00:00.000Z",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "pending",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);

		await agent
			.post("/queue/save")
			.type("form")
			.send({ url: "https://example.com/pending" });

		const response = await agent.get("/queue").set(BROWSER_REQUEST_HEADERS);

		expect(bannerAttr(response.text)).toBe("false");
	});

	it("never triggers the banner on an empty listing", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/queue").set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(bannerAttr(response.text)).toBe("false");
	});
});

describe("GET /queue/:id/view — extension suggestion banner", () => {
	it("sets data-show='false' while the owned article's crawl is still pending", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "pending", startedAt: "2026-11-05T10:00:00.000Z",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "pending",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/pending-read");

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(bannerAttr(response.text)).toBe("false");
	});

	it("sets data-show='true' when the owned article's crawl has failed", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "failed",
			outcomeRevision: 1,
			reason: "blocked",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "skipped",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/failed-read");

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(bannerAttr(response.text)).toBe("true");
	});

	it("sets data-show='false' when the owned article's crawl and summary are both ready", async () => {
		const articleHtml = `<html><head><title>Done</title></head><body><article><p>Body.</p></article></body></html>`;
		const crawlArticle = async () => ({
			status: "fetched" as const,
			html: articleHtml,
			bodyHash: "a".repeat(64),
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "ready",
			summary: "TLDR.",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({
			logWarn: jest.fn(),
			coverageRules: { inspect: () => [] },
			siteRules: [],
			readabilityAdditions,
			logError: createNoopLogError(),
		}).parseHtml });
		const applyParseResult = createFakeApplyParseResult({
			articleStore: fixture.articleStore,
			articleCrawl: fixture.articleCrawl,
			parseArticle,
		});
		const harness = useApp({
			...fixture,
			parser: { parseArticle, crawlArticle },
			events: {
				...fixture.events,
				publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
				publishLinkQueued: fixture.events.publishLinkQueued,
				publishLinkDequeued: fixture.events.publishLinkDequeued,
				publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
				publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
				publishRecrawlLinkInitiated:
					createFakePublishRecrawlLinkInitiated(applyParseResult),
				publishSaveAnonymousLink:
					createFakePublishSaveAnonymousLink(applyParseResult),
			},
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/parsed-read");

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(bannerAttr(response.text)).toBe("false");
	});

	function useRenderedArticleWithFailedSummary() {
		const articleHtml = `<html><head><title>Failed</title></head><body><article><p>Body.</p></article></body></html>`;
		const crawlArticle = async () => ({
			status: "fetched" as const,
			html: articleHtml,
			bodyHash: "a".repeat(64),
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "failed",
			reason: "model timeout",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({
			logWarn: jest.fn(),
			coverageRules: { inspect: () => [] },
			siteRules: [],
			readabilityAdditions,
			logError: createNoopLogError(),
		}).parseHtml });
		const applyParseResult = createFakeApplyParseResult({
			articleStore: fixture.articleStore,
			articleCrawl: fixture.articleCrawl,
			parseArticle,
		});
		return useApp({
			...fixture,
			parser: { parseArticle, crawlArticle },
			events: {
				...fixture.events,
				publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
				publishLinkQueued: fixture.events.publishLinkQueued,
				publishLinkDequeued: fixture.events.publishLinkDequeued,
				publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
				publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
				publishRecrawlLinkInitiated:
					createFakePublishRecrawlLinkInitiated(applyParseResult),
				publishSaveAnonymousLink:
					createFakePublishSaveAnonymousLink(applyParseResult),
			},
			summary: { ...fixture.summary, findGeneratedSummary },
		});
	}

	it("keeps the bar hidden when only the summary failed — the article rendered", async () => {
		const harness = useRenderedArticleWithFailedSummary();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(
			agent,
			"https://example.com/summary-failed-read",
		);

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(new JSDOM(response.text).window.document.querySelectorAll("[data-test-reader-content]")).toHaveLength(1);
		expect(bannerAttr(response.text)).toBe("false");
	});

	it("emits no banner OOB on a settled poll where only the summary failed", async () => {
		const harness = useRenderedArticleWithFailedSummary();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(
			agent,
			"https://example.com/summary-failed-poll",
		);

		const response = await agent.get(`/queue/${articleId}/summary?poll=1`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(oobIds(response.text)).toEqual([
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"reader-downloads-slot",
			"reader-menu-downloads-slot",
			"article-body-reader-notice",
		]);
	});

	it("sets data-show='true' when the owned article's page is gone — a not-found crawl still has no content to show", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "failed",
			outcomeRevision: 1,
			reason: JSON.stringify({ kind: "not-found", httpStatus: 404 }),
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "skipped",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/deleted-read");

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(noticeStatus(response.text)).toBe("not-found");
		expect(bannerAttr(response.text)).toBe("true");
	});

	it("sets data-show='true' on a link whose host can never hold an article", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://mail.google.com/mail/u/0/");

		const response = await agent.get(`/queue/${articleId}/view`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(noticeStatus(response.text)).toBe("not-an-article");
		expect(bannerAttr(response.text)).toBe("true");
	});

	it("reveals the banner OOB on a settled failed owner reader poll", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "failed",
			outcomeRevision: 1,
			reason: "blocked",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "skipped",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/failed-poll");

		const response = await agent.get(`/queue/${articleId}/reader?poll=1`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		const banner = new JSDOM(response.text).window.document.querySelector(
			"#extension-suggestion-banner",
		);
		assert(banner, "banner OOB fragment must be present on a settled failed poll");
		expect(banner.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(banner.getAttribute("data-show-extension-suggestion")).toBe("true");
	});

	it("emits no banner OOB on a settled failed poll for a platform with no advertised client", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "failed",
			outcomeRevision: 1,
			reason: "blocked",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "skipped",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/failed-poll-desktop-safari");

		const response = await agent
			.get(`/queue/${articleId}/reader?poll=1`)
			.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": DESKTOP_SAFARI_UA });

		expect(response.status).toBe(200);
		const ids = Array.from(
			new JSDOM(response.text).window.document.querySelectorAll("[hx-swap-oob]"),
		).map((el) => el.id);
		expect(ids).not.toContain("extension-suggestion-banner");
	});

	it("emits no banner OOB while the owner reader poll is still loading", async () => {
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "pending", startedAt: "2026-11-05T10:00:00.000Z",
		});
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
			status: "pending",
		} });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndFindId(agent, "https://example.com/pending-poll");

		const response = await agent.get(`/queue/${articleId}/reader?poll=1`).set(BROWSER_REQUEST_HEADERS);

		const ids = Array.from(
			new JSDOM(response.text).window.document.querySelectorAll("[hx-swap-oob]"),
		).map((el) => el.id);
		expect(ids).toEqual([
			"highlights-rail",
			"article-body-summary-slot",
			"table-of-contents",
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"reader-downloads-slot",
			"reader-menu-downloads-slot",
			"article-body-reader-notice",
		]);
	});
});
