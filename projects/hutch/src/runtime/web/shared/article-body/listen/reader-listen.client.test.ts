import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initReaderListen } from "./reader-listen.client";

const HOST = "data-reader-listen-host";
const OFFERED = "readplace-listen-offered";
const TOOLBAR_BOTTOM = 100;
const ON_SCREEN = 101;

const FIRST = "The sea rises and falls twice a day.";
const SECOND = "The moon pulls hardest on the side that faces it.";
const PARAGRAPHS = `<h2 id="own-title">How tides work</h2><p>${FIRST}</p><p>${SECOND}</p>`;
const SITE = '<span class="article-body__site" title="example.com">the site</span>';
const PAGER = '<nav><span class="article-body__section-pager-position"> Page 2\n of 9 </span></nav>';

function createPage(input: {
	content: string;
	titleBottom?: number;
	bottoms?: Record<string, number>;
	site?: string;
	outside?: string;
	answers?: boolean;
}) {
	const { document, CustomEvent, Event } = new JSDOM(`<!doctype html><html><body><main>
		<div class="article-body__toolbar">
			<details open><summary id="reader-article-menu" tabindex="0">More</summary>
				<button type="button" data-reader-listen data-article-id="article-1"><span id="listen-label">Listen</span></button>
			</details>
			<button type="button" id="elsewhere">Share</button>
		</div>
		<h1 id="reader-article-title"> How tides
			work </h1>${input.site ?? SITE}
		<div class="article-body__content">${input.content}</div>${input.outside ?? ""}
	</main></body></html>`).window;
	const find = (selector: string): HTMLElement => {
		const element = document.querySelector<HTMLElement>(selector);
		assert(element, `the fixture holds ${selector}`);
		return element;
	};
	const bottomAt = (bottom: number) => (): DOMRect => ({
		x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom, toJSON: () => ({}),
	});
	find(".article-body__toolbar").getBoundingClientRect = bottomAt(TOOLBAR_BOTTOM);
	find("#reader-article-title").getBoundingClientRect = bottomAt(input.titleBottom ?? TOOLBAR_BOTTOM);

	const sent: unknown[] = [];
	const focused: unknown[] = [];
	find("#reader-article-menu").focus = (options) => {
		focused.push(options);
	};
	const offer = () => document.dispatchEvent(new CustomEvent(OFFERED));
	const content = find(".article-body__content");
	let walks = 0;
	const childNodes = content.childNodes;
	Object.defineProperty(content, "childNodes", {
		get: () => {
			walks += 1;
			return childNodes;
		},
	});

	return {
		document,
		sent,
		focused,
		find,
		offer,
		walks: () => walks,
		start: () =>
			initReaderListen({
				document,
				send: (message) => {
					sent.push(message);
					if (input.answers) offer();
				},
				bottomOf: (node) => input.bottoms?.[String(node.textContent)] ?? ON_SCREEN,
			}),
		settle: (html: string) => {
			content.innerHTML = html;
			content.dispatchEvent(new Event("htmx:afterSettle", { bubbles: true }));
		},
		clickTheDocument: () => document.dispatchEvent(new Event("click")),
		click: (selector: string) => find(selector).dispatchEvent(new Event("click", { bubbles: true })),
	};
}

function listenSentFrom(input: Parameters<typeof createPage>[0]): unknown {
	const page = createPage({ ...input, answers: true });
	page.start();
	page.click("#listen-label");
	assert.equal(page.sent.length, 2);
	return page.sent[1];
}

const SAMPLE = {
	type: "listen",
	articleId: "article-1",
	title: "How tides work",
	siteName: "example.com",
	start: 1,
	blocks: ["How tides work", FIRST, SECOND],
};

describe("asks once, shows the row when answered, sends the article on a tap", () => {
	it("sends the article from the first paragraph once the title is above the toolbar", () => {
		const message = listenSentFrom({ content: PARAGRAPHS });

		expect(JSON.stringify(message)).toBe(
			'{"type":"listen","articleId":"article-1","title":"How tides work","siteName":"example.com","start":1,"blocks":["How tides work","The sea rises and falls twice a day.","The moon pulls hardest on the side that faces it."]}',
		);
		expect(message).toStrictEqual(SAMPLE);
	});

	it("starts at the title while the title shows", () => {
		expect(listenSentFrom({ content: PARAGRAPHS, titleBottom: TOOLBAR_BOTTOM + 1 })).toStrictEqual({ ...SAMPLE, start: 0 });
	});

	it("starts at the title when no paragraph is below the toolbar", () => {
		expect(
			listenSentFrom({ content: PARAGRAPHS, bottoms: { [FIRST]: -20, [SECOND]: TOOLBAR_BOTTOM } }),
		).toStrictEqual({ ...SAMPLE, start: 0 });
	});

	it("starts at the paragraph whose last words are below the toolbar", () => {
		expect(
			listenSentFrom({
				content: `<p>${FIRST}</p><p>The moon pulls <b>hardest</b></p><p>Two <b>highs</b></p>`,
				bottoms: { [FIRST]: 0, "The moon pulls ": ON_SCREEN, hardest: TOOLBAR_BOTTOM, "Two ": 0 },
			}),
		).toStrictEqual({ ...SAMPLE, start: 3, blocks: ["How tides work", FIRST, "The moon pulls hardest", "Two highs"] });
	});

	it("sends an empty site name when the page shows none", () => {
		expect(listenSentFrom({ content: PARAGRAPHS, site: "" })).toStrictEqual({ ...SAMPLE, siteName: "" });
	});

	it("sends the pager's label while one page of a book is loaded", () => {
		expect(
			listenSentFrom({ content: `<div data-book-page="2"><p>${FIRST}</p></div>`, outside: PAGER }),
		).toStrictEqual({ ...SAMPLE, pageLabel: "Page 2 of 9", blocks: ["How tides work", FIRST] });
	});

	it("sends the text of two loaded pages without a label", () => {
		expect(
			listenSentFrom({
				content: `<div data-book-page="2"><p>${FIRST}</p></div><div data-book-page="3"><p>${SECOND}</p></div>`,
				outside: PAGER,
			}),
		).toStrictEqual(SAMPLE);
	});

	it("closes the menu and puts the focus on its toggle", () => {
		const page = createPage({ content: PARAGRAPHS, answers: true });
		page.start();

		page.click("[data-reader-listen]");

		expect(page.find("details").hasAttribute("open")).toBe(false);
		expect(page.focused).toEqual([{ preventScroll: true }]);
	});

	it("sends nothing on a click elsewhere", () => {
		const page = createPage({ content: PARAGRAPHS, answers: true });
		page.start();

		page.click("#elsewhere");
		page.clickTheDocument();

		expect(page.sent).toEqual([{ type: "listenAvailable" }]);
		expect(page.find("details").hasAttribute("open")).toBe(true);
	});

	it("shows the row only after an app answers", () => {
		const page = createPage({ content: PARAGRAPHS });
		page.start();
		expect(page.sent).toEqual([{ type: "listenAvailable" }]);
		expect(page.document.documentElement.hasAttribute(HOST)).toBe(false);

		page.offer();

		expect(page.document.documentElement.getAttribute(HOST)).toBe("");
	});

	it("hears an answer that comes while it asks", () => {
		const page = createPage({ content: PARAGRAPHS, answers: true });

		page.start();

		expect(page.sent).toEqual([{ type: "listenAvailable" }]);
		expect(page.document.documentElement.getAttribute(HOST)).toBe("");
	});

	it.each([
		["the article has no words", { content: "<p>* * *</p>" }],
		["the page plays audio", { content: PARAGRAPHS, outside: "<audio data-player-audio></audio>" }],
	])("neither asks nor shows the row when %s", (_name, input) => {
		const page = createPage(input);
		page.start();

		page.offer();

		expect(page.sent).toEqual([]);
		expect(page.document.documentElement.hasAttribute(HOST)).toBe(false);
	});

	it("neither asks nor shows the row while the page has no article body", () => {
		const page = createPage({ content: PARAGRAPHS });
		page.find(".article-body__content").remove();
		page.start();

		page.offer();

		expect(page.sent).toEqual([]);
		expect(page.document.documentElement.hasAttribute(HOST)).toBe(false);
	});

	it("refuses a page whose article has no title", () => {
		const page = createPage({ content: PARAGRAPHS });
		page.find("#reader-article-title").remove();

		expect(() => page.start()).toThrow("a reader page that shows an article holds #reader-article-title");
	});

	it("asks once when the text comes in a later settle", () => {
		const page = createPage({ content: "" });
		page.start();
		expect(page.sent).toEqual([]);

		page.settle(PARAGRAPHS);
		page.settle(PARAGRAPHS);

		expect(page.sent).toEqual([{ type: "listenAvailable" }]);
	});

	it("does not read the article again on a settle until an app answers", () => {
		const page = createPage({ content: PARAGRAPHS });
		page.start();
		expect(page.walks()).toBe(1);

		page.settle(PARAGRAPHS);
		expect(page.walks()).toBe(1);

		page.offer();
		page.settle(PARAGRAPHS);
		expect(page.walks()).toBe(3);
	});

	it("takes the row away when a later swap takes the words away, and brings it back with them", () => {
		const page = createPage({ content: PARAGRAPHS, answers: true });
		page.start();

		page.settle("");
		expect(page.document.documentElement.hasAttribute(HOST)).toBe(false);

		page.settle(PARAGRAPHS);
		expect(page.document.documentElement.getAttribute(HOST)).toBe("");
		expect(page.sent).toEqual([{ type: "listenAvailable" }]);
	});
});
