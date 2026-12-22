import assert from "node:assert/strict";
import { ARTICLE_HIGHLIGHT_ID_PREFIX } from "@packages/domain/article";
import {
	collectTextChunks,
	normaliseText,
} from "@packages/domain/article/highlight";
import {
	createDefaultTestAppFixture,
	TEST_APP_ORIGIN,
} from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import { parseHTML } from "linkedom";
import { loginAgent, useTestServer } from "../../../test-app";
import { passageOf } from "../../shared/article-body/highlights/pending-highlight.client";

const useApp = useTestServer({ readerSectionThresholdBytes: 600 });

const BOOK_URL = "https://example.com/book";
const CHAPTER_TWO_SENTENCE = "The lighthouse keeper counted every wave twice.";

const PAGED_CONTENT = [
	`<h2>Chapter 1</h2><p>${"word ".repeat(150)}</p>`,
	`<h2>Chapter 2</h2><p>Opening line of the second chapter.</p><p>${CHAPTER_TWO_SENTENCE}</p>`,
].join("");

type Agent = Awaited<ReturnType<typeof loginAgent>>;

function doc(html: string): Document {
	return parseHTML(html).document;
}

async function savePagedBook(content = PAGED_CONTENT): Promise<{ agent: Agent; articleId: string }> {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	await agent.post("/queue/save").type("form").send({ url: BOOK_URL });
	await fixture.articleStore.writeContent({
		url: BOOK_URL,
		content,
	});
	await fixture.articleCrawl.markCrawlReady({ url: BOOK_URL });
	const card = doc((await agent.get("/queue")).text).querySelector(
		"[data-test-article-list] .readlist-article",
	);
	const articleId = card?.getAttribute("data-test-article");
	assert(articleId, "the saved book must show up in the listing");
	return { agent, articleId };
}

const sectionPath = (articleId: string, section: number) =>
	`/queue/${articleId}/view?section=${section}`;

function rangeOn(page: Document, exact: string) {
	const content = page.querySelector(".article-body__content");
	assert(content, "the reader must render its content");
	const { text } = normaliseText(collectTextChunks<Node>(content));
	const start = text.indexOf(exact);
	assert(start >= 0, `the served page must hold "${exact}"`);
	return {
		exact,
		start: String(start),
		end: String(start + exact.length),
		origin: "mouse",
	};
}

function createActionOf(page: Document): string {
	const action = page
		.querySelector("[data-test-highlight-create-form]")
		?.getAttribute("action");
	assert(action, "the reader must render the highlight create form");
	return action;
}

async function appendedPages(input: { agent: Agent; articleId: string; first: number }) {
	const { agent, articleId, first } = input;
	const opened = doc((await agent.get(first === 1 ? `/queue/${articleId}/view` : sectionPath(articleId, first))).text);
	const appended = doc((await agent.get(sectionPath(articleId, first + 1))).text);
	const { document } = new JSDOM("<!doctype html><body></body>").window;
	const content = document.body;
	for (const [index, page] of [opened, appended].entries()) {
		const served = page.querySelector(".article-body__content");
		assert(served, "both pages must have reader content");
		const part = document.createElement("div");
		part.setAttribute("data-book-page", String(first + index));
		part.innerHTML = served.innerHTML;
		content.append(part);
	}
	const paragraphs = content.querySelectorAll("p");
	return {
		action: createActionOf(opened),
		selection({ start, end }: { start: string; end: string }) {
			const firstText = Array.from(paragraphs).find((p) => String(p.textContent).includes(start))?.firstChild;
			const lastText = Array.from(paragraphs).find((p) => String(p.textContent).includes(end))?.firstChild;
			assert(firstText?.textContent && lastText?.textContent, "the selection must start and end in the book");
			const range = document.createRange();
			range.setStart(firstText, firstText.textContent.indexOf(start));
			range.setEnd(lastText, lastText.textContent.indexOf(end) + end.length);
			const passage = passageOf({ range, content });
			assert(passage, "the toolbar must offer to highlight the selection");
			return { ...passage, origin: "mouse" };
		},
	};
}

function rowsOf(page: Document) {
	return Array.from(
		page.querySelectorAll("[data-test-highlight-row]"),
		(row) => ({
			id: row.getAttribute("data-test-highlight-row"),
			state: row.getAttribute("data-test-highlight-state"),
		}),
	);
}

function marksOf(page: Document): string[] {
	return Array.from(
		page.querySelectorAll("mark.article-highlight"),
		(mark) => mark.textContent ?? "",
	);
}

async function highlightChapterTwo(agent: Agent, articleId: string) {
	const page = doc((await agent.get(sectionPath(articleId, 2))).text);
	return agent
		.post(createActionOf(page))
		.type("form")
		.send(rangeOn(page, CHAPTER_TWO_SENTENCE));
}

function highlightIdFrom(location: string): string {
	const marker = `#${ARTICLE_HIGHLIGHT_ID_PREFIX}`;
	const at = location.indexOf(marker);
	assert(at >= 0, "the create redirect must name the new highlight");
	return location.slice(at + marker.length);
}

describe("Highlights on a paged article", () => {
	it("marks the first highlight on a later section straight after an empty view of it, without a snapshot read for that view", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const snapshotReads = jest.spyOn(fixture.articleStore, "readCanonicalSnapshot");
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await agent.post("/queue/save").type("form").send({ url: BOOK_URL });
		await fixture.articleStore.writeContent({ url: BOOK_URL, content: PAGED_CONTENT });
		await fixture.articleCrawl.markCrawlReady({ url: BOOK_URL });
		const articleId = doc((await agent.get("/queue")).text)
			.querySelector("[data-test-article-list] .readlist-article")
			?.getAttribute("data-test-article");
		assert(articleId, "the saved book must show up in the listing");
		snapshotReads.mockClear();

		const empty = doc((await agent.get(sectionPath(articleId, 2))).text);
		const readsForEmptyView = snapshotReads.mock.calls.length;
		const created = await agent.post(createActionOf(empty)).type("form").send(rangeOn(empty, CHAPTER_TWO_SENTENCE));

		expect(readsForEmptyView).toBe(0);
		expect(created.status).toBe(303);
		const location: string = created.headers.location;
		expect(location.startsWith(sectionPath(articleId, 2))).toBe(true);
		expect(marksOf(doc((await agent.get(location.split("#")[0])).text))).toEqual([CHAPTER_TWO_SENTENCE]);
	});

	it("returns to the highlighted page when the original toolbar posts a selection in an appended chapter", async () => {
		const { agent, articleId } = await savePagedBook();
		const book = await appendedPages({ agent, articleId, first: 1 });

		const created = await agent.post(book.action).type("form").send(book.selection({ start: "The lighthouse", end: "twice." }));

		expect(created.status).toBe(303);
		const location: string = created.headers.location;
		expect(location).toBe(`${sectionPath(articleId, 2)}#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightIdFrom(location)}`);
		expect(marksOf(doc((await agent.get(sectionPath(articleId, 2))).text))).toEqual([CHAPTER_TWO_SENTENCE]);
	});

	it("uses the right copy of a repeated chapter for a selection crossing into the next page", async () => {
		const repeated = `<h2>Refrain</h2><p>${"word ".repeat(90)}Last light.</p>`;
		const { agent, articleId } = await savePagedBook(`${repeated}${repeated}<h2>Dawn</h2><p>First light.</p>`);
		const book = await appendedPages({ agent, articleId, first: 2 });

		const created = await agent.post(book.action).type("form").send(book.selection({ start: "Last light.", end: "First light." }));

		expect(created.status).toBe(303);
		const location: string = created.headers.location;
		expect(location).toBe(`${sectionPath(articleId, 2)}#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightIdFrom(location)}`);
		const marked = async (section: number) => marksOf(doc((await agent.get(sectionPath(articleId, section))).text));
		expect(await marked(1)).toEqual([]);
		expect(await marked(2)).toEqual(["Last light."]);
		expect(await marked(3)).toEqual(["Dawn", "First light."]);
	});

	it("lands the note dialog on the newly marked chapter when opening from the middle of a book", async () => {
		const { agent, articleId } = await savePagedBook(`${PAGED_CONTENT}<h2>Chapter 3</h2><p>Home at last.</p>`);
		const book = await appendedPages({ agent, articleId, first: 2 });

		const response = await agent.post(book.action).set("HX-Request", "true").type("form")
			.send({ ...book.selection({ start: "Home", end: "last." }), answer: "dialog", note: "Ending" });

		expect(response.status).toBe(204);
		expect(JSON.parse(response.headers["hx-location"]).path).toBe(sectionPath(articleId, 3));
		expect(marksOf(doc((await agent.get(sectionPath(articleId, 3))).text))).toEqual(["Home at last."]);
	});

	it("posts the toolbar's create form to the section the reader is on", async () => {
		const { agent, articleId } = await savePagedBook();

		const page = doc((await agent.get(sectionPath(articleId, 2))).text);

		expect(createActionOf(page)).toContain("section=2");
	});

	it("creates a highlight from a section page's offsets and redirects back to that section", async () => {
		const { agent, articleId } = await savePagedBook();

		const response = await highlightChapterTwo(agent, articleId);

		expect(response.status).toBe(303);
		const location: string = response.headers.location;
		expect(location).toContain("section=2");
		expect(location).toMatch(
			new RegExp(`#${ARTICLE_HIGHLIGHT_ID_PREFIX}[0-9a-f-]+$`),
		);
	});

	it("marks the passage on its own section page and lists the row without a mark on another", async () => {
		const { agent, articleId } = await savePagedBook();
		const created = await highlightChapterTwo(agent, articleId);
		const highlightId = highlightIdFrom(created.headers.location);

		const sectionTwo = doc((await agent.get(sectionPath(articleId, 2))).text);
		const sectionOne = doc((await agent.get(sectionPath(articleId, 1))).text);

		expect(marksOf(sectionTwo)).toEqual([CHAPTER_TWO_SENTENCE]);
		expect(rowsOf(sectionTwo)).toEqual([
			{ id: highlightId, state: "anchored" },
		]);
		expect(marksOf(sectionOne)).toEqual([]);
		expect(rowsOf(sectionOne)).toEqual([
			{ id: highlightId, state: "anchored" },
		]);
	});

	it("marks a noted passage that crosses into the next page as having a note on both and as the note's end only where it ends", async () => {
		const { agent, articleId } = await savePagedBook();
		const sectionOne = doc((await agent.get(sectionPath(articleId, 1))).text);
		const content = doc(
			`<!DOCTYPE html><html><body><div>${PAGED_CONTENT}</div></body></html>`,
		).querySelector("div");
		assert(content);
		const { text } = normaliseText(collectTextChunks<Node>(content));
		const start = text.lastIndexOf("word");
		const end = text.indexOf("Opening line") + "Opening line".length;

		const created = await agent
			.post(createActionOf(sectionOne))
			.type("form")
			.send({
				exact: text.slice(start, end),
				start: String(start),
				end: String(end),
				origin: "mouse",
				note: "Crosses the page",
			});
		assert.equal(created.status, 303);

		const classesOn = async (section: number) =>
			Array.from(
				doc((await agent.get(sectionPath(articleId, section))).text).querySelectorAll(
					"mark.article-highlight",
				),
				(mark) => mark.getAttribute("class"),
			);
		const [pageOneClasses, pageTwoClasses] = [
			await classesOn(1),
			await classesOn(2),
		];
		expect(pageOneClasses).toEqual([
			"article-highlight article-highlight--has-note",
		]);
		expect(pageTwoClasses).toEqual([
			"article-highlight article-highlight--has-note",
			"article-highlight article-highlight--has-note article-highlight--note-end",
		]);
	});

	it("deletes a highlight from the section page it is listed on", async () => {
		const { agent, articleId } = await savePagedBook();
		await highlightChapterTwo(agent, articleId);

		const sectionTwo = doc((await agent.get(sectionPath(articleId, 2))).text);
		const deleteAction = sectionTwo
			.querySelector(".highlights-rail__delete-form")
			?.getAttribute("action");

		expect(deleteAction).toContain("section=2");
	});
});
