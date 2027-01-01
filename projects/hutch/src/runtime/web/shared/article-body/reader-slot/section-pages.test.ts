import { JSDOM } from "jsdom";
import { highlightSectionStarts, splitReaderBook, WEB_BOOK_THRESHOLD_BYTES, pageOfPlace, pageReaderSections, requestedReaderSection, sectionHref, type SectionPage } from "./section-pages";

const PRELUDE = '<p data-test-prelude>Contents: <a href="#section-ch-3">Chapter 3</a></p>';
const BOOK = [
	PRELUDE,
	'<h2 id="section-ch-1">One</h2><p>First <a href="#section-ch-1">here</a>.</p>',
	'<h2 id="section-ch-2">Two</h2><h2 id="section-a-chapter-s-own-title">Own title</h2><p>Second.</p>',
	'<h2 id="section-ch-3">Three</h2><p>Third.</p>',
].join("");

const READER_PATH = "/queue/abc/view?platform=ios-app&queue=books";

function paged(input: { requested: number | undefined; split?: "every-heading" | "chapter-headings" }) {
	const page = pageReaderSections({
		html: BOOK,
		section: { requested: input.requested, readerPath: READER_PATH, thresholdBytes: 10 },
		split: input.split ?? "chapter-headings",
	});
	if (page.kind !== "paged") throw new Error(`expected a paged body, got ${page.kind}`);
	return page;
}

function h2Ids(html: string): string[] {
	const doc = new JSDOM(`<!doctype html><body>${html}</body>`).window.document;
	return Array.from(doc.querySelectorAll("h2"), (heading) => heading.id);
}

function linkTo(input: { html: string; text: string }): HTMLAnchorElement {
	const doc = new JSDOM(`<!doctype html><body>${input.html}</body>`).window.document;
	const link = Array.from(doc.querySelectorAll("a")).find((anchor) => anchor.textContent === input.text);
	if (!link) throw new Error(`no link "${input.text}"`);
	return link;
}

describe("pageReaderSections", () => {
	it("returns a body at or under the threshold whole and unchanged", () => {
		const page: SectionPage = pageReaderSections({
			html: BOOK,
			section: { requested: 2, readerPath: READER_PATH, thresholdBytes: Buffer.byteLength(BOOK) },
			split: "chapter-headings",
		});

		expect(page).toEqual({ kind: "whole", html: BOOK });
	});

	it("returns a body over the threshold with no page heading whole", () => {
		const html = "<p>One long paragraph.</p>";

		expect(
			pageReaderSections({
				html,
				section: { requested: undefined, readerPath: READER_PATH, thresholdBytes: 1 },
				split: "every-heading",
			}),
		).toEqual({ kind: "whole", html });
	});

	it("puts the prelude and the first chapter on page 1, and keeps every heading in wholeHtml", () => {
		const page = paged({ requested: undefined });

		expect({ ids: h2Ids(page.html), wholeIds: h2Ids(page.wholeHtml), prelude: page.html.includes("data-test-prelude") }).toEqual({
			ids: ["section-ch-1"],
			wholeIds: ["section-ch-1", "section-ch-2", "section-a-chapter-s-own-title", "section-ch-3"],
			prelude: true,
		});
	});

	it("keeps a chapter's own h2 on its chapter's page when splitting at chapter headings", () => {
		const page = paged({ requested: 2 });

		expect({ ids: h2Ids(page.html), total: page.pager.total }).toEqual({
			ids: ["section-ch-2", "section-a-chapter-s-own-title"],
			total: 3,
		});
	});

	it("starts a page at every top-level h2 when splitting at every heading", () => {
		const page = paged({ requested: 3, split: "every-heading" });

		expect({ ids: h2Ids(page.html), total: page.pager.total }).toEqual({
			ids: ["section-a-chapter-s-own-title"],
			total: 4,
		});
	});

	it.each([0, -1, "x", 4])("falls back to page 1 when the request %p does not parse to a page", (raw) => {
		const page = paged({ requested: requestedReaderSection(raw) });

		expect(h2Ids(page.html)).toEqual(["section-ch-1"]);
	});

	it("splits a body that one wrapper holds entirely, as Readability wraps every crawled page", () => {
		const page = pageReaderSections({
			html: `\n<div class="page" id="readability-page-1"><div>\n${BOOK}</div></div>\n`,
			section: { requested: 3, readerPath: READER_PATH, thresholdBytes: 10 },
			split: "chapter-headings",
		});

		if (page.kind !== "paged") throw new Error(`expected a paged body, got ${page.kind}`);
		expect(page.pager.total).toBe(3);
		expect(h2Ids(page.html)).toEqual(["section-ch-3"]);
	});

	it("does not treat a wrapper with text beside it as holding the whole body", () => {
		const html = `<div>${BOOK}</div><!-- note -->Trailing words`;

		expect(
			pageReaderSections({
				html,
				section: { requested: undefined, readerPath: READER_PATH, thresholdBytes: 1 },
				split: "chapter-headings",
			}),
		).toEqual({ kind: "whole", html });
	});

	it("maps each anchor to its page", () => {
		expect(Object.fromEntries(paged({ requested: 1 }).pageOfAnchor)).toEqual({
			"section-ch-1": 1,
			"section-ch-2": 2,
			"section-a-chapter-s-own-title": 2,
			"section-ch-3": 3,
		});
	});

	it("rewrites an in-body link to another page into a boosted section href, and leaves a same-page link alone", () => {
		const page = paged({ requested: 1 });
		const crossPage = linkTo({ html: page.html, text: "Chapter 3" });
		const samePage = linkTo({ html: page.html, text: "here" });

		expect({
			href: crossPage.getAttribute("href"),
			boost: crossPage.getAttribute("hx-boost"),
			target: crossPage.getAttribute("hx-target"),
			select: crossPage.getAttribute("hx-select"),
			swap: crossPage.getAttribute("hx-swap"),
			samePageHref: samePage.getAttribute("href"),
		}).toEqual({
			href: sectionHref({ readerPath: READER_PATH, section: 3, anchorId: "section-ch-3" }),
			boost: "true",
			target: "main",
			select: "main",
			swap: "outerHTML show:none",
			samePageHref: "#section-ch-1",
		});
	});

	describe("attribute values", () => {
		const TITLED = '<p><abbr title="AT&amp;amp;T">AT&amp;T</abbr> and <a href="https://example.com/?a=1&amp;b=2">a link</a></p>';
		const TITLED_BOOK = `<h2 id="section-ch-1">One</h2>${TITLED}<h2 id="section-ch-2">Two</h2><p>Second.</p>`;
		const section = { requested: 1, readerPath: READER_PATH, thresholdBytes: 10 };

		it("keeps them as the body wrote them when the body is split", () => {
			const page = pageReaderSections({ html: TITLED_BOOK, section, split: "chapter-headings" });

			expect(page.kind).toBe("paged");
			expect(page.html).toBe(`<h2 id="section-ch-1">One</h2>${TITLED}`);
		});

		it("keeps them as the body wrote them in a prepared section", () => {
			const page = pageReaderSections({
				html: TITLED,
				section: { ...section, book: { current: 1, total: 2, wholeBytes: 90, anchors: [], outlineHtml: "", html: TITLED, revision: "r1", text: undefined } },
				split: "chapter-headings",
			});

			expect(page.html).toBe(TITLED);
		});

		it("returns the same section when the same body is paged twice", () => {
			const first = pageReaderSections({ html: TITLED_BOOK, section, split: "chapter-headings" });
			const second = pageReaderSections({ html: TITLED_BOOK, section, split: "chapter-headings" });

			expect(second.html).toBe(first.html);
		});
	});

	it("gives page 1 a next link only and the last page a previous link only", () => {
		const first = paged({ requested: 1 }).pager;
		const last = paged({ requested: 3 }).pager;

		expect({ first, last }).toEqual({
			first: {
				current: 1,
				total: 3,
				previousHref: undefined,
				nextHref: sectionHref({ readerPath: READER_PATH, section: 2, anchorId: undefined }),
			},
			last: {
				current: 3,
				total: 3,
				previousHref: sectionHref({ readerPath: READER_PATH, section: 2, anchorId: undefined }),
				nextHref: undefined,
			},
		});
	});
});

describe("sectionHref", () => {
	it("keeps the reader path's own query, adds the section and the anchor, and carries internal tracking", () => {
		const href = sectionHref({ readerPath: READER_PATH, section: 3, anchorId: "section-ch-3" });
		const url = new URL(href, "https://readplace.com");

		expect({
			path: url.pathname,
			questionMarks: href.split("?").length - 1,
			platform: url.searchParams.get("platform"),
			queue: url.searchParams.get("queue"),
			section: url.searchParams.get("section"),
			utmSource: url.searchParams.get("utm_source"),
			hash: url.hash,
		}).toEqual({
			path: "/queue/abc/view",
			questionMarks: 1,
			platform: "ios-app",
			queue: "books",
			section: "3",
			utmSource: "reader",
			hash: "#section-ch-3",
		});
	});

	it("adds the section to a path with no query", () => {
		expect(new URL(sectionHref({ readerPath: "/view/example.com/a", section: 2, anchorId: undefined }), "https://readplace.com").search).toContain(
			"?section=2&",
		);
	});
});

describe("independent book sections", () => {
	it("counts normalised text and one block break between nonempty sections for highlight offsets", () => {
		const html = "<h2>One</h2><p>  A   B </p><h2></h2><h2>Two</h2><p>Café</p><h2>Three</h2>";
		expect(highlightSectionStarts({ html, split: "every-heading", thresholdBytes: 10 })).toEqual([
			0, "One\nA B\n".length, "One\nA B\n".length, "One\nA B\nTwo\nCafé\n".length,
		]);
	});

	it("keeps anchors, the prelude and headings without copying the prose into the outline", () => {
		const book = splitReaderBook({ html: BOOK, split: "every-heading", thresholdBytes: 10 });
		expect(book?.pages).toHaveLength(4);
		expect(new JSDOM(book?.pages[0]).window.document.querySelector("[data-test-prelude] a")?.getAttribute("href")).toBe("#section-ch-3");
		expect(book?.anchors).toContainEqual(["section-ch-3", 4]);
		expect(book?.outlineHtml).toContain("Three");
		expect(book?.outlineHtml).not.toContain("Third.");
	});
	it("breaks a long chapter at a complete paragraph and keeps its chapter heading on the first page", () => {
		const paragraph = `<p>${"text ".repeat(20_001)}</p>`;
		const book = splitReaderBook({ html: `<h2>One</h2>${paragraph}<p>continued</p><h2>Two</h2><p>end</p>`, split: "every-heading", thresholdBytes: WEB_BOOK_THRESHOLD_BYTES });
		expect(book).toBeUndefined();
		const long = splitReaderBook({ html: `<h2>One</h2><div>${paragraph.repeat(11)}<p>continued</p></div><h2>Two</h2><p>end</p>`, split: "every-heading", thresholdBytes: WEB_BOOK_THRESHOLD_BYTES });
		expect(long?.pages[0]).toEqual(`<h2>One</h2>${paragraph}`);
		expect(long?.pages.slice(-2)).toEqual(["<p>continued</p>", "<h2>Two</h2><p>end</p>"]);
	});
});

describe("pageOfPlace", () => {
	const place = { words: "Where the reader stopped", block: 1, within: 0 };
	const pageOfAnchor = new Map([["section-two", 2]]);

	it.each([
		{ title: "the stored page", stored: { part: 3, parts: 4, heading: "section-two" }, page: 3 },
		{ title: "its heading's page when the text splits otherwise now", stored: { part: 3, parts: 5, heading: "section-two" }, page: 2 },
		{ title: "its heading's page when the stored page is past the last", stored: { part: 5, parts: 4, heading: "section-two" }, page: 2 },
		{ title: "page 1 when the heading is gone", stored: { part: 3, parts: 5, heading: "section-gone" }, page: 1 },
		{ title: "page 1 for a place without the page fields", stored: {}, page: 1 },
	])("opens $title", ({ stored, page }) => {
		expect(pageOfPlace({ place: { ...place, ...stored }, total: 4, pageOfAnchor })).toBe(page);
	});

	it("opens page 1 without a place", () => {
		expect(pageOfPlace({ place: undefined, total: 4, pageOfAnchor })).toBe(1);
	});
});
