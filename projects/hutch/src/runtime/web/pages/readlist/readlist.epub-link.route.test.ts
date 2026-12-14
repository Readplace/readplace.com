import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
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
import { ReaderArticleHashId } from "@packages/domain/article";
import { BROWSER_REQUEST_HEADERS, useTestServer } from "../../../test-app";
import { SESSION_COOKIE_NAME } from "@packages/web-session";

const ARTICLE_URL = "https://example.com/shareable";
const ARTICLE_HTML = `
<html><head><title>Shareable</title></head>
<body><article>
	<h1>Shareable</h1>
	<p>Body copy that easily clears the readability threshold check.</p>
	<p>A second paragraph adds enough words for the parser to succeed.</p>
</article></body></html>`;

const useApp = useTestServer();

async function openReaderHarness(opts: { ready: boolean; query?: string; headers?: Record<string, string> }) {
	const crawlArticle = async () => ({ status: "fetched" as const, html: ARTICLE_HTML, bodyHash: "a".repeat(64) });
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({ logWarn: jest.fn(), coverageRules: { inspect: () => [] }, siteRules: [], readabilityAdditions, logError: createNoopLogError() }).parseHtml });
	const applyParseResult = createFakeApplyParseResult({
		articleStore: fixture.articleStore,
		articleCrawl: fixture.articleCrawl,
		parseArticle,
	});
	const noop = async () => {};
	const harness = useApp({
		...fixture,
		parser: { parseArticle, crawlArticle },
		events: {
			...fixture.events,
			publishLinkSaved: opts.ready ? createFakePublishLinkSaved(applyParseResult) : noop,
			publishRecrawlLinkInitiated: opts.ready ? createFakePublishRecrawlLinkInitiated(applyParseResult) : noop,
			publishSaveAnonymousLink: opts.ready ? createFakePublishSaveAnonymousLink(applyParseResult) : noop,
		},
	});

	const created = await harness.auth.createUser({ email: "test@example.com", password: "password123" });
	assert(created.ok, "test user must be created");
	const sessionId = await harness.auth.createSession({ userId: created.userId, emailVerified: true });
	const sessionCookie = `${SESSION_COOKIE_NAME}=${sessionId}`;

	await request(harness.server).post("/queue/save").set("Cookie", sessionCookie).type("form").send({ url: ARTICLE_URL });
	const readlistDoc = new JSDOM((await request(harness.server).get("/queue").set("Cookie", sessionCookie)).text).window
		.document;
	const articleId = readlistDoc
		.querySelector("[data-test-article-list] .readlist-article")
		?.getAttribute("data-test-article");
	assert(articleId, "saved article must surface in the readlist");

	const response = await request(harness.server)
		.get(`/queue/${articleId}/view${opts.query ?? ""}`)
		.set(opts.headers ?? {})
		.set("Cookie", sessionCookie);
	expect(response.status).toBe(200);
	return { document: new JSDOM(response.text).window.document, harness, fixture, sessionCookie, articleId };
}

async function openReader(opts: { ready: boolean; query?: string; headers?: Record<string, string> }): Promise<Document> {
	return (await openReaderHarness(opts)).document;
}

function downloadsSlot(doc: Document): Element {
	const slot = doc.querySelector("[data-test-downloads-slot]");
	assert(slot, "the downloads slot must render");
	return slot;
}

describe("GET /queue/:id/view Download", () => {
	it.each([
		{ query: "", appClient: null, publicPath: undefined },
		{ query: "?platform=ios", appClient: "ios_app", publicPath: undefined },
		{ query: "?platform=android", appClient: "android_app", publicPath: "/view/example.com/shareable" },
		{ query: "?shell=app", appClient: "ios_app", publicPath: undefined },
	])("offers the EPUB download on every ready surface: $query", async ({ query, appClient, publicPath }) => {
		const { document: doc, articleId } = await openReaderHarness({ ready: true, query });

		expect(downloadsSlot(doc).classList.contains("article-body__downloads-slot--visible")).toBe(true);
		const links = Array.from(doc.querySelectorAll("[data-test-download]"), (link) => {
			const href = new URL(link.getAttribute("href") ?? "", TEST_APP_ORIGIN);
			return {
				format: link.getAttribute("data-test-download"),
				className: link.className,
				label: link.textContent,
				spokenOnly: link.querySelector(".sr-only")?.textContent,
				pathname: href.pathname,
				utmSource: href.searchParams.get("utm_source"),
				utmMedium: href.searchParams.get("utm_medium"),
				utmContent: href.searchParams.get("utm_content"),
				utmTerm: href.searchParams.get("utm_term"),
			};
		});
		expect(links).toEqual([
			{
				format: "epub",
				className: "btn btn--neutral btn--icon article-body__download",
				label: "Download EPUB",
				spokenOnly: "Download EPUB",
				pathname: publicPath ?? `/queue/${articleId}/view`,
				utmSource: "reader",
				utmMedium: "internal",
				utmContent: "download-epub",
				utmTerm: appClient,
			},
		]);
	});

	it("keeps its Download slot hidden while the article is pending", async () => {
		const doc = await openReader({ ready: false });

		expect(downloadsSlot(doc).classList.contains("article-body__downloads-slot--hidden")).toBe(true);
	});

	it.each([
		{ poll: "reader", settledSiblingOob: ["highlights-rail", "article-body-summary-slot", "table-of-contents"], shareOob: ["share-panel-dialog", "share-panel-toolbar", "share-panel-menu"] },
		{ poll: "summary", settledSiblingOob: [], shareOob: [] },
	])("swaps the Download slot alongside the $poll poll on a ready article", async ({ poll, settledSiblingOob, shareOob }) => {
		const { harness, sessionCookie, articleId } = await openReaderHarness({ ready: true });
		const response = await request(harness.server)
			.get(`/queue/${articleId}/${poll}?poll=1`)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const document = new JSDOM(response.text).window.document;
		expect(Array.from(document.querySelectorAll("[hx-swap-oob]"), (element) => element.id)).toEqual([
			...settledSiblingOob,
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"reader-downloads-slot",
			"reader-menu-downloads-slot",
			...shareOob,
			"article-body-reader-notice",
		]);
	});
});

const MACOS_HEADERS = {
	...BROWSER_REQUEST_HEADERS,
	"User-Agent":
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
};

const ownerEpubHref = (articleId: string, utmTerm = ""): string =>
	`/queue/${articleId}/view?format=epub&utm_source=reader&utm_medium=internal&utm_content=download-epub${utmTerm}`;

const PUBLIC_EPUB_HREF =
	"/view/example.com/shareable?format=epub&utm_source=reader&utm_medium=internal&utm_content=download-epub";

function slotShape(doc: Document) {
	const slot = downloadsSlot(doc);
	return {
		children: Array.from(slot.children, (child) => child.tagName),
		opener: slot.querySelector('[data-test-action="download-open"]')?.getAttribute("popovertarget"),
	};
}

function epubLinks(doc: Document) {
	return Array.from(doc.querySelectorAll('[data-test-download="epub"]'), (link) => ({
		inDialog: link.closest('[data-test-confirm-popover="download-guide"]') !== null,
		href: link.getAttribute("href"),
	}));
}

describe("GET /queue/:id/view Download on a platform with no EPUB reader", () => {
	it("already holds the guide while the article is pending, so the poll that reveals Download finds it", async () => {
		const doc = await openReader({ ready: false, headers: BROWSER_REQUEST_HEADERS });

		expect([
			downloadsSlot(doc).classList.contains("article-body__downloads-slot--hidden"),
			Array.from(doc.querySelectorAll("[data-test-confirm-popover]"), (panel) =>
				panel.getAttribute("data-test-confirm-popover"),
			).includes("download-guide"),
		]).toEqual([true, true]);
	});

	it.each([
		{ surface: "the iOS app on a Windows UA", query: "?platform=ios", href: (articleId: string) => ownerEpubHref(articleId, "&utm_term=ios_app") },
		{ surface: "the Android app on a Windows UA", query: "?platform=android", href: () => `${PUBLIC_EPUB_HREF}&utm_term=android_app` },
		{ surface: "the app shell on a Windows UA", query: "?shell=app", href: (articleId: string) => ownerEpubHref(articleId, "&utm_term=ios_app") },
	])("keeps the bare download link for $surface", async ({ query, href }) => {
		const { document: doc, articleId } = await openReaderHarness({ ready: true, query, headers: BROWSER_REQUEST_HEADERS });

		expect(slotShape(doc)).toEqual({ children: ["A"], opener: undefined });
		expect(epubLinks(doc)).toEqual([{ inDialog: false, href: href(articleId) }]);
		expect(
			Array.from(doc.querySelectorAll("[data-test-confirm-popover]"), (panel) =>
				panel.getAttribute("data-test-confirm-popover"),
			).includes("download-guide"),
		).toBe(false);
	});

	it.each([
		{ poll: "reader", settledSiblingOob: ["highlights-rail", "article-body-summary-slot", "table-of-contents"], shareOob: ["share-panel-dialog", "share-panel-toolbar", "share-panel-menu"] },
		{ poll: "summary", settledSiblingOob: [], shareOob: [] },
	])("re-renders the guide's opener when the $poll poll swaps the slot", async ({ poll, settledSiblingOob, shareOob }) => {
		const { harness, sessionCookie, articleId } = await openReaderHarness({ ready: true, headers: BROWSER_REQUEST_HEADERS });
		const response = await request(harness.server)
			.get(`/queue/${articleId}/${poll}?poll=1`)
			.set(BROWSER_REQUEST_HEADERS)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		expect(response.headers.vary).toContain("User-Agent");
		const document = new JSDOM(response.text).window.document;
		expect(Array.from(document.querySelectorAll("[hx-swap-oob]"), (element) => element.id)).toEqual([
			...settledSiblingOob,
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"reader-downloads-slot",
			"reader-menu-downloads-slot",
			...shareOob,
			"article-body-reader-notice",
		]);
		expect(slotShape(document)).toEqual({ children: ["BUTTON", "DETAILS"], opener: "reader-download-guide" });
	});
});

describe("GET /queue/:id/view owner Download", () => {
	it.each(["reader", "summary"])("reveals the owner Download when the %s poll receives ready content", async (poll) => {
		const { harness, fixture, sessionCookie, articleId } = await openReaderHarness({ ready: false });
		await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>The article is ready.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		const response = await request(harness.server)
			.get(`/queue/${articleId}/${poll}?poll=1`)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const slot = downloadsSlot(new JSDOM(response.text).window.document);
		expect(slot.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(slot.classList.contains("article-body__downloads-slot--visible")).toBe(true);
		expect(Array.from(slot.querySelectorAll("[data-test-download]"), (link) => link.getAttribute("href"))).toEqual([
			ownerEpubHref(articleId),
		]);
	});

	it.each(["reader", "summary"])("preserves the iOS app attribution when the %s poll reveals the owner Download", async (poll) => {
		const { harness, fixture, sessionCookie, articleId } = await openReaderHarness({
			ready: false,
			query: "?platform=ios",
		});
		await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>The article is ready.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		const response = await request(harness.server)
			.get(`/queue/${articleId}/${poll}?poll=1&platform=ios`)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const slot = downloadsSlot(new JSDOM(response.text).window.document);
		expect(Array.from(slot.querySelectorAll("[data-test-download]"), (link) => link.getAttribute("href"))).toEqual([
			ownerEpubHref(articleId, "&utm_term=ios_app"),
		]);
	});

	it("opens a guide naming Windows before the owner download, and holds the download in the guide", async () => {
		const { document, articleId } = await openReaderHarness({
			ready: true,
			headers: BROWSER_REQUEST_HEADERS,
		});

		expect(slotShape(document)).toEqual({ children: ["BUTTON", "DETAILS"], opener: "reader-download-guide" });
		const dialog = document.querySelector('[data-test-confirm-popover="download-guide"]');
		assert(dialog, "the reader must carry the download guide");
		expect(dialog.querySelector(".confirm-popover__title")?.textContent).toBe("Reading an EPUB on Windows");
		expect(epubLinks(document)).toEqual([{ inDialog: true, href: ownerEpubHref(articleId) }]);
		expect(dialog.querySelector("[data-test-download-learn-more]")?.getAttribute("href")).toBe(
			"/blog/read-your-saved-articles-on-a-kindle-or-kobo?utm_source=reader&utm_medium=internal&utm_content=epub-guide-kindle-kobo",
		);
	});

	it("keeps the bare owner download link for a Mac browser", async () => {
		const { document, articleId } = await openReaderHarness({
			ready: true,
			headers: MACOS_HEADERS,
		});

		expect(slotShape(document)).toEqual({ children: ["A"], opener: undefined });
		expect(epubLinks(document)).toEqual([{ inDialog: false, href: ownerEpubHref(articleId) }]);
	});
});

const UPLOAD_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const UPLOAD_ID = ReaderArticleHashId.from(UPLOAD_URL).value;
const TRANSCRIPT_HTML = '<h2>00:00</h2><p><a href="?t=0">00:00</a> Welcome to the talk, which runs for a while.</p>';

async function openUploadHarness(media: { kind: "audio" | "video" | "book"; fileName: string }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const created = await harness.auth.createUser({ email: "test@example.com", password: "password123" });
	assert(created.ok, "test user must be created");
	const sessionId = await harness.auth.createSession({ userId: created.userId, emailVerified: true });
	await fixture.articleStore.savePrivateItem({
		url: UPLOAD_URL,
		ownerUserId: created.userId,
		media,
		savedAt: new Date("2026-11-05T00:00:00.000Z"),
	});
	const markTranscribed = async () => {
		await fixture.articleStore.writeContent({ url: UPLOAD_URL, content: TRANSCRIPT_HTML });
		await fixture.articleCrawl.markCrawlReady({ url: UPLOAD_URL });
	};
	return { harness, sessionCookie: `${SESSION_COOKIE_NAME}=${sessionId}`, markTranscribed };
}

describe("GET /queue/:id/view Download on an uploaded audio or video item", () => {
	it.each([
		{ kind: "audio" as const, fileName: "talk.mp3" },
		{ kind: "video" as const, fileName: "talk.mp4" },
	])("keeps the Download slot hidden for a transcribed $kind upload", async (media) => {
		const { harness, sessionCookie, markTranscribed } = await openUploadHarness(media);
		await markTranscribed();

		const response = await request(harness.server).get(`/queue/${UPLOAD_ID}/view`).set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-reader-content]")?.textContent).toContain("Welcome to the talk");
		expect(
			Array.from(doc.querySelectorAll("[data-test-downloads-slot]"), (slot) =>
				slot.classList.contains("article-body__downloads-slot--visible"),
			),
		).not.toContain(true);
		expect(doc.querySelectorAll("[data-test-download]")).toHaveLength(0);
	});

	it("keeps it hidden on the poll that reveals Download when the transcript lands", async () => {
		const { harness, sessionCookie, markTranscribed } = await openUploadHarness({ kind: "audio", fileName: "talk.mp3" });
		await markTranscribed();

		const response = await request(harness.server).get(`/queue/${UPLOAD_ID}/reader?poll=1`).set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const document = new JSDOM(response.text).window.document;
		const oobIds = Array.from(document.querySelectorAll("[hx-swap-oob]"), (element) => element.id);
		expect(oobIds).toContain("reader-article-title");
		expect(oobIds).not.toContain("reader-downloads-slot");
		expect(oobIds).not.toContain("reader-menu-downloads-slot");
	});

	it("still offers the EPUB download for a book upload", async () => {
		const { harness, sessionCookie, markTranscribed } = await openUploadHarness({ kind: "book", fileName: "dune.epub" });
		await markTranscribed();

		const response = await request(harness.server).get(`/queue/${UPLOAD_ID}/view`).set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(downloadsSlot(doc).classList.contains("article-body__downloads-slot--visible")).toBe(true);
		expect(doc.querySelector('[data-test-download="epub"]')).not.toBeNull();
	});

	it.each([
		{ kind: "audio" as const, fileName: "talk.mp3" },
		{ kind: "video" as const, fileName: "talk.mp4" },
	])("serves the reader page, not an EPUB, to a direct ?format=epub request for a transcribed $kind upload", async (media) => {
		const { harness, sessionCookie, markTranscribed } = await openUploadHarness(media);
		await markTranscribed();

		const response = await request(harness.server)
			.get(`/queue/${UPLOAD_ID}/view?format=epub`)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toContain("text/html");
		expect(response.headers["content-disposition"]).toBeUndefined();
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-reader-content]")?.textContent).toContain("Welcome to the talk");
	});

	it("still builds the EPUB for a direct ?format=epub request on a book upload", async () => {
		const { harness, sessionCookie, markTranscribed } = await openUploadHarness({ kind: "book", fileName: "dune.epub" });
		await markTranscribed();

		const response = await request(harness.server)
			.get(`/queue/${UPLOAD_ID}/view?format=epub`)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toContain("application/epub+zip");
		expect(response.headers["content-disposition"]).toMatch(/^attachment; filename=/);
	});
});

describe("GET /queue/:id/view Send to Kindle and Email me the EPUB", () => {
	function sendForms(container: Element) {
		return Array.from(container.querySelectorAll("[data-test-send-epub-form]"), (form) => ({
			destination: form.getAttribute("data-test-send-epub-form"),
			action: form.getAttribute("action"),
			url: form.querySelector('input[name="url"]')?.getAttribute("value"),
			returnPath: form.querySelector('input[name="return"]')?.getAttribute("value"),
		}));
	}

	it("offers both actions in the menu beside Download, returning to this reader page, and keeps them off the toolbar", async () => {
		const { document, articleId } = await openReaderHarness({ ready: true, headers: BROWSER_REQUEST_HEADERS });

		const expected = [
			{
				destination: "kindle",
				action: "/send-epub?utm_source=reader&utm_medium=internal&utm_content=send-to-kindle",
				url: ARTICLE_URL,
				returnPath: `/queue/${articleId}/view`,
			},
			{
				destination: "self",
				action: "/send-epub?utm_source=reader&utm_medium=internal&utm_content=email-epub",
				url: ARTICLE_URL,
				returnPath: `/queue/${articleId}/view`,
			},
		];
		expect(sendForms(downloadsSlot(document))).toEqual([]);
		const menuSlot = document.querySelector("[data-test-menu-downloads-slot]");
		assert(menuSlot, "the menu downloads slot must render");
		expect(sendForms(menuSlot)).toEqual(expected);
	});

	it.each([
		{ query: "?platform=ios", markers: "platform=ios" },
		{ query: "?platform=android&shell=app", markers: "platform=android&shell=app" },
	])("offers both actions in the apps, each posting with the app marker and returning to the app's reader: $query", async ({ query, markers }) => {
		const { document, articleId } = await openReaderHarness({ ready: true, query, headers: BROWSER_REQUEST_HEADERS });

		expect(sendForms(document.body)).toEqual([
			{
				destination: "kindle",
				action: `/send-epub?utm_source=reader&utm_medium=internal&utm_content=send-to-kindle&${markers}`,
				url: ARTICLE_URL,
				returnPath: `/queue/${articleId}/view?${markers}`,
			},
			{
				destination: "self",
				action: `/send-epub?utm_source=reader&utm_medium=internal&utm_content=email-epub&${markers}`,
				url: ARTICLE_URL,
				returnPath: `/queue/${articleId}/view?${markers}`,
			},
		]);
	});

	it("links a refused Send to Kindle to the Account Kindle section with the app marker", async () => {
		const doc = await openReader({ ready: true, query: "?platform=android&shell=app&send-status=rejected&send-to=kindle", headers: BROWSER_REQUEST_HEADERS });

		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice must render");
		expect(Array.from(notice.querySelectorAll("a"), (link) => link.getAttribute("href"))).toEqual([
			"/account?utm_source=send-epub-notice&utm_medium=internal&utm_content=kindle-settings&platform=android&shell=app#account-section-kindle",
		]);
	});

	it("shows the outcome of a send the reader just made", async () => {
		const doc = await openReader({ ready: true, query: "?send-status=sent&send-to=self", headers: BROWSER_REQUEST_HEADERS });

		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice must render");
		expect([notice.getAttribute("data-test-alert-variant"), notice.querySelector("[data-test-alert-title]")?.textContent]).toEqual([
			"success",
			"EPUB sent",
		]);
	});

	it("offers neither action while the article has no content to download", async () => {
		const doc = await openReader({ ready: false, headers: BROWSER_REQUEST_HEADERS });

		const slot = downloadsSlot(doc);
		expect([slot.classList.contains("article-body__downloads-slot--hidden"), sendForms(slot)]).toEqual([true, []]);
	});
});
