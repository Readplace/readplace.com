import assert from "node:assert/strict";
import { ARTICLE_HIGHLIGHT_ID_PREFIX, MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN, type TestAppFixture } from "@packages/test-fixtures";
import { parseHTML } from "linkedom";
import { initInMemoryReaderBook } from "../../../providers/reader-book/in-memory-reader-book";
import { loginAgent, useTestServer } from "../../../test-app";

const BOOK_URL = "https://example.com/very-long-book";
const OPENING = "The keeper climbed the stairs at dawn.";
const SENTENCE = "The lighthouse keeper counted every wave twice.";
const CLOSING = "First line of the third chapter.";
const BOOK = [
	`<h2>Chapter 1</h2><p>${OPENING}</p><p>${"word ".repeat(210_000)}</p>`,
	`<h2>Chapter 2</h2><p>Opening line of the second chapter.</p><p>${SENTENCE}</p><p>Last line of the second chapter.</p>`,
	`<h2>Chapter 3</h2><p>${CLOSING}</p><p>${"word ".repeat(220_000)}</p>`,
].join("");
const LONG_OPENING = `<h2>Chapter 1</h2><p>${"word ".repeat(210_000)}</p><h2>Chapter 2</h2><p>${SENTENCE}</p>`;

type Platform = "ios" | "android";

let fixture: TestAppFixture | undefined;
let book: ReturnType<typeof initInMemoryReaderBook> | undefined;
const counts = { whole: 0, text: 0 };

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

async function openBook(content = BOOK): Promise<{ agent: Agent; articleId: string }> {
	fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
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
		url: BOOK_URL,
		metadata: { title: "Very Long Book", siteName: "example.com", excerpt: "Blurb.", wordCount: 769_398 },
		estimatedReadTime: MinutesSchema.parse(3_000),
		provenance: { kind: "web" },
		savedAt: new Date("2026-12-01T01:02:03.000Z"),
		saveTrigger: "manual",
	});
	await fixture.articleStore.writeContent({ url: BOOK_URL, content });
	await fixture.articleCrawl.markCrawlReady({ url: BOOK_URL });
	counts.whole = 0;
	counts.text = 0;
	return { agent, articleId: ReaderArticleHashId.from(BOOK_URL).value };
}

const appSection = (input: { articleId: string; platform: Platform; section: number }) =>
	`/queue/${input.articleId}/view?platform=${input.platform}&section=${input.section}`;

const appBook = (input: { articleId: string; platform: Platform }) => `/queue/${input.articleId}/view?platform=${input.platform}`;

function addressOf(location: string) {
	const address = new URL(location, TEST_APP_ORIGIN);
	return {
		path: address.pathname,
		platform: address.searchParams.get("platform"),
		section: address.searchParams.get("section"),
		hash: address.hash,
	};
}

function reopenPathOf(location: string): string {
	const address = new URL(location, TEST_APP_ORIGIN);
	return `${address.pathname}${address.search}`;
}

function textOf(element: Element | null): string {
	assert(element, "the reader must render this part");
	return normaliseText(collectTextChunks<Node>(element)).text;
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

function sectionsOf(page: Document): (string | null)[] {
	return Array.from(page.querySelectorAll("[data-book-page]"), (section) => section.getAttribute("data-book-page"));
}

function formOn(page: Document, selector: string): { action: string; fields: Record<string, string> } {
	const form = page.querySelector(selector);
	assert(form, `the page must render ${selector}`);
	return { action: String(form.getAttribute("action")), fields: fieldsOf(form) };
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

function markOn(input: { text: string; highlightId: string }) {
	return { text: input.text, id: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${input.highlightId}`, highlight: input.highlightId, noteEnd: false };
}

function fieldsOf(form: Element): Record<string, string> {
	return Object.fromEntries(
		Array.from(form.querySelectorAll("input[name], textarea[name]"), (field) => [
			String(field.getAttribute("name")),
			field.nodeName === "TEXTAREA" ? String(field.textContent) : String(field.getAttribute("value") ?? ""),
		]),
	);
}

async function highlight(agent: Agent, input: { path: string; from: string; to: string }, extra: Record<string, string>) {
	const page = doc((await agent.get(input.path)).text);
	const created = await agent.post(createActionOf(page)).type("form").send({ ...selectionOn(page, input), ...extra });
	assert.equal(created.status, 303);
	return highlightIdFrom(created.headers.location);
}

async function download(agent: Agent, input: { articleId: string; platform: Platform }) {
	return agent.get(appBook(input)).set("Sec-Purpose", "prefetch");
}

const SELECTIONS = [
	{ section: 1, from: "The keeper", to: "at dawn.", text: OPENING },
	{ section: 2, from: "The lighthouse", to: "twice.", text: SENTENCE },
	{ section: 3, from: "First line", to: "third chapter.", text: CLOSING },
];

describe("Saving from a prepared book's section in the iPhone app", () => {
	const platform = "ios";

	it.each(SELECTIONS)("creates a highlight from section $section from the prepared text and reopens it there", async (selection) => {
		const { agent, articleId } = await openBook();
		const page = doc((await agent.get(appSection({ articleId, platform, section: selection.section }))).text);

		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, selection));

		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		expect(addressOf(created.headers.location)).toEqual({
			path: `/queue/${articleId}/view`,
			platform,
			section: String(selection.section),
			hash: `#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		});
		expect(counts.whole).toBe(0);
		const reopened = doc((await agent.get(reopenPathOf(created.headers.location))).text);
		expect(sectionsOf(reopened)).toEqual([String(selection.section)]);
		expect(marksOf(reopened)).toEqual([markOn({ text: selection.text, highlightId })]);
		expect(counts.whole).toBe(0);
	}, 60000);
});

describe("Saving from the whole book in the Android app", () => {
	it("brings the reader back to the whole book with the new highlight", async () => {
		const { agent, articleId } = await openBook();
		const page = doc((await agent.get(appBook({ articleId, platform: "android" })).expect(200)).text);

		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, SELECTIONS[1]));

		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		const reopened = await agent.get(reopenPathOf(created.headers.location)).expect(200);
		expect(marksOf(doc(reopened.text))).toEqual([markOn({ text: SENTENCE, highlightId })]);
		expect(reopened.text).toContain(CLOSING);
	}, 60000);
});

describe("Downloading a prepared book after a save from its section in the iPhone app", () => {
	it("downloads the whole book holding the new mark under a new ETag", async () => {
		const { agent, articleId } = await openBook();
		const before = await download(agent, { articleId, platform: "ios" });
		expect(before.status).toBe(200);
		const highlightId = await highlight(agent, { path: appSection({ articleId, platform: "ios", section: 2 }), from: "The lighthouse", to: "twice." }, {});

		const after = await download(agent, { articleId, platform: "ios" });

		expect(after.status).toBe(200);
		const page = doc(after.text);
		const content = textOf(page.querySelector(".article-body__content"));
		expect([OPENING, SENTENCE, CLOSING].filter((line) => !content.includes(line))).toEqual([]);
		expect(marksOf(page)).toEqual([markOn({ text: SENTENCE, highlightId })]);
		expect(after.headers.etag).toEqual(expect.any(String));
		expect(after.headers.etag).not.toBe(before.headers.etag);
	}, 60000);
});

describe("Saving from a whole copy of a prepared book in the iPhone app", () => {
	it("brings the reader to the section that holds a passage of the last chapter", async () => {
		const { agent, articleId } = await openBook();
		const copy = doc((await download(agent, { articleId, platform: "ios" })).text);
		const action = createActionOf(copy);
		expect(addressOf(action).section).toBeNull();

		const created = await agent.post(action).type("form").send(selectionOn(copy, { from: "First line", to: "third chapter." }));

		expect(created.status).toBe(303);
		const highlightId = highlightIdFrom(created.headers.location);
		expect(addressOf(created.headers.location)).toEqual({
			path: `/queue/${articleId}/view`,
			platform: "ios",
			section: "3",
			hash: `#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		});
		const reopened = doc((await agent.get(reopenPathOf(created.headers.location)).expect(200)).text);
		expect(marksOf(reopened)).toEqual([markOn({ text: CLOSING, highlightId })]);
		const after = doc((await download(agent, { articleId, platform: "ios" })).text);
		expect(marksOf(after)).toEqual([markOn({ text: CLOSING, highlightId })]);
	}, 60000);
});

describe("Saving in the iPhone app from a book whose first section holds most of the text", () => {
	it("brings the reader back to the whole book with the new highlight", async () => {
		const { agent, articleId } = await openBook(LONG_OPENING);
		const page = doc((await agent.get(appBook({ articleId, platform: "ios" })).expect(200)).text);

		const created = await agent.post(createActionOf(page)).type("form").send(selectionOn(page, { from: "The lighthouse", to: "twice." }));

		const highlightId = highlightIdFrom(created.headers.location);
		expect(addressOf(created.headers.location)).toEqual({
			path: `/queue/${articleId}/view`,
			platform: "ios",
			section: null,
			hash: `#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		});
		const reopened = await agent.get(reopenPathOf(created.headers.location)).expect(200);
		expect(marksOf(doc(reopened.text))).toEqual([markOn({ text: SENTENCE, highlightId })]);
	}, 60000);
});

describe("Editing and deleting a note from a prepared book's section in the iPhone app", () => {
	it("returns to section 2 after each", async () => {
		const { agent, articleId } = await openBook();
		const path = appSection({ articleId, platform: "ios", section: 2 });
		const highlightId = await highlight(agent, { path, from: "The lighthouse", to: "twice." }, { note: "Kept" });
		const page = doc((await agent.get(path)).text);
		const editForm = page.querySelector('form[data-test-form="highlight-note-edit"]');
		assert(editForm, "the rail must offer the note editor");

		const edited = await agent.post(String(editForm.getAttribute("action"))).type("form").send({ ...fieldsOf(editForm), note: "Changed" });

		expect(edited.status).toBe(303);
		expect(addressOf(edited.headers.location)).toMatchObject({ path: `/queue/${articleId}/view`, platform: "ios", section: "2" });
		const reopened = doc((await agent.get(reopenPathOf(edited.headers.location))).text);
		expect(sectionsOf(reopened)).toEqual(["2"]);
		expect(reopened.querySelector("[data-test-highlights-rail]")?.textContent).toContain("Changed");
		const deleteForm = reopened.getElementById(`delete-note-highlight-${highlightId}`);
		assert(deleteForm, "the rail must offer to delete the note");

		const deleted = await agent.post(String(deleteForm.getAttribute("action"))).type("form").send(fieldsOf(deleteForm));

		expect(deleted.status).toBe(303);
		expect(addressOf(deleted.headers.location)).toMatchObject({ path: `/queue/${articleId}/view`, platform: "ios", section: "2" });
	}, 60000);
});

const NOTE_EDIT = 'form[data-test-form="highlight-note-edit"]';
const HIGHLIGHT_DELETE = ".highlights-rail__delete-form";
const noteDelete = (highlightId: string) => `[id="delete-note-highlight-${highlightId}"]`;

const HIGHLIGHT_ACTIONS = [
	{ action: "editing its note", formOf: () => NOTE_EDIT, fields: { note: "Changed" } },
	{ action: "deleting its note", formOf: noteDelete, fields: {} },
	{ action: "deleting it", formOf: () => HIGHLIGHT_DELETE, fields: {} },
];

describe("Changing a highlight from a whole copy of a prepared book in the iPhone app", () => {
	it.each(HIGHLIGHT_ACTIONS)("loads the section that holds the highlight after $action", async ({ action, formOf, fields }) => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { path: appSection({ articleId, platform: "ios", section: 3 }), from: "First line", to: "third chapter." }, { note: "Kept" });
		const form = formOn(doc((await download(agent, { articleId, platform: "ios" })).text), formOf(highlightId));

		const changed = await agent.post(form.action).set("HX-Request", "true").type("form").send({ ...form.fields, ...fields });

		expect(changed.status).toBe(200);
		expect(addressOf(changed.headers["hx-redirect"])).toEqual({
			path: `/queue/${articleId}/view`,
			platform: "ios",
			section: "3",
			hash: action === "deleting it" ? "#highlights-rail" : `#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		});
	}, 60000);

	it("answers a change to a highlight that is gone with 404", async () => {
		const { agent, articleId } = await openBook();
		const highlightId = await highlight(agent, { path: appSection({ articleId, platform: "ios", section: 3 }), from: "First line", to: "third chapter." }, {});
		const form = formOn(doc((await download(agent, { articleId, platform: "ios" })).text), HIGHLIGHT_DELETE);
		await agent.post(form.action).set("HX-Request", "true").type("form").send(form.fields).expect(200);

		await agent.post(form.action).set("HX-Request", "true").type("form").send(form.fields).expect(404);

		expect(highlightId).toEqual(expect.any(String));
	}, 60000);

	it.each([
		{ save: "a highlight", fields: {} },
		{ save: "a highlight with a note from the dialog", fields: { note: "Remember this", answer: "dialog" } },
	])("loads the section that holds the passage after saving $save", async ({ fields }) => {
		const { agent, articleId } = await openBook();
		const copy = doc((await download(agent, { articleId, platform: "ios" })).text);

		const created = await agent
			.post(createActionOf(copy))
			.set("HX-Request", "true")
			.type("form")
			.send({ ...selectionOn(copy, { from: "The keeper", to: "at dawn." }), ...fields });

		expect(created.status).toBe(200);
		expect(addressOf(created.headers["hx-redirect"])).toMatchObject({ path: `/queue/${articleId}/view`, platform: "ios", section: "1" });
		const landed = doc((await agent.get(reopenPathOf(created.headers["hx-redirect"])).expect(200)).text);
		expect(marksOf(landed).map(({ text }) => text)).toEqual([OPENING]);
	}, 60000);

	it("swaps the whole book back in when its first section holds most of the text", async () => {
		const { agent, articleId } = await openBook(LONG_OPENING);
		const path = appBook({ articleId, platform: "ios" });
		const highlightId = await highlight(agent, { path, from: "The lighthouse", to: "twice." }, { note: "Kept" });
		const form = formOn(doc((await agent.get(path)).text), NOTE_EDIT);

		const changed = await agent.post(form.action).set("HX-Request", "true").type("form").send({ ...form.fields, note: "Changed" });

		expect(changed.status).toBe(303);
		expect(addressOf(changed.headers.location)).toEqual({
			path: `/queue/${articleId}/view`,
			platform: "ios",
			section: null,
			hash: `#${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		});
	}, 60000);
});

describe("Changing a highlight while reading another section", () => {
	it.each([
		{ surface: "the iPhone app", query: "platform=ios&", platform: "ios" },
		{ surface: "the web", query: "", platform: null },
	])("returns to the section the reader had scrolled to in $surface", async ({ query, platform }) => {
		const { agent, articleId } = await openBook();
		const sectionAt = (section: number) => `/queue/${articleId}/view?${query}section=${section}`;
		const highlightId = await highlight(agent, { path: sectionAt(2), from: "The lighthouse", to: "twice." }, { note: "Kept" });
		const opened = doc((await agent.get(sectionAt(1))).text);
		const landings = [];

		for (const { formOf, fields } of HIGHLIGHT_ACTIONS) {
			const form = formOn(opened, formOf(highlightId));
			const changed = await agent
				.post(form.action)
				.set("HX-Request", "true")
				.set("HX-Current-URL", `${TEST_APP_ORIGIN}${sectionAt(3)}`)
				.type("form")
				.send({ ...form.fields, ...fields });
			expect(changed.status).toBe(303);
			const { path, platform: landedOn, section } = addressOf(changed.headers.location);
			landings.push({ path, platform: landedOn, section });
		}

		expect(landings).toEqual(HIGHLIGHT_ACTIONS.map(() => ({ path: `/queue/${articleId}/view`, platform, section: "3" })));
	}, 60000);
});

describe("Changing a highlight in the Android app", () => {
	it("swaps the whole book back in", async () => {
		const { agent, articleId } = await openBook();
		const path = appBook({ articleId, platform: "android" });
		await highlight(agent, { path, from: "The lighthouse", to: "twice." }, { note: "Kept" });
		const form = formOn(doc((await agent.get(path)).text), NOTE_EDIT);

		const changed = await agent.post(form.action).set("HX-Request", "true").type("form").send({ ...form.fields, note: "Changed" });

		expect(changed.status).toBe(303);
		expect(addressOf(changed.headers.location)).toMatchObject({ platform: "android", section: null });
	}, 60000);
});

describe("Filing a prepared book from a section the reader had scrolled to", () => {
	it("returns to that section", async () => {
		const { agent, articleId } = await openBook();
		const page = doc((await agent.get(appSection({ articleId, platform: "ios", section: 1 }))).text);
		const returnTo = page.querySelector('input[name="returnTo"]')?.getAttribute("value");
		assert(returnTo, "the reader must offer to file the book");
		const from = `${TEST_APP_ORIGIN}${appSection({ articleId, platform: "ios", section: 3 })}`;
		const post = (action: string) => agent.post(`/queue/${articleId}/${action}`).set("HX-Request", "true").set("HX-Current-URL", from).type("form");

		const created = await post("create-and-assign").send({ label: "Long books", returnTo });
		const { path } = JSON.parse(created.headers["hx-location"]);
		const readlist = new URL(path, TEST_APP_ORIGIN).searchParams.get("filed_readlist");
		assert(readlist, "the landing must name the readlist the book was filed into");
		const removed = await post("unassign").send({ queue: readlist, returnTo });
		const refiled = await post("assign").send({ queue: readlist, returnTo });
		await post("unassign").send({ queue: readlist, returnTo });
		const filedInPlace = await post("assign?swap=filing").send({ queue: readlist, returnTo });

		const landings = [path, removed.headers.location, refiled.headers.location, filedInPlace.headers["hx-replace-url"]];
		expect(landings.map(addressOf)).toEqual(landings.map(() => ({ path: `/queue/${articleId}/view`, platform: "ios", section: "3", hash: "" })));
	}, 60000);
});

const SURFACES = [
	{ surface: "ios", query: "platform=ios&" },
	{ surface: "android", query: "platform=android&" },
	{ surface: "web", query: "" },
];

describe("The summary poll from a prepared book's section", () => {
	it.each(SURFACES)("answers on $surface without putting any of the book into the page", async ({ query }) => {
		const { agent, articleId } = await openBook();
		const path = `/queue/${articleId}/view?${query}section=2`;
		await highlight(agent, { path, from: "The lighthouse", to: "twice." }, {});
		const page = doc((await agent.get(path)).text);
		const pollUrl = page.querySelector("[data-test-reader-summary]")?.getAttribute("hx-get");
		assert(pollUrl, "a pending summary must poll");
		expect(addressOf(pollUrl).section).toBe("2");

		const poll = await agent.get(pollUrl).set("HX-Request", "true");

		expect(poll.status).toBe(200);
		const answer = doc(poll.text);
		expect({
			slot: answer.getElementById("article-body-reader-slot") !== null,
			pages: Array.from(answer.querySelectorAll("[data-book-page]"), (section) => section.getAttribute("data-book-page")),
			lines: [OPENING, SENTENCE, CLOSING].filter((line) => poll.text.includes(line)),
		}).toEqual({ slot: false, pages: [], lines: [] });
	}, 60000);
});

describe("Marking a prepared book read from its section", () => {
	it.each(SURFACES.filter(({ surface }) => surface !== "android"))("records where $surface returns", async ({ query }) => {
		const { agent, articleId } = await openBook();
		const page = doc((await agent.get(`/queue/${articleId}/view?${query}section=2`)).text);
		const forms = Array.from(page.querySelectorAll('form[action*="/status"]'));
		const form = forms.find((candidate) => candidate.querySelector('[name="status"]')?.getAttribute("value") === "read");
		assert(form, forms.map((candidate) => candidate.outerHTML.slice(0, 400)).join("\n"));

		const marked = await agent.post(String(form.getAttribute("action"))).type("form").send(fieldsOf(form));

		expect({ status: marked.status, location: marked.headers.location }).toEqual({
			status: 303,
			location: `/queue?utm_source=reader&utm_medium=internal&utm_content=mark-read-top&status_changed=read&status_article=${articleId}`,
		});
	}, 60000);
});
