import assert from "node:assert/strict";
import type { ReaderFailedVariant } from "@packages/article-state-types";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { JSDOM } from "jsdom";
import { destinationUrl } from "../../../test-helpers/article-fixtures";
import { parseFragmentRoot } from "../parse-fragment-root";
import { renderReaderReady } from "../reader-slot/reader-ready.component";
import { renderReaderSlot } from "../reader-slot/reader-slot.component";
import {
	TABLE_OF_CONTENTS_SCRIPT,
	isTableOfContentsVisible,
	renderTableOfContents,
} from "./table-of-contents.component";
import { articleBody } from "@packages/test-fixtures";
import { type ArticleBody, type Highlight, HighlightIdSchema } from "@packages/domain/article";
import { collectTextChunks, describeRange, normaliseText } from "@packages/domain/article/highlight";
import { READER_SECTION_PAGE_THRESHOLD_BYTES, type ReaderSectionInput, type SectionPage } from "../reader-slot/section-pages";

const TEST_READER_SECTION = { requested: undefined, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };
const TEST_READER_URL = destinationUrl("https://example.com/post");

const APP_ORIGIN = "https://readplace.com";
const HEADED_CONTENT = articleBody(
	"<h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p><h4>Footnotes</h4><h2>Why it matters</h2><p>Three</p>",
);

interface ReaderViewCase {
	reader: string;
	crawl: ArticleCrawl | undefined;
	content: ArticleBody | undefined;
	notice: ReaderFailedVariant | undefined;
}

const STATE_CASES: (ReaderViewCase & { state: string })[] = [
	{ reader: "ready, with h2 and h3 sections", crawl: { status: "ready" }, content: HEADED_CONTENT, notice: undefined, state: "listed" },
	{ reader: "ready, with no h2 or h3", crawl: { status: "ready" }, content: articleBody("<p>One</p><h4>Minor</h4>"), notice: undefined, state: "empty" },
	{ reader: "a legacy row with no crawl record", crawl: undefined, content: HEADED_CONTENT, notice: undefined, state: "listed" },
	{ reader: "pending", crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }, content: undefined, notice: undefined, state: "hidden" },
	{ reader: "ready before its content landed", crawl: { status: "ready" }, content: undefined, notice: undefined, state: "hidden" },
	{ reader: "pending again over published content", crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }, content: HEADED_CONTENT, notice: undefined, state: "hidden" },
	{
		reader: "failed",
		crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "exhausted-retries", receiveCount: 3 }) },
		content: undefined,
		notice: undefined,
		state: "hidden",
	},
	{
		reader: "blocked",
		crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) },
		content: undefined,
		notice: undefined,
		state: "hidden",
	},
	{
		reader: "unsupported",
		crawl: { status: "unsupported", reason: "non-html content type: application/pdf" },
		content: undefined,
		notice: undefined,
		state: "hidden",
	},
	{ reader: "not an article", crawl: { status: "ready" }, content: HEADED_CONTENT, notice: "not-an-article", state: "hidden" },
];

const VISIBILITY_CASES: (ReaderViewCase & { visible: boolean })[] = [
	{ reader: "ready", crawl: { status: "ready" }, content: articleBody("<p>One</p>"), notice: undefined, visible: true },
	{ reader: "a legacy row", crawl: undefined, content: articleBody("<p>One</p>"), notice: undefined, visible: true },
	{ reader: "pending with published content", crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }, content: articleBody("<p>One</p>"), notice: undefined, visible: false },
	{ reader: "under a notice", crawl: { status: "ready" }, content: articleBody("<p>One</p>"), notice: "not-an-article", visible: false },
];

function parse(html: string): Document {
	return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function wrapperOf(html: string): Element {
	const wrapper = parse(html).querySelector("#table-of-contents");
	assert(wrapper, "the table of contents wrapper must always be rendered");
	return wrapper;
}

function pageInTheSlot(input: {
	crawl: ArticleCrawl | undefined;
	content: ArticleBody | undefined;
	notice?: ReaderFailedVariant;
	readerSection?: ReaderSectionInput;
	rows?: readonly Highlight[];
}): SectionPage | undefined {
	return renderReaderSlot({
		presentation: "article",
		offersFeedLinks: false,
		readerSection: input.readerSection ?? TEST_READER_SECTION,
		url: TEST_READER_URL,
		articleId: undefined,
		crawl: input.crawl,
		content: input.content,
		notice: input.notice,
		appOrigin: APP_ORIGIN,
		noticeOob: false,
		now: new Date("2026-11-05T10:01:00.000Z"),
		highlights: { rows: input.rows ?? [], canonicalContentHash: "hash", scope: undefined, share: undefined },
	}).page;
}

function render(input: {
	crawl: ArticleCrawl | undefined;
	content: ArticleBody | undefined;
	notice?: ReaderFailedVariant;
	oob?: boolean;
	title?: string;
	rows?: readonly Highlight[];
}): string {
	return renderTableOfContents({
		page: pageInTheSlot(input),
		readerPath: TEST_READER_SECTION.readerPath,
		title: input.title,
		oob: input.oob === true,
	});
}

describe("renderTableOfContents", () => {
	it.each(STATE_CASES)("renders the $state state when the reader view is $reader", ({ crawl, content, notice, state }) => {
		const wrapper = wrapperOf(render({ crawl, content, notice }));

		expect([wrapper.getAttribute("data-test-table-of-contents"), wrapper.classList.contains(`table-of-contents--${state}`)]).toEqual([
			state,
			true,
		]);
	});

	it("renders no card inside a hidden wrapper", () => {
		const wrapper = wrapperOf(render({ crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }, content: undefined }));

		expect(wrapper.children).toHaveLength(0);
	});

	it("lists the sections in document order, each row linking to its own anchor", () => {
		const wrapper = wrapperOf(render({ crawl: { status: "ready" }, content: HEADED_CONTENT }));

		const rows = Array.from(wrapper.querySelectorAll("[data-test-toc-section]"), (row) => ({
			href: row.getAttribute("href"),
			anchor: row.getAttribute("data-test-toc-section"),
			text: row.textContent,
		}));
		expect(rows).toEqual([
			{ href: "#section-why-it-matters", anchor: "section-why-it-matters", text: "Why it matters" },
			{ href: "#section-how-to-start", anchor: "section-how-to-start", text: "How to start" },
			{ href: "#section-why-it-matters-2", anchor: "section-why-it-matters-2", text: "Why it matters" },
		]);
	});

	it("builds the listed card on the disclosure card, with the list as the card's body", () => {
		const wrapper = wrapperOf(render({ crawl: { status: "ready" }, content: HEADED_CONTENT }));

		const card = wrapper.querySelector(":scope > details[data-test-toc-card]");
		assert(card, "the card must be the wrapper's own child");
		const body = card.querySelector(":scope > nav.disclosure-card__body");
		assert(body, "the list must be the card's body");
		expect([
			card.hasAttribute("open"),
			card.querySelector(":scope > summary.disclosure-card__header")?.textContent?.trim(),
			body.getAttribute("aria-label"),
			body.querySelector(":scope > ol")?.getAttribute("role"),
		]).toEqual([true, "Table of contents", "Table of contents", "list"]);
	});

	it("tells the reader there are no section links when a ready article has no h2 or h3", () => {
		const wrapper = wrapperOf(render({ crawl: { status: "ready" }, content: articleBody("<p>One paragraph.</p>") }));

		const empty = wrapper.querySelector("details[data-test-toc-card] > .disclosure-card__body[data-test-toc-empty]");
		assert(empty, "the empty state must be the card's body");
		expect(Array.from(empty.querySelectorAll("p"), (line) => line.textContent)).toEqual([
			"No section links",
			"A table of contents isn’t available for this article.",
		]);
	});

	it("marks the wrapper for an out-of-band swap only when asked", () => {
		const content = articleBody("<p>One paragraph.</p>");

		expect([
			wrapperOf(render({ crawl: { status: "ready" }, content, oob: true })).getAttribute("hx-swap-oob"),
			wrapperOf(render({ crawl: { status: "ready" }, content, oob: false })).hasAttribute("hx-swap-oob"),
		]).toEqual(["outerHTML", false]);
	});

	it("links every row to a heading the reader slot renders from the same content", () => {
		const doc = parse(
			`${render({ crawl: { status: "ready" }, content: HEADED_CONTENT })}${renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, content: HEADED_CONTENT, appOrigin: APP_ORIGIN }).html}`,
		);

		const slot = doc.querySelector("[data-test-reader-content]");
		assert(slot, "the reader slot must render its content");
		const slotIds = new Set(Array.from(slot.querySelectorAll("[id]"), (element) => element.id));
		const resolved = Array.from(doc.querySelectorAll("[data-test-toc-section]"), (row) =>
			slotIds.has(String(row.getAttribute("href")).slice(1)),
		);
		expect(resolved).toEqual([true, true, true]);
	});

	it("lists only the headings the reader body keeps, under the text the body shows", () => {
		const content = articleBody(
			"<h2>Intro<script>track()</script></h2><noscript><h2>Enable JavaScript</h2></noscript><h3>Method</h3>",
		);

		const wrapper = wrapperOf(render({ crawl: { status: "ready" }, content }));

		const rows = Array.from(wrapper.querySelectorAll("[data-test-toc-section]"), (row) => ({
			href: row.getAttribute("href"),
			text: row.textContent,
		}));
		expect(rows).toEqual([
			{ href: "#section-intro", text: "Intro" },
			{ href: "#section-method", text: "Method" },
		]);
	});

	it("nests each h3 row in a list under its h2 row, leaving an orphan h3 at the top level", () => {
		const wrapper = wrapperOf(
			render({
				crawl: { status: "ready" },
				content: articleBody("<h3>Prelude</h3><h2>Setup</h2><h3>Install</h3><h3>Configure</h3><h2>Usage</h2>"),
			}),
		);

		const list = wrapper.querySelector("nav > ol.table-of-contents__list");
		assert(list, "the card must hold the top-level list");
		const tree = Array.from(list.children, (item) => ({
			row: item.firstElementChild?.textContent,
			children: Array.from(item.querySelectorAll("ol[role='list'] > li > a.table-of-contents__link--nested"), (link) => link.textContent),
		}));
		expect(tree).toEqual([
			{ row: "Prelude", children: [] },
			{ row: "Setup", children: ["Install", "Configure"] },
			{ row: "Usage", children: [] },
		]);
	});

	it("leaves the leading title heading out of the card while the reader body keeps it and its anchor", () => {
		const content = articleBody("<h2>Field notes</h2><p>One</p><h2>Method <a href=\"#method\">¶</a></h2><p>Two</p>");
		const doc = parse(
			`${render({ crawl: { status: "ready" }, content, title: "Field notes" })}${renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, content, appOrigin: APP_ORIGIN }).html}`,
		);

		const slot = doc.querySelector("[data-test-reader-content]");
		assert(slot, "the reader slot must render its content");
		expect([
			Array.from(doc.querySelectorAll("[data-test-toc-section]"), (row) => [row.getAttribute("href"), row.textContent]),
			Array.from(slot.querySelectorAll("h2"), (heading) => heading.id),
		]).toEqual([
			[["#section-method", "Method"]],
			["section-field-notes", "section-method"],
		]);
	});

	it("shows the empty card when the only heading repeats the title", () => {
		const wrapper = wrapperOf(render({ crawl: { status: "ready" }, content: articleBody("<h2>Field notes</h2><p>One</p>"), title: "Field notes" }));

		expect(wrapper.getAttribute("data-test-table-of-contents")).toBe("empty");
	});

	it("loads its client bundle from the same origin, deferred", () => {
		const script = parse(TABLE_OF_CONTENTS_SCRIPT).querySelector("script");
		assert(script, "the script tag must parse");
		expect([script.getAttribute("src"), script.hasAttribute("defer")]).toEqual(["/client-dist/table-of-contents.client.js", true]);
	});
});

describe("renderTableOfContents for a highlighted article", () => {
	const HTML = [
		"<h2>Why it matters</h2><p>The first reason is time.</p>",
		"<h3>How to start</h3><p>Pick one short chapter.</p>",
		"<h2>What to keep</h2><p>Write down one line a day.</p>",
	].join("");
	const crawl: ArticleCrawl = { status: "ready" };

	function highlightOf(input: { exact: string; index: number; note?: string }): Highlight {
		const { text } = normaliseText(collectTextChunks<Node>(parseFragmentRoot(HTML)));
		const start = text.indexOf(input.exact);
		assert.ok(start >= 0, `the article must hold "${input.exact}"`);
		const described = describeRange({ text, start, end: start + input.exact.length });
		return {
			...described,
			highlightId: HighlightIdSchema.parse(`00000000-0000-4000-8000-00000000000${input.index}`),
			highlightOf: TEST_READER_URL,
			anchoredContentHash: "hash",
			anchorState: "anchored",
			orderKey: described.start,
			createdAt: new Date("2026-11-01T00:00:00.000Z"),
			updatedAt: new Date("2026-11-01T00:00:00.000Z"),
			anchorRevision: 0,
			...(input.note === undefined ? {} : { note: input.note }),
		};
	}

	const PASSAGES = ["first reason", "one short chapter", "one line a day", "Write down"];
	const highlightCases = [1, 2, 3, 4].flatMap((count) =>
		[undefined, "Remember this"].map((note) => ({
			count,
			note,
			rows: PASSAGES.slice(0, count).map((exact, index) => highlightOf({ exact, index, note })),
		})),
	);

	it.each(highlightCases)("lists the same sections with $count highlights and note $note as with none", ({ rows }) => {
		const content = articleBody(HTML);

		expect(render({ crawl, content, rows })).toBe(render({ crawl, content }));
	});

	it("keeps a heading's label and anchor when a highlight runs from the heading into its paragraph", () => {
		const across = highlightOf({ exact: "matters\nThe first", index: 1 });

		const wrapper = wrapperOf(render({ crawl, content: articleBody(HTML), rows: [across] }));

		expect(Array.from(wrapper.querySelectorAll("[data-test-toc-section]"), (row) => [row.getAttribute("href"), row.innerHTML])).toEqual([
			["#section-why-it-matters", "Why it matters"],
			["#section-how-to-start", "How to start"],
			["#section-what-to-keep", "What to keep"],
		]);
	});
});

describe("isTableOfContentsVisible", () => {
	it.each(VISIBILITY_CASES)("is $visible when the reader view is $reader", ({ crawl, content, notice, visible }) => {
		expect(isTableOfContentsVisible({ crawl, content, notice })).toBe(visible);
	});
});

describe("renderTableOfContents for a paged body", () => {
	const chapter = (n: number) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(Math.ceil(READER_SECTION_PAGE_THRESHOLD_BYTES / 10))}</p>`;
	const longBody = articleBody([1, 2, 3].map(chapter).join(""));

	function renderPaged(requested: number | undefined): Element {
		return wrapperOf(
			renderTableOfContents({
				page: pageInTheSlot({
					crawl: { status: "ready" },
					content: longBody,
					readerSection: { requested, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES },
				}),
				readerPath: "/queue/a/view",
				title: undefined,
				oob: false,
			}),
		);
	}

	function rowsOf(wrapper: Element) {
		return Array.from(wrapper.querySelectorAll("[data-test-toc-section]"), (row) => ({
			anchor: row.getAttribute("data-test-toc-section"),
			page: row.getAttribute("data-test-toc-page"),
			href: row.getAttribute("href"),
		}));
	}

	it("lists every page's sections on page 2 of 3, each row naming the page that holds it", () => {
		const rows = rowsOf(renderPaged(2));

		expect(rows.map(({ anchor, page }) => ({ anchor, page }))).toEqual([
			{ anchor: "section-chapter-1", page: "1" },
			{ anchor: "section-chapter-2", page: "2" },
			{ anchor: "section-chapter-3", page: "3" },
		]);
	});

	it("links a row on another page to that page's section of the reader, tracked as a section-pager click", () => {
		const row = renderPaged(2).querySelector('[data-test-toc-section="section-chapter-3"]');
		assert(row, "page 2 must list the page-3 row");
		const href = new URL(String(row.getAttribute("href")), APP_ORIGIN);

		expect({
			pathname: href.pathname,
			section: href.searchParams.get("section"),
			utmSource: href.searchParams.get("utm_source"),
			utmContent: href.searchParams.get("utm_content"),
			hash: href.hash,
		}).toEqual({
			pathname: "/queue/a/view",
			section: "3",
			utmSource: "reader",
			utmContent: "section-pager",
			hash: "#section-chapter-3",
		});
	});

	it("links a row on the current page to its anchor alone", () => {
		const row = renderPaged(2).querySelector('[data-test-toc-section="section-chapter-2"]');
		assert(row, "page 2 must list its own row");

		expect(row.getAttribute("href")).toBe("#section-chapter-2");
	});

	it("boosts the card's links into the main swap the pager uses", () => {
		const nav = renderPaged(2).querySelector("nav");
		assert(nav, "a listed card must render its nav");

		expect({
			boost: nav.getAttribute("hx-boost"),
			target: nav.getAttribute("hx-target"),
			select: nav.getAttribute("hx-select"),
			swap: nav.getAttribute("hx-swap"),
		}).toEqual({ boost: "true", target: "main", select: "main", swap: "outerHTML show:none" });
	});

	it("links every row of a body under the threshold to its anchor on page 1", () => {
		const rows = rowsOf(wrapperOf(render({ crawl: { status: "ready" }, content: HEADED_CONTENT })));

		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every(({ href, page }) => String(href).startsWith("#") && page === "1")).toBe(true);
	});
});
