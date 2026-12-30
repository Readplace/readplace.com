import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
	originalUrlFromViewPath,
	viewPathFor,
} from "../../../pages/view/view-path";
import { renderBookContinuation, renderReaderReady } from "./reader-ready.component";
import { renderTableOfContents } from "../table-of-contents/table-of-contents.component";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "./section-pages";
import { articleBody } from "@packages/test-fixtures";
import { type Highlight, HighlightIdSchema } from "@packages/domain/article";
import * as highlightText from "@packages/domain/article/highlight";
import { collectTextChunks, describeRange, normaliseText } from "@packages/domain/article/highlight";
import { parseHTML } from "linkedom";

const TEST_READER_SECTION = { requested: undefined, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };
const TEST_READER_URL = "https://example.com/post";

const APP_ORIGIN = "https://readplace.com";
const VIEW_PREFIX = "/view/";

function articleUrlsAnAnchorWalkWouldMint(
	doc: Document,
	articleUrl: string,
): string[] {
	const readerUrl = new URL(viewPathFor(articleUrl), APP_ORIGIN);
	return Array.from(readerContent(doc).querySelectorAll("a"))
		.map((anchor) => String(anchor.getAttribute("href")))
		.map((href) => new URL(href, readerUrl.href))
		.filter(
			(url) => url.origin === APP_ORIGIN && url.pathname.startsWith(VIEW_PREFIX),
		)
		.map((url) => {
			const minted = originalUrlFromViewPath(
				url.pathname.slice(VIEW_PREFIX.length),
			);
			assert(minted, "a /view path must decode back to an article URL");
			return minted;
		});
}

function parse(html: string) {
	return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window
		.document;
}

function readerContent(doc: Document): Element {
	const content = doc.querySelector("[data-test-reader-content]");
	assert(content, "reader content must be rendered");
	return content;
}

describe("renderReaderReady", () => {
	it("renders the article content as document text a reader or extractor can read", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: "https://readplace.com", content: articleBody("<p>Body copy</p>") }).html);

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		expect(slot.getAttribute("data-reader-status")).toBe("ready");
		expect(readerContent(doc).innerHTML.trim()).toBe("<p>Body copy</p>");
		expect(doc.body.textContent).toContain("Body copy");
	});

	it("carries the article content on a styled div, not a frame the page has to measure", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: "https://readplace.com", content: articleBody("<p>x</p>") }).html);

		const content = readerContent(doc);
		expect(content.tagName).toBe("DIV");
		expect(content.classList.contains("article-body__content")).toBe(true);
	});

	it("lets the browser take the body's direction from the article's own text", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: "https://readplace.com", content: articleBody("<p>مرحبا بالعالم</p>") }).html);

		expect(readerContent(doc).getAttribute("dir")).toBe("auto");
	});

	it("strips event-handler attributes from captured markup, which the page origin would otherwise execute", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody('<p>safe</p><img src="https://cdn.example.com/x.jpg" onerror="alert(1)">'),
				appOrigin: "https://readplace.com",
			}).html,
		);

		const image = readerContent(doc).querySelector("img");
		assert(image, "the captured image must still render");
		expect(image.getAttribute("src")).toBe("https://cdn.example.com/x.jpg");
		expect(image.hasAttribute("onerror")).toBe(false);
	});

	it("strips a captured stylesheet so article CSS cannot repaint the page around it", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody("<style>body { position: fixed; }</style><p>safe</p>"),
				appOrigin: "https://readplace.com",
			}).html,
		);

		expect(readerContent(doc).innerHTML.trim()).toBe("<p>safe</p>");
	});

	it("retargets a same-host link to the reader's own tab", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody('<a href="https://readplace.com/queue" target="_blank">Readlist</a>'),
				appOrigin: "https://readplace.com",
			}).html,
		);

		const link = readerContent(doc).querySelector("a");
		assert(link, "the captured link must still render");
		expect(link.getAttribute("target")).toBe("_top");
	});

	it("leaves an external link's own target alone", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody('<a href="https://example.com/post" target="_blank">Post</a>'),
				appOrigin: "https://readplace.com",
			}).html,
		);

		const link = readerContent(doc).querySelector("a");
		assert(link, "the captured link must still render");
		expect(link.getAttribute("target")).toBe("_blank");
	});

	it("preserves the article URL an anchor walk reaches without minting its /null sibling", () => {
		const articleUrl = "https://www.jwz.org/hacks/";
		const captured =
			'<p><a href="#lispm">#</a>\n<A HREF="ftp://ftp.cs.cmu.edu/user/ai/lang/lisp/code/impdep/explorer/0.html" NAME="lispm">\nLisp Machines</A></p>';

		const doc = parse(
			renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, content: articleBody(captured), appOrigin: APP_ORIGIN }).html,
		);

		expect(articleUrlsAnAnchorWalkWouldMint(doc, articleUrl)).toEqual([
			"https://www.jwz.org/hacks/",
		]);
		expect(doc.body.textContent).toContain("Lisp Machines");
	});

	it("gives each section heading the id its table-of-contents row links to", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody("<h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p>"),
				appOrigin: APP_ORIGIN,
			}).html,
		);

		const ids = Array.from(readerContent(doc).querySelectorAll("h2, h3"), (heading) => heading.id);
		expect(ids).toEqual(["section-why-it-matters", "section-how-to-start"]);
	});

	it("replaces a publisher id on a heading with the minted id, so captured markup cannot claim a swap target", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody('<h2 id="article-body-reader-slot">Overview</h2><p>Body copy</p>'),
				appOrigin: APP_ORIGIN,
			}).html,
		);

		const heading = readerContent(doc).querySelector("h2");
		assert(heading, "the captured heading must still render");
		expect(heading.id).toBe("section-overview");
		expect(doc.querySelectorAll("#article-body-reader-slot")).toHaveLength(1);
	});

	it("never decodes an entity-encoded href into a live javascript: link while it mints the section ids", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				content: articleBody('<h2>Overview</h2><p><a href="&amp;amp;#106;avascript:alert(1)">Click</a></p>'),
				appOrigin: APP_ORIGIN,
			}).html,
		);

		expect(readerContent(doc).innerHTML.trim()).toBe(
			'<h2 id="section-overview">Overview</h2><p><span>Click</span></p>',
		);
	});

	it("flags the slot with hx-swap-oob when oob is true so HTMX swaps replace the live slot", () => {
		const doc = parse(
			renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, content: articleBody("<p>x</p>"), oob: true, appOrigin: "https://readplace.com" }).html,
		);

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		expect(slot.getAttribute("hx-swap-oob")).toBe("outerHTML");
	});

	it("omits hx-swap-oob when oob is absent (initial SSR render)", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: "https://readplace.com", content: articleBody("<p>x</p>") }).html);

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		expect(slot.hasAttribute("hx-swap-oob")).toBe(false);
	});

	it("labels each body cell with its column heading, hides the header row the labels carry, and marks a table that fits the grid", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody(
					"<table><thead><tr><th>stage</th><th>owner</th></tr></thead><tbody><tr><td>extract</td><td>parser</td></tr></tbody></table>",
				),
			}).html,
		);

		const content = readerContent(doc);
		expect(Array.from(content.querySelectorAll("td"), (cell) => cell.getAttribute("data-label"))).toEqual([
			"stage",
			"owner",
		]);
		expect(content.querySelector("thead tr")?.hasAttribute("data-reader-header")).toBe(true);
		expect(content.querySelector("table")?.hasAttribute("data-reader-fits")).toBe(true);
	});

	it("keeps a title row visible and out of the labels, joining the headings below it outer row first", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody(
					'<table><thead><tr><th colspan="3">Bundle sizes</th></tr><tr><th rowspan="2">name</th><th colspan="2">size</th></tr><tr><th>w</th><th>h</th></tr></thead><tbody><tr><td>n</td><td>1</td><td>2</td></tr></tbody></table>',
				),
			}).html,
		);

		const content = readerContent(doc);
		expect(Array.from(content.querySelectorAll("td"), (cell) => cell.getAttribute("data-label"))).toEqual([
			"name",
			"size · w",
			"size · h",
		]);
		expect(Array.from(content.querySelectorAll("thead tr"), (row) => row.hasAttribute("data-reader-header"))).toEqual([
			false,
			true,
			true,
		]);
	});

	it("labels a row header in the body with the heading over its column", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody(
					"<table><thead><tr><th>Model</th><th>ain</th></tr></thead><tbody><tr><th>whisper</th><td>1.2</td></tr></tbody></table>",
				),
			}).html,
		);

		expect(readerContent(doc).querySelector("tbody th")?.getAttribute("data-label")).toBe("Model");
	});

	it("carries a heading's quotes and markup into its label as text, never as an element", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody(
					"<table><thead><tr><th>a \"b\" &lt;i&gt;</th><th>x</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
				),
			}).html,
		);

		const content = readerContent(doc);
		expect(content.querySelector("td")?.getAttribute("data-label")).toBe('a "b" <i>');
		expect(content.querySelector("i")).toBeNull();
	});

	it("drops reader attributes the captured markup already carried", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody(
					`<table data-reader-fits="" data-reader-flow=""><tbody><tr data-reader-header=""><td data-label="fake">${"x".repeat(100)}</td><td>y</td></tr></tbody></table>`,
				),
			}).html,
		);

		expect(
			readerContent(doc).querySelector("[data-label], [data-reader-header], [data-reader-fits], [data-reader-flow]"),
		).toBeNull();
	});

	it("marks a one-column table to read as the text it holds", () => {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: TEST_READER_SECTION,
				url: TEST_READER_URL,
				appOrigin: "https://readplace.com",
				content: articleBody("<table><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table>"),
			}).html,
		);

		expect(readerContent(doc).querySelector("table")?.hasAttribute("data-reader-flow")).toBe(true);
	});
});

describe("renderReaderReady paged body", () => {
	const chapter = (n: number) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(Math.ceil(READER_SECTION_PAGE_THRESHOLD_BYTES / 10))}</p>`;
	const longBody = articleBody([1, 2, 3].map(chapter).join(""));

	it("renders a pager whose next link boosts like the next-read link", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: APP_ORIGIN, content: longBody }).html);

		const pager = doc.querySelector("[data-test-section-pager]");
		assert(pager, "a paged body must render the pager");
		expect(pager.getAttribute("data-section-current")).toBe("1");
		expect(pager.getAttribute("data-section-total")).toBe("3");
		const next = pager.querySelector("[data-test-section-next]");
		assert(next, "page 1 must link to page 2");
		expect(next.getAttribute("href")).toContain("section=2");
		expect({
			boost: next.getAttribute("hx-boost"),
			target: next.getAttribute("hx-target"),
			select: next.getAttribute("hx-select"),
			swap: next.getAttribute("hx-swap"),
		}).toEqual({ boost: "true", target: "main", select: "main", swap: "outerHTML show:none scroll:html:top" });
		expect(pager.querySelector("[data-test-section-previous]")).toBeNull();
	});

	it("gives every section of a book its own direction", () => {
		const sectionOf = (current: number) => ({
			presentation: "article" as const,
			offersFeedLinks: false,
			readerSection: {
				...TEST_READER_SECTION,
				requested: current,
				book: { html: "<p>نص</p>", current, total: 2, wholeBytes: 0, anchors: [], outlineHtml: "", revision: "r1" },
			},
			url: TEST_READER_URL,
			appOrigin: APP_ORIGIN,
			content: articleBody("<p>نص</p>"),
		});
		const directions = (html: string) =>
			Array.from(parse(html).querySelectorAll("[data-book-page]"), (section) => [
				section.getAttribute("data-book-page"),
				section.getAttribute("dir"),
			]);

		expect(directions(renderReaderReady(sectionOf(1)).html)).toEqual([["1", "auto"]]);
		expect(directions(renderBookContinuation(sectionOf(2)))).toEqual([["2", "auto"]]);
	});

	it("renders no pager for a body under the threshold", () => {
		const doc = parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: APP_ORIGIN, content: articleBody(chapter(1).slice(0, 200)) }).html);

		expect(doc.querySelector("[data-test-section-pager]")).toBeNull();
	});

	it("pages the same body under a smaller threshold and not under the production threshold", () => {
		const smallBody = articleBody([1, 2, 3].map((n) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(60)}</p>`).join(""));
		const render = (thresholdBytes: number) =>
			parse(renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: { ...TEST_READER_SECTION, thresholdBytes }, url: TEST_READER_URL, appOrigin: APP_ORIGIN, content: smallBody }).html);

		expect(render(600).querySelector("[data-test-section-pager]")).not.toBeNull();
		expect(render(READER_SECTION_PAGE_THRESHOLD_BYTES).querySelector("[data-test-section-pager]")).toBeNull();
	});
});

describe("renderReaderReady highlight share", () => {
	const SHARE_ID = HighlightIdSchema.parse("66666666-6666-4666-8666-666666666666");
	const SCOPE = { articleId: "abc", readlist: [], surface: [["platform", "ios"]] as [string, string][] };
	const SHARE = {
		title: "A title",
		sharing: { kind: "view" as const, url: "https://readplace.com/view/example.com/post" },
		campaign: "reader-internal" as const,
	};

	function highlightOf(input: { html: string; exact: string }): Highlight {
		const { document } = parseHTML(`<!DOCTYPE html><html><body><div id="probe">${input.html}</div></body></html>`);
		const root = document.querySelector("div#probe");
		assert(root);
		const text = normaliseText(collectTextChunks<Node>(root)).text;
		const start = text.indexOf(input.exact);
		assert.ok(start >= 0);
		const described = describeRange({ text, start, end: start + input.exact.length });
		return {
			highlightId: SHARE_ID,
			highlightOf: TEST_READER_URL,
			exact: described.exact,
			prefix: described.prefix,
			suffix: described.suffix,
			start: described.start,
			end: described.end,
			anchoredContentHash: "hash",
			anchorState: "anchored",
			orderKey: 0,
			createdAt: new Date("2026-11-01T00:00:00.000Z"),
			updatedAt: new Date("2026-11-01T00:00:00.000Z"),
			anchorRevision: 0,
		};
	}

	function shareButton(input: { html: string; highlight: Highlight; thresholdBytes?: number; share?: typeof SHARE }): Element {
		const doc = parse(
			renderReaderReady({
				presentation: "article",
				offersFeedLinks: false,
				readerSection: { ...TEST_READER_SECTION, thresholdBytes: input.thresholdBytes ?? READER_SECTION_PAGE_THRESHOLD_BYTES },
				url: TEST_READER_URL,
				appOrigin: APP_ORIGIN,
				content: articleBody(input.html),
				highlights: { rows: [input.highlight], canonicalContentHash: "hash", scope: SCOPE, share: input.share ?? SHARE },
			}).html,
		);
		const panel = doc.querySelector(`[data-highlight-popover="${SHARE_ID}"]`);
		assert(panel, "a placed highlight with a scope gets a panel");
		expect(panel.getAttribute("data-highlight-share-beacon")).toBe("/queue/abc/highlights/shared?platform=ios");
		const button = panel.querySelector("[data-highlight-share]");
		assert(button);
		return button;
	}

	const tagged = `https://readplace.com/view/example.com/post?utm_source=highlight-share&utm_medium=native-share&utm_campaign=reader-internal&utm_content=reader-view`;

	it("shares the passage in the page's own characters with a text fragment that keeps its em dash", () => {
		const html = "<p>Before. Wait — then go. After.</p>";
		const button = shareButton({ html, highlight: highlightOf({ html, exact: "Wait - then go." }) });

		expect([button.getAttribute("data-share-text"), button.getAttribute("data-share-url")]).toEqual([
			"“Wait — then go.”",
			`${tagged}#:~:text=Wait%20%E2%80%94%20then%20go.`,
		]);
	});

	it("shares the Farewell highlight with its unique opening on native and WhatsApp and its full range on X", () => {
		const passage = "As AI continues to spread through your lives, you will find that controlling the models you use gradually transforms from an issue of Free Speech into an issue of Free Thought. AI will be the lens through which you see the world, not just a tool for getting things done. The fight for the ability to shape that lens yourself is nothing less than the fight for the humanity in you.";
		const html = `<p>${passage}</p>`;
		const url = "https://readplace.com/view/github.com/p-e-w/heretic/issues/601";
		const button = shareButton({
			html,
			highlight: highlightOf({ html, exact: passage }),
			share: { ...SHARE, title: "Farewell", sharing: { kind: "view", url } },
		});
		const panel = button.closest("[data-highlight-popover]");
		assert(panel);
		const whatsapp = panel.querySelector('[data-highlight-share-target="whatsapp"]');
		const x = panel.querySelector('[data-highlight-share-target="x"]');
		assert(whatsapp && x);
		const opening = "#:~:text=As%20AI%20continues%20to%20spread%20through";
		const full = `${opening},fight%20for%20the%20humanity%20in%20you.`;
		const link = (medium: string) =>
			`${url}?utm_source=highlight-share&utm_medium=${medium}&utm_campaign=reader-internal&utm_content=reader-view`;

		expect(button.getAttribute("data-share-text")).toBe(`“${passage}”`);
		expect(button.getAttribute("data-share-url")).toBe(link("native-share") + opening);
		expect(whatsapp.getAttribute("href")).toBe(
			`https://wa.me/?text=${encodeURIComponent(`“${passage}”\nFarewell ${link("whatsapp")}${opening}`)}`,
		);
		expect(x.getAttribute("href")).toBe(
			`https://x.com/intent/post?url=${encodeURIComponent(link("x") + full)}&text=${encodeURIComponent(`“${passage}”\nFarewell`)}`,
		);
		expect([button, whatsapp, x].map((item) => item.getAttribute("data-share-fragment"))).toEqual(["true", "true", "true"]);
	});

	it("shares an edited highlight's current passage and its fragment", () => {
		const html = "<p>The new words stand here.</p>";
		const highlight: Highlight = { ...highlightOf({ html, exact: "new words" }), basisQuote: "old words" };
		const button = shareButton({ html, highlight });

		expect([button.getAttribute("data-share-text"), button.getAttribute("data-share-url")]).toEqual([
			"“new words”",
			`${tagged}#:~:text=new%20words`,
		]);
	});

	it("shares a highlight on an article split into section pages without a fragment", () => {
		const html = [1, 2, 3].map((n) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(60)}marker${n}</p>`).join("");
		const button = shareButton({ html, highlight: highlightOf({ html, exact: "marker1" }), thresholdBytes: 600 });

		expect([button.getAttribute("data-share-url"), button.getAttribute("data-share-fragment")]).toEqual([tagged, "false"]);
	});
});

describe("renderReaderReady with no highlights", () => {
	const SCOPE = { articleId: "abc", readlist: [], surface: [] };
	const SHARE = {
		title: "A title",
		sharing: { kind: "view" as const, url: "https://readplace.com/view/example.com/post" },
		campaign: "reader-internal" as const,
	};
	let normalisations: jest.SpiedFunction<typeof highlightText.normaliseText>;
	let articleNumber = 0;

	function uniqueBody(): string {
		articleNumber += 1;
		return [
			`<h2>Part ${articleNumber}</h2><p>${"word ".repeat(150)}<a href="${APP_ORIGIN}/queue">home</a> <mark id="m" class="pub">their mark</mark></p>`,
			"<h2>Part two</h2><p>Second part.</p><table><tbody><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>Free</td></tr></tbody></table>",
			"<h2>Part three</h2><p>Third part.</p>",
		].join("");
	}

	beforeEach(() => {
		normalisations = jest.spyOn(highlightText, "normaliseText");
	});

	afterEach(() => {
		normalisations.mockRestore();
	});

	it("renders a reader's empty, shareable page as an anonymous reader sees it, without normalising its text", () => {
		const content = articleBody(uniqueBody());
		const owner = renderReaderReady({
			presentation: "article",
			offersFeedLinks: false,
			readerSection: TEST_READER_SECTION,
			url: TEST_READER_URL,
			appOrigin: APP_ORIGIN,
			content,
			highlights: { rows: [], canonicalContentHash: undefined, scope: SCOPE, share: SHARE },
		});
		const anonymous = renderReaderReady({ presentation: "article", offersFeedLinks: false, readerSection: TEST_READER_SECTION, url: TEST_READER_URL, appOrigin: APP_ORIGIN, content });

		expect(normalisations).not.toHaveBeenCalled();
		expect(owner.states).toEqual([]);
		const doc = parse(owner.html);
		expect(readerContent(doc).innerHTML).toBe(readerContent(parse(anonymous.html)).innerHTML);
		expect(doc.querySelector("[data-highlight-popover]")).toBeNull();
		expect(Array.from(readerContent(doc).querySelectorAll("mark"), (mark) => mark.attributes.length)).toEqual([0]);
		expect(Array.from(readerContent(doc).querySelectorAll("h2"), (heading) => heading.id.length > 0)).toEqual([true, true, true]);
		expect(readerContent(doc).querySelector("table")?.hasAttribute("data-reader-fits")).toBe(true);
	});

	it("renders a paged page, its continuation and its table of contents without normalising the text", () => {
		const content = articleBody(uniqueBody());
		const readerSection = { ...TEST_READER_SECTION, requested: 2, thresholdBytes: 600 };
		const ready = renderReaderReady({
			presentation: "article",
			offersFeedLinks: false,
			readerSection,
			url: TEST_READER_URL,
			appOrigin: APP_ORIGIN,
			content,
			highlights: { rows: [], canonicalContentHash: undefined, scope: SCOPE, share: SHARE },
		});
		const page = parse(ready.html);
		const continuation = parse(
			renderBookContinuation({ presentation: "article", readerSection, url: TEST_READER_URL, appOrigin: APP_ORIGIN, content }),
		);
		const contents = parse(
			renderTableOfContents({
				page: ready.page,
				readerPath: readerSection.readerPath,
				title: undefined,
				oob: false,
			}),
		);

		expect(normalisations).not.toHaveBeenCalled();
		expect(page.querySelector("[data-test-section-pager]")).not.toBeNull();
		expect(readerContent(page).textContent).toContain("Second part.");
		expect(continuation.body.textContent).toContain("Second part.");
		expect(Array.from(contents.querySelectorAll("a"), (link) => link.textContent?.trim())).toEqual(
			expect.arrayContaining(["Part two", "Part three"]),
		);
	});
});
