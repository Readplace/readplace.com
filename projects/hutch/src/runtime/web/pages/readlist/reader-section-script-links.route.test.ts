import assert from "node:assert/strict";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { articleBody, createDefaultTestAppFixture, TEST_APP_ORIGIN, type TestAppFixture } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, useTestServer } from "../../../test-app";

const URL_OF_BOOK = "https://example.com/very-long-book";
const LEVELS = Array.from({ length: 13 }, (_, level) => level);
const ATTRIBUTES = ["href", "HREF"];

function encodedAddress(level: number): string {
	return LEVELS.slice(0, level).reduce((address) => address.replaceAll("&", "&amp;"), "&#106;avascript:void(0)");
}

const LINKS = ATTRIBUTES.flatMap((attribute) =>
	LEVELS.map((level) => ({ label: `${attribute} ${level}`, html: `<a ${attribute}="${encodedAddress(level)}">${attribute} ${level}</a>` })),
);
const LINK_LABELS = LINKS.map((link) => link.label);

const CHAPTER_2 = `<h2>Chapter 2 ${LINKS.map((link) => link.html).join(" ")}</h2>${LINKS.map((link) => `<p>${link.html}</p>`).join("")}`;
const BOOK = `<h2>Chapter 1</h2><p>${"word ".repeat(200)}</p>${CHAPTER_2}<h2>Chapter 3</h2><p>The end.</p>`;

const useSplitReader = useTestServer({ readerSectionThresholdBytes: 600 });
const usePreparedReader = useTestServer({
	readBookSection: async () => ({
		content: articleBody(CHAPTER_2),
		book: { current: 2, total: 3, wholeBytes: 600, html: CHAPTER_2, revision: "stable", anchors: [], outlineHtml: "" },
	}),
});

function metadataOf(input: { wordCount: number }) {
	return { title: "Very Long Book", siteName: "example.com", excerpt: "Blurb.", wordCount: input.wordCount };
}

async function storeBook(input: { wordCount: number }): Promise<TestAppFixture> {
	const base = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const stored = { ...base, events: { ...base.events, publishSaveAnonymousLink: async () => {} } };
	await stored.articleStore.saveArticleGlobally({
		url: URL_OF_BOOK,
		metadata: metadataOf(input),
		estimatedReadTime: MinutesSchema.parse(1),
		savedAt: new Date("2026-12-01T01:02:03.000Z"),
	});
	await stored.articleStore.writeContent({ url: URL_OF_BOOK, content: BOOK });
	await stored.articleCrawl.markCrawlReady({ url: URL_OF_BOOK });
	return stored;
}

async function openAsOwner(input: { useApp: typeof useSplitReader; wordCount: number }): Promise<string> {
	const fixture = await storeBook({ wordCount: input.wordCount });
	const harness = input.useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	await fixture.articleStore.saveArticle({
		userId: user.userId,
		url: URL_OF_BOOK,
		metadata: metadataOf(input),
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" },
		savedAt: new Date("2026-12-01T01:02:03.000Z"),
		saveTrigger: "manual",
	});
	const response = await agent.get(`/queue/${ReaderArticleHashId.from(URL_OF_BOOK).value}/view?section=2`).expect(200);
	return response.text;
}

function sectionOf(html: string) {
	const doc = new JSDOM(html, { url: TEST_APP_ORIGIN }).window.document;
	const content = doc.querySelector("[data-test-reader-content]");
	assert(content, "the reader must render its content");
	return {
		section: doc.querySelector("[data-test-section-pager]")?.getAttribute("data-section-current"),
		heading: content.querySelector("h2")?.textContent,
		paragraphs: Array.from(content.querySelectorAll("p"), (paragraph) => paragraph.textContent),
		scriptAddresses: ["href", "src"]
			.flatMap((name) => Array.from(doc.querySelectorAll(`[${name}]`), (element) => String(element.getAttribute(name))))
			.filter((address) => /^\s*javascript:/i.test(address)),
	};
}

const SECTION_WITHOUT_SCRIPT_ADDRESSES = {
	section: "2",
	heading: `Chapter 2 ${LINK_LABELS.join(" ")}`,
	paragraphs: LINK_LABELS,
	scriptAddresses: [],
};

describe("a link whose address is encoded several times never opens a script from a reader section", () => {
	it("in a body the owner's reader splits", async () => {
		expect(sectionOf(await openAsOwner({ useApp: useSplitReader, wordCount: 500 }))).toEqual(SECTION_WITHOUT_SCRIPT_ADDRESSES);
	});

	it("in a section prepared before the reader opened it", async () => {
		expect(sectionOf(await openAsOwner({ useApp: usePreparedReader, wordCount: 769_398 }))).toEqual(SECTION_WITHOUT_SCRIPT_ADDRESSES);
	});

	it("on the public view page", async () => {
		const harness = useSplitReader(await storeBook({ wordCount: 500 }));

		const response = await request(harness.server).get("/view/example.com/very-long-book?section=2").expect(200);

		expect(sectionOf(response.text)).toEqual(SECTION_WITHOUT_SCRIPT_ADDRESSES);
	});
});
