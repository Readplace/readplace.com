import { NATIVE_CLIENT_HEADER } from "@packages/web-shell";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { useTestServer, loginAgent } from "../../../test-app";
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
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { MARKED_READ_EVENT } from "../reader/reader-exit-confirm.client";
import { LISTEN_MESSAGE_EVENT } from "../../shared/article-body/listen/reader-listen.client";
import { saveAccessTokenForUser } from "../../test-helpers/oauth-token";

import request from "supertest";
import { ReaderArticleHashId, shownSummary, type Viewer } from "@packages/domain/article";

const useApp = useTestServer();

const ARTICLE_HTML = `
<html><head><title>App Reader Post</title><meta property="og:site_name" content="Example Blog"></head>
<body><article>
	<h1>App Reader Post</h1>
	<p>This is archived content rendered in the chromeless reader for the iOS app.</p>
	<p>A second paragraph with more words for the readability parser to work with.</p>
</article></body></html>`;

/** Builds a harness whose save pipeline parses content synchronously (so the
 * reader renders fully) and reports a ready AI summary, matching the extras the
 * chromeless reader must keep. */
function buildHarness(useServer: typeof useApp = useApp): ReturnType<typeof useApp> {
	const crawlArticle = async () => ({ status: "fetched" as const, html: ARTICLE_HTML, bodyHash: "a".repeat(64) });
	const findGeneratedSummary = async ({ url, viewer }: { url: string; viewer: Viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
		status: "ready" as const,
		summary: "Key points distilled into a brief summary.",
	} });
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({ logWarn: jest.fn(), coverageRules: { inspect: () => [] }, siteRules: [], readabilityAdditions, logError: createNoopLogError() }).parseHtml });
	const applyParseResult = createFakeApplyParseResult({
		articleStore: fixture.articleStore,
		articleCrawl: fixture.articleCrawl,
		parseArticle,
	});
	return useServer({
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
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
		summary: {
			findGeneratedSummary,
			markSummaryPending: fixture.summary.markSummaryPending,
		},
	});
}

function buildBlockedHarness(): ReturnType<typeof useApp> {
	const crawlArticle = async () => ({ status: "fetched" as const, html: ARTICLE_HTML, bodyHash: "a".repeat(64) });
	const parseArticle = async () => ({
		ok: false as const,
		reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }),
	});
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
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
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
	});
}

const PARSE_ERROR_REASON = JSON.stringify({ kind: "parse-error", detail: "no readable article candidate: judge answered none" });

function buildFailedHarness() {
	const crawlArticle = async () => ({ status: "fetched" as const, html: ARTICLE_HTML, bodyHash: "a".repeat(64) });
	const parseArticle = async () => ({
		ok: false as const,
		reason: PARSE_ERROR_REASON,
	});
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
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
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
	});
	const failAgain = (url: string) => fixture.articleCrawl.markCrawlFailed({ url, reason: PARSE_ERROR_REASON });
	return { harness, failAgain };
}

function buildNotFoundHarness(): ReturnType<typeof useApp> {
	const crawlArticle = async () => ({ status: "fetched" as const, html: ARTICLE_HTML, bodyHash: "a".repeat(64) });
	const parseArticle = async () => ({
		ok: false as const,
		reason: JSON.stringify({ kind: "not-found", httpStatus: 404 }),
	});
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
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
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
	});
}

function openAppReaderPage(input: { html: string; htmxLive: boolean }) {
	const posted: unknown[] = [];
	const ajaxCalls: unknown[][] = [];
	const dom = new JSDOM(input.html, {
		runScripts: "dangerously",
		beforeParse(window) {
			Object.assign(window, {
				webkit: { messageHandlers: { readplaceReader: { postMessage: (message: unknown) => posted.push(message) } } },
			});
			if (input.htmxLive) {
				Object.assign(window, { htmx: { ajax: (...call: unknown[]) => ajaxCalls.push(call) } });
			}
		},
	});
	return { dom, posted, ajaxCalls };
}

async function saveAndGetArticleId(
	agent: Awaited<ReturnType<typeof loginAgent>>,
	url: string,
): Promise<string> {
	await agent.post("/queue/save").type("form").send({ url });
	return ReaderArticleHashId.from(url).value;
}

describe("Readlist reader chromeless switch (GET /queue/:id/view?platform=ios)", () => {
	it("renders the reader content without the web shell — no header, nav, or footer", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-post");

		const response = await agent.get(`/queue/${articleId}/view?platform=ios`);
		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;

		assert(doc.querySelector("[data-test-back-link]"), "the chromeless reader must render");
		expect(doc.querySelector(".header")).toBe(null);
		expect(doc.querySelector(".nav")).toBe(null);
		expect(doc.querySelector(".footer")).toBe(null);
		expect(doc.querySelector(".header__brand")).toBe(null);
		expect(doc.querySelector(".banner-area")).toBe(null);
	});

	it("renders the full web shell when platform=ios is absent", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-shell");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		expect(doc.querySelector(".header")).not.toBe(null);
	});

	it("marks the web reader distraction-free so the shell hides its nav and banners, while the queue keeps its chrome", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-distraction-free");

		const readerDoc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;
		const queueDoc = new JSDOM((await agent.get("/queue")).text).window.document;

		expect(readerDoc.body.classList.contains("page-distraction-free")).toBe(true);
		expect(queueDoc.body.className).toBe("page-readlist");
	});

	it("puts the web reader's mark-as-read in the toolbar row", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-web-toolbar");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		const toolbar = doc.querySelector(".article-body__toolbar");
		assert(toolbar, "the web reader must render the toolbar row");
		assert(toolbar.querySelector("[data-test-mark-read-form]"), "the toolbar row keeps the mark-read form");
		expect(doc.body.className).toBe("page-reader page-distraction-free");
	});

	it("renders chromeless for a pre-param app build that sends only the client header", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-header-only");

		const doc = new JSDOM(
			(await agent.get(`/queue/${articleId}/view`).set(NATIVE_CLIENT_HEADER, "ios")).text,
		).window.document;

		expect(doc.querySelector(".header")).toBe(null);
		expect(doc.querySelector(".footer")).toBe(null);
		expect(doc.querySelector("[data-test-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
	});

	it("points the top back link at the native-close deep link", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-back");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;
		expect(doc.querySelector("[data-test-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
	});

	it("keeps htmx and the top mark-read form so mark-as-read still bridges to the app", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-markread");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;

		expect(doc.querySelector('script[src="/client-dist/htmx.client.js"]')).not.toBe(null);

		const topForm = doc.querySelector("[data-test-mark-read-form]");
		assert(topForm, "top mark-read form must be rendered");
		expect(topForm.getAttribute("action")).toContain(`/queue/${articleId}/status`);
		expect(
			topForm.querySelector('input[type="hidden"][name="status"]')?.getAttribute("value"),
		).toBe("read");
	});

	it("injects the server-owned mark-read bridge for the app, absent from the browser shell", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-bridge");

		// The chromeless (app) render carries the bridge: the server owns the htmx
		// detail and tells the WKWebView, so the app no longer sniffs htmx itself.
		const iosText = (await agent.get(`/queue/${articleId}/view?platform=ios`)).text;
		expect(iosText).toContain("window.webkit");
		expect(iosText).toContain("readplaceReader");
		expect(iosText).toContain("htmx:beforeSwap");

		// The full web shell — served to a browser — must not carry the app bridge.
		const shellText = (await agent.get(`/queue/${articleId}/view`)).text;
		expect(shellText).not.toContain("readplaceReader");
	});

	it("injects the server-owned status-changed bridge for the app, absent from the browser shell", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-status-bridge");

		const iosText = (await agent.get(`/queue/${articleId}/view?platform=ios`)).text;
		expect(iosText).toContain("statusChanged");
		expect(iosText).toContain(MARKED_READ_EVENT);

		const shellText = (await agent.get(`/queue/${articleId}/view`)).text;
		expect(shellText).not.toContain("statusChanged");
	});

	it("posts one statusChanged when the reader announces a mark the app's list must reconcile", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-status-post");

		const posted: Array<{ type?: string }> = [];
		const dom = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text, {
			runScripts: "dangerously",
			beforeParse(window) {
				Object.assign(window, {
					webkit: {
						messageHandlers: {
							readplaceReader: { postMessage: (msg: { type?: string }) => posted.push(msg) },
						},
					},
				});
			},
		});

		dom.window.document.dispatchEvent(new dom.window.Event(MARKED_READ_EVENT));

		expect(posted).toEqual([{ type: "statusChanged" }]);

		dom.window.close();
	});

	it("injects the server-owned capture bridge for the app, absent from the browser shell", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-capture-bridge");

		const iosText = (await agent.get(`/queue/${articleId}/view?platform=ios`)).text;
		expect(iosText).toContain("captureAvailable");
		expect(iosText).toContain("captureBlocked");
		expect(iosText).toContain("data-reader-capture");
		expect(iosText).toContain('setAttribute("data-reader-capture-host", "")');

		const shellText = (await agent.get(`/queue/${articleId}/view`)).text;
		expect(shellText).not.toContain("captureBlocked");
	});

	it("stamps the blocked notice's capture control with the reader-poll URL that arms the capturing state", async () => {
		const harness = buildBlockedHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-capture-kickoff");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		expect(slot.getAttribute("data-reader-status")).toBe("blocked");
		const notice = doc.querySelector("[data-test-reader-notice]");
		assert(notice, "the blocked notice must be rendered");
		const capture = notice.querySelector("[data-reader-capture]");
		assert(capture, "the blocked notice must offer the in-app capture control");
		expect(capture.getAttribute("data-reader-capture-poll")).toBe(
			`/queue/${articleId}/reader?poll=1&captureNotice=1&captureTrigger=manual&platform=ios`,
		);
		const tableOfContents = doc.querySelector("[data-test-reader-rail] > #table-of-contents");
		assert(tableOfContents, "the rail must always hold the table of contents");
		expect(tableOfContents.getAttribute("data-test-table-of-contents")).toBe("hidden");
	});

	it("stamps the failed notice's capture control with the reader-poll URL that arms the capturing state", async () => {
		const { harness, failAgain } = buildFailedHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const url = "https://example.com/app-failed-capture-kickoff";
		const articleId = await saveAndGetArticleId(agent, url);

		const opened = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;
		expect(opened.querySelector("[data-test-reader-slot]")?.getAttribute("data-reader-status")).toBe("pending");
		await failAgain(url);
		const doc = new JSDOM((await agent.get(`/queue/${articleId}/reader?poll=1&platform=ios`)).text).window.document;

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		const capture = doc.querySelector('[data-test-reader-notice] [data-test-reader-action="capture"]');
		assert(capture, "the failed notice must render the in-app capture control");
		expect({
			status: slot.getAttribute("data-reader-status"),
			offered: capture.classList.contains("article-body__reader-notice-capture--offered"),
			pollUrl: capture.getAttribute("data-reader-capture-poll"),
		}).toEqual({
			status: "failed",
			offered: true,
			pollUrl: `/queue/${articleId}/reader?poll=1&captureNotice=2&captureTrigger=manual&platform=ios`,
		});
	});

	it("posts captureAvailable once when an offered capture control is in the document, and never for a withheld one", async () => {
		const offeredHarness = buildBlockedHarness();
		const offeredAgent = await loginAgent(offeredHarness.server, offeredHarness.auth);
		const offeredId = await saveAndGetArticleId(offeredAgent, "https://example.com/app-capture-offered");
		const offered = openAppReaderPage({
			html: (await offeredAgent.get(`/queue/${offeredId}/view?platform=ios`)).text,
			htmxLive: true,
		});
		const offeredControl = offered.dom.window.document.querySelector<HTMLButtonElement>("[data-reader-capture]");
		assert(offeredControl, "the blocked notice must render the capture control");

		const withheldHarness = buildNotFoundHarness();
		const withheldAgent = await loginAgent(withheldHarness.server, withheldHarness.auth);
		const withheldId = await saveAndGetArticleId(withheldAgent, "https://example.com/app-capture-withheld");
		const withheld = openAppReaderPage({
			html: (await withheldAgent.get(`/queue/${withheldId}/view?platform=ios`)).text,
			htmxLive: true,
		});
		const withheldControl = withheld.dom.window.document.querySelector("[data-reader-capture]");
		assert(withheldControl, "the not-found notice must render the capture control");

		expect({
			offered: { posted: offered.posted, ajaxCalls: offered.ajaxCalls, disabled: offeredControl.disabled },
			withheld: {
				posted: withheld.posted,
				withheld: withheldControl.classList.contains("article-body__reader-notice-capture--withheld"),
			},
		}).toEqual({
			offered: { posted: [{ type: "captureAvailable" }], ajaxCalls: [], disabled: false },
			withheld: { posted: [], withheld: true },
		});

		offered.dom.window.close();
		withheld.dom.window.close();
	});

	it("waits for htmx before offering the capture", async () => {
		const harness = buildBlockedHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-capture-awaits-htmx");
		const reader = openAppReaderPage({
			html: (await agent.get(`/queue/${articleId}/view?platform=ios`)).text,
			htmxLive: false,
		});
		const readerDocument = reader.dom.window.document;
		const beforeHtmx = {
			posted: [...reader.posted],
			captureHost: readerDocument.documentElement.hasAttribute("data-reader-capture-host"),
		};

		readerDocument.body.dispatchEvent(new reader.dom.window.Event("htmx:load"));

		expect({
			beforeHtmx,
			afterHtmx: {
				posted: reader.posted,
				captureHost: readerDocument.documentElement.hasAttribute("data-reader-capture-host"),
			},
		}).toEqual({
			beforeHtmx: { posted: [], captureHost: false },
			afterHtmx: { posted: [{ type: "captureAvailable" }], captureHost: true },
		});

		reader.dom.window.close();
	});

	it("posts captureAvailable when the control arrives in a later swap, and only once", async () => {
		let crawl: ArticleCrawl = { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" };
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus: async () => crawl },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-capture-later-swap");
		const reader = openAppReaderPage({
			html: (await agent.get(`/queue/${articleId}/view?platform=ios`)).text,
			htmxLive: true,
		});
		const readerDocument = reader.dom.window.document;
		const postedWhilePending = [...reader.posted];

		crawl = { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) };
		const poll = new JSDOM((await agent.get(`/queue/${articleId}/reader?poll=2&platform=ios`)).text).window.document;
		const arrivingNotice = poll.querySelector("#article-body-reader-notice");
		assert(arrivingNotice, "the poll must carry the blocked notice");
		const pendingNotice = readerDocument.querySelector("#article-body-reader-notice");
		assert(pendingNotice, "the pending reader must hold the notice region");
		pendingNotice.outerHTML = arrivingNotice.outerHTML;
		readerDocument.body.dispatchEvent(new reader.dom.window.Event("htmx:afterSettle"));
		readerDocument.body.dispatchEvent(new reader.dom.window.Event("htmx:afterSettle"));

		expect({ postedWhilePending, posted: reader.posted }).toEqual({
			postedWhilePending: [],
			posted: [{ type: "captureAvailable" }],
		});

		reader.dom.window.close();
	});

	async function openBlockedNoticeReader() {
		const harness = buildBlockedHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-capture-tap-blocked");
		return openAppReaderPage({
			html: (await agent.get(`/queue/${articleId}/view?platform=ios`)).text,
			htmxLive: true,
		});
	}

	async function openFailedNoticeReader() {
		const { harness, failAgain } = buildFailedHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const url = "https://example.com/app-capture-tap-failed";
		const articleId = await saveAndGetArticleId(agent, url);
		const reader = openAppReaderPage({
			html: (await agent.get(`/queue/${articleId}/view?platform=ios`)).text,
			htmxLive: true,
		});
		await failAgain(url);
		const poll = new JSDOM((await agent.get(`/queue/${articleId}/reader?poll=1&platform=ios`)).text).window.document;
		const arrivingNotice = poll.querySelector("#article-body-reader-notice");
		assert(arrivingNotice, "the poll must carry the failed notice");
		const pendingNotice = reader.dom.window.document.querySelector("#article-body-reader-notice");
		assert(pendingNotice, "the pending reader must hold the notice region");
		pendingNotice.outerHTML = arrivingNotice.outerHTML;
		reader.dom.window.document.body.dispatchEvent(new reader.dom.window.Event("htmx:afterSettle"));
		return reader;
	}

	it("a tap posts captureBlocked and the bridge does nothing else", async () => {
		const notices = [
			{ variant: "blocked", openNoticeReader: openBlockedNoticeReader },
			{ variant: "failed", openNoticeReader: openFailedNoticeReader },
		];
		for (const { variant, openNoticeReader } of notices) {
			const reader = await openNoticeReader();
			const notice = reader.dom.window.document.querySelector("[data-test-reader-notice]");
			assert(notice, `the ${variant} notice must be rendered`);
			const button = notice.querySelector<HTMLButtonElement>('[data-test-reader-action="capture"]');
			assert(button, `the ${variant} notice must render the capture control`);

			button.dispatchEvent(new reader.dom.window.Event("click", { bubbles: true }));

			expect({
				variant: notice.getAttribute("data-reader-status"),
				posted: reader.posted,
				ajaxCalls: reader.ajaxCalls,
				disabled: button.disabled,
			}).toEqual({
				variant,
				posted: [{ type: "captureAvailable" }, { type: "captureBlocked" }],
				ajaxCalls: [],
				disabled: false,
			});

			reader.dom.window.close();
		}
	});

	it("puts Listen first in the app reader's menu only", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-listen-row");
		const readerUrl = `/queue/${articleId}/view`;
		const listenParts = (html: string) => {
			const dom = new JSDOM(html);
			const { document } = dom.window;
			const parts = {
				actions: Array.from(document.querySelectorAll("[data-test-reader-menu-panel] [data-test-action]"), (item) =>
					item.getAttribute("data-test-action"),
				),
				articleIds: Array.from(document.querySelectorAll("[data-reader-listen]"), (row) =>
					row.getAttribute("data-article-id"),
				),
				scripts: Array.from(document.querySelectorAll("script[src*='reader-listen']"), (script) =>
					script.getAttribute("src"),
				),
				bridged: html.includes(LISTEN_MESSAGE_EVENT),
			};
			dom.window.close();
			return parts;
		};

		const app = listenParts((await agent.get(`${readerUrl}?shell=app`)).text);
		const web = listenParts((await agent.get(readerUrl)).text);
		const mainlandChina = listenParts(
			(await agent.get(`${readerUrl}?shell=app`).set("Cookie", "readplace_storefront=CHN")).text,
		);

		expect({ app, web, mainlandChina }).toEqual({
			app: {
				actions: ["menu-listen", "menu-share-open", "delete-fallback", "delete"],
				articleIds: [articleId],
				scripts: ["/client-dist/reader-listen.client.js"],
				bridged: true,
			},
			web: {
				actions: ["menu-share-open", "menu-download-open", "delete-fallback", "delete"],
				articleIds: [],
				scripts: [],
				bridged: false,
			},
			mainlandChina: {
				actions: ["menu-share-open", "delete-fallback", "delete"],
				articleIds: [],
				scripts: [],
				bridged: false,
			},
		});
	});

	it("hands the listen message to the app", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-listen-post");
		const reader = openAppReaderPage({
			html: (await agent.get(`/queue/${articleId}/view?shell=app`)).text,
			htmxLive: false,
		});
		const message = {
			type: "listen",
			articleId: "article-1",
			title: "How tides work",
			siteName: "example.com",
			start: 1,
			blocks: [
				"How tides work",
				"The sea rises and falls twice a day.",
				"The moon pulls hardest on the side that faces it.",
			],
		};

		reader.dom.window.document.dispatchEvent(
			new reader.dom.window.CustomEvent(LISTEN_MESSAGE_EVENT, { detail: message }),
		);

		expect(reader.posted).toEqual([message]);

		reader.dom.window.close();
	});

	it("marks the body chromeless so the reader CSS can pin the top actions", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-chromeless-body");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;
		expect(doc.body.classList.contains("page-reader")).toBe(true);
		expect(doc.body.classList.contains("page-reader--chromeless")).toBe(true);
	});

	it("serves the site's local-time rewrite so in-app dates aren't stuck on the server's timezone, but not WebMCP — there is no in-page AI agent in a WKWebView", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-local-time");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;

		expect(doc.querySelector('script[src*="/client-dist/local-time.client.js"]')).not.toBe(null);
		expect(doc.querySelector('script[src*="/client-dist/webmcp.client.js"]')).toBe(null);
	});

	it("keeps the reader extras: AI summary, Share, and the Original link", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-extras");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;

		const summary = doc.querySelector("[data-test-reader-summary]");
		assert(summary, "summary slot must be rendered");
		expect(summary.getAttribute("data-summary-status")).toBe("ready");
		const share = doc.querySelector('[data-test-share-slot] [data-test-action="share-open"]');
		assert(share, "the chromeless toolbar must offer Share");
		expect(share.getAttribute("popovertarget")).toBe("reader-share");
		expect(doc.getElementById("reader-share")?.getAttribute("data-test-confirm-popover")).toBe("share");
		expect(doc.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe(
			"https://example.com/app-extras",
		);
	});

	it("reads the same header facts as the web reader", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-facts");

		const factsOf = async (path: string) =>
			Array.from(
				new JSDOM((await agent.get(path)).text).window.document.querySelectorAll("[data-test-reader-fact]"),
				(fact) => fact.getAttribute("data-test-reader-fact"),
			);

		expect([
			await factsOf(`/queue/${articleId}/view?platform=ios`),
			await factsOf(`/queue/${articleId}/view`),
		]).toEqual([
			["site", "saved", "read-time", "provenance", "original"],
			["site", "saved", "read-time", "provenance", "original"],
		]);
	});

	it("strips the reader-ready email marker but keeps platform=ios so the owner's in-app open still renders chromeless", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-email-marker");

		const redirect = await agent
			.get(`/queue/${articleId}/view`)
			.query({ from: "reader-ready-email", platform: "ios" });

		expect(redirect.status).toBe(303);
		const location = new URL(redirect.headers.location, TEST_APP_ORIGIN);
		expect(location.pathname).toBe(`/queue/${articleId}/view`);
		expect(location.searchParams.get("platform")).toBe("ios");
		expect(location.searchParams.has("from")).toBe(false);

		const doc = new JSDOM(
			(await agent.get(`${location.pathname}${location.search}`)).text,
		).window.document;
		assert(
			doc.querySelector("[data-test-back-link]"),
			"the chromeless reader must render after the marker strip",
		);
		expect(doc.querySelector(".header")).toBe(null);
		expect(doc.querySelector(".footer")).toBe(null);
	});

	it("redirects an anonymous visitor to the public /view permalink, exactly like /view", async () => {
		const harness = buildHarness();
		const ownerAgent = await loginAgent(harness.server, harness.auth);
		const articleUrl = "https://example.com/app-anon";
		const articleId = await saveAndGetArticleId(ownerAgent, articleUrl);

		const response = await request(harness.server).get(`/queue/${articleId}/view?platform=ios`);

		expect(response.status).toBe(302);
		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect(location.pathname).toBe(`/view/${new URL(articleUrl).host}${new URL(articleUrl).pathname}`);
	});

	it("redirects a logged-in non-owner to the public /view permalink", async () => {
		const harness = buildHarness();
		const ownerAgent = await loginAgent(harness.server, harness.auth);
		const articleUrl = "https://example.com/app-nonowner";
		const articleId = await saveAndGetArticleId(ownerAgent, articleUrl);

		await harness.auth.createUser({ email: "guest@example.com", password: "password123" });
		const guestAgent = request.agent(harness.server);
		await guestAgent.post("/login").type("form").send({ email: "guest@example.com", password: "password123" });

		const response = await guestAgent.get(`/queue/${articleId}/view?platform=ios`);

		expect(response.status).toBe(302);
		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect(location.pathname).toBe(`/view/${new URL(articleUrl).host}${new URL(articleUrl).pathname}`);
	});

	it("redirects a malformed id to /queue", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/queue/someid/view?platform=ios");
		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue");
	});

	it("emits no banner OOB on the chromeless iOS reader poll even when the reader view has failed", async () => {
		const findArticleCrawlStatus = async () => ({
			status: "failed" as const,
			reason: "blocked",
			outcomeRevision: 1,
		});
		const findGeneratedSummary = async ({ url, viewer }: { url: string; viewer: Viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "skipped" as const } });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-failed-poll");

		const response = await agent.get(`/queue/${articleId}/reader?poll=1&platform=ios`);

		expect(response.status).toBe(200);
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

	it("carries the ?shell=app marker onto the chromeless reader's poll URL so its poll chain stays on the app surface", async () => {
		const findArticleCrawlStatus = async () => ({ status: "pending" as const, startedAt: "2026-11-05T10:00:00.000Z" });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-shell-poll-url");

		const doc = new JSDOM(
			(await agent.get(`/queue/${articleId}/view?shell=app`)).text,
		).window.document;

		expect(doc.querySelector(".banner-area")).toBe(null);
		const slot = doc.querySelector("[data-test-reader-slot]");
		assert.ok(slot, "reader slot must be rendered");
		const hxGet = slot.getAttribute("hx-get");
		assert.ok(hxGet, "a pending chromeless reader slot must poll");
		expect(hxGet).toContain("shell=app");
		const progress = slot.querySelector('[data-test-progress-bar="reader"]');
		assert.ok(progress, "a pending chromeless reader slot must carry its progress block");
		expect(progress.classList.contains("article-body__progress--visible")).toBe(true);
	});

	it("emits no banner OOB on a ?shell=app owner reader poll even when the reader view has failed", async () => {
		const findArticleCrawlStatus = async () => ({
			status: "failed" as const,
			reason: "blocked",
			outcomeRevision: 1,
		});
		const findGeneratedSummary = async ({ url, viewer }: { url: string; viewer: Viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: { status: "skipped" as const } });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus },
			summary: { ...fixture.summary, findGeneratedSummary },
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-shell-failed-poll");

		const response = await agent.get(`/queue/${articleId}/reader?poll=1&shell=app`);

		expect(response.status).toBe(200);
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

describe("Siren read-href is client-independent (GET /queue)", () => {
	it("emits the same /view read href whether or not the request is the iOS app", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		await harness.auth.createUser({ email: "siren@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent.post("/login").type("form").send({ email: "siren@example.com", password: "password123" });
		await agent.post("/queue/save").type("form").send({ url: "https://example.com/siren-variance" });

		const loginResult = await harness.auth.verifyCredentials({ email: "siren@example.com", password: "password123" });
		assert(loginResult.ok);
		const accessToken = await saveAccessTokenForUser(harness, loginResult.userId);

		const readHref = async (extraHeaders: Record<string, string>): Promise<string> => {
			let req = request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);
			for (const [name, value] of Object.entries(extraHeaders)) req = req.set(name, value);
			const response = await req;
			const link = response.body.entities[0].links.find((l: { rel: string[] }) => l.rel.includes("read"));
			return link.href;
		};

		expect(await readHref({})).toMatch(/\/queue\/.+\/view$/);
		expect(await readHref({ [NATIVE_CLIENT_HEADER]: "ios" })).toMatch(/\/queue\/.+\/view$/);
	});
});

describe("Changelog announcement in the chromeless reader (GET /queue/:id/view?platform=ios)", () => {
	it("leaves the announcement for the browser to fetch, returning to the same in-app article", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/app-announced");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view?platform=ios`)).text).window.document;

		const banner = doc.querySelector("[data-test-changelog-banner]");
		assert(banner, "the shell always emits the banner element, so visibility is a class not a presence check");
		expect(banner.classList.contains("changelog-banner--hidden")).toBe(true);
		// returnTo keeps `platform=ios`, so the dismiss 303 re-renders the chromeless
		// shell rather than dropping the reader into the full web shell mid-sheet.
		const url = new URL(String(banner.getAttribute("hx-get")), TEST_APP_ORIGIN);
		expect(url.pathname).toBe("/blog/changelog-banner");
		expect(url.searchParams.get("returnTo")).toBe(`/queue/${articleId}/view?platform=ios`);
	});
	describe("a saved link whose host can never hold an article", () => {
		const GATED_URL = "https://mail.google.com/mail/u/0/";

		it("shows the app the same notice and offers it no on-device capture to run", async () => {
			const harness = buildHarness();
			const agent = await loginAgent(harness.server, harness.auth);
			const articleId = await saveAndGetArticleId(agent, GATED_URL);

			const response = await agent.get(`/queue/${articleId}/view?platform=ios`);
			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;

			const slot = doc.querySelector("[data-test-reader-slot]");
			assert(slot, "reader slot must be rendered");
			expect(slot.getAttribute("data-reader-status")).toBe("not-an-article");
			const notice = doc.querySelector("[data-test-reader-notice]");
			assert(notice, "the notice must be rendered");
			expect(notice.getAttribute("data-reader-status")).toBe("not-an-article");
			expect(doc.querySelector("[data-test-reader-title]")?.textContent).toBe("mail.google.com");
			expect(response.text).toContain("readplaceReader");
			expect(response.text).not.toContain("captureBlocked");
		});

		it("answers the owner's reader and summary polls with the terminal notice", async () => {
			const harness = buildHarness();
			const agent = await loginAgent(harness.server, harness.auth);
			const articleId = await saveAndGetArticleId(agent, GATED_URL);

			for (const path of [
				`/queue/${articleId}/reader?poll=1`,
				`/queue/${articleId}/summary?poll=1`,
			]) {
				const response = await agent.get(path);
				expect(response.status).toBe(200);
				const doc = new JSDOM(response.text).window.document;
				const slot = doc.querySelector("[data-test-reader-slot]");
				assert(slot, `reader slot must be rendered for ${path}`);
				expect(slot.getAttribute("data-reader-status")).toBe("not-an-article");
				expect(slot.hasAttribute("hx-get")).toBe(false);
				const notice = doc.querySelector("[data-test-reader-notice]");
				assert(notice, `notice must be rendered for ${path}`);
				expect([notice.getAttribute("data-reader-status"), notice.getAttribute("hx-swap-oob")]).toEqual([
					"not-an-article",
					"outerHTML",
				]);
				const summarySlot = doc.querySelector("[data-test-reader-summary]");
				assert(summarySlot, `summary slot must be rendered for ${path}`);
				expect(summarySlot.hasAttribute("hx-get")).toBe(false);
			}
		});
	});
});
