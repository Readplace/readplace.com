import assert from "node:assert/strict";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN, type TestAppFixture } from "@packages/test-fixtures";
import { parseHTML } from "linkedom";
import { JSDOM } from "jsdom";
import request from "supertest";
import { initInMemoryReaderBook } from "../../../providers/reader-book/in-memory-reader-book";
import { loginAgent, useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { saveAccessTokenForClient } from "../../test-helpers/oauth-token";

const BOOK_URL = "https://example.com/very-long-book";
const BOOK = [
	`<h2>Chapter 1</h2><p>${"word ".repeat(210_000)}</p>`,
	"<h2>Chapter 2</h2><p>Opening line of the second chapter.</p><p>The lighthouse keeper counted every wave twice.</p><p>Last line of the second chapter.</p>",
	`<h2>Chapter 3</h2><p>First line of the third chapter.</p><p>${"word ".repeat(220_000)}</p>`,
].join("");
const LONG_OPENING = `<h2>Chapter 1</h2><p>${"word ".repeat(210_000)}</p><h2>Chapter 2</h2><p>First line of the second chapter.</p>`;
const paragraphs = (count: number) => `<p>${"word ".repeat(1_000)}</p>`.repeat(count);
const LONG_CHAPTERS = [1, 2, 3, 4].map((chapter) => `<h2>Chapter ${chapter}</h2>${paragraphs(90)}`).join("");
const LONG_FIRST_CHAPTER = `<h2>Chapter 1</h2><p>${"word ".repeat(250_000)}</p>${[2, 3].map((chapter) => `<h2>Chapter ${chapter}</h2>${paragraphs(40)}`).join("")}`;
const HUGE_BOOK = { content: BOOK, wordCount: 769_398, prepared: true };
const ALL_CHAPTERS = ["Chapter 1", "Chapter 2", "Chapter 3"];
const DOWNLOAD = { "Sec-Purpose": "prefetch" };
const APP_ORIGIN = new URL(TEST_APP_ORIGIN).origin;

let fixture: TestAppFixture | undefined;
let book: ReturnType<typeof initInMemoryReaderBook> | undefined;
const counts = { whole: 0 };
const books = { prepared: true };
const activity: Parameters<RecordEngagementActivity>[0][] = [];

function current() {
	assert(fixture && book, "a test must open the book first");
	return { fixture, book };
}

const overrides = {
	readBookSection: (input) => (books.prepared ? current().book.readBookSection(input) : Promise.resolve(undefined)),
	readBookHighlightSource: (url) => current().book.readBookHighlightSource(url),
	readArticleContent: ((input) => {
		counts.whole++;
		return current().fixture.articleStore.readArticleContent(input);
	}) satisfies ReadArticleContent,
} satisfies Parameters<typeof useTestServer>[0];
const useApp = useTestServer(overrides);
const useSmallResponses = useTestServer({ ...overrides, readerSectionThresholdBytes: 1_500_000 });

type Agent = Awaited<ReturnType<typeof loginAgent>>;

function doc(html: string): Document {
	return parseHTML(html).document;
}

async function openBook(input: { content: string; wordCount: number; prepared: boolean; tooLargeForOneResponse?: boolean }) {
	const opened = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	opened.engagementStarter.recordEngagementActivity = async (event) => {
		activity.push(event);
	};
	fixture = opened;
	book = initInMemoryReaderBook({
		readContent: opened.articleStore.readContent,
		readCanonicalSnapshot: opened.articleStore.readCanonicalSnapshot,
		appOrigin: TEST_APP_ORIGIN,
	});
	books.prepared = input.prepared;
	const harness = (input.tooLargeForOneResponse ? useSmallResponses : useApp)(opened);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	await opened.articleStore.saveArticle({
		userId: user.userId,
		url: BOOK_URL,
		metadata: { title: "Very Long Book", siteName: "example.com", excerpt: "Blurb.", wordCount: input.wordCount },
		estimatedReadTime: MinutesSchema.parse(3_000),
		provenance: { kind: "web" },
		savedAt: new Date("2026-12-01T01:02:03.000Z"),
		saveTrigger: "manual",
	});
	await opened.articleStore.writeContent({ url: BOOK_URL, content: input.content });
	await opened.articleCrawl.markCrawlReady({ url: BOOK_URL });
	await opened.articleStore.setCrawlVersions({ url: BOOK_URL, versions: [{ crawledAtMinute: "2026-12-01T01:02Z" }] });
	counts.whole = 0;
	activity.splice(0);
	const viewedAt = async () => (await opened.articleStore.findArticleById(ReaderArticleHashId.from(BOOK_URL), user.userId))?.viewedAt;
	return { agent, harness, userId: user.userId, articleId: ReaderArticleHashId.from(BOOK_URL).value, viewedAt };
}

const readerPath = (articleId: string) => `/queue/${articleId}/view`;
const appPath = (input: { articleId: string; platform: string }) => `${readerPath(input.articleId)}?platform=${input.platform}`;
const appSectionPath = (input: { articleId: string; platform: string; section: number }) => `${appPath(input)}&section=${input.section}`;

function addressOf(href: string) {
	const address = new URL(href, TEST_APP_ORIGIN);
	return { origin: address.origin, path: address.pathname, query: [...address.searchParams] };
}

function requestPathOf(href: string): string {
	const address = new URL(href, TEST_APP_ORIGIN);
	return `${address.pathname}${address.search}`;
}

function chapterHeadings(page: Document): string[] {
	return Array.from(page.querySelectorAll("[data-test-reader-content] h2"), (heading) => String(heading.textContent));
}

function sectionsOf(page: Document): (string | null)[] {
	return Array.from(page.querySelectorAll("[data-book-page]"), (section) => section.getAttribute("data-book-page"));
}

function selectionOn(page: Document, input: { from: string; to: string }) {
	const content = page.querySelector(".article-body__content");
	assert(content, "the reader must render its content");
	const { text } = normaliseText(collectTextChunks<Node>(content));
	const start = text.indexOf(input.from);
	const end = text.indexOf(input.to) + input.to.length;
	assert(start >= 0 && end > start, "the selection must be on the page");
	return { exact: text.slice(start, end), start: String(start), end: String(end), origin: "mouse" };
}

async function highlightOnTheWeb(agent: Agent, input: { articleId: string; section: number; from: string; to: string }) {
	const page = doc((await agent.get(`${readerPath(input.articleId)}?section=${input.section}`)).text);
	const action = page.querySelector("[data-test-highlight-create-form]")?.getAttribute("action");
	assert(action, "the reader must render the highlight create form");
	const created = await agent.post(action).type("form").send(selectionOn(page, input));
	assert.equal(created.status, 303);
}

describe("The apps open a huge book one section at a time", () => {
	it("redirects an iPhone live open of the book address to its first section without reading the whole document", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(302);

		expect(addressOf(String(live.headers.location))).toEqual({
			origin: APP_ORIGIN,
			path: readerPath(articleId),
			query: [["platform", "ios"], ["section", "1"]],
		});
		expect(live.headers["cache-control"]).toBeUndefined();
		expect(live.headers.expires).toBeUndefined();
		expect(counts.whole).toBe(0);
	}, 60000);

	const STOPPED = { words: "The lighthouse keeper counted every wave twice.", block: 2, within: 10 };

	it("redirects an iPhone live open to the stored page", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		await agent.post(`/queue/${articleId}/place`).type("form").send({ ...STOPPED, part: 2, parts: 3 }).expect(204);

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(302);
		const page = doc((await agent.get(String(live.headers.location)).expect(200)).text);

		expect(addressOf(String(live.headers.location))).toEqual({
			origin: APP_ORIGIN,
			path: readerPath(articleId),
			query: [["platform", "ios"], ["section", "2"]],
		});
		expect(chapterHeadings(page)).toEqual(["Chapter 2"]);
		expect(page.querySelector("[data-test-reading-place] input[name='words']")?.getAttribute("value")).toBe(STOPPED.words);
		expect(counts.whole).toBe(0);
	}, 60000);

	it.each([
		{ title: "an address with a time", query: "&t=90", place: { ...STOPPED, part: 2, parts: 3 } },
		{ title: "a place without the page fields", query: "", place: STOPPED },
	])("redirects an iPhone live open to the first section for $title", async ({ query, place }) => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		await agent.post(`/queue/${articleId}/place`).type("form").send(place).expect(204);

		const live = await agent.get(`${appPath({ articleId, platform: "ios" })}${query}`).expect(302);

		expect(new URL(String(live.headers.location), TEST_APP_ORIGIN).searchParams.get("section")).toBe("1");
	}, 60000);

	it("serves only the first section where the redirect lands, and answers every section address itself", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(302);

		const page = await agent.get(String(live.headers.location)).expect(200);
		const second = await agent.get(appSectionPath({ articleId, platform: "ios", section: 2 })).expect(200);

		expect(page.headers["x-readplace-section"]).toBe("1");
		expect(page.headers["cache-control"]).toBe("private, no-cache");
		expect(chapterHeadings(doc(page.text))).toEqual(["Chapter 1"]);
		expect(chapterHeadings(doc(second.text))).toEqual(["Chapter 2"]);
	}, 60000);

	it("keeps the whole book for an iPhone download of the book address", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);

		const download = await agent.get(appPath({ articleId, platform: "ios" })).set(DOWNLOAD).expect(200);

		expect(chapterHeadings(doc(download.text))).toEqual(ALL_CHAPTERS);
		expect(download.headers["cache-control"]).toBe("private, no-cache");
		expect(download.headers.etag).toEqual(expect.any(String));
		expect(String(download.headers.vary)).not.toMatch(/cookie|sec-purpose/i);
	}, 60000);

	it("redirects a live open that carries the download's ETag instead of answering 304", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		const download = await agent.get(appPath({ articleId, platform: "ios" })).set(DOWNLOAD).expect(200);

		const live = await agent.get(appPath({ articleId, platform: "ios" })).set("If-None-Match", String(download.headers.etag)).expect(302);

		expect(addressOf(String(live.headers.location)).query).toEqual([["platform", "ios"], ["section", "1"]]);
	}, 60000);

	it("keeps the whole book for an Android live open of the book address", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);

		const live = await agent.get(appPath({ articleId, platform: "android" })).expect(200);

		expect(chapterHeadings(doc(live.text))).toEqual(ALL_CHAPTERS);
	}, 60000);

	it("keeps the whole book for an Android download of the book address", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);

		const download = await agent.get(appPath({ articleId, platform: "android" })).set(DOWNLOAD).expect(200);

		expect(chapterHeadings(doc(download.text))).toEqual(ALL_CHAPTERS);
	}, 60000);

	it("answers a live open of a short article at its address", async () => {
		const { agent, articleId } = await openBook({ content: "<h2>Chapter 1</h2><p>One.</p><h2>Chapter 2</h2><p>Two.</p>", wordCount: 4, prepared: true });

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(200);

		expect(chapterHeadings(doc(live.text))).toEqual(["Chapter 1", "Chapter 2"]);
	}, 60000);

	it("keeps the whole book for an iPhone live open when its first section holds most of the text", async () => {
		const { agent, articleId } = await openBook({ ...HUGE_BOOK, content: LONG_OPENING });

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(200);

		expect(chapterHeadings(doc(live.text))).toEqual(["Chapter 1", "Chapter 2"]);
	}, 60000);

	it("answers a live open with the whole book when the book has no prepared section, and never redirects a section address", async () => {
		const { agent, articleId } = await openBook({ ...HUGE_BOOK, prepared: false });

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(200);
		const section = await agent.get(appSectionPath({ articleId, platform: "ios", section: 2 })).expect(200);

		expect(chapterHeadings(doc(live.text))).toEqual(ALL_CHAPTERS);
		expect(chapterHeadings(doc(section.text))).toEqual(ALL_CHAPTERS);
	}, 60000);

	describe("when the book is too large for one response", () => {
		const TOO_LARGE = { ...HUGE_BOOK, content: LONG_CHAPTERS, tooLargeForOneResponse: true };

		async function followedFrom(input: { platform: string; headers: Record<string, string>; content: string }) {
			const { agent, articleId } = await openBook({ ...TOO_LARGE, content: input.content });
			const opened = doc((await agent.get(appPath({ articleId, platform: input.platform })).set(input.headers).expect(200)).text);
			const contents = Array.from(opened.querySelectorAll(".table-of-contents__link"), (link) => String(link.getAttribute("href")));
			const link = contents.find((href) => href.includes("chapter-3"));
			assert(link, "the contents list must offer the third chapter");
			const followed = doc((await agent.get(requestPathOf(link)).expect(200)).text);
			return { opened: chapterHeadings(opened), followed: chapterHeadings(followed) };
		}

		it.each([
			{ from: "an Android open", platform: "android", headers: {}, content: LONG_CHAPTERS },
			{ from: "an iPhone download", platform: "ios", headers: DOWNLOAD, content: LONG_CHAPTERS },
			{ from: "an iPhone open of a book whose first section holds most of the text", platform: "ios", headers: {}, content: LONG_FIRST_CHAPTER },
		])("opens the chapter the contents list names from $from", async ({ platform, headers, content }) => {
			expect(await followedFrom({ platform, headers, content })).toEqual({ opened: ["Chapter 1"], followed: ["Chapter 3"] });
		}, 60000);

		it("downloads the section that a live iPhone open lands on", async () => {
			const { agent, articleId } = await openBook(TOO_LARGE);
			const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(302);
			const landed = doc((await agent.get(String(live.headers.location)).expect(200)).text);

			const download = doc((await agent.get(appPath({ articleId, platform: "ios" })).set(DOWNLOAD).expect(200)).text);

			expect(sectionsOf(download)).toEqual(["1"]);
			expect(download.querySelector(".article-body__content")?.textContent).toBe(landed.querySelector(".article-body__content")?.textContent);
		}, 60000);
	});

	it("appends only the next section when the reader scrolls past a section", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		const page = doc((await agent.get(appSectionPath({ articleId, platform: "ios", section: 1 })).expect(200)).text);
		const continuation = page.querySelector("[data-book-continue]");
		assert(continuation, "a section before the last must ask for the next one");
		const headers = JSON.parse(String(continuation.getAttribute("hx-headers")));

		const next = await agent.get(String(continuation.getAttribute("hx-get"))).set(headers).set("HX-Request", "true").expect(200);

		expect(headers).toMatchObject({ Purpose: "prefetch" });
		expect(Array.from(doc(next.text).querySelectorAll("[data-book-page] h2"), (heading) => heading.textContent)).toEqual(["Chapter 2"]);
	}, 60000);

	it("records one view and one reader open, both on the section the redirect lands on", async () => {
		const { agent, articleId, viewedAt } = await openBook(HUGE_BOOK);

		const live = await agent.get(appPath({ articleId, platform: "ios" })).expect(302);
		const afterRedirect = { activity: [...activity], viewedAt: await viewedAt() };
		await agent.get(String(live.headers.location)).expect(200);

		expect(afterRedirect).toEqual({ activity: [], viewedAt: undefined });
		expect(activity.map((event) => event.kind)).toEqual(["reader-open"]);
		expect(await viewedAt()).toEqual(expect.any(Date));
	}, 60000);

	it("keeps every link to another section, the highlight jump included, inside the app", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);
		await highlightOnTheWeb(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });
		const page = doc((await agent.get(appSectionPath({ articleId, platform: "ios", section: 1 })).expect(200)).text);
		const jump = page.querySelector("[data-test-action='highlight-jump']")?.getAttribute("href");
		assert(jump, "the highlights rail must offer a jump to the highlight");
		const links = Array.from(page.querySelectorAll("a[href]")).filter((link) => {
			const section = new URL(String(link.getAttribute("href")), TEST_APP_ORIGIN).searchParams.get("section");
			return section !== null && section !== "1";
		});

		expect(new URL(jump, TEST_APP_ORIGIN).searchParams.get("section")).toBe("2");
		expect(links.map((link) => link.getAttribute("href"))).toContain(jump);
		for (const link of links) {
			const href = String(link.getAttribute("href"));
			const followed = await agent.get(requestPathOf(href)).set("HX-Request", "true");
			expect({
				href,
				boosted: link.closest("[hx-boost]")?.getAttribute("hx-boost"),
				platform: new URL(href, TEST_APP_ORIGIN).searchParams.get("platform"),
				status: followed.status,
			}).toEqual({ href, boosted: "true", platform: "ios", status: 200 });
		}
	}, 60000);

	it("gives the apps a read link to the book address", async () => {
		const { articleId, harness, userId } = await openBook(HUGE_BOOK);
		const token = await saveAccessTokenForClient(harness, { userId, clientId: "ios-app" });

		const listing = await request(harness.server).get("/queue").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).expect(200);
		const read = listing.body.entities[0].links.find((link: { rel: string[] }) => link.rel.includes("read")).href;

		expect(addressOf(read).path).toBe(readerPath(articleId));
		expect(addressOf(read).query.map(([name]) => name)).toEqual([]);
	}, 60000);

	it("leaves the web open, the web prefetch and the web offline copy as they are", async () => {
		const { agent, articleId } = await openBook(HUGE_BOOK);

		const opened = await agent.get(readerPath(articleId)).expect(200);
		const prefetched = await agent.get(readerPath(articleId)).set(DOWNLOAD).expect(200);
		const offline = await agent.get(readerPath(articleId)).set("X-Readplace-Offline", "1").expect(200);

		expect([opened, prefetched].map((response) => ({ section: response.headers["x-readplace-section"], chapters: chapterHeadings(doc(response.text)) })))
			.toEqual([{ section: "1", chapters: ["Chapter 1"] }, { section: "1", chapters: ["Chapter 1"] }]);
		expect(chapterHeadings(doc(offline.text))).toEqual(ALL_CHAPTERS);
	}, 60000);
});

describe("The highlights and article history panel of a book", () => {
	function panelOn(page: Document) {
		const layout = page.querySelector(".reading-layout");
		const rail = page.querySelector("[data-test-reader-rail]");
		assert(layout && rail, "the reader must render its rail");
		return {
			book: layout.classList.contains("reading-layout--book"),
			panel: rail.getAttribute("data-book-panel"),
			parts: rail.querySelectorAll("template[data-book-panel-part]").length,
			buttons: page.querySelectorAll('[data-test-action="book-panel-open"]').length,
			history: page.querySelectorAll("[data-test-article-history]").length,
			removals: page.querySelectorAll("[data-test-article-history-remove]").length,
		};
	}
	const PANELLED = { book: true, panel: "book-panel", parts: 2, buttons: 1, history: 1, removals: 0 };
	const PLAIN = { book: false, panel: null, parts: 0, buttons: 0, history: 0, removals: 0 };

	it.each(["ios", "android"])("reaches the %s app with its history and no removal controls", async (platform) => {
		const { agent, articleId } = await openBook({ content: "<p>One short chapter.</p>", wordCount: 100_000, prepared: true });

		expect(panelOn(doc((await agent.get(appPath({ articleId, platform })).expect(200)).text))).toEqual(PANELLED);
	});

	it("is on the web reader of a book", async () => {
		const { agent, articleId } = await openBook({ content: "<p>One short chapter.</p>", wordCount: 100_000, prepared: true });

		expect(panelOn(doc((await agent.get(readerPath(articleId)).expect(200)).text))).toMatchObject({ book: true, parts: 2, buttons: 1, history: 1 });
	});

	it("leaves a shorter article in the app as it was", async () => {
		const { agent, articleId } = await openBook({ content: "<p>One short chapter.</p>", wordCount: 99_999, prepared: true });

		expect(panelOn(doc((await agent.get(appPath({ articleId, platform: "ios" })).expect(200)).text))).toEqual(PLAIN);
	});

	it("tells the Android app when a book's panel opens and closes, and only there", async () => {
		const { agent, articleId } = await openBook({ content: "<p>One short chapter.</p>", wordCount: 100_000, prepared: true });
		const posted: string[] = [];
		const { window } = new JSDOM((await agent.get(appPath({ articleId, platform: "android" })).expect(200)).text, {
			runScripts: "dangerously",
			beforeParse: (page) => Object.assign(page, { ReadplaceReader: { postMessage: (json: string) => posted.push(json) } }),
		});
		const rail = window.document.querySelector("[data-test-reader-rail]");
		const history = window.document.querySelector("[data-test-article-history]");
		assert(rail && history, "the reader must render its rail and history");

		history.dispatchEvent(Object.assign(new window.Event("toggle"), { newState: "open" }));
		for (const newState of ["open", "closed"]) rail.dispatchEvent(Object.assign(new window.Event("toggle"), { newState }));

		expect(posted.map((json) => JSON.parse(json))).toEqual([{ type: "bookPanelOpened" }, { type: "bookPanelClosed" }]);

		posted.length = 0;
		rail.dispatchEvent(Object.assign(new window.Event("toggle"), { newState: "open" }));
		Object.assign(window.document, { querySelector: () => null });
		for (const _settle of ["the swap that dropped the open panel", "a later one"]) window.document.body.dispatchEvent(new window.Event("htmx:afterSettle", { bubbles: true }));

		expect(posted.map((json) => JSON.parse(json))).toEqual([{ type: "bookPanelOpened" }, { type: "bookPanelClosed" }]);
		window.close();
	});
});
