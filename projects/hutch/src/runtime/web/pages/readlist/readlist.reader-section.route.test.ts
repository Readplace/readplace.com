import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { MinutesSchema, ReaderArticleHashId, type ReadingPlace } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { articleBody, TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_REQUEST_HEADERS, loginAgent, useTestServer } from "../../../test-app";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "../../shared/article-body/reader-slot/section-pages";

const useApp = useTestServer();
const SMALL_THRESHOLD_BYTES = 600;
const useSmallThreshold = useTestServer({ readerSectionThresholdBytes: SMALL_THRESHOLD_BYTES });
const useBook = useTestServer({
	readBookSection: async ({ requested, place }) => {
		const current = (requested ?? place?.part) === 2 ? 2 : 1;
		const html = `<h2 id="section-${current}">Indexed ${current}</h2><p>Page ${current}</p>`;
		return {
			content: articleBody(html),
			book: { current, total: 2, wholeBytes: 120, html, revision: "stable", anchors: [["section-1", 1], ["section-2", 2]],
				outlineHtml: '<h2 id="section-1">Indexed 1</h2><h2 id="section-2">Indexed 2</h2>' },
		};
	},
});

type Harness = ReturnType<typeof useApp>;

const LONG_BODY = `<h2>Chapter 1</h2><p>One</p><h2>Chapter 2</h2><p>Two</p><h2>Chapter 3</h2><p>${"word ".repeat(Math.ceil(READER_SECTION_PAGE_THRESHOLD_BYTES / 5))}</p>`;
const LONG_BODY_OF_FEW_WORDS = `<h2>Chapter 1</h2><p>One</p><h2>Chapter 2</h2><p>Two</p><h2>Chapter 3</h2><p><a href="https://example.com/${"a".repeat(SMALL_THRESHOLD_BYTES)}">Three</a></p>`;
const SHORT_BODY = "<h2>Chapter 1</h2><p>One</p><h2>Chapter 2</h2><p>Two</p>";

async function ownerWith(input: { body: string; readlist?: string; pending?: boolean; book?: boolean; smallThreshold?: boolean }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = (input.book ? useBook : input.smallThreshold ? useSmallThreshold : useApp)(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	const url = "https://example.com/long-post";
	await saveFor({ harness, userId: user.userId, url, readlist: input.readlist, wordCount: input.book ? 769398 : 3 });
	await harness.articleStore.writeContent({ url, content: input.body });
	if (input.pending === true) {
		await harness.articleCrawl.markCrawlPending({ url, measured: false, meteredLegs: "run" });
	} else {
		await harness.articleCrawl.markCrawlReady({ url });
	}
	const id = ReaderArticleHashId.from(url).value;
	const savePlace = async (place: ReadingPlace) => {
		await agent.post(`/queue/${id}/place`).type("form").send(place).expect(204);
	};
	const startSummary = () => fixture.summary.markSummaryPending({ url });
	return { agent, id, savePlace, startSummary,
		findArticle: () => harness.articleStore.findArticleById(ReaderArticleHashId.from(url), user.userId), markReady: () => harness.articleCrawl.markCrawlReady({ url }) };
}

async function saveFor(input: { harness: Harness; userId: UserId; url: string; readlist: string | undefined; wordCount: number }) {
	const article = {
		userId: input.userId,
		url: input.url,
		metadata: { title: "Long Post", siteName: "example.com", excerpt: "Blurb.", wordCount: input.wordCount },
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" as const },
		savedAt: new Date("2026-09-30T01:02:03.000Z"),
		saveTrigger: "manual" as const,
	};
	await input.harness.articleStore.saveArticle(article);
	if (input.readlist === undefined) return;
	const slug = ReadlistSlugSchema.parse(input.readlist);
	await input.harness.articleStore.createReadlistDefinition({
		userId: input.userId,
		slug,
		label: "Work",
		createdAt: new Date("2026-09-30T00:00:00.000Z"),
	});
	await input.harness.articleStore.saveReadlistArticle({ ...article, readlist: slug });
}

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

function chapterHeadings(doc: Document): string[] {
	return Array.from(doc.querySelectorAll("[data-test-reader-content] h2"), (heading) => String(heading.textContent));
}

function nextLink(doc: Document): Element {
	const next = doc.querySelector("[data-test-section-next]");
	assert(next, "a page before the last must link to the next page");
	return next;
}

describe("Owner reader sections (GET /queue/:id/view?section=N)", () => {
	it("opens a prepared page with the full outline, preserving complete offline and native reads", async () => {
		const { agent, id } = await ownerWith({ body: SHORT_BODY, book: true });
		const path = `/queue/${id}/view`;
		const first = await agent.get(path).expect(200);
		expect(first.headers["x-readplace-section"]).toBe("1");
		expect(first.headers.vary).toContain("X-Readplace-Offline");
		const doc = parse(first.text);
		expect(chapterHeadings(doc)).toEqual(["Indexed 1"]);
		expect(doc.querySelector('[data-test-toc-page="2"]')?.getAttribute("href")).toContain("section=2");
		const next = await agent.get(String(nextLink(doc).getAttribute("href"))).expect(200);
		expect(chapterHeadings(parse(next.text))).toEqual(["Indexed 2"]);
		const offline = await agent.get(path).set("X-Readplace-Offline", "1").expect(200);
		expect(offline.headers["x-readplace-section"]).toBeUndefined();
		expect(chapterHeadings(parse(offline.text))).toEqual(["Chapter 1", "Chapter 2"]);
		expect(chapterHeadings(parse((await agent.get(`${path}?platform=ios`)).text))).toEqual(["Chapter 1", "Chapter 2"]);
	});

	it("appends only the next prepared section without recording a second open", async () => {
		const { agent, id, findArticle } = await ownerWith({ body: SHORT_BODY, book: true });
		const first = await agent.get(`/queue/${id}/view`).set("Purpose", "prefetch").expect(200);
		const doc = parse(first.text);
		expect(first.headers.vary).toContain("X-Readplace-Continue");
		expect(doc.querySelector('[data-book-page="1"]')?.textContent).toContain("Indexed 1");
		const request = doc.querySelector("[data-book-continue]");
		assert(request);
		const next = String(nextLink(doc).getAttribute("href"));
		expect(request.getAttribute("hx-get")).toEqual(next);
		expect(request.getAttribute("hx-swap")).toBe("beforeend show:none");
		const headers = JSON.parse(String(request.getAttribute("hx-headers")));
		expect(headers).toMatchObject({ "X-Readplace-Continue": "stable", Purpose: "prefetch" });
		const response = await agent.get(next).set(headers).set("HX-Request", "true").expect(200);
		expect(response.headers["cache-control"]).toContain("no-store");
		expect(response.headers["x-readplace-section"]).toBe("1");
		const fragment = parse(response.text);
		expect(fragment.querySelector("main, [data-book-continue], [data-test-reader-slot]")).toBeNull();
		expect(fragment.querySelector('[data-book-page="2"]')?.textContent).toContain("Indexed 2");
		expect(fragment.querySelector("[data-test-section-pager]")?.getAttribute("hx-swap-oob")).toBe(
			`outerHTML:#${doc.querySelector("[data-test-section-pager]")?.id}`,
		);
		expect((await findArticle())?.viewedAt).toBeUndefined();
	});

	const PLACE: ReadingPlace = { words: "Where the reader stopped", block: 1, within: 0 };
	const sectionIn = (address: string | null | undefined) => new URL(String(address), TEST_APP_ORIGIN).searchParams.get("section");

	it.each([
		{ surface: "the web reader", query: "", book: true, chapters: ["Indexed 2"], place: { part: 2, parts: 2 } },
		{ surface: "the app reader of a book without prepared pages", query: "?platform=ios", book: false, chapters: ["Chapter 2"], place: { part: 2, parts: 3 } },
		{ surface: "the app reader by the heading, once the pages changed", query: "?platform=ios", book: false, chapters: ["Chapter 2"], place: { heading: "section-chapter-2", part: 1, parts: 9 } },
	])("opens a book at the stored page in $surface", async ({ query, book, chapters, place }) => {
		const { agent, id, savePlace, startSummary } = await ownerWith({ body: LONG_BODY, book });
		await savePlace({ ...PLACE, ...place });
		await startSummary();

		const doc = parse((await agent.get(`/queue/${id}/view${query}`).expect(200)).text);

		expect(chapterHeadings(doc)).toEqual(chapters);
		expect(sectionIn(doc.querySelector("[data-test-highlight-create-form]")?.getAttribute("action"))).toBe("2");
		const polls = Array.from(doc.querySelectorAll("[hx-get*='/summary']"), (slot) => sectionIn(slot.getAttribute("hx-get")));
		expect(polls).toEqual(["2"]);
	});

	it.each([
		{ title: "opens page 1 for a place without the page fields", query: "", place: {} },
		{ title: "?section=1 beats the place", query: "?section=1", place: { part: 2, parts: 3 } },
		{ title: "a note in the address beats the place", query: "?note=1", place: { part: 2, parts: 3 } },
		{ title: "a time in the address beats the place", query: "?t=90", place: { part: 2, parts: 3 } },
	])("$title", async ({ query, place }) => {
		for (const book of [true, false]) {
			const { agent, id, savePlace } = await ownerWith({ body: LONG_BODY, book });
			await savePlace({ ...PLACE, ...place });

			const doc = parse((await agent.get(`/queue/${id}/view${query}`).expect(200)).text);

			expect(doc.querySelector("[data-test-section-pager]")?.getAttribute("data-section-current")).toBe("1");
		}
	});

	it("marks a highlight on the stored page of a book without prepared pages", async () => {
		const { agent, id, savePlace } = await ownerWith({ body: LONG_BODY_OF_FEW_WORDS, smallThreshold: true });
		const second = parse((await agent.get(`/queue/${id}/view?section=2`).expect(200)).text);
		const action = second.querySelector("[data-test-highlight-create-form]")?.getAttribute("action");
		assert(action, "the page offers the highlight form");
		const start = "Chapter 2 ".length;
		const created = await agent.post(action).type("form").send({ exact: "Two", start: String(start), end: String(start + 3), origin: "mouse" });
		expect(created.status).toBe(303);
		await savePlace({ ...PLACE, part: 2, parts: 3 });

		const doc = parse((await agent.get(`/queue/${id}/view`).expect(200)).text);

		expect(chapterHeadings(doc)).toEqual(["Chapter 2"]);
		expect(Array.from(doc.querySelectorAll("mark.article-highlight"), (mark) => mark.textContent)).toEqual(["Two"]);
	});

	it("opens an article that lost its text, whatever page its place names", async () => {
		const { agent, id, savePlace } = await ownerWith({ body: "" });
		await savePlace({ ...PLACE, part: 2, parts: 3 });

		const doc = parse((await agent.get(`/queue/${id}/view`).expect(200)).text);

		expect(doc.querySelector("[data-test-reading-place] input[name='words']")?.getAttribute("value")).toBe(PLACE.words);
	});

	it("opens a short article whole, whatever page its place names", async () => {
		const { agent, id, savePlace } = await ownerWith({ body: SHORT_BODY });
		await savePlace({ ...PLACE, part: 2, parts: 3 });

		const doc = parse((await agent.get(`/queue/${id}/view`).expect(200)).text);

		expect(chapterHeadings(doc)).toEqual(["Chapter 1", "Chapter 2"]);
	});

	it("leaves the link in place on a stale or unavailable continuation", async () => {
		const { agent, id } = await ownerWith({ body: SHORT_BODY, book: true });
		const path = `/queue/${id}/view?section=`;
		const headers = { "HX-Request": "true", "X-Readplace-Continue": "stable" };
		await agent.get(`${path}2`).set(headers).set("X-Readplace-Continue", "outdated").expect(204);
		await agent.get(`${path}2`).set(headers).set("X-Readplace-Offline", "1").expect(204);
		await agent.get(`${path}3`).set(headers).expect(204);
		await agent.get("/queue/invalid/view?section=2").set(headers).expect(204);
		const plain = await agent.get(`${path}2`).set("X-Readplace-Continue", "stable").expect(200);
		expect(parse(plain.text).querySelector("main")).not.toBeNull();
	});

	it("creates a highlight through the whole document when a prepared book has no prepared text", async () => {
		const { agent, id } = await ownerWith({ body: SHORT_BODY, book: true });
		const page = parse((await agent.get(`/queue/${id}/view`).expect(200)).text);
		const action = page.querySelector("[data-test-highlight-create-form]")?.getAttribute("action");
		assert(action, "the prepared page offers the highlight form");
		const created = await agent.post(action).type("form").send({ exact: "One", start: "10", end: "13", origin: "mouse" });
		expect(created.status).toBe(303);
		expect(created.headers.location).toMatch(/#highlight-/);
	});

	it("shows the requested chapter and the pager for a long body", async () => {
		const { agent, id } = await ownerWith({ body: LONG_BODY });

		const response = await agent.get(`/queue/${id}/view?section=2`);

		expect(response.status).toBe(200);
		const doc = parse(response.text);
		expect(chapterHeadings(doc)).toEqual(["Chapter 2"]);
		expect(doc.querySelector("[data-test-section-pager]")?.getAttribute("data-section-current")).toBe("2");
	});

	it("ignores ?section on a short body", async () => {
		const { agent, id } = await ownerWith({ body: SHORT_BODY });

		const doc = parse((await agent.get(`/queue/${id}/view?section=2`)).text);

		expect(chapterHeadings(doc)).toEqual(["Chapter 1", "Chapter 2"]);
		expect(doc.querySelector("[data-test-section-pager]")).toBeNull();
	});

	it("keeps the app platform on the app reader's next link, boosted into main", async () => {
		const { agent, id } = await ownerWith({ body: LONG_BODY });

		const doc = parse((await agent.get(`/queue/${id}/view?platform=ios`)).text);

		const next = nextLink(doc);
		const href = new URL(String(next.getAttribute("href")), TEST_APP_ORIGIN);
		expect(doc.querySelector(".header")).toBeNull();
		expect({
			platform: href.searchParams.get("platform"),
			section: href.searchParams.get("section"),
			boost: next.getAttribute("hx-boost"),
			target: next.getAttribute("hx-target"),
			select: next.getAttribute("hx-select"),
		}).toEqual({ platform: "ios", section: "2", boost: "true", target: "main", select: "main" });
	});

	it("keeps a non-default readlist on the next link and the table of contents, and that next link opens chapter 2", async () => {
		const { agent, id } = await ownerWith({ body: LONG_BODY, readlist: "work" });

		const doc = parse((await agent.get(`/queue/${id}/view?queue=work`)).text);
		const nextHref = String(nextLink(doc).getAttribute("href"));
		const crossPageRows = Array.from(doc.querySelectorAll('[data-test-toc-page]:not([data-test-toc-page="1"])'), (row) =>
			String(row.getAttribute("href")),
		);
		const followed = await agent.get(nextHref);

		expect(new URL(nextHref, TEST_APP_ORIGIN).searchParams.get("queue")).toBe("work");
		expect(crossPageRows).toHaveLength(2);
		expect(crossPageRows.every((href) => new URL(href, TEST_APP_ORIGIN).searchParams.get("queue") === "work")).toBe(true);
		expect(followed.status).toBe(200);
		expect(chapterHeadings(parse(followed.text))).toEqual(["Chapter 2"]);
	});

	it("renders the requested chapter in the reader poll", async () => {
		const { agent, id } = await ownerWith({ body: LONG_BODY });

		const response = await agent.get(`/queue/${id}/reader?poll=1&section=2`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(chapterHeadings(parse(`<body>${response.text}</body>`))).toEqual(["Chapter 2"]);
	});

	it("keeps a non-default readlist on the reader poll URL, and the poll's next link once the body is ready", async () => {
		const { agent, id, markReady } = await ownerWith({ body: LONG_BODY, readlist: "work", pending: true });
		const pendingDoc = parse((await agent.get(`/queue/${id}/view?queue=work`)).text);
		const pollUrl = pendingDoc.querySelector("[data-test-reader-slot][hx-get]")?.getAttribute("hx-get");
		assert(pollUrl, "a pending reader must poll for its body");
		await markReady();

		const response = await agent.get(pollUrl).set(BROWSER_REQUEST_HEADERS);
		const nextHref = String(nextLink(parse(`<body>${response.text}</body>`)).getAttribute("href"));

		expect(new URL(pollUrl, TEST_APP_ORIGIN).searchParams.get("queue")).toBe("work");
		expect(new URL(nextHref, TEST_APP_ORIGIN).searchParams.get("queue")).toBe("work");
	});
});
