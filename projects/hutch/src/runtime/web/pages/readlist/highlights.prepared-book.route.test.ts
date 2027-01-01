import assert from "node:assert/strict";
import { ARTICLE_HIGHLIGHT_ID_PREFIX, MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN, type TestAppFixture } from "@packages/test-fixtures";
import { parseHTML } from "linkedom";
import { initInMemoryReaderBook } from "../../../providers/reader-book/in-memory-reader-book";
import { loginAgent, useTestServer } from "../../../test-app";

const URL = "https://example.com/very-long-book";
const SENTENCE = "The lighthouse keeper counted every wave twice.";
const BOOK = [
	`<h2>Chapter 1</h2><p>${"word ".repeat(210_000)}</p>`,
	`<h2>Chapter 2</h2><p>Opening line of the second chapter.</p><p>${SENTENCE}</p><p>Last line of the second chapter.</p>`,
	"<h2>Chapter 3</h2><p>First line of the third chapter.</p>",
].join("");

let fixture: TestAppFixture | undefined;
let book: ReturnType<typeof initInMemoryReaderBook> | undefined;
const counts = { whole: 0, text: 0 };
const viewed: string[] = [];

function current() {
	assert(fixture && book, "a test must open the book first");
	return { fixture, book };
}

const useApp = useTestServer({
	readBookSection: (input) => current().book.readBookSection(input),
	readBookHighlightSource: (url) => {
		counts.text++;
		return current().book.readBookHighlightSource(url);
	},
	readArticleContent: ((input) => {
		counts.whole++;
		return current().fixture.articleStore.readArticleContent(input);
	}) satisfies ReadArticleContent,
});

type Agent = Awaited<ReturnType<typeof loginAgent>>;

function doc(html: string): Document {
	return parseHTML(html).document;
}

async function openBook(): Promise<{ agent: Agent; articleId: string }> {
	fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const { markArticleViewed, markReadlistArticleViewed } = fixture.articleStore;
	fixture.articleStore.markArticleViewed = async (input) => {
		viewed.push(input.url);
		return markArticleViewed(input);
	};
	fixture.articleStore.markReadlistArticleViewed = async (input) => {
		viewed.push(input.url);
		return markReadlistArticleViewed(input);
	};
	book = initInMemoryReaderBook({
		readContent: fixture.articleStore.readContent,
		readCanonicalSnapshot: fixture.articleStore.readCanonicalSnapshot,
		appOrigin: TEST_APP_ORIGIN,
	});
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	await fixture.articleStore.saveArticle({
		userId: user.userId,
		url: URL,
		metadata: { title: "Very Long Book", siteName: "example.com", excerpt: "Blurb.", wordCount: 769_398 },
		estimatedReadTime: MinutesSchema.parse(3_000),
		provenance: { kind: "web" },
		savedAt: new Date("2026-12-01T01:02:03.000Z"),
		saveTrigger: "manual",
	});
	await fixture.articleStore.writeContent({ url: URL, content: BOOK });
	await fixture.articleCrawl.markCrawlReady({ url: URL });
	counts.whole = 0;
	counts.text = 0;
	viewed.length = 0;
	return { agent, articleId: ReaderArticleHashId.from(URL).value };
}

const sectionPath = (articleId: string, section: number) => `/queue/${articleId}/view?section=${section}`;

function selectionOn(page: Document, input: { from: string; to: string }) {
	const content = page.querySelector(".article-body__content");
	assert(content, "the reader must render its content");
	const { text } = normaliseText(collectTextChunks<Node>(content));
	const start = text.indexOf(input.from);
	const end = text.indexOf(input.to) + input.to.length;
	assert(start >= 0 && end > start, "the selection must be on the page");
	return { exact: text.slice(start, end), start: String(start), end: String(end), origin: "mouse" };
}

function createActionOf(page: Document): string {
	const action = page.querySelector("[data-test-highlight-create-form]")?.getAttribute("action");
	assert(action, "the reader must render the highlight create form");
	return action;
}

function highlightIdFrom(location: string): string {
	const marker = `#${ARTICLE_HIGHLIGHT_ID_PREFIX}`;
	return location.slice(location.indexOf(marker) + marker.length);
}

function marksOf(page: Document) {
	return Array.from(page.querySelectorAll("mark.article-highlight"), (mark) => ({
		text: mark.textContent,
		id: mark.getAttribute("id"),
		highlight: mark.getAttribute("data-highlight-id"),
		noteEnd: mark.classList.contains("article-highlight--note-end"),
	}));
}

function jumpOf(page: Document): string | null | undefined {
	return page.querySelector("[data-test-action='highlight-jump']")?.getAttribute("href");
}

async function highlight(agent: Agent, input: { articleId: string; section: number; from: string; to: string; note?: string }) {
	const page = doc((await agent.get(sectionPath(input.articleId, input.section))).text);
	const created = await agent.post(createActionOf(page)).type("form")
		.send({ ...selectionOn(page, input), ...(input.note === undefined ? {} : { note: input.note }) });
	assert.equal(created.status, 303);
	return highlightIdFrom(created.headers.location);
}

async function createReadlist(agent: Agent, label: string): Promise<string> {
	const response = await agent
		.post("/queue/queues")
		.type("form")
		.send({ label });
	const slug = new globalThis.URL(
		response.headers.location,
		TEST_APP_ORIGIN,
	).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

async function fileInto(
	agent: Agent,
	input: { articleId: string; readlist: string },
): Promise<void> {
	const response = await agent
		.post(`/queue/${input.articleId}/assign`)
		.type("form")
		.send({ queue: input.readlist, returnTo: "/queue" });
	assert.equal(response.status, 303);
}

const JUMP_TRACKING = "utm_source=highlights-page&utm_medium=internal&utm_content=jump";

describe("Highlights on a prepared book", () => {
	it("creates a highlight from the prepared text and reopens its section without reading the whole document", async () => {
		const { agent, articleId } = await openBook();
		const page = doc((await agent.get(sectionPath(articleId, 2))).text);
		expect(page.querySelector('[data-book-page="2"]')).not.toBeNull();

		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, { from: "The lighthouse", to: "twice." }));

		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		expect(created.headers.location).toBe(`${sectionPath(articleId, 2)}#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`);
		expect(counts).toEqual({ whole: 0, text: 1 });

		const reopened = doc((await agent.get(sectionPath(articleId, 2))).text);
		expect(reopened.querySelector('[data-book-page="2"]')).not.toBeNull();
		expect(marksOf(reopened)).toEqual([{ text: SENTENCE, id: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`, highlight: highlightId, noteEnd: false }]);
		expect(jumpOf(reopened)).toBe(`#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`);
		expect(counts.whole).toBe(0);
	}, 30000);

	it("marks a passage on the page the place opened", async () => {
		const { agent, articleId } = await openBook();
		await agent.post(`/queue/${articleId}/place`).type("form").send({ words: SENTENCE, block: 2, within: 0, part: 2, parts: 3 }).expect(204);
		const page = doc((await agent.get(`/queue/${articleId}/view`)).text);
		expect(page.querySelector('[data-book-page="2"]')).not.toBeNull();

		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, { from: "The lighthouse", to: "twice." }));

		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		expect(created.headers.location).toBe(`${sectionPath(articleId, 2)}#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`);
		expect(marksOf(doc((await agent.get(`/queue/${articleId}/view`)).text))).toEqual([
			{ text: SENTENCE, id: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`, highlight: highlightId, noteEnd: false },
		]);
	}, 30000);

	it("lists a highlight from another section with a link to that section and appends its marks", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });

		const first = doc((await agent.get(`/queue/${articleId}/view`)).text);
		expect(first.querySelector('[data-book-page="1"]')).not.toBeNull();
		expect(marksOf(first)).toEqual([]);
		expect(jumpOf(first)).toMatch(new RegExp(`\\?section=2.*#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}$`));

		const request = first.querySelector("[data-book-continue]");
		assert(request, "the opening section continues into the next");
		const headers = JSON.parse(String(request.getAttribute("hx-headers")));
		const appended = await agent.get(String(request.getAttribute("hx-get"))).set(headers).set("HX-Request", "true").expect(200);
		expect(marksOf(doc(appended.text))).toEqual([{ text: SENTENCE, id: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`, highlight: highlightId, noteEnd: false }]);
		expect(counts.whole).toBe(0);
	}, 30000);

	it("refuses an append whose highlights changed after the page opened", async () => {
		const { agent, articleId } = await openBook();
		const first = doc((await agent.get(`/queue/${articleId}/view`)).text);
		const request = first.querySelector("[data-book-continue]");
		assert(request);
		await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });

		const headers = JSON.parse(String(request.getAttribute("hx-headers")));
		await agent.get(String(request.getAttribute("hx-get"))).set(headers).set("HX-Request", "true").expect(204);
	}, 30000);

	it("marks a noted passage crossing into the next section once by id and ends its note where it ends", async () => {
		const { agent, articleId } = await openBook();
		const sectionTwo = doc((await agent.get(sectionPath(articleId, 2))).text);
		const sectionThree = doc((await agent.get(sectionPath(articleId, 3))).text);
		const pages = parseHTML("<!doctype html><html><body><div></div></body></html>").document;
		const content = pages.querySelector("div");
		assert(content);
		for (const page of [sectionTwo, sectionThree]) {
			const part = pages.createElement("div");
			part.innerHTML = String(page.querySelector(".article-body__content [data-book-page]")?.innerHTML);
			content.append(part);
		}
		const { text } = normaliseText(collectTextChunks<Node>(content));
		const start = text.indexOf("Last line");
		const end = text.indexOf("First line") + "First line".length;
		const created = await agent.post(createActionOf(sectionTwo)).type("form")
			.send({ exact: text.slice(start, end), start: String(start), end: String(end), origin: "mouse", note: "Crosses" });
		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		expect(created.headers.location).toContain("section=2");
		expect(counts.whole).toBe(0);

		const two = doc((await agent.get(sectionPath(articleId, 2))).text);
		const three = doc((await agent.get(sectionPath(articleId, 3))).text);
		expect(marksOf(two)).toEqual([{ text: "Last line of the second chapter.", id: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`, highlight: highlightId, noteEnd: false }]);
		expect(marksOf(three)).toEqual([
			{ text: "Chapter 3", id: null, highlight: highlightId, noteEnd: false },
			{ text: "First line", id: null, highlight: highlightId, noteEnd: true },
		]);
		expect(jumpOf(three)).toMatch(new RegExp(`\\?section=2.*#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}$`));
		expect(counts.whole).toBe(0);
	}, 30000);

	it("keeps the whole-document reader when the canonical moved on from the prepared text", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });
		await current().fixture.articleStore.setCanonicalContentHash({ url: URL, canonicalContentHash: "newer" });

		const page = doc((await agent.get(sectionPath(articleId, 2))).text);

		expect(page.querySelector("[data-book-page]")).toBeNull();
		expect(counts.whole).toBeGreaterThan(0);
		expect(page.querySelector(`[data-test-highlight-row="${highlightId}"]`)?.getAttribute("data-test-highlight-state")).toBe("pending");

		const texts = counts.text;
		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, { from: "Opening", to: "chapter." }));
		expect(created.status).toBe(303);
		expect(counts.text).toBe(texts + 1);
	}, 30000);

	it("sends a jump to the part that holds the passage, before the view is marked", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });
		viewed.length = 0;

		const jump = await agent.get(`/queue/${articleId}/view?highlight=${highlightId}&${JUMP_TRACKING}`);

		expect(jump.status).toBe(303);
		expect(jump.headers.location).toBe(`/queue/${articleId}/view?section=2#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`);
		expect(viewed).toEqual([]);

		const part = await agent.get(jump.headers.location);

		expect(part.status).toBe(200);
		expect(marksOf(doc(part.text)).map((mark) => mark.id)).toEqual([`${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`]);
		expect(viewed).toEqual([URL]);
	}, 30000);

	it("keeps the readlist when it sends a jump to its part", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });
		const slug = await createReadlist(agent, "Work");
		await fileInto(agent, { articleId, readlist: slug });

		const jump = await agent.get(`/queue/${articleId}/view?queue=${slug}&highlight=${highlightId}&${JUMP_TRACKING}`);

		expect(jump.status).toBe(303);
		expect(jump.headers.location).toBe(
			`/queue/${articleId}/view?queue=${slug}&section=2#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		);
	}, 30000);

	it("opens the book when the jump has nowhere else to go", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { articleId, section: 2, from: "The lighthouse", to: "twice." });

		const statuses: number[] = [];
		for (const query of [`highlight=${crypto.randomUUID()}`, "highlight=nonsense", `section=2&highlight=${highlightId}`]) {
			statuses.push((await agent.get(`/queue/${articleId}/view?${query}`)).status);
		}

		expect(statuses).toEqual([200, 200, 200]);
	}, 30000);
});
