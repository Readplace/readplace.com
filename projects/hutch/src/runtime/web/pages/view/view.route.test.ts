import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { findUntrackedCtas, type ParseArticle } from "@packages/web-test-harness";
import request from "supertest";
import type { ParseArticleResult } from "@packages/article-parser";
import type { PublishSaveAnonymousLink } from "@packages/provider-contracts/events";
import type { FindArticleCrawlStatus } from "@packages/test-fixtures/providers/article-crawl";
import type { FindGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { useTestServer, BROWSER_REQUEST_HEADERS, loginAgent, TEST_EDGE_SECRET } from "../../../test-app";
import { EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER } from "@packages/viewer-identity";
import { STOREFRONT_COOKIE_NAME } from "../../generated-content-of";
import {
	TEST_APP_ORIGIN,
	type TestAppFixture,
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createFakePublishRecrawlLinkInitiated,
	createFakePublishSaveAnonymousLink,
} from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { FEED_LINKS_OPENING_TAG } from "@packages/crawl-article";
import { calculateReadTime, shownSummary } from "@packages/domain/article";
import { MAX_POLLS } from "@packages/web-shell";
import type { ViewOpenedEvent } from "@packages/web-analytics";
import { SAVE_SURFACE_QUERY, SAVE_SURFACES } from "@packages/web-analytics";

const GOOGLEBOT = "Googlebot/2.1 (+http://www.google.com/bot.html)";
const READPLACE_IOS = "Readplace/94 CFNetwork/3860.700.1 Darwin/25.6.0";

const LONG_ARTICLE_WORD_COUNT = 1500;
const ARTICLE_URL = "https://example.com/post";
const ENCODED = encodeURIComponent(ARTICLE_URL);
const CANONICAL_PATH = "example.com/post";

type OkParseResult = Extract<ParseArticleResult, { ok: true }>;
type ParsedArticle = OkParseResult["article"];

function buildParseResult(
	overrides: Partial<ParsedArticle> = {},
): ParseArticleResult {
	return {
		ok: true, coverage: [],
		article: {
			title: "Hello World",
			siteName: "example.com",
			excerpt: "A lovely article.",
			wordCount: 500,
			content: "<p>Body copy.</p>",
			imageUrl: "https://cdn.example.com/hero.jpg",
			...overrides,
		},
	};
}

function ctaAction(doc: Document): Element {
	const link = doc.querySelector("#view-cta-save");
	assert(link, "cta action must be rendered");
	return link;
}

const useApp = useTestServer();
const CANONICAL_OF_ALIAS = "https://example.com/canonical-post";
const useAppWithAliasFold = useTestServer({ resolveCanonicalIdentity: async () => CANONICAL_OF_ALIAS });
const useAppWithSmallReaderSections = useTestServer({ readerSectionThresholdBytes: 600 });

function buildReaderHarness(mountApp: typeof useApp = useApp, prepare: (fixture: TestAppFixture) => void = () => {}) {
	const parseArticle: ParseArticle = async () => buildParseResult();
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	prepare(fixture);
	const applyParseResult = createFakeApplyParseResult({
		articleStore: fixture.articleStore,
		articleCrawl: fixture.articleCrawl,
		parseArticle,
	});
	return mountApp({
		...fixture,
		parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
		events: {
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			publishLinkQueued: fixture.events.publishLinkQueued,
			publishLinkDequeued: fixture.events.publishLinkDequeued,
			publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
			publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
			publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
			publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
			publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
			publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
			publishRemoveMyContent: fixture.events.publishRemoveMyContent,
			publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
			publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
			publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
			publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
		},
	});
}

describe("View routes", () => {
	it("serves the original saved GitHub PDF viewer after adopting its raw document destination", async () => {
		const blobUrl = "https://github.com/sample/docs/blob/main/guides/paper.pdf";
		const rawUrl = "https://github.com/sample/docs/raw/refs/heads/main/guides/paper.pdf";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		await fixture.articleStore.saveArticleGlobally({
			url: blobUrl,
			metadata: { title: "Research handbook", siteName: "GitHub", excerpt: "A complete handbook.", wordCount: 500 },
			estimatedReadTime: calculateReadTime(500),
			savedAt: new Date(),
		});
		await fixture.articleStore.writeContent({ url: blobUrl, content: "<p>The complete handbook body.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: blobUrl });
		await fixture.articleStore.setDisplayUrl({ url: blobUrl, displayUrl: rawUrl });
		await fixture.articleStore.claimAlias({ aliasUrl: rawUrl, targetOriginalUrl: blobUrl, now: new Date() });
		const harness = useApp(fixture);

		const response = await request(harness.server).get("/view/github.com/sample/docs/blob/main/guides/paper.pdf");

		expect(response.status).toBe(200);
		const document = new JSDOM(response.text).window.document;
		const title = document.querySelector("[data-test-reader-title]");
		const content = document.querySelector("[data-test-reader-content]");
		assert(title);
		assert(content);
		expect(title.textContent).toBe("Research handbook");
		expect(content.innerHTML.trim()).toBe("<p>The complete handbook body.</p>");
		expect(await fixture.articleStore.resolveAlias(rawUrl)).toBe(blobUrl);
		expect(await fixture.articleStore.findAdoptedFetchUrl(blobUrl)).toBe(rawUrl);
	});

	describe("GET /view/<canonical-url>", () => {
		it("renders the article body for an anonymous visitor (200)", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-reader-title]")?.textContent).toBe(
				"Hello World",
			);
			const content = doc.querySelector("[data-test-reader-content]");
			assert(content, "reader content must be rendered");
			expect(content.innerHTML.trim()).toBe("<p>Body copy.</p>");
			expect(response.text).not.toContain("/client-dist/reader-nav.client.js");
			expect(response.text).toContain("/client-dist/reader-top.client.js");
			expect(doc.body.className).toBe("page-view page-distraction-free");
			expect(response.text).toContain("/client-dist/reader-image-boxes.client.js");
			expect(doc.documentElement.hasAttribute("data-reader-image-boxes")).toBe(false);
		});

		it("offers an anonymous visitor a report dialog naming the article's public view, asking for an optional email", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const article = doc.querySelector('[data-test-form="report-article"] input[name="article"]');
			assert(article, "the public reader must offer a report dialog");
			assert.equal(article.getAttribute("value"), `${TEST_APP_ORIGIN}/view/${CANONICAL_PATH}`);
			const email = doc.querySelector("[data-test-report-email]");
			assert(email, "an anonymous visitor must be asked for an optional email");
			assert.equal(email.hasAttribute("required"), false);
		});

		it("lists the article's sections in the table of contents for a logged-out visitor, each row linking to its heading", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async () => {} } });
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: 500 },
				estimatedReadTime: calculateReadTime(500),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			await fixture.articleStore.writeContent({
				url: ARTICLE_URL,
				content: "<h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p>",
			});
			await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const tableOfContents = doc.querySelector('main.view aside[data-test-reader-rail][aria-label="Article details"] > #table-of-contents');
			assert(tableOfContents, "the table of contents must lead the named rail");
			const content = doc.querySelector("[data-test-reader-content]");
			assert(content, "reader content must be rendered");
			const rows = Array.from(tableOfContents.querySelectorAll("[data-test-toc-section]"), (row) => row.getAttribute("href"));
			expect([
				tableOfContents.getAttribute("data-test-table-of-contents"),
				Array.from(content.querySelectorAll("h2, h3"), (heading) => `#${heading.id}`),
			]).toEqual(["listed", rows]);
			expect(rows).toEqual(["#section-why-it-matters", "#section-how-to-start"]);
		});

		it("leaves the article's own title out of a logged-out visitor's table of contents, while the body keeps the heading", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async () => {} } });
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: 500 },
				estimatedReadTime: calculateReadTime(500),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			await fixture.articleStore.writeContent({
				url: ARTICLE_URL,
				content: "<h2>Hello World</h2><h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p>",
			});
			await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const tableOfContents = doc.querySelector('main.view aside[data-test-reader-rail][aria-label="Article details"] > #table-of-contents');
			assert(tableOfContents, "the table of contents must lead the named rail");
			const content = doc.querySelector("[data-test-reader-content]");
			assert(content, "reader content must be rendered");
			const rows = Array.from(tableOfContents.querySelectorAll("[data-test-toc-section]"), (row) => row.getAttribute("href"));
			expect([
				tableOfContents.getAttribute("data-test-table-of-contents"),
				Array.from(content.querySelectorAll("h2, h3"), (heading) => `#${heading.id}`),
			]).toEqual(["listed", ["#section-hello-world", ...rows]]);
			expect(rows).toEqual(["#section-why-it-matters", "#section-how-to-start"]);
		});

		it("renders Article history in the rail once a crawl timestamp exists, with no way to remove a version", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const before = await request(harness.server).get(`/view/${CANONICAL_PATH}`);
			const beforeDoc = new JSDOM(before.text).window.document;
			assert(
				beforeDoc.querySelector("[data-test-reader-title]"),
				"the reader must render so the absence check below is meaningful",
			);
			const beforeLayout = beforeDoc.querySelector("main.view > .reading-layout");
			assert(beforeLayout, "the reading layout must render");
			expect(Array.from(beforeLayout.children, (child) => child.className)).toEqual([
				"reading-layout__main",
				"reading-layout__rail",
			]);
			expect(beforeDoc.querySelectorAll("[data-test-article-history-version]").length).toBe(0);

			await fixture.articleStore.setContentFetchedAt({
				url: ARTICLE_URL,
				at: "2026-03-26T14:32:00.000Z",
			});

			const after = await request(harness.server).get(`/view/${CANONICAL_PATH}`);
			const afterDoc = new JSDOM(after.text).window.document;
			const card = afterDoc.querySelector(
				'main.view > .reading-layout > aside[data-test-reader-rail][aria-label="Article details"] > details[data-test-article-history]',
			);
			assert(card, "Article history must render in the named rail once contentFetchedAt exists");
			expect(card.hasAttribute("open")).toBe(true);
			const row = card.querySelector('[data-test-article-history-version="canonical"]');
			assert(row, "the canonical version row must render once contentFetchedAt exists");
			expect(row.querySelector(".article-history__marker")?.className).toBe(
				"article-history__marker article-history__marker--current",
			);
			expect(row.querySelector('[data-test-article-history-badge="state"]')?.textContent).toBe("Current");
			expect(
				Array.from(row.querySelectorAll("time"), (time) => [
					time.getAttribute("datetime"),
					time.getAttribute("data-local-time"),
					time.textContent,
				]),
			).toEqual([
				["2026-03-26T14:32:00.000Z", "date", "Mar 26, 2026"],
				["2026-03-26T14:32:00.000Z", "time", "02:32 PM"],
			]);
			expect(Array.from(card.querySelectorAll("summary, form, button, [popover]"), (control) => control.tagName)).toEqual([
				"SUMMARY",
			]);

			await fixture.articleStore.setCrawlVersions({
				url: ARTICLE_URL,
				versions: [
					{ crawledAtMinute: "2026-07-10T09:14Z" },
					{ crawledAtMinute: "2026-06-28T22:01Z" },
					{ crawledAtMinute: "2026-03-26T14:32Z" },
				],
			});

			const versioned = await request(harness.server).get(`/view/${CANONICAL_PATH}`);
			const versionedDoc = new JSDOM(versioned.text).window.document;
			const versionedCard = versionedDoc.querySelector("aside[data-test-reader-rail] > details[data-test-article-history]");
			assert(versionedCard, "Article history must render in the rail");
			const rows = Array.from(versionedCard.querySelectorAll("[data-test-article-history-version]"));
			expect(rows.map((el) => el.getAttribute("data-test-article-history-version"))).toEqual([
				"canonical",
				"2026-06-28T22:01Z",
				"2026-03-26T14:32Z",
			]);
			expect(
				rows.map((el) =>
					Array.from(el.querySelectorAll("[data-test-article-history-badge]"), (badge) => badge.textContent),
				),
			).toEqual([["Current"], [], []]);
			expect(rows.map((el) => el.querySelector(".article-history__marker")?.className)).toEqual([
				"article-history__marker article-history__marker--current",
				"article-history__marker article-history__marker--earlier",
				"article-history__marker article-history__marker--earlier",
			]);
			expect(rows.map((el) => Array.from(el.querySelectorAll("time"), (time) => time.textContent))).toEqual([
				["Jul 10, 2026", "09:14 AM"],
				["Jun 28, 2026", "10:01 PM"],
				["Mar 26, 2026", "02:32 PM"],
			]);
			expect(
				Array.from(versionedCard.querySelectorAll("summary, form, button, [popover]"), (control) => control.tagName),
			).toEqual(["SUMMARY"]);
		});

		it("unwraps a nested Readplace self-URL and renders the underlying article", async () => {
			const harness = buildReaderHarness();
			const selfHost = new URL(TEST_APP_ORIGIN).host;

			const response = await request(harness.server).get(
				`/view/${selfHost}/view/${CANONICAL_PATH}`,
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const href = ctaAction(doc).getAttribute("href");
			assert(href, "cta action must have an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.searchParams.get("url")).toBe(ARTICLE_URL);
		});

		it("301-redirects the legacy percent-encoded format to the scheme-less canonical", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(`/view/${ENCODED}`);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(`/view/${CANONICAL_PATH}`);
		});

		it("301-redirects the legacy decoded https:// path (API Gateway shape) to the canonical", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(`/view/${ARTICLE_URL}`);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(`/view/${CANONICAL_PATH}`);
		});

		it("301-redirects when the scheme's second slash has been collapsed (https:/)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(
				`/view/${ARTICLE_URL.replace("://", ":/")}`,
			);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(`/view/${CANONICAL_PATH}`);
		});

		it("preserves the Readplace tracking query string when redirecting from the legacy format", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(
				`/view/${ENCODED}?utm_source=medium&utm_campaign=x`,
			);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(
				`/view/${CANONICAL_PATH}?utm_source=medium&utm_campaign=x`,
			);
		});

		it("renders the article at the http:// canonical without redirecting", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(`/view/http://example.com/post`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-reader-title]")?.textContent).toBe(
				"Hello World",
			);
		});

		it("301-redirects http:/ (collapsed scheme) to the http:// canonical", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(`/view/http:/example.com/post`);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(`/view/http://example.com/post`);
		});

		it("301-redirects the percent-encoded http format to the http:// canonical", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get(
				`/view/${encodeURIComponent("http://example.com/post")}`,
			);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(`/view/http://example.com/post`);
		});

		it("301-redirects the legacy encoded PDF URL to the human-readable canonical (drops https + URL encoding)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const articleUrl =
				"https://web.eecs.umich.edu/~weimerw/2018-481/readings/mythical-man-month.pdf";

			const response = await request(harness.server).get(
				`/view/${encodeURIComponent(articleUrl)}`,
			);

			expect(response.status).toBe(301);
			expect(response.headers.location).toBe(
				"/view/web.eecs.umich.edu/~weimerw/2018-481/readings/mythical-man-month.pdf",
			);
		});

		it("renders the article URL with the user-friendly canonical path containing slashes", async () => {
			const articleUrl = "https://web.eecs.umich.edu/~weimerw/2018-481/readings/mythical-man-month.pdf";
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(
				"/view/web.eecs.umich.edu/~weimerw/2018-481/readings/mythical-man-month.pdf",
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const action = ctaAction(doc);
			const href = action.getAttribute("href");
			assert(href, "save action must have an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.searchParams.get("url")).toBe(articleUrl);
		});

		it("renders a Save action pointing to /save with the article URL in the href", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const action = ctaAction(doc);
			expect(action.querySelector(".view__cta-label")?.textContent).toBe("Save to My Readlist");
			const href = action.getAttribute("href");
			assert(href, "action must have an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.pathname).toBe("/save");
			expect(parsed.searchParams.get("url")).toBe(ARTICLE_URL);
		});

		it("includes utm_* query params in the Save action href", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(
				`/view/${CANONICAL_PATH}?utm_source=medium&utm_campaign=x&foo=bar`,
			);

			const doc = new JSDOM(response.text).window.document;
			const href = ctaAction(doc).getAttribute("href");
			assert(href, "action must have an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.searchParams.get("url")).toBe(ARTICLE_URL);
			expect(parsed.searchParams.get("utm_source")).toBe("medium");
			expect(parsed.searchParams.get("utm_campaign")).toBe("x");
			expect(parsed.searchParams.get("foo")).toBeNull();
		});

		it("renders the Save action for an authenticated viewer when the URL is not in the store", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});
			const { auth } = harness;
			await auth.createUser({
				email: "reader@example.com",
				password: "password123",
			});
			const agent = request.agent(harness.server);
			await agent
				.post("/login")
				.type("form")
				.send({ email: "reader@example.com", password: "password123" });

			const response = await agent.get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const action = ctaAction(doc);
			expect(action.querySelector(".view__cta-label")?.textContent).toBe("Save to My Readlist");
			expect(action.getAttribute("href")?.startsWith("/save?")).toBe(true);
		});

		it("renders the Save action for an authenticated viewer even when the URL is already in their queue", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});
			const { auth } = harness;
			await auth.createUser({
				email: "reader@example.com",
				password: "password123",
			});
			const agent = request.agent(harness.server);
			await agent
				.post("/login")
				.type("form")
				.send({ email: "reader@example.com", password: "password123" });
			await agent.post("/queue/save").type("form").send({ url: ARTICLE_URL });

			const response = await agent.get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const action = ctaAction(doc);
			expect(action.querySelector(".view__cta-label")?.textContent).toBe("Save to My Readlist");
			expect(action.getAttribute("href")?.startsWith("/save?")).toBe(true);
		});

		it("renders the Save action for an anonymous viewer even when another user has saved the URL", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});
			const { auth } = harness;
			await auth.createUser({
				email: "owner@example.com",
				password: "password123",
			});
			const ownerAgent = request.agent(harness.server);
			await ownerAgent
				.post("/login")
				.type("form")
				.send({ email: "owner@example.com", password: "password123" });
			await ownerAgent
				.post("/queue/save")
				.type("form")
				.send({ url: ARTICLE_URL });

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const action = ctaAction(doc);
			expect(action.querySelector(".view__cta-label")?.textContent).toBe("Save to My Readlist");
			expect(action.getAttribute("href")?.startsWith("/save?")).toBe(true);
		});

		it("renders a 'New link' action pointing to the homepage", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const actions = doc.querySelectorAll("[data-test-view-cta-action]");
			expect(actions.length).toBe(2);
			const first = actions[0];
			assert(first, "first cta action must be rendered");
			expect(first.querySelector(".view__cta-label")?.textContent).toBe("New link");
			expect(first.querySelector(".view__cta-label-short")?.textContent).toBe("New");
			const href = first.getAttribute("href");
			assert(href, "paste-another-link href must be set");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.pathname).toBe("/");
			expect(parsed.searchParams.get("utm_source")).toBe("view-article");
			expect(parsed.searchParams.get("utm_medium")).toBe("internal");
			expect(parsed.searchParams.get("utm_content")).toBe("paste-another-link");
			expect(parsed.searchParams.get("utm_term")).toBe("reader-public");
		});

		it("orders the bar New link then Save", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			expect(
				Array.from(doc.querySelectorAll("[data-test-view-cta-action]"), (action) => [
					action.id,
					["btn--neutral", "btn--primary", "btn--xl"].filter((name) => action.classList.contains(name)),
				]),
			).toEqual([
				["view-cta-paste-another-link", ["btn--neutral", "btn--xl"]],
				["view-cta-save", ["btn--primary", "btn--xl"]],
			]);
		});

		it("takes a signed-in viewer back to their readlist from the toolbar, tracked as the public reader's", async () => {
			const harness = buildReaderHarness();
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const back = doc.querySelector("[data-test-back-slot] [data-test-back-link]");
			assert(back, "a signed-in viewer's toolbar must lead back to the readlist");
			const href = new URL(back.getAttribute("href") ?? "", "http://localhost");
			expect([
				href.pathname,
				href.searchParams.get("utm_source"),
				href.searchParams.get("utm_medium"),
				href.searchParams.get("utm_content"),
				href.searchParams.get("utm_term"),
			]).toEqual(["/queue", "view-article", "internal", "back-to-queue", "reader-public"]);
		});

		it("hides the back slot from a guest, who has no readlist to go back to", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-back-slot]");
			assert(slot, "the toolbar must render its back slot");
			expect([slot.classList.contains("article-body__back-slot--hidden"), slot.children.length]).toEqual([true, 0]);
		});
	});

	describe("reader-public click surface on internal links", () => {
		function assertEveryInternalLinkOnReaderPublic(doc: Document): void {
			const internal = Array.from(doc.querySelectorAll("a[href], form[action]")).flatMap((el) => {
				const raw = el.getAttribute("href") ?? el.getAttribute("action");
				assert(raw !== null, "a matched a[href]/form[action] must carry the attribute it was matched on");
				if (!raw.startsWith("/") || raw.startsWith("//")) return [];
				const url = new URL(raw, "http://localhost");
				return url.searchParams.get("utm_medium") === "internal" ? [{ raw, url }] : [];
			});
			assert(internal.length > 0, "the reader view must render at least one internal-click link to check");
			for (const { raw, url } of internal) {
				expect(`${raw} -> ${url.searchParams.get("utm_term")}`).toBe(`${raw} -> reader-public`);
			}
			const getFormsWithUtm = Array.from(doc.querySelectorAll("form")).filter(
				(form) =>
					(form.getAttribute("method") ?? "GET").toUpperCase() === "GET" &&
					form.querySelector('input[name="utm_medium"]') !== null,
			);
			assert(getFormsWithUtm.length > 0, "the guest reader view must render tracked GET nav forms");
			for (const form of getFormsWithUtm) {
				expect(form.querySelector('input[name="utm_term"]')?.getAttribute("value")).toBe("reader-public");
			}
		}

		it("stamps every internal chrome, paste, download and save-tip-install link a guest reader view renders", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set(BROWSER_REQUEST_HEADERS);

			const doc = new JSDOM(response.text).window.document;
			assertEveryInternalLinkOnReaderPublic(doc);

			const download = doc.querySelector('[data-test-download="epub"]');
			assert(download, "a ready article must offer the EPUB download");
			expect(new URL(download.getAttribute("href") ?? "", "http://localhost").searchParams.get("utm_term")).toBe(
				"reader-public",
			);
			const saveTipInstall = doc.querySelector("[data-test-action='save-tip-install']");
			assert(saveTipInstall, "the gating save tip must pitch an install to a client-less guest");
			expect(new URL(saveTipInstall.getAttribute("href") ?? "", "http://localhost").searchParams.get("utm_term")).toBe(
				"reader-public",
			);
		});

		it("leaves the Save CTA on its own surface=reader_view identity, unmarked by a click surface", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set(BROWSER_REQUEST_HEADERS);

			const doc = new JSDOM(response.text).window.document;
			const save = doc.querySelector("#view-cta-save");
			assert(save, "the Save CTA must render");
			const href = new URL(save.getAttribute("href") ?? "", "http://localhost");
			expect(href.pathname).toBe("/save");
			expect(href.searchParams.get(SAVE_SURFACE_QUERY)).toBe(SAVE_SURFACES.readerView);
			expect(href.searchParams.has("utm_term")).toBe(false);
		});

		it("marks the reader-failed install pitch with the reader-public surface on a failed reader poll", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				articleCrawl: {
					...fixture.articleCrawl,
					findArticleCrawlStatus: async () => ({ status: "failed", outcomeRevision: 1, reason: "blocked" }),
				},
				summary: { ...fixture.summary, findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "skipped" } }) },
			});
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Seeded", siteName: "example.com", excerpt: "", wordCount: 500 },
				estimatedReadTime: calculateReadTime(500),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});

			const response = await request(harness.server)
				.get(`/view/reader?url=${ENCODED}&poll=1`)
				.set(BROWSER_REQUEST_HEADERS);

			const doc = new JSDOM(response.text).window.document;
			const install = doc.querySelector('[data-test-alert="reader-capture-pitch"] [data-test-reader-failed-install]');
			assert(install, "the reader-failed card must pitch an install for a client-capable guest");
			const href = new URL(install.getAttribute("href") ?? "", "http://localhost");
			expect(href.searchParams.get("utm_medium")).toBe("internal");
			expect(href.searchParams.get("utm_term")).toBe("reader-public");
		});
	});

	describe("GET /view when the just-saved row is not yet readable", () => {
		it("renders the pending stub (200), not a 500, when the post-save read misses (eventual consistency)", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			// Simulate DynamoDB eventual consistency: the row is never visible on
			// read, so both the first-visit probe and the post-save re-read miss.
			const missingReadStore = {
				...fixture.articleStore,
				findArticleByUrl: async () => null,
			};
			const harness = useApp({
				...fixture,
				articleStore: missingReadStore,
				parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-view-cta-action]")).not.toBeNull();
		});
	});

	describe("view_opened analytics emission", () => {
		it("emits one view_opened with the article host and a joinable visitor_id when an anonymous visitor opens the reader", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(200);
			const events = harness.analytics.events.filter(
				(e): e is ViewOpenedEvent => e.event === "view_opened",
			);
			assert.equal(events.length, 1, "exactly one view_opened");
			expect(events[0]).toMatchObject({
				stream: "analytics",
				event: "view_opened",
				path: `/view/${CANONICAL_PATH}`,
				article_host: "example.com",
				is_authenticated: 0,
			});
			expect(typeof events[0].visitor_id).toBe("string");
			expect(typeof events[0].visitor_hash).toBe("string");
		});

		it("marks view_opened is_authenticated=1 when a logged-in viewer opens a public reader", async () => {
			const harness = buildReaderHarness();
			await harness.auth.createUser({ email: "reader@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({ email: "reader@example.com", password: "password123" });

			const response = await agent.get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(200);
			const events = harness.analytics.events.filter(
				(e): e is ViewOpenedEvent => e.event === "view_opened",
			);
			assert.equal(events.length, 1, "exactly one view_opened");
			expect(events[0].is_authenticated).toBe(1);
		});

		it("serves the reader normally but emits no view_opened when the Referer is our own host — Referrer-Policy: no-referrer means a real browser cannot send one, so this is a crawler walking our links", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set({ ...BROWSER_REQUEST_HEADERS, Referer: `${TEST_APP_ORIGIN}/queue` });

			expect(response.status).toBe(200);
			expect(response.text).toContain("<html lang=");
			const events = harness.analytics.events.filter((e) => e.event === "view_opened");
			assert.equal(events.length, 0, "no view_opened for a self-referring request");
		});

		it("still emits view_opened for a genuine inbound referral from another host", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set({ ...BROWSER_REQUEST_HEADERS, Referer: "https://news.ycombinator.com/item?id=1" });

			expect(response.status).toBe(200);
			const events = harness.analytics.events.filter((e) => e.event === "view_opened");
			assert.equal(events.length, 1, "an external referral is still a reader try");
		});

		it("does not emit view_opened for a bot user-agent so the try funnel is not inflated by crawlers", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": GOOGLEBOT });

			expect(response.status).toBe(200);
			const events = harness.analytics.events.filter((e) => e.event === "view_opened");
			assert.equal(events.length, 0, "no view_opened for a bot");
		});
	});

	describe("hutch_lastview cookie for first-article autosave", () => {
		function lastViewCookie(response: request.Response): string | undefined {
			const setCookie = response.headers["set-cookie"];
			const cookies = Array.isArray(setCookie) ? setCookie : [];
			return cookies.find((c) => c.startsWith("hutch_lastview="));
		}

		it("sets hutch_lastview to the article url on an anonymous, non-bot open", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const cookie = lastViewCookie(response);
			assert(cookie, "an anonymous open must set hutch_lastview");
			expect(decodeURIComponent(cookie.slice("hutch_lastview=".length).split(";")[0])).toBe(ARTICLE_URL);
			expect(cookie).toContain("HttpOnly");
			expect(cookie).toContain("SameSite=Lax");
			expect(cookie).toContain("Max-Age=7200");
			expect(cookie).toContain("Path=/");
		});

		it("does not set hutch_lastview when an authenticated viewer opens the reader", async () => {
			const harness = buildReaderHarness();
			await harness.auth.createUser({ email: "reader2@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({ email: "reader2@example.com", password: "password123" });

			const response = await agent.get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			expect(lastViewCookie(response)).toBeUndefined();
		});

		it("does not set hutch_lastview for a bot user-agent (behind the same gate as view_opened)", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("User-Agent", GOOGLEBOT);

			expect(response.status).toBe(200);
			expect(lastViewCookie(response)).toBeUndefined();
		});

		it("sets hutch_lastview for our own iOS client, whose CFNetwork User-Agent isbot() reports as a crawler", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("User-Agent", READPLACE_IOS);

			expect(response.status).toBe(200);
			const cookie = lastViewCookie(response);
			assert(cookie, "an open from our own app must set hutch_lastview");
			expect(decodeURIComponent(cookie.slice("hutch_lastview=".length).split(";")[0])).toBe(ARTICLE_URL);
		});

		it("does not set hutch_lastview for a prefetch from our own iOS client — exempting the client from the bot half must not exempt it from the prefetch half", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set({ "User-Agent": READPLACE_IOS, "Sec-Purpose": "prefetch" });

			expect(response.status).toBe(200);
			expect(lastViewCookie(response)).toBeUndefined();
		});

		it("stores the canonical article identity, not the alias the visitor typed — the autosave must land on the same deduped article the reader was shown", async () => {
			const harness = buildReaderHarness(useAppWithAliasFold);

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const cookie = lastViewCookie(response);
			assert(cookie, "an anonymous open must set hutch_lastview");
			expect(decodeURIComponent(cookie.slice("hutch_lastview=".length).split(";")[0])).toBe(CANONICAL_OF_ALIAS);
		});

		it("does not set hutch_lastview for a Sec-Purpose: prefetch request — a speculative fetch is not the reader choosing this article, so it must not claim the autosave slot", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("Sec-Purpose", "prefetch");

			expect(response.status).toBe(200);
			expect(lastViewCookie(response)).toBeUndefined();
		});
	});

	describe("prefetch requests trigger no paid work; bots trigger the crawl but not the stale check", () => {
		it("skips the crawl cascade for a Sec-Purpose: prefetch request", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("Sec-Purpose", "prefetch");

			expect(response.status).toBe(200);
			const saved = await harness.articleStore.findArticleByUrl(ARTICLE_URL);
			assert(!saved, "a prefetch must not save or crawl the article");
		});

		it("skips the crawl cascade for a legacy Purpose: prefetch request", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("Purpose", "prefetch");

			expect(response.status).toBe(200);
			const saved = await harness.articleStore.findArticleByUrl(ARTICLE_URL);
			assert(!saved, "a legacy prefetch must not save or crawl the article");
		});

		it("runs the crawl cascade for a bot so a third-party importer can materialise the article", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("User-Agent", GOOGLEBOT);

			expect(response.status).toBe(200);
			const saved = await harness.articleStore.findArticleByUrl(ARTICLE_URL);
			assert(saved, "a bot open must save and crawl the article like any reader");
		});

		it("skips the crawl cascade for a HEAD request", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).head(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(200);
			const saved = await harness.articleStore.findArticleByUrl(ARTICLE_URL);
			assert(!saved, "a HEAD must not save or crawl the article");
		});

		it("publishes a stale check for a GET of a stored article but not for a HEAD", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: ARTICLE_URL, metadata: { title: "Seeded title", siteName: "example.com", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const headResponse = await request(harness.server).head(`/view/${CANONICAL_PATH}`);

			expect(headResponse.status).toBe(200);
			expect(staleChecks).toEqual([]);

			await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(staleChecks).toEqual([{ url: ARTICLE_URL }]);
		});

		it("publishes no stale check for a bot's GET of a stored article, and does for the next browser GET", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: ARTICLE_URL, metadata: { title: "Seeded title", siteName: "example.com", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const botResponse = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set("User-Agent", GOOGLEBOT);

			expect(botResponse.status).toBe(200);
			expect(staleChecks).toEqual([]);

			await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

			expect(staleChecks).toEqual([{ url: ARTICLE_URL }]);
		});

		describe("with one stale check a day", () => {
			async function cappedHarness() {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				fixture.rateLimit = { ...fixture.rateLimit,
					consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
					rules: { ...fixture.rateLimit.rules, staleCheck: { limit: 1, windowSeconds: 86400 } },
				};
				const staleChecks: { url: string }[] = [];
				const harness = useApp({ ...fixture, events: { ...fixture.events, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
				await harness.articleStore.saveArticleGlobally({ url: ARTICLE_URL, metadata: { title: "Seeded title", siteName: "example.com", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
				await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
				return { harness, staleChecks };
			}

			async function signedIn(harness: Awaited<ReturnType<typeof cappedHarness>>["harness"]) {
				const agent = await loginAgent(harness.server, harness.auth);
				const user = await harness.auth.findUserByEmail("test@example.com");
				assert(user, "the signed-in user must exist");
				return { agent, userId: user.userId };
			}

			it("serves a logged-out reader's second GET while publishing only the first stale check", async () => {
				const { harness, staleChecks } = await cappedHarness();

				const first = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);
				const second = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

				expect(first.status).toBe(200);
				expect(second.status).toBe(200);
				expect(staleChecks).toEqual([{ url: ARTICLE_URL }]);
			});

			it("spends no allowance on a bot's GET, so the next browser GET still publishes", async () => {
				const { harness, staleChecks } = await cappedHarness();

				await request(harness.server).get(`/view/${CANONICAL_PATH}`).set("User-Agent", GOOGLEBOT);
				await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

				expect(staleChecks).toEqual([{ url: ARTICLE_URL }]);
			});

			it("publishes only the first stale check for a signed-in inactive account", async () => {
				const { harness, staleChecks } = await cappedHarness();
				const { agent, userId } = await signedIn(harness);
				await harness.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_stale", customerId: "cus_stale" });
				await harness.subscriptionProviders.markCancelledByUserId({ userId });

				const first = await agent.get(`/view/${CANONICAL_PATH}`);
				const second = await agent.get(`/view/${CANONICAL_PATH}`);

				expect(first.status).toBe(200);
				expect(second.status).toBe(200);
				expect(staleChecks).toEqual([{ url: ARTICLE_URL }]);
			});

			it("publishes every stale check for a signed-in founding account", async () => {
				const { harness, staleChecks } = await cappedHarness();
				const { agent } = await signedIn(harness);

				await agent.get(`/view/${CANONICAL_PATH}`);
				await agent.get(`/view/${CANONICAL_PATH}`);

				expect(staleChecks).toEqual([{ url: ARTICLE_URL }, { url: ARTICLE_URL }]);
			});
		});

		it("publishes no stale check for a GET of an unstored URL whose first crawl it starts", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(200);
			const saved = await harness.articleStore.findArticleByUrl(ARTICLE_URL);
			assert(saved, "the GET must start the article's first crawl");
			expect(staleChecks).toEqual([]);
		});
	});

	describe("Share dialog", () => {
		it("shares the canonical /view link on the app origin under the public reader's campaign, through the dialog's own script", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const field = doc.querySelector('[data-test-confirm-popover="share"] [data-test-share-url]');
			assert(field, "the share dialog must carry the link to copy");
			const shareUrl = new URL(field.getAttribute("value") ?? "");
			expect([`${shareUrl.origin}${shareUrl.pathname}`, shareUrl.searchParams.get("utm_campaign")]).toEqual([
				`${TEST_APP_ORIGIN}/view/${CANONICAL_PATH}`,
				"reader-public",
			]);
			const bundles = Array.from(doc.querySelectorAll('script[src^="/client-dist/share-"]'), (script) =>
				script.getAttribute("src"),
			);
			expect(bundles).toEqual(["/client-dist/share-dialog.client.js"]);
		});

		it("offers the article's original link beside the reader view, untagged", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			expect(
				Array.from(doc.querySelectorAll('[data-test-confirm-popover="share"] [data-test-share-url]'), (field) => [
					field.getAttribute("data-test-share-url"),
					new URL(field.getAttribute("value") ?? "").searchParams.has("utm_source"),
				]),
			).toEqual([
				["reader-view", true],
				["original", false],
			]);
			expect(doc.querySelector('[data-test-confirm-popover="share"] [data-test-share-url="original"]')?.getAttribute("value")).toBe(ARTICLE_URL);
		});
	});

	describe("TL;DR rendering", () => {
		it("marks the summary slot visible with the text when status=ready", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "ready",
				summary: "Key points from the article.",
			} });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("ready");
			expect(
				slot.classList.contains("article-body__summary-slot--visible"),
			).toBe(true);
			expect(
				doc.querySelector(".tldr-disclosure__text")?.textContent,
			).toBe("Key points from the article.");
			expect(slot.hasAttribute("hx-get")).toBe(false);
		});

		it("shows a loading indicator with a poll attribute when status=pending", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("pending");
			expect(slot.getAttribute("hx-get")).toMatch(/^\/view\/summary\?url=.+&poll=1$/);
			expect(slot.getAttribute("hx-trigger")).toBe("every 3s [document.visibilityState === 'visible']");
			const pendingTitle = slot.querySelector("[data-test-summary-pending-title]");
			assert(pendingTitle, "the pending summary panel must be rendered when status=pending");
			expect(pendingTitle.textContent).toBe("Generating summary");
		});

		it("shows an inline error when status=failed", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "failed",
				reason: "deepseek timeout",
			} });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("failed");
			expect(slot.hasAttribute("hx-get")).toBe(false);
			const alert = slot.querySelector('[data-test-alert="reader-summary-failed"]');
			assert(alert, "the failed summary must render the error alert");
			expect(alert.querySelector("[data-test-alert-title]")?.textContent).toBe(
				"Summary unavailable",
			);
			expect(alert.querySelector("[data-test-alert-message]")?.textContent).toBe(
				"Readplace couldn't generate a summary for this article.",
			);
			expect(response.text.includes("deepseek timeout")).toBe(false);
		});

		it("renders a visible info card with the reason copy when status=skipped", async () => {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "skipped",
				reason: "content-too-short",
			} });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("skipped");
			expect(
				slot.classList.contains("article-body__summary-slot--visible"),
			).toBe(true);
			expect(slot.getAttribute("data-test-reader-summary-skip-reason")).toBe(
				"content-too-short",
			);
			const alert = slot.querySelector('[data-test-alert="reader-summary-skipped"]');
			assert(alert, "the skipped summary must render the info alert");
			expect(alert.querySelector("[data-test-alert-title]")?.textContent).toBe(
				"This article is too short to generate a summary.",
			);
		});

		it("hides the summary slot when the crawl has failed (reader-failed card already signals the problem)", async () => {
			const parseArticle: ParseArticle = async () => ({ ok: false, reason: "blocked" });
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const harness = useApp({
				...fixture,
				parser: {
					parseArticle,
					crawlArticle: fixture.parser.crawlArticle,
				},
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("skipped");
			expect(
				slot.classList.contains("article-body__summary-slot--hidden"),
			).toBe(true);
			expect(slot.hasAttribute("hx-get")).toBe(false);
		});
	});

	describe("GET /view/summary fragment", () => {
		it("returns a ready fragment without polling attributes", async () => {
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "ready",
				summary: "Fragment summary.",
			} });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(
				`/view/summary?url=${encodeURIComponent(ARTICLE_URL)}`,
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("ready");
			expect(slot.hasAttribute("hx-get")).toBe(false);
		});

		it("increments the poll counter when status=pending under the cap", async () => {
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(
				`/view/summary?url=${encodeURIComponent(ARTICLE_URL)}&poll=5`,
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("hx-get")).toMatch(/poll=6$/);
		});

		it("stops polling at the cap and collapses to an empty deferred slot while the reader view is not ready", async () => {
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(
				`/view/summary?url=${encodeURIComponent(ARTICLE_URL)}&poll=${MAX_POLLS}`,
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.hasAttribute("hx-get")).toBe(false);
			// Reader view never became ready (no content), so the summary stays
			// deferred and empty; the reader slot carries the
			// terminal reframe in this state.
			expect(slot.getAttribute("data-summary-status")).toBe("pending");
			expect(
				slot.classList.contains("article-body__summary-slot--hidden"),
			).toBe(true);
		});

		it("swaps in a header with the public facts", async () => {
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "ready",
				summary: "Fragment summary.",
			} });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: LONG_ARTICLE_WORD_COUNT },
				estimatedReadTime: calculateReadTime(LONG_ARTICLE_WORD_COUNT),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			const harness = useApp({
				...fixture,
				summary: { ...fixture.summary, findGeneratedSummary },
			});

			const response = await request(harness.server).get(`/view/summary?url=${ENCODED}&poll=1`);

			const header = new JSDOM(response.text).window.document.querySelector("#reader-article-meta");
			assert(header, "the summary poll must swap the meta in");
			expect([
				header.getAttribute("hx-swap-oob"),
				Array.from(header.querySelectorAll("[data-test-reader-fact]"), (fact) =>
					fact.getAttribute("data-test-reader-fact"),
				),
			]).toEqual(["outerHTML", ["site", "read-time", "original"]]);
		});

		it("swaps in the stored publish date with the public facts", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: LONG_ARTICLE_WORD_COUNT, publishedOn: "2025-10-08" },
				estimatedReadTime: calculateReadTime(LONG_ARTICLE_WORD_COUNT),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			const harness = useApp(fixture);

			const response = await request(harness.server).get(`/view/summary?url=${ENCODED}&poll=1`);

			const header = new JSDOM(response.text).window.document.querySelector("#reader-article-meta");
			assert(header, "the summary poll must swap the meta in");
			expect(
				Array.from(header.querySelectorAll("[data-test-reader-fact]"), (fact) => [
					fact.getAttribute("data-test-reader-fact"),
					fact.textContent?.trim(),
				]),
			).toEqual([
				["site", "example.com"],
				["published", "Published Oct 8, 2025"],
				["read-time", `${calculateReadTime(LONG_ARTICLE_WORD_COUNT)} min read`],
				["original", "Original article"],
			]);
			expect(Array.from(header.children, (child) => child.className)).toEqual([
				"article-body__fact article-body__site",
				"article-body__fact article-body__published",
				"article-body__fact article-body__read-time",
				"article-body__fact article-body__original",
			]);
		});

		it("keeps the public facts inline on the page itself, Published and Original included", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: LONG_ARTICLE_WORD_COUNT, publishedOn: "2025-10-08" },
				estimatedReadTime: calculateReadTime(LONG_ARTICLE_WORD_COUNT),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			const harness = useApp(fixture);

			const response = await request(harness.server).get(`/view?url=${ENCODED}`).redirects(1);

			const header = new JSDOM(response.text).window.document.querySelector("#reader-article-meta");
			assert(header, "the public reader must render its facts row");
			expect(Array.from(header.children, (child) => child.className)).toEqual([
				"article-body__fact article-body__site",
				"article-body__fact article-body__published",
				"article-body__fact article-body__read-time",
				"article-body__fact article-body__original",
			]);
		});

		it("returns 400 for an invalid url", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/view/summary?url=not-a-url");

			expect(response.status).toBe(400);
		});

		it("hides the summary slot on poll when the crawl has failed (no further polling)", async () => {
			const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
				status: "failed",
				outcomeRevision: 1,
				reason: "blocked",
			});
			const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } });
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				articleCrawl:{
	findArticleCrawlStatus: findArticleCrawlStatus,
	markCrawlPending: fixture.articleCrawl.markCrawlPending,
	forceMarkCrawlPending: fixture.articleCrawl.forceMarkCrawlPending,
	startOperatorRecrawl: fixture.articleCrawl.startOperatorRecrawl,
	findOperatorRecrawl: fixture.articleCrawl.findOperatorRecrawl,
	failOperatorRecrawlDispatch: fixture.articleCrawl.failOperatorRecrawlDispatch,
	settleOperatorRecrawl: fixture.articleCrawl.settleOperatorRecrawl,
	markCrawlReady: fixture.articleCrawl.markCrawlReady,
	markCrawlFailed: fixture.articleCrawl.markCrawlFailed,
	markCrawlUnsupported: fixture.articleCrawl.markCrawlUnsupported,
	markCrawlStage: fixture.articleCrawl.markCrawlStage,
	},
				summary:{
	findGeneratedSummary: findGeneratedSummary,
	markSummaryPending: fixture.summary.markSummaryPending,
	},
			});

			const response = await request(harness.server).get(
				`/view/summary?url=${encodeURIComponent(ARTICLE_URL)}&poll=5`,
			);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const slot = doc.querySelector("[data-test-reader-summary]");
			assert(slot, "summary slot must be rendered");
			expect(slot.getAttribute("data-summary-status")).toBe("skipped");
			expect(slot.hasAttribute("hx-get")).toBe(false);
		});
	});

	describe("GET /view/reader fragment auto-update", () => {
		it("emits title and meta OOB fragments and an ETag, and 304s when If-None-Match matches", async () => {
			// Steady-state contract for the public reader: while the crawl is
			// still in flight the /view/reader poll must include
			// document <title> (#document-title) as
			// hx-swap-oob fragments, plus an ETag so an unchanged body collapses
			// to 304 instead of re-shipping the same payload every 3s.
			//
			// Pinning `now` to a fixed
			// instant gives a deterministic body across the two requests.
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			const fixedNow = new Date("2026-04-25T12:00:00.000Z");
			const harness = useApp({
				...fixture,
				parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
				events: {
					publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
					publishLinkQueued: fixture.events.publishLinkQueued,
					publishLinkDequeued: fixture.events.publishLinkDequeued,
					publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
					publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
					publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
					publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
					publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
					publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
					publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
					publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
					publishRemoveMyContent: fixture.events.publishRemoveMyContent,
					publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
					publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
					publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
				},
				articleCrawl: {
					...fixture.articleCrawl,
					findArticleCrawlStatus: async () => ({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" as const }),
				},
				shared: { ...fixture.shared, now: () => fixedNow },
			});

			// Land on /view first so the row exists; then the reader poll has
			// something to read back.
			await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			const first = await request(harness.server).get(
				`/view/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`,
			);
			expect(first.status).toBe(200);
			const etag = first.headers.etag;
			assert(etag, "view reader poll must emit an ETag for steady-state 304s");
			expect(first.headers["cache-control"]).toBe("private, no-cache");

			const doc = new JSDOM(first.text).window.document;
			const header = doc.querySelector("#reader-article-meta");
			assert(header, "meta OOB fragment must accompany the reader-slot");
			expect(header.getAttribute("hx-swap-oob")).toBe("outerHTML");
			const titleEl = doc.querySelector("title#document-title");
			assert(titleEl, "<title> OOB fragment must accompany the reader-slot");
			expect(titleEl.getAttribute("hx-swap-oob")).toBe("outerHTML");
			// Title suffix format is owned by the reader-view component; keep in sync.
			expect(titleEl.textContent).toMatch(/\| Reader View$/);

			const second = await request(harness.server)
				.get(`/view/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`)
				.set("If-None-Match", etag);
			expect(second.status).toBe(304);
			expect(second.text).toBe("");
		});
	});

	describe("Save call to action", () => {
		function makeHarness() {
			const parseArticle: ParseArticle = async () => buildParseResult();
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const applyParseResult = createFakeApplyParseResult({
				articleStore: fixture.articleStore,
				articleCrawl: fixture.articleCrawl,
				parseArticle,
			});
			return {
				fixture,
				harness: useApp({
					...fixture,
					parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
					events: {
						publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
						publishLinkQueued: fixture.events.publishLinkQueued,
						publishLinkDequeued: fixture.events.publishLinkDequeued,
						publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
						publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
						publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
						publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
						publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
						publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
						publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
						publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
						publishRemoveMyContent: fixture.events.publishRemoveMyContent,
						publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
						publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
						publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
						publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
					},
				}),
			};
		}

		it("names the article body's own Save call to action as the reader-view surface, alongside the utm params it already carries", async () => {
			const { fixture, harness } = makeHarness();
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "stub", siteName: "example.com", excerpt: "", wordCount: LONG_ARTICLE_WORD_COUNT },
				estimatedReadTime: calculateReadTime(LONG_ARTICLE_WORD_COUNT),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});

			const response = await request(harness.server).get(
				`/view/${CANONICAL_PATH}?utm_source=medium`,
			);

			const doc = new JSDOM(response.text).window.document;
			const href = ctaAction(doc).getAttribute("href");
			assert(href, "Save action must carry an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.searchParams.get(SAVE_SURFACE_QUERY)).toBe(SAVE_SURFACES.readerView);
			expect(parsed.searchParams.get("utm_source")).toBe("medium");
		});
	});

	it.each(["", "/reader"])("offers no feed links on /view%s", async (path) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Paper Boats", siteName: "example.com", excerpt: "", wordCount: 2 },
			estimatedReadTime: calculateReadTime(2),
			savedAt: new Date("2026-12-27T01:02:03.000Z"),
		});
		await fixture.articleStore.writeContent({
			url: ARTICLE_URL,
			content: `${FEED_LINKS_OPENING_TAG}<ol><li><a href="https://example.com/folding">Folding a boat</a></li></ol></div>`,
		});
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

		const response = await request(harness.server).get(`/view${path}?url=${ENCODED}&poll=1`).redirects(1);

		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-reader-content]")?.textContent).toContain("Folding a boat");
		expect(doc.querySelectorAll("[data-test-feed-links]")).toHaveLength(0);
	});

	describe("reader-view-failed OOB on poll fragments", () => {
		function pollHarness(overrides: {
			crawl?: FindArticleCrawlStatus;
			summary?: FindGeneratedSummary;
		}) {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				articleCrawl: overrides.crawl
					? { ...fixture.articleCrawl, findArticleCrawlStatus: overrides.crawl }
					: fixture.articleCrawl,
				summary: overrides.summary
					? { ...fixture.summary, findGeneratedSummary: overrides.summary }
					: fixture.summary,
			});
			return { fixture, harness };
		}

		async function seedRow(
			fixture: ReturnType<typeof createDefaultTestAppFixture>,
			opts: { content?: string } = {},
		) {
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Seeded", siteName: "example.com", excerpt: "", wordCount: 500 },
				estimatedReadTime: calculateReadTime(500),
				savedAt: new Date("2026-05-03T13:00:00.000Z"),
			});
			if (opts.content !== undefined) {
				await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: opts.content });
			}
		}

		function oobIds(html: string): string[] {
			return Array.from(
				new JSDOM(html).window.document.querySelectorAll("[hx-swap-oob]"),
			).map((el) => el.id);
		}

		it("appends the banner and gated Save CTA to a settled failed reader poll, carrying the page's utm", async () => {
			const { fixture, harness } = pollHarness({
				crawl: async () => ({ status: "failed", outcomeRevision: 1, reason: "blocked" }),
				summary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "skipped" } }),
			});
			await seedRow(fixture);

			const response = await request(harness.server)
				.get(`/view/reader?url=${ENCODED}&poll=1&utm_source=medium`)
				.set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(200);
			const ids = oobIds(response.text);
			expect(ids).toContain("extension-suggestion-banner");
			expect(ids).toContain("view-cta-save");

			const doc = new JSDOM(response.text).window.document;
			const banner = doc.querySelector("#extension-suggestion-banner");
			assert(banner, "banner OOB fragment must be present");
			expect(banner.getAttribute("data-show-extension-suggestion")).toBe("true");

			const cta = doc.querySelector("#view-cta-save");
			assert(cta, "Save CTA OOB fragment must be present");
			expect(cta.getAttribute("data-save-tip")).toBe("due");
			const href = cta.getAttribute("href");
			assert(href, "Save CTA must carry an href");
			const parsed = new URL(href, "http://localhost");
			expect(parsed.searchParams.get("url")).toBe(ARTICLE_URL);
			expect(parsed.searchParams.get("utm_source")).toBe("medium");
			expect(parsed.searchParams.get(SAVE_SURFACE_QUERY)).toBe(SAVE_SURFACES.readerView);
		});

		it("a settled summary-failed poll still swaps the gated Save CTA, and carries no bar", async () => {
			const { fixture, harness } = pollHarness({
				crawl: async () => ({ status: "ready" }),
				summary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "failed", reason: "model timeout" } }),
			});
			await seedRow(fixture, { content: "<p>body</p>" });

			const response = await request(harness.server)
				.get(`/view/summary?url=${ENCODED}&poll=1&utm_source=medium`)
				.set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(200);
			expect(oobIds(response.text)).toEqual([
				"reader-article-title",
				"reader-article-meta",
				"document-title",
				"view-cta-save",
				"reader-downloads-slot",
				"article-body-reader-notice",
			]);
			const cta = new JSDOM(response.text).window.document.querySelector("#view-cta-save");
			assert(cta, "Save CTA OOB fragment must be present");
			expect(cta.getAttribute("data-save-tip")).toBe("due");
		});

		it("marks the swapped-in Save CTA as already seen for a warned session", async () => {
			const { fixture, harness } = pollHarness({
				crawl: async () => ({ status: "failed", outcomeRevision: 1, reason: "blocked" }),
				summary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "skipped" } }),
			});
			await seedRow(fixture);

			const response = await request(harness.server)
				.get(`/view/reader?url=${ENCODED}&poll=1`)
				.set("Cookie", ["rp_save_tip=seen"]);

			const cta = new JSDOM(response.text).window.document.querySelector("#view-cta-save");
			assert(cta, "Save CTA OOB fragment must be present");
			expect(cta.getAttribute("data-save-tip")).toBe("seen");
		});

		it("emits no banner or CTA fragment while the reader view is still loading", async () => {
			const { fixture, harness } = pollHarness({
				crawl: async () => ({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }),
				summary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "pending" } }),
			});
			await seedRow(fixture);

			const response = await request(harness.server).get(
				`/view/reader?url=${ENCODED}&poll=1`,
			);

			expect(response.status).toBe(200);
			expect(oobIds(response.text)).toEqual([
				"article-body-summary-slot",
				"table-of-contents",
				"reader-article-title",
				"reader-article-meta",
				"document-title",
				"article-body-reader-notice",
			]);
		});

		it("carries the page's utm onto the SSR reader-slot poll URL", async () => {
			const { harness } = pollHarness({
				crawl: async () => ({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }),
			});

			const response = await request(harness.server).get(
				`/view/${CANONICAL_PATH}?utm_source=medium`,
			);

			const slot = new JSDOM(response.text).window.document.querySelector(
				"[data-test-reader-slot]",
			);
			assert(slot, "reader slot must be rendered");
			const hxGet = slot.getAttribute("hx-get");
			assert(hxGet, "a pending reader slot must poll");
			expect(hxGet.endsWith("&utm_source=medium")).toBe(true);
		});

		it("reveals the report link once the reader poll swaps a pending slot for the article body", async () => {
			let crawlStatus: "pending" | "ready" = "pending";
			const { fixture, harness } = pollHarness({
				crawl: async () => (crawlStatus === "pending" ? { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" } : { status: "ready" }),
			});
			await seedRow(fixture);
			const page = new JSDOM(
				(await request(harness.server).get(`/view/${CANONICAL_PATH}`)).text,
			).window.document;
			const report = page.querySelector("[data-test-report-article]");
			assert(report, "the public reader must render its report slot");
			const shown = ".article-body__reader-slot--ready + .article-body__report--offered";
			expect(report.matches(shown)).toBe(false);

			crawlStatus = "ready";
			await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Body copy.</p>" });
			const poll = new JSDOM(
				(await request(harness.server).get(`/view/reader?url=${ENCODED}&poll=1`)).text,
			).window.document;
			const readySlot = poll.querySelector("#article-body-reader-slot");
			assert(readySlot, "the reader poll must carry the reader slot");
			const pendingSlot = page.querySelector("#article-body-reader-slot");
			assert(pendingSlot, "the pending page must render the reader slot");
			pendingSlot.replaceWith(page.importNode(readySlot, true));

			expect(report.matches(shown)).toBe(true);
		});
	});

	describe("anonymous crawl-trigger rate limiting", () => {
		function createMutableClock(startMs: number) {
			let nowMs = startMs;
			return {
				now: () => new Date(nowMs),
				advanceSeconds: (seconds: number) => {
					nowMs += seconds * 1000;
				},
			};
		}

		function buildThrottledHarness(
			rule: { limit: number; windowSeconds: number },
			signedInRule: { limit: number; windowSeconds: number } = { limit: 10_000, windowSeconds: 3600 },
		) {
			const clock = createMutableClock(1_700_000_000_000);
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const publishedUrls: string[] = [];
			const basePublish = fixture.events.publishSaveAnonymousLink;
			fixture.events.publishSaveAnonymousLink = async (params) => {
				publishedUrls.push(params.url);
				await basePublish(params);
			};
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: clock.now }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: rule, viewCrawlSignedIn: signedInRule },
			};
			const harness = useApp(fixture);
			return { harness, publishedUrls, clock };
		}

		it("holds a signed-in viewer to the signed-in limit, leaving the logged-out allowance untouched", async () => {
			const { harness, publishedUrls } = buildThrottledHarness(
				{ limit: 1, windowSeconds: 3600 },
				{ limit: 2, windowSeconds: 3600 },
			);
			const agent = await loginAgent(harness.server, harness.auth);

			const signedInFirst = await agent.get("/view/example.com/first");
			const signedInSecond = await agent.get("/view/example.com/second");
			const signedInThrottled = await agent.get("/view/example.com/third");
			const loggedOut = await request(harness.server).get("/view/example.com/fourth");

			expect([signedInFirst.status, signedInSecond.status, signedInThrottled.status]).toEqual([200, 200, 429]);
			expect(signedInThrottled.text).toBe("Too many requests from your network. Please try again later.");
			expect(loggedOut.status).toBe(200);
			expect(publishedUrls).toEqual([
				"https://example.com/first",
				"https://example.com/second",
				"https://example.com/fourth",
			]);
		});

		it("returns 429 past the per-IP limit and enqueues no crawl for the throttled URL", async () => {
			const { harness, publishedUrls } = buildThrottledHarness({
				limit: 2,
				windowSeconds: 3600,
			});

			const first = await request(harness.server).get("/view/example.com/first");
			const second = await request(harness.server).get("/view/example.com/second");
			const throttled = await request(harness.server).get("/view/example.com/third");

			expect([first.status, second.status]).toEqual([200, 200]);
			expect(throttled.status).toBe(429);
			expect(String(throttled.headers["retry-after"])).toMatch(/^\d+$/);
			expect(new JSDOM(throttled.text).window.document.querySelector("body.page-view-crawl-limit")).not.toBeNull();
			expect(publishedUrls).toEqual([
				"https://example.com/first",
				"https://example.com/second",
			]);
			expect(
				await harness.articleStore.findArticleByUrl("https://example.com/third"),
			).toBeNull();
		});

		it("asks a throttled logged-out visitor to create an account, with tracked sign-up and log-in links", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");

			const document = new JSDOM(throttled.text).window.document;
			const actions = Array.from(document.querySelectorAll("[data-test-crawl-limit-action]")).map((el) => ({
				action: el.getAttribute("data-test-crawl-limit-action"),
				href: el.getAttribute("href"),
			}));
			expect(actions).toEqual([
				{ action: "signup", href: "/signup?utm_source=view-crawl-limit&utm_medium=internal&utm_content=signup" },
				{ action: "login", href: "/login?utm_source=view-crawl-limit&utm_medium=internal&utm_content=login" },
			]);
			expect(document.querySelector("h1")?.textContent).toBe("You've reached the daily limit for new links");
		});

		it("names a daily wait in hours", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 86400 });
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");

			expect(throttled.status).toBe(429);
			expect(throttled.headers["retry-after"]).toBe("6400");
			const wait = new JSDOM(throttled.text).window.document.querySelector("[data-test-crawl-limit-wait]");
			assert(wait, "the limit screen must render its wait line");
			expect(wait.textContent).toBe("Or come back in about 2 hours.");
		});

		it("rounds a wait just over an hour to the nearest hour", async () => {
			const { harness, clock } = buildThrottledHarness({ limit: 1, windowSeconds: 86400 });
			await request(harness.server).get("/view/example.com/first");
			clock.advanceSeconds(2799);

			const throttled = await request(harness.server).get("/view/example.com/second");

			expect(throttled.headers["retry-after"]).toBe("3601");
			const wait = new JSDOM(throttled.text).window.document.querySelector("[data-test-crawl-limit-wait]");
			assert(wait, "the limit screen must render its wait line");
			expect(wait.textContent).toBe("Or come back in about 1 hour.");
		});

		it("names a wait of an hour or less in minutes", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");

			expect(throttled.headers["retry-after"]).toBe("2800");
			const wait = new JSDOM(throttled.text).window.document.querySelector("[data-test-crawl-limit-wait]");
			assert(wait, "the limit screen must render its wait line");
			expect(wait.textContent).toBe("Or come back in about 47 minutes.");
		});

		it("names a one-minute wait in the singular", async () => {
			const { harness, clock } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first");
			clock.advanceSeconds(2770);

			const throttled = await request(harness.server).get("/view/example.com/second");

			expect(throttled.headers["retry-after"]).toBe("30");
			const wait = new JSDOM(throttled.text).window.document.querySelector("[data-test-crawl-limit-wait]");
			assert(wait, "the limit screen must render its wait line");
			expect(wait.textContent).toBe("Or come back in about 1 minute.");
		});

		it("states the daily limit in the meta description", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 86400 });
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");

			const document = new JSDOM(throttled.text).window.document;
			expect(document.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(
				"You've reached the daily limit for new links.",
			);
		});

		it("records one view_crawl_limited event per screen shown to a browser, joinable on visitor_id", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first").set(BROWSER_REQUEST_HEADERS);

			await request(harness.server).get("/view/example.com/second").set(BROWSER_REQUEST_HEADERS);

			const events = harness.analytics.events.filter((e) => e.event === "view_crawl_limited");
			assert.equal(events.length, 1, "exactly one view_crawl_limited");
			expect(events[0]).toMatchObject({
				stream: "analytics",
				event: "view_crawl_limited",
				path: "/view/example.com/second",
				article_host: "example.com",
				is_authenticated: 0,
			});
			expect(events[0]).toHaveProperty("visitor_id", expect.any(String));
			expect(events[0]).toHaveProperty("visitor_hash", expect.any(String));
		});

		it("records no view_crawl_limited for a bot that hits the limit", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first").set("User-Agent", GOOGLEBOT);

			const throttled = await request(harness.server).get("/view/example.com/second").set("User-Agent", GOOGLEBOT);

			expect(throttled.status).toBe(429);
			expect(harness.analytics.events.filter((e) => e.event === "view_crawl_limited")).toEqual([]);
		});

		it("remembers the throttled article so signing up from the screen saves it to the new readlist", async () => {
			const { harness } = buildThrottledHarness({ limit: 1, windowSeconds: 3600 });
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");

			const setCookie = throttled.headers["set-cookie"];
			const cookie = (Array.isArray(setCookie) ? setCookie : []).find((c) => c.startsWith("hutch_lastview="));
			assert(cookie, "the limit screen must set hutch_lastview");
			expect(decodeURIComponent(cookie.slice("hutch_lastview=".length).split(";")[0])).toBe("https://example.com/second");
		});

		it("spends no crawl budget on repeat views of an already-known article", async () => {
			const { harness, publishedUrls } = buildThrottledHarness({
				limit: 1,
				windowSeconds: 3600,
			});

			const firstVisit = await request(harness.server).get("/view/example.com/only");
			const repeatVisit = await request(harness.server).get("/view/example.com/only");

			expect([firstVisit.status, repeatVisit.status]).toEqual([200, 200]);
			expect(publishedUrls).toEqual(["https://example.com/only"]);
		});

		it("allows new crawl triggers again after the window resets", async () => {
			const { harness, publishedUrls, clock } = buildThrottledHarness({
				limit: 1,
				windowSeconds: 3600,
			});
			await request(harness.server).get("/view/example.com/first");

			const throttled = await request(harness.server).get("/view/example.com/second");
			clock.advanceSeconds(3600);
			const afterReset = await request(harness.server).get("/view/example.com/second");

			expect(throttled.status).toBe(429);
			expect(afterReset.status).toBe(200);
			expect(publishedUrls).toEqual([
				"https://example.com/first",
				"https://example.com/second",
			]);
		});
	});

	describe("daily new-save limit for a signed-in metered reader", () => {
		const TRACKER = "https://javascriptweekly.com/link/100000/rss";
		const TRACKER_PATH = "javascriptweekly.com/link/100000/rss";
		const PUBLISHER = "https://sqlite.org/lang_with.html";

		function buildMeteredHarness() {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const publishedUrls: string[] = [];
			const basePublish = fixture.events.publishSaveAnonymousLink;
			fixture.events.publishSaveAnonymousLink = async (params) => {
				publishedUrls.push(params.url);
				await basePublish(params);
			};
			const limiter = initInMemoryRateLimit({ now: () => new Date() });
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: limiter.consumeRateLimit,
				claimRateLimitUnits: limiter.claimRateLimitUnits,
				rules: {
					...fixture.rateLimit.rules,
					dailySaves: { limit: 1, windowSeconds: 86_400 },
					viewCrawlSignedIn: { limit: 1, windowSeconds: 3600 },
				},
			};
			const harness = useApp(fixture);
			return { harness, publishedUrls };
		}

		async function signIn(harness: ReturnType<typeof buildMeteredHarness>["harness"], options: { metered: boolean }) {
			const agent = await loginAgent(harness.server, harness.auth);
			const user = await harness.auth.findUserByEmail("test@example.com");
			assert(user, "the signed-in user must exist");
			if (options.metered) {
				await harness.subscriptionProviders.upsertActive({ userId: user.userId, subscriptionId: "sub_meter", customerId: "cus_meter" });
				await harness.subscriptionProviders.markCancelledByUserId({ userId: user.userId });
			}
			return { agent, userId: user.userId };
		}

		it("shows the daily-limit page with Retry-After once today's new saves are spent, and starts no crawl", async () => {
			const { harness, publishedUrls } = buildMeteredHarness();
			const { agent } = await signIn(harness, { metered: true });

			const first = await agent.get("/view/example.com/first");
			const refused = await agent.get("/view/example.com/second");

			expect(first.status).toBe(200);
			expect(refused.status).toBe(429);
			expect(new JSDOM(first.text).window.document.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
			expect(String(refused.headers["retry-after"])).toMatch(/^\d+$/);
			const document = new JSDOM(refused.text).window.document;
			const page = document.querySelector("[data-test-view-daily-save-limit]");
			assert(page, "the daily-limit page must render");
			expect(page.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
			expect(page.querySelector("[data-test-daily-save-limit=title]")?.textContent).toBe("You've reached today's limit for new saves");
			expect(page.querySelector("[data-test-daily-save-limit=body]")?.textContent).toBe("Links you already saved still open. You can open new links again after the daily reset.");
			const back = page.querySelector("[data-test-daily-save-limit=back]");
			assert(back, "the page must link back to the readlist");
			expect(back.getAttribute("href")).toMatch(/^\/queue\?/);
			expect(back.textContent).toBe("Back to Readlist");
			expect(publishedUrls).toEqual(["https://example.com/first"]);
			expect(await harness.articleStore.findArticleByUrl("https://example.com/second")).toBeNull();
		});

		it("records one save_refused coded daily_save_limit when today's new saves are spent", async () => {
			const { harness } = buildMeteredHarness();
			const { agent } = await signIn(harness, { metered: true });

			await agent.get("/view/example.com/first");
			const refused = await agent.get("/view/example.com/second");

			expect(refused.status).toBe(429);
			expect(harness.analytics.events.filter((event) => event.event === "save_refused")).toEqual([
				expect.objectContaining({ path: "/view/example.com/second", status: 429, code: "daily_save_limit", client: "web" }),
			]);
		});

		it("does not charge a wrapper link that re-points to a link the reader already holds", async () => {
			const { harness, publishedUrls } = buildMeteredHarness();
			const { agent, userId } = await signIn(harness, { metered: true });
			await harness.articleStore.saveArticle({
				userId,
				url: PUBLISHER,
				metadata: { title: "Held", siteName: "sqlite.org", excerpt: "", wordCount: 0 },
				estimatedReadTime: calculateReadTime(0),
				provenance: { kind: "web" },
				saveTrigger: "manual",
				savedAt: new Date(),
			});

			const wrapper = await agent.get(`/view/${TRACKER_PATH}`);
			const fresh = await agent.get("/view/example.com/fresh");

			expect([wrapper.status, fresh.status]).toEqual([200, 200]);
			expect(publishedUrls).toEqual([PUBLISHER, "https://example.com/fresh"]);
		});

		it("holds a founding reader to the signed-in crawl limit, never the daily-save limit", async () => {
			const { harness, publishedUrls } = buildMeteredHarness();
			const { agent } = await signIn(harness, { metered: false });

			const first = await agent.get("/view/example.com/first");
			const throttled = await agent.get("/view/example.com/second");

			expect([first.status, throttled.status]).toEqual([200, 429]);
			expect(throttled.text).toBe("Too many requests from your network. Please try again later.");
			expect(publishedUrls).toEqual(["https://example.com/first"]);
		});

		it("leaves a logged-out visitor on the per-IP crawl limit", async () => {
			const { harness, publishedUrls } = buildMeteredHarness();

			const first = await request(harness.server).get("/view/example.com/first");
			const second = await request(harness.server).get("/view/example.com/second");

			expect([first.status, second.status]).toEqual([200, 200]);
			expect(publishedUrls).toEqual(["https://example.com/first", "https://example.com/second"]);
		});
	});

	describe("purged (tombstoned) URL serving gates", () => {
		async function seedTombstoned() {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "example.com", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: calculateReadTime(0),
				savedAt: new Date("2026-01-01T00:00:00.000Z"),
			});
			await fixture.articleStore.setPurgedAt({
				url: ARTICLE_URL,
				at: new Date("2026-07-16T10:00:00.000Z"),
			});
			let saveGloballyCalls = 0;
			const originalSaveGlobally = fixture.articleStore.saveArticleGlobally;
			const spiedStore = {
				...fixture.articleStore,
				saveArticleGlobally: async (params: Parameters<typeof originalSaveGlobally>[0]) => {
					saveGloballyCalls += 1;
					return originalSaveGlobally(params);
				},
			};
			const harness = useApp({ ...fixture, articleStore: spiedStore });
			return { harness, saveGloballyCallCount: () => saveGloballyCalls };
		}

		it("404s the HTML view and never re-stubs the row via the first-visit save cascade", async () => {
			const { harness, saveGloballyCallCount } = await seedTombstoned();

			const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

			expect(response.status).toBe(404);
			expect(new JSDOM(response.text).window.document.querySelector("body.page-not-found")).not.toBeNull();
			expect(saveGloballyCallCount()).toBe(0);
		});

		it("404s the markdown surface (Accept: text/markdown) before rendering any body", async () => {
			const { harness } = await seedTombstoned();

			const response = await request(harness.server)
				.get(`/view/${CANONICAL_PATH}`)
				.set("Accept", "text/markdown");

			expect(response.status).toBe(404);
		});

		it("404s the summary poll fragment to stop the htmx poll chain", async () => {
			const { harness } = await seedTombstoned();

			const response = await request(harness.server).get(`/view/summary?url=${ENCODED}`);

			expect(response.status).toBe(404);
		});

		it("404s the reader poll fragment to stop the htmx poll chain", async () => {
			const { harness } = await seedTombstoned();

			const response = await request(harness.server).get(`/view/reader?url=${ENCODED}`);

			expect(response.status).toBe(404);
		});
	});

	describe("GET /view/<wrapper-url> — the first visit resolves the wrapper", () => {
		const TRACKER = "https://javascriptweekly.com/link/100000/rss";
		const TRACKER_PATH = "javascriptweekly.com/link/100000/rss";
		const PUBLISHER = "https://sqlite.org/lang_with.html";

		it("keeps serving a previously stored versioned Substack reader URL", async () => {
			const tracker = "https://substack.com/redirect/2/synthetic-redirect";
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: tracker,
				metadata: { title: "Stored Substack article", siteName: "Substack", excerpt: "Article", wordCount: 5 },
				estimatedReadTime: calculateReadTime(5),
				savedAt: new Date(),
			});
			await fixture.articleStore.writeContent({ url: tracker, content: "<p>The original stored article body.</p>" });
			await fixture.articleCrawl.markCrawlReady({ url: tracker });
			const harness = useApp(fixture);

			const response = await request(harness.server).get("/view/substack.com/redirect/2/synthetic-redirect");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-reader-content]")?.textContent).toContain("The original stored article body.");
			expect(harness.wrapperTarget.calls).toEqual([]);
		});

		it("keys the first-visit row on the publisher, aliases the tracker and renders the publisher as the article", async () => {
			const harness = buildReaderHarness(useApp, (fixture) => {
				fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			});

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(200);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
			expect(await harness.articleStore.findArticleByUrl(TRACKER)).toBeNull();
			expect(await harness.articleStore.findArticleByUrl(PUBLISHER)).not.toBeNull();
			expect(await harness.articleStore.findIdentityRow(TRACKER)).toEqual({ kind: "alias", targetUrl: PUBLISHER, sourceBinding: { contentSourceUrl: TRACKER, sourceOriginalUrl: PUBLISHER } });
			expect(await harness.articleStore.findContentSourceUrl(PUBLISHER)).toBeUndefined();
			expect(response.text).toContain(`href="${PUBLISHER}"`);
		});

		it("attaches a visit to the publisher's existing row instead of re-stubbing it", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); } } });
			await harness.articleStore.saveArticleGlobally({
				url: PUBLISHER,
				metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 },
				estimatedReadTime: calculateReadTime(0),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(200);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
			expect(await harness.articleStore.findArticleByUrl(TRACKER)).toBeNull();
			expect((await harness.articleStore.findArticleByUrl(PUBLISHER))?.metadata.title).toBe("Seeded title");
			expect(saves).toEqual([{ url: PUBLISHER, captureUrl: TRACKER, sourceOriginalUrl: PUBLISHER, saveAttemptId: expect.any(String) }]);
			expect(await harness.articleStore.findIdentityRow(TRACKER)).toEqual({ kind: "alias", targetUrl: PUBLISHER, sourceBinding: { contentSourceUrl: TRACKER, sourceOriginalUrl: PUBLISHER } });
			expect(await harness.articleStore.findContentSourceUrl(PUBLISHER)).toBeUndefined();
		});

		it("resolves the wrapper once — the alias answers the second visit", async () => {
			const harness = buildReaderHarness(useApp, (fixture) => {
				fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			});

			await request(harness.server).get(`/view/${TRACKER_PATH}`);
			const second = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(second.status).toBe(200);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
		});

		it("does not resolve the wrapper for a prefetch", async () => {
			const harness = buildReaderHarness(useApp, (fixture) => {
				fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			});

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`).set("Sec-Purpose", "prefetch");

			expect(response.status).toBe(200);
			expect(harness.wrapperTarget.calls).toEqual([]);
			expect(await harness.articleStore.findArticleByUrl(PUBLISHER)).toBeNull();
		});

		it("spends the per-IP budget before resolving — a throttled visit never reaches the network", async () => {
			const other = "https://javascriptweekly.com/link/100001/rss";
			const harness = buildReaderHarness(useApp, (fixture) => {
				fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
				fixture.wrapperTarget.targets.set(other, "https://sqlite.org/other.html");
				fixture.rateLimit = { ...fixture.rateLimit,
					consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
					rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 60 } },
				};
			});

			await request(harness.server).get(`/view/${TRACKER_PATH}`);
			const throttled = await request(harness.server).get("/view/javascriptweekly.com/link/100001/rss");

			expect(throttled.status).toBe(429);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
		});

		it("refuses to create a wrapper row when the resolver finds no target", async () => {
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(422);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
			expect(await harness.articleStore.findArticleByUrl(TRACKER)).toBeNull();
			const heading = new JSDOM(response.text).window.document.querySelector('[data-test-alert="save-error"] [data-test-alert-title]');
			assert(heading, "the refusal must render the save-error alert heading");
			expect(heading.textContent).toBe("The original article could not be resolved");
		});

		it("renders the stored article and only checks staleness when an alias without a recorded source no longer resolves", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); }, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: TRACKER, targetOriginalUrl: PUBLISHER, now: new Date() });

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(200);
			expect(new JSDOM(response.text).window.document.title).toContain("Seeded title");
			expect(saves).toEqual([]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
		});

		it("checks staleness of the stored original that a first tracker visit resolves to through the target's alias", async () => {
			const formerPublisherUrl = "https://sqlite.org/old/lang_with.html";
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, formerPublisherUrl);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); }, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: formerPublisherUrl, targetOriginalUrl: PUBLISHER, now: new Date() });

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(200);
			expect(new JSDOM(response.text).window.document.title).toContain("Seeded title");
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
			expect(saves).toEqual([]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
		});

		it("renders the stored article through an alias without a recorded source once the crawl budget is spent", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 60 } },
			};
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: TRACKER, targetOriginalUrl: PUBLISHER, now: new Date() });
			await request(harness.server).get("/view/example.com/spends-the-budget");

			const response = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(response.status).toBe(200);
			expect(new JSDOM(response.text).window.document.title).toContain("Seeded title");
			expect(harness.wrapperTarget.calls).toEqual([]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
		});

		it("only checks staleness on a repeat visit through a tracker whose capture was already offered, spending no crawl budget", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 60 } },
			};
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); }, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });

			await request(harness.server).get(`/view/${TRACKER_PATH}`);
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			const repeat = await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(repeat.status).toBe(200);
			expect(saves).toEqual([{ url: PUBLISHER, captureUrl: TRACKER, sourceOriginalUrl: PUBLISHER, saveAttemptId: expect.any(String) }]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
		});

		it("only checks staleness on a repeat visit through an archive.today outbound link, spending no crawl budget", async () => {
			const outbound = `https://archive.ph/o/abc/${PUBLISHER}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 60 } },
			};
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); }, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: outbound, targetOriginalUrl: PUBLISHER, now: new Date() });

			const repeat = await request(harness.server).get(`/view/archive.ph/o/abc/${PUBLISHER}`);

			expect(repeat.status).toBe(200);
			expect(saves).toEqual([]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
			expect(harness.wrapperTarget.calls).toEqual([]);
			const firstVisitElsewhere = await request(harness.server).get("/view/example.com/still-has-budget");
			expect(firstVisitElsewhere.status).toBe(200);
		});

		it("still offers the capture on a repeat visit through an archive.today outbound link that wraps a Wayback snapshot", async () => {
			const snapshot = `https://web.archive.org/web/20081203185222/${PUBLISHER}`;
			const outbound = `https://archive.ph/o/abc/${snapshot}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: outbound, targetOriginalUrl: PUBLISHER, now: new Date() });

			const repeat = await request(harness.server).get(`/view/archive.ph/o/abc/${snapshot}`);

			expect(repeat.status).toBe(200);
			expect(saves.map((save) => ({ url: save.url, captureUrl: save.captureUrl }))).toEqual([{ url: PUBLISHER, captureUrl: snapshot }]);
		});

		it("only checks staleness on a repeat tracker visit to an article that has no crawl record", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); }, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: PUBLISHER, metadata: { title: "Seeded title", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });

			await request(harness.server).get(`/view/${TRACKER_PATH}`);
			await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(saves.map((save) => save.captureUrl)).toEqual([TRACKER]);
			expect(staleChecks).toEqual([{ url: PUBLISHER }]);
		});

		it("offers the tracker capture again on a repeat visit when the article's crawl failed", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const saves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async (event) => { saves.push(event); } } });

			await request(harness.server).get(`/view/${TRACKER_PATH}`);
			await harness.articleCrawl.markCrawlFailed({ url: PUBLISHER, reason: "blocked" });
			await request(harness.server).get(`/view/${TRACKER_PATH}`);

			expect(saves.map((save) => save.captureUrl)).toEqual([TRACKER, TRACKER]);
		});

		it("keys a Wayback capture on the original article and pins its content to the snapshot, without any network", async () => {
			const snapshot = "https://web.archive.org/web/20081203185222/http://www.onscreenasia.com/article-106.html";
			const original = "http://www.onscreenasia.com/article-106.html";
			const harness = buildReaderHarness();

			const response = await request(harness.server).get(
				"/view/web.archive.org/web/20081203185222/http://www.onscreenasia.com/article-106.html",
			);

			expect(response.status).toBe(200);
			expect(harness.wrapperTarget.calls).toEqual([]);
			expect(await harness.articleStore.findArticleByUrl(snapshot)).toBeNull();
			expect(await harness.articleStore.findArticleByUrl(original)).not.toBeNull();
			expect(await harness.articleStore.findContentSourceUrl(original)).toBe(snapshot);
		});

		it("asks for the live page and the Wayback capture to be crawled as competing candidates", async () => {
			const snapshot = "https://web.archive.org/web/20081203185222/http://www.onscreenasia.com/article-106.html";
			const original = "http://www.onscreenasia.com/article-106.html";
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const anonymousSaves: Parameters<PublishSaveAnonymousLink>[0][] = [];
			const harness = useApp({
				...fixture,
				events: {
					...fixture.events,
					publishSaveAnonymousLink: async (params) => {
						anonymousSaves.push(params);
					},
				},
			});

			await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(anonymousSaves).toEqual([{ url: original, captureUrl: snapshot, sourceOriginalUrl: original, saveAttemptId: expect.any(String) }]);
		});
		it("compares a new Wayback capture when its original already has a failed crawl", async () => {
			const original = "https://publisher.example/paywalled";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const stale = jest.fn(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves, publishStaleCheckRequested: stale } });
			await harness.articleStore.saveArticleGlobally({ url: original, metadata: { title: "Paywalled article", siteName: "publisher.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleCrawl.markCrawlFailed({ url: original, reason: "blocked" });

			const response = await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(response.status).toBe(200);
			expect(saves).toHaveBeenCalledWith({ url: original, captureUrl: snapshot, sourceOriginalUrl: original, saveAttemptId: expect.any(String) });
			expect(stale).not.toHaveBeenCalled();
			expect(await harness.articleStore.findContentSourceUrl(original)).toBe(snapshot);
			expect(await harness.articleStore.findArticleByUrl(snapshot)).toBeNull();
		});
		it("verifies a new capture independently of an incompatible legacy wrapper alias", async () => {
			const original = "https://publisher.example/correct";
			const wrong = "https://other.example/wrong";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves } });
			await harness.articleStore.saveArticleGlobally({ url: wrong, metadata: { title: "Wrong legacy article", siteName: "other.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.claimAlias({ aliasUrl: snapshot, targetOriginalUrl: wrong, now: new Date() });

			const response = await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(response.status).toBe(200);
			expect(saves).toHaveBeenCalledWith({ url: original, captureUrl: snapshot, sourceOriginalUrl: original, saveAttemptId: expect.any(String) });
			expect(await harness.articleStore.resolveAlias(snapshot)).toBe(wrong);
			expect(await harness.articleStore.findContentSourceUrl(original)).toBe(snapshot);
			expect(await harness.articleStore.findContentSourceUrl(wrong)).toBeUndefined();
			const readerTitle = new JSDOM(response.text).window.document.querySelector("[data-test-reader-title]");
			assert(readerTitle, "the reader title must be rendered");
			expect(readerTitle.textContent).toBe("publisher.example");
		});
		it("only checks staleness on a repeat visit to a snapshot whose incompatible legacy alias already had its capture offered", async () => {
			const original = "https://publisher.example/correct";
			const wrong = "https://other.example/wrong";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const staleChecks: { url: string }[] = [];
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves, publishStaleCheckRequested: async (event) => { staleChecks.push(event); } } });
			await harness.articleStore.saveArticleGlobally({ url: wrong, metadata: { title: "Wrong legacy article", siteName: "other.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.claimAlias({ aliasUrl: snapshot, targetOriginalUrl: wrong, now: new Date() });

			await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);
			const repeat = await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(repeat.status).toBe(200);
			expect(saves).toHaveBeenCalledTimes(1);
			expect(staleChecks).toEqual([{ url: original }]);
			const readerTitle = new JSDOM(repeat.text).window.document.querySelector("[data-test-reader-title]");
			assert(readerTitle, "the reader title must be rendered");
			expect(readerTitle.textContent).toBe("publisher.example");
		});
		it("404s a repeat visit to a snapshot behind an incompatible legacy alias once its proven original is tombstoned", async () => {
			const original = "https://publisher.example/correct";
			const wrong = "https://other.example/wrong";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves } });
			await harness.articleStore.saveArticleGlobally({ url: wrong, metadata: { title: "Wrong legacy article", siteName: "other.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.claimAlias({ aliasUrl: snapshot, targetOriginalUrl: wrong, now: new Date() });

			await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);
			await harness.articleStore.setPurgedAt({ url: original, at: new Date() });
			const repeat = await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(repeat.status).toBe(404);
			expect(saves).toHaveBeenCalledTimes(1);
		});
		it("offers the snapshot capture again through an incompatible legacy alias when the original's crawl failed", async () => {
			const original = "https://publisher.example/correct";
			const wrong = "https://other.example/wrong";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves } });
			await harness.articleStore.saveArticleGlobally({ url: wrong, metadata: { title: "Wrong legacy article", siteName: "other.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.claimAlias({ aliasUrl: snapshot, targetOriginalUrl: wrong, now: new Date() });

			await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);
			await harness.articleCrawl.markCrawlFailed({ url: original, reason: "blocked" });
			await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(saves).toHaveBeenCalledTimes(2);
		});
		it("keeps the authoritative legacy reader row when its adopted original receives a new capture", async () => {
			const original = "https://publisher.example/adopted";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves } });
			await harness.articleStore.saveArticleGlobally({ url: TRACKER, metadata: { title: "Legacy saved article", siteName: "publisher.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.setDisplayUrl({ url: TRACKER, displayUrl: original });
			await harness.articleStore.claimAlias({ aliasUrl: original, targetOriginalUrl: TRACKER, now: new Date() });

			const response = await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`);

			expect(response.status).toBe(200);
			expect(saves).toHaveBeenCalledWith({ url: TRACKER, captureUrl: snapshot, sourceOriginalUrl: original, saveAttemptId: expect.any(String) });
			expect(await harness.articleStore.findArticleByUrl(original)).toBeNull();
			expect(await harness.articleStore.findContentSourceUrl(TRACKER)).toBe(snapshot);
			expect(response.text).toContain("Legacy saved article");
		});
		it("does not revive a tombstoned original hidden by an incompatible wrapper alias", async () => {
			const original = "https://publisher.example/purged";
			const wrong = "https://other.example/old-alias";
			const snapshot = `https://web.archive.org/web/20250101000000/${original}`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const saves = jest.fn<ReturnType<PublishSaveAnonymousLink>, Parameters<PublishSaveAnonymousLink>>(async () => {});
			const harness = useApp({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: saves } });
			for (const url of [original, wrong]) await harness.articleStore.saveArticleGlobally({ url, metadata: { title: "Existing article", siteName: "publisher.example", excerpt: "", wordCount: 0 }, estimatedReadTime: calculateReadTime(0), savedAt: new Date() });
			await harness.articleStore.setPurgedAt({ url: original, at: new Date() });
			await harness.articleStore.claimAlias({ aliasUrl: snapshot, targetOriginalUrl: wrong, now: new Date() });

			expect((await request(harness.server).get(`/view/${snapshot.replace("https://", "")}`)).status).toBe(404);
			expect(saves).not.toHaveBeenCalled();
			expect(await harness.articleStore.findContentSourceUrl(original)).toBeUndefined();
		});
	});
});

describe("Keep this one block on the public reader", () => {
	const MACOS_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
	const LINUX_CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

	function readerEvents(harness: ReturnType<typeof buildReaderHarness>) {
		return harness.analytics.events.filter((e) => e.event === "view_opened" || e.event === "view_end_cta_shown");
	}

	function endCtaOf(doc: Document): Element {
		const section = doc.querySelector("[data-test-view-end-cta]");
		assert(section, "the Keep this one block must render for a logged-out reader with a body");
		return section;
	}

	function hiddenInputsOf(control: Element): [string | null, string | null][] {
		const form = control.closest("form");
		assert(form, "the control must sit in a GET form");
		return Array.from(form.querySelectorAll('input[type="hidden"]'), (input) => [input.getAttribute("name"), input.getAttribute("value")]);
	}

	it("renders for a logged-out reader with a body and records view_opened then view_end_cta_shown", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		endCtaOf(new JSDOM(response.text).window.document);
		const events = readerEvents(harness);
		expect(events.map((e) => e.event)).toEqual(["view_opened", "view_end_cta_shown"]);
		expect(events[1]).toMatchObject({
			path: `/view/${CANONICAL_PATH}`,
			article_host: "example.com",
			is_authenticated: 0,
		});
	});

	it("offers the free account, then the paid plan's first days, under the heading", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		const lines = Array.from(
			endCtaOf(new JSDOM(response.text).window.document).querySelectorAll(".view__end-cta-line"),
			(line) => line.textContent?.trim(),
		);
		expect(lines).toEqual([
			"Free to use, with no card: save new links within daily limits and read everything you save.",
			"Every new account gets the paid plan, all but Gmail, for its first 14 days. If you do nothing, it then moves to the free plan.",
		]);
	});

	it("points the Save form at /save with the reader_view_end surface and the block's internal click tracking", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		const save = endCtaOf(new JSDOM(response.text).window.document).querySelector('[data-test-view-end-cta-action="save"]');
		assert(save, "the Save action must render");
		expect(save.textContent?.trim()).toBe("Save it to my free account");
		expect(save.closest("form")?.getAttribute("action")).toBe("/save");
		expect(hiddenInputsOf(save)).toEqual([
			["url", ARTICLE_URL],
			["save_surface", "reader_view_end"],
			["utm_source", "view-end-cta"],
			["utm_medium", "internal"],
			["utm_content", "save"],
			["utm_term", "reader-public"],
		]);
	});

	it("downloads the EPUB directly on macOS through a form carrying format=epub and the block's click tracking", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server)
			.get(`/view/${CANONICAL_PATH}`)
			.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": MACOS_SAFARI });

		const epub = endCtaOf(new JSDOM(response.text).window.document).querySelector('[data-test-view-end-cta-action="download-epub"]');
		assert(epub, "the EPUB action must render");
		expect(epub.closest("form")?.getAttribute("action")).toBe(`/view/${CANONICAL_PATH}`);
		expect(hiddenInputsOf(epub)).toEqual([
			["format", "epub"],
			["utm_source", "view-end-cta"],
			["utm_medium", "internal"],
			["utm_content", "download-epub"],
			["utm_term", "reader-public"],
		]);
	});

	it("opens the download guide from the block's EPUB control on Linux, which has no native EPUB reader", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server)
			.get(`/view/${CANONICAL_PATH}`)
			.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": LINUX_CHROME });

		const doc = new JSDOM(response.text).window.document;
		const epub = endCtaOf(doc).querySelector('[data-test-view-end-cta-action="download-epub"]');
		assert(epub, "the EPUB action must render");
		expect(epub.tagName).toBe("BUTTON");
		expect(epub.getAttribute("popovertarget")).toBe("reader-download-guide");
		expect(doc.querySelector("#reader-download-guide")?.hasAttribute("popover")).toBe(true);
	});

	it("carries its own tracking on every control in the block", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		const section = endCtaOf(new JSDOM(response.text).window.document);
		expect(findUntrackedCtas(section.outerHTML, { skipSelectors: [], ownOrigin: TEST_APP_ORIGIN })).toEqual([]);
	});

	it("is left out for a signed-in reader, who records only view_opened", async () => {
		const harness = buildReaderHarness();
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-article-body]")?.textContent).toContain("Body copy.");
		expect(doc.querySelectorAll("[data-test-view-end-cta]").length).toBe(0);
		expect(readerEvents(harness).map((e) => e.event)).toEqual(["view_opened"]);
	});

	it("renders for a prefetch but records neither event", async () => {
		const harness = buildReaderHarness();

		await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);
		const eventsBeforePrefetch = readerEvents(harness).length;

		const response = await request(harness.server)
			.get(`/view/${CANONICAL_PATH}`)
			.set({ ...BROWSER_REQUEST_HEADERS, "Sec-Purpose": "prefetch" });

		endCtaOf(new JSDOM(response.text).window.document);
		expect(readerEvents(harness).slice(eventsBeforePrefetch)).toEqual([]);
	});

	it("signs the block with the founder's line, sign-off and portrait on a fagnerbrack.com post", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get("/view/fagnerbrack.com/a-post").set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		const section = endCtaOf(new JSDOM(response.text).window.document);
		const signed = section.querySelector("[data-test-view-end-cta-signed]");
		assert(signed, "the signed block must render inside the end block on a founder post");
		expect(signed.querySelector(".view__end-cta-signed-line")?.textContent).toBe(
			"You just read one of my posts in Readplace. I built it so the articles I meant to read would still be there when I had time for them.",
		);
		expect(signed.querySelector(".view__end-cta-signed-by")?.textContent).toBe("— Fayner Brack, Founder & CEO");
		const portrait = signed.querySelector("img");
		assert(portrait, "the signed block must carry the founder's portrait");
		expect(portrait.getAttribute("src")).toMatch(/\/fayner-brack\.jpg$/);
		expect(portrait.getAttribute("alt")).toBe("");
		expect(portrait.getAttribute("aria-hidden")).toBe("true");
		expect([portrait.getAttribute("width"), portrait.getAttribute("height")]).toEqual(["40", "40"]);
		expect(Array.from(section.querySelectorAll(".reading-frame > *"), (child) => child.className)).toEqual([
			"view__end-cta-heading",
			"view__end-cta-signed",
			"view__end-cta-line",
			"view__end-cta-line",
			"view__end-cta-actions",
		]);
		expect(readerEvents(harness)[1]).toMatchObject({ event: "view_end_cta_shown", article_host: "fagnerbrack.com" });
	});

	it("signs the block on a www.fagnerbrack.com post", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get("/view/www.fagnerbrack.com/a-post").set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		const section = endCtaOf(new JSDOM(response.text).window.document);
		expect(section.querySelectorAll("[data-test-view-end-cta-signed]").length).toBe(1);
		expect(readerEvents(harness)[1]).toMatchObject({ event: "view_end_cta_shown", article_host: "www.fagnerbrack.com" });
	});

	it.each([CANONICAL_PATH, "blog.fagnerbrack.com/a-post"])("leaves the block unsigned on %s", async (path) => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${path}`).set(BROWSER_REQUEST_HEADERS);

		const section = endCtaOf(new JSDOM(response.text).window.document);
		expect(Array.from(section.querySelectorAll(".reading-frame > *"), (child) => child.className)).toEqual([
			"view__end-cta-heading",
			"view__end-cta-line",
			"view__end-cta-line",
			"view__end-cta-actions",
		]);
	});

	it("is left out while the article's body is still being crawled", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleStore: { ...fixture.articleStore, readArticleContent: async () => ({ kind: "missing" }) },
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus: async () => ({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }) },
		});

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-reader-slot]")?.getAttribute("hx-get")).toContain(`/view/reader?url=${ENCODED}`);
		expect(doc.querySelectorAll("[data-test-view-end-cta]").length).toBe(0);
	});
});

describe("Public reader sections (GET /view/<url>?section=N)", () => {
	const LONG_BODY = [1, 2, 3]
		.map((n) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(60)}</p>`)
		.join("");

	async function longPublicArticle() {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useAppWithSmallReaderSections({ ...fixture, events: { ...fixture.events, publishSaveAnonymousLink: async () => {} } });
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Hello World", siteName: "example.com", excerpt: "", wordCount: 500 },
			estimatedReadTime: calculateReadTime(500),
			savedAt: new Date("2026-05-03T13:00:00.000Z"),
		});
		await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: LONG_BODY });
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		return harness;
	}

	function pagedReader(html: string) {
		const doc = new JSDOM(`<body>${html}</body>`).window.document;
		return {
			headings: Array.from(doc.querySelectorAll("[data-test-reader-content] h2"), (heading) => heading.textContent),
			current: doc.querySelector("[data-test-section-pager]")?.getAttribute("data-section-current"),
			nextHref: doc.querySelector("[data-test-section-next]")?.getAttribute("href"),
		};
	}

	it("shows chapter 2 and the pager on the view page", async () => {
		const harness = await longPublicArticle();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?section=2`);

		expect(response.status).toBe(200);
		expect(pagedReader(response.text)).toMatchObject({ headings: ["Chapter 2"], current: "2" });
	});

	it("shows chapter 2 in the reader poll, its next link on the item's view path", async () => {
		const harness = await longPublicArticle();

		const response = await request(harness.server)
			.get(`/view/reader?url=${ENCODED}&poll=1&section=2`)
			.set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		const reader = pagedReader(response.text);
		expect(reader).toMatchObject({ headings: ["Chapter 2"], current: "2" });
		const next = new URL(String(reader.nextHref), TEST_APP_ORIGIN);
		expect(next.pathname).toBe(`/view/${CANONICAL_PATH}`);
		expect(next.searchParams.get("section")).toBe("3");
	});
});

describe("GET /view for a reader in China mainland", () => {
	const SUMMARY_TEXT = "A generated digest that must never reach a China mainland visitor.";
	const SUMMARY_EXCERPT = "A generated lead sentence for the view meta description.";
	const CHINA_SIGNALS: { name: string; headers: Record<string, string> }[] = [
		{ name: "the China storefront cookie", headers: { Cookie: `${STOREFRONT_COOKIE_NAME}=CHN` } },
		{ name: "a trusted edge stating CN", headers: { [EDGE_SECRET_HEADER]: TEST_EDGE_SECRET, [VIEWER_COUNTRY_HEADER]: "CN" } },
	];

	function withSummary(summary: "ready" | "pending") {
		const storedSummary = summary === "ready"
			? { status: "ready" as const, summary: SUMMARY_TEXT, excerpt: SUMMARY_EXCERPT }
			: { status: "pending" as const };
		const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer, generatedContent }) =>
			shownSummary({ generatedContent, url, viewer, ownerUserId: undefined, summary: storedSummary });
		return buildReaderHarness(useApp, (fixture) => {
			fixture.summary = { ...fixture.summary, findGeneratedSummary };
		});
	}

	async function viewThroughUrlParam(harness: ReturnType<typeof withSummary>, headers: Record<string, string>) {
		const redirect = await request(harness.server).get(`/view?url=${ENCODED}`).set(headers);
		expect([redirect.status, redirect.headers.location]).toEqual([302, `/view/${CANONICAL_PATH}`]);
		return request(harness.server).get(redirect.headers.location).set(headers);
	}

	it.each(CHINA_SIGNALS)("shows no summary and no summary poll under $name", async ({ headers }) => {
		const harness = withSummary("ready");

		const response = await viewThroughUrlParam(harness, headers);

		expect(response.status).toBe(200);
		expect(response.text).not.toContain(SUMMARY_TEXT);
		expect(response.text).not.toContain(SUMMARY_EXCERPT);
		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-reader-summary]");
		assert(slot, "summary slot must be rendered");
		expect([slot.getAttribute("data-summary-status"), slot.hasAttribute("hx-get")]).toEqual(["skipped", false]);
		expect(doc.querySelector('meta[name="description"]')?.getAttribute("content")).toBe("A lovely article.");
		expect(doc.querySelectorAll("[data-test-related-item]")).toHaveLength(0);
	});

	it("still shows the summary to a visitor without a China signal", async () => {
		const harness = withSummary("ready");

		const response = await viewThroughUrlParam(harness, {});

		expect(new JSDOM(response.text).window.document.querySelector("[data-test-reader-summary]")?.getAttribute("data-summary-status")).toBe("ready");
		expect(response.text).toContain(SUMMARY_TEXT);
	});

	it("shows the summary to an untrusted request that states CN without the edge secret", async () => {
		const harness = withSummary("ready");

		const response = await viewThroughUrlParam(harness, { [VIEWER_COUNTRY_HEADER]: "CN" });

		expect(response.text).toContain(SUMMARY_TEXT);
	});

	it.each(CHINA_SIGNALS)("shows no pending summary indicator under $name", async ({ headers }) => {
		const harness = withSummary("pending");

		const response = await viewThroughUrlParam(harness, headers);

		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-reader-summary]");
		assert(slot, "summary slot must be rendered");
		expect([slot.getAttribute("data-summary-status"), slot.hasAttribute("hx-get")]).toEqual(["skipped", false]);
		expect(doc.querySelector("[data-test-summary-pending-title]")).toBeNull();
	});

	it.each(CHINA_SIGNALS)("returns the collapsed slot from /view/summary under $name", async ({ headers }) => {
		const harness = withSummary("ready");

		const response = await request(harness.server).get(`/view/summary?url=${ENCODED}&poll=1`).set(headers);

		expect(response.status).toBe(200);
		expect(response.text).not.toContain(SUMMARY_TEXT);
		const slot = new JSDOM(response.text).window.document.querySelector("[data-test-reader-summary]");
		assert(slot, "summary slot must be rendered");
		expect([slot.getAttribute("data-summary-status"), slot.hasAttribute("hx-get")]).toEqual(["skipped", false]);
	});
});

describe("GET /view for a visitor the EPUB landing page sent", () => {
	const FORM_QUERY = "utm_source=lp-article-to-epub-hero&utm_medium=internal&utm_content=try-epub";

	it("keeps lead=epub through the paste redirect and drops the form's attribution", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view?url=${ENCODED}&lead=epub&${FORM_QUERY}`);

		expect([response.status, response.headers.location]).toEqual([302, `/view/${CANONICAL_PATH}?lead=epub`]);
	});

	it("redirects to the bare path when the form did not lead with EPUB", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view?url=${ENCODED}&${FORM_QUERY}`);

		expect([response.status, response.headers.location]).toEqual([302, `/view/${CANONICAL_PATH}`]);
	});

	it("puts a labelled primary Download EPUB at the top of a ready article", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?lead=epub`);

		const download = new JSDOM(response.text).window.document.querySelector('#reader-downloads-slot [data-test-download="epub"]');
		assert(download, "a ready article must offer the EPUB download in the toolbar");
		const label = download.querySelector("span");
		assert(label, "the download must carry its words");
		expect([
			["btn--primary", "btn--neutral", "btn--icon"].filter((name) => download.classList.contains(name)),
			label.textContent,
			label.classList.contains("sr-only"),
		]).toEqual([["btn--primary"], "Download EPUB", false]);
	});

	it("keeps the toolbar download an unlabelled icon for a visitor who came another way", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

		const download = new JSDOM(response.text).window.document.querySelector('#reader-downloads-slot [data-test-download="epub"]');
		assert(download, "a ready article must offer the EPUB download in the toolbar");
		expect([
			["btn--primary", "btn--neutral", "btn--icon"].filter((name) => download.classList.contains(name)),
			download.querySelector("span")?.classList.contains("sr-only"),
		]).toEqual([["btn--neutral", "btn--icon"], true]);
	});

	it("makes the sticky Save secondary to the download", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?lead=epub`);

		const doc = new JSDOM(response.text).window.document;
		expect(
			Array.from(doc.querySelectorAll("[data-test-view-cta-action]"), (action) => [
				action.id,
				["btn--neutral", "btn--primary"].filter((name) => action.classList.contains(name)),
			]),
		).toEqual([
			["view-cta-paste-another-link", ["btn--neutral"]],
			["view-cta-save", ["btn--neutral"]],
		]);
	});

	it("keeps the sticky Save primary when the crawl failed and there is nothing to download", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus: async () => ({ status: "failed", outcomeRevision: 1, reason: "blocked" }) },
		});
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Seeded", siteName: "example.com", excerpt: "", wordCount: 500 },
			estimatedReadTime: calculateReadTime(500),
			savedAt: new Date("2026-05-03T13:00:00.000Z"),
		});

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?lead=epub`);

		const save = new JSDOM(response.text).window.document.querySelector("#view-cta-save");
		assert(save, "the sticky Save must render");
		expect(["btn--neutral", "btn--primary"].filter((name) => save.classList.contains(name))).toEqual(["btn--primary"]);
	});

	it.each([
		{ query: "?lead=epub", expected: [["download-epub", "btn--primary"], ["save", "btn--secondary"]] },
		{ query: "", expected: [["save", "btn--primary"], ["download-epub", "btn--secondary"]] },
	])("orders the Keep this one block's actions for '$query'", async ({ query, expected }) => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}${query}`);

		const section = new JSDOM(response.text).window.document.querySelector("[data-test-view-end-cta]");
		assert(section, "the Keep this one block must render for a logged-out reader with a body");
		expect(
			Array.from(section.querySelectorAll("[data-test-view-end-cta-action]"), (action) => [
				action.getAttribute("data-test-view-end-cta-action"),
				["btn--primary", "btn--secondary"].find((name) => action.classList.contains(name)),
			]),
		).toEqual(expected);
	});

	it("orders the guide-opening EPUB control first as primary on a platform with no EPUB reader", async () => {
		const harness = buildReaderHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?lead=epub`).set(BROWSER_REQUEST_HEADERS);

		const section = new JSDOM(response.text).window.document.querySelector("[data-test-view-end-cta]");
		assert(section, "the Keep this one block must render for a logged-out reader with a body");
		const first = section.querySelector("[data-test-view-end-cta-action]");
		assert(first, "the block must carry its actions");
		expect([first.tagName, first.getAttribute("data-test-view-end-cta-action"), first.classList.contains("btn--primary")]).toEqual([
			"BUTTON",
			"download-epub",
			true,
		]);
	});
});
