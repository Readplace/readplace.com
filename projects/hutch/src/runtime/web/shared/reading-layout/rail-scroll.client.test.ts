import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initRailScroll } from "./rail-scroll.client";

const ORIGIN = "https://readplace.test";
const READER_PATH = "/queue/abc/view";
const RAIL = '<aside class="reading-layout__rail"></aside>';
const MAIN = `<main><div id="reader-slot"></div>${RAIL}</main>`;

function openReader(body = MAIN, options = { narrow: true, popover: true }) {
	const { window } = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url: `${ORIGIN}${READER_PATH}` });
	const { document } = window;
	const media = Object.assign(new window.EventTarget(), { matches: options.narrow });
	const shown = new Set<Element>();
	const focused: (string | null | undefined)[] = [];
	initRailScroll({
		document,
		location: window.location,
		narrow: media,
		supportsPopover: () => options.popover,
		showPopover: (panel) => {
			focused.push(document.activeElement?.getAttribute("data-opens"));
			shown.add(panel);
		},
		hidePopover: (panel) => shown.delete(panel),
		isOpen: (panel) => shown.has(panel),
	});

	const find = (selector: string): Element => {
		const element = document.querySelector(selector);
		assert(element, `the page must hold ${selector}`);
		return element;
	};
	const rail = () => find(".reading-layout__rail");

	return {
		rail,
		find,
		focused,
		isOpen: (): boolean => shown.has(rail()),
		open: () => shown.add(rail()),
		click(selector: string): void {
			find(selector).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
		},
		clickDocument(): void {
			document.dispatchEvent(new window.MouseEvent("click"));
		},
		resize(narrow: boolean): void {
			media.matches = narrow;
			media.dispatchEvent(new window.Event("change"));
		},
		scrollRailTo(top: number): void {
			rail().scrollTop = top;
		},
		beforeSwap(input: { target: string; shouldSwap: boolean; responseURL: string }): void {
			const target = find(input.target);
			target.dispatchEvent(
				new window.CustomEvent("htmx:beforeSwap", {
					bubbles: true,
					detail: { target, shouldSwap: input.shouldSwap, xhr: { responseURL: input.responseURL } },
				}),
			);
		},
		replaceMain(html = MAIN): void {
			find("main").outerHTML = html;
			find("main").dispatchEvent(new window.CustomEvent("htmx:afterSwap", { bubbles: true, detail: {} }));
		},
	};
}

describe("initRailScroll", () => {
	it.each([
		["the same address", READER_PATH],
		["another section of the same article", `${READER_PATH}?section=2`],
	])("puts the new rail where the old one was scrolled when the swap answers with %s", (_answer, path) => {
		const page = openReader();
		page.scrollRailTo(120);

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${path}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(120);
	});

	it("leaves the new rail at its top when the swap answers with another article", () => {
		const page = openReader();
		page.scrollRailTo(120);

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}/queue/def/view` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("restores the rail once, so a later swap it did not measure starts at the top", () => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it.each([
		["a response htmx will not swap", { target: "main", shouldSwap: false }],
		["a swap of a part of the page outside the rail", { target: "#reader-slot", shouldSwap: true }],
	])("forgets the kept place on %s", (_case, next) => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });

		page.beforeSwap({ ...next, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("keeps nothing from a page that has no rail", () => {
		const page = openReader("<main></main>");

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("forgets the kept place when the new page has no rail", () => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });

		page.replaceMain("<main></main>");
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});
});

const BOOK_MAIN = `<main><div class="reading-layout"><button data-opens="yes" popovertarget="book-panel" aria-haspopup="dialog"></button><aside class="reading-layout__rail" data-book-panel="book-panel"><template data-book-panel-part><button popovertarget="book-panel" popovertargetaction="hide"></button><h2 id="book-panel-title">Panel</h2></template><section class="highlights-rail"><template><i></i></template><a data-highlight-jump="1" href="#one">Jump</a></section><template data-book-panel-part><p>Report</p></template></aside></div><p data-highlight-rail-copy-status></p><i></i></main>`;
const SAME_ARTICLE = { target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` };

function structureOf(rail: Element): string[] {
	return Array.from(rail.children, (child) => child.localName);
}

describe("the rail of a book", () => {
	const flat = ["template", "section", "template"];
	const panelled = ["button", "h2", "template", "section", "p", "template", "p"];

	it("becomes a panel around the one set of highlights on a narrow screen", () => {
		const page = openReader(BOOK_MAIN);
		const rail = page.rail();

		expect(structureOf(rail)).toEqual(panelled);
		expect(
			["id", "popover", "role", "tabindex", "aria-labelledby", "class"].map((name) => rail.getAttribute(name)),
		).toEqual(["book-panel", "auto", "dialog", "-1", "book-panel-title", "reading-layout__rail book-panel popover--scrimmed"]);
		expect(page.find(".reading-layout").className).toBe("reading-layout reading-layout--book-panel");
		expect(rail.lastElementChild?.hasAttribute("data-highlight-rail-copy-status")).toBe(true);
	});

	it.each([
		["a wide screen", { narrow: false, popover: true }],
		["a browser without popovers", { narrow: true, popover: false }],
	])("stays where it is on %s", (_case, options) => {
		const page = openReader(BOOK_MAIN, options);

		expect(page.find("main").outerHTML).toBe(new JSDOM(BOOK_MAIN).window.document.querySelector("main")?.outerHTML);
	});

	it("returns to the page as it was when the screen widens, closing the panel, and comes back when it narrows", () => {
		const page = openReader(BOOK_MAIN);
		page.open();

		page.resize(false);
		const widened = page.find("main").outerHTML;
		const open = page.isOpen();
		page.resize(true);

		expect(widened).toBe(new JSDOM(BOOK_MAIN).window.document.querySelector("main")?.outerHTML);
		expect(open).toBe(false);
		expect(structureOf(page.rail())).toEqual(panelled);
	});

	it("widens an already closed panel", () => {
		const page = openReader(BOOK_MAIN);

		page.resize(false);

		expect(structureOf(page.rail())).toEqual(flat);
	});

	it("leaves a shorter article's rail alone when the screen changes", () => {
		const page = openReader();

		page.resize(false);
		page.resize(true);

		expect(page.rail().outerHTML).toBe(RAIL);
	});

	it("stays open at the same place after a note is saved or a highlight deleted, with focus due back at its button", () => {
		const page = openReader(BOOK_MAIN);
		page.open();
		page.scrollRailTo(120);

		page.beforeSwap(SAME_ARTICLE);
		page.replaceMain(BOOK_MAIN);

		expect({ open: page.isOpen(), scrollTop: page.rail().scrollTop, focused: page.focused }).toEqual({
			open: true,
			scrollTop: 120,
			focused: ["yes"],
		});
	});

	it("is not reopened over a page that has no panel", () => {
		const page = openReader(BOOK_MAIN);
		page.open();

		page.beforeSwap(SAME_ARTICLE);
		page.replaceMain();

		expect(page.isOpen()).toBe(false);
	});

	it("closes on Jump, and the section that answers opens with the panel closed", () => {
		const page = openReader(BOOK_MAIN);
		page.open();

		page.click("[data-highlight-jump]");
		const afterJump = page.isOpen();
		page.beforeSwap(SAME_ARTICLE);
		page.replaceMain(BOOK_MAIN);

		expect([afterJump, page.isOpen()]).toEqual([false, false]);
	});

	it("stays open on any other press", () => {
		const page = openReader(BOOK_MAIN);
		page.open();

		page.click("h2");
		page.clickDocument();

		expect(page.isOpen()).toBe(true);
	});

	it("does nothing on Jump while it is closed, or with no rail on the page", () => {
		const page = openReader('<main><a data-highlight-jump="1" href="#one">Jump</a></main>');
		page.click("[data-highlight-jump]");
		const book = openReader(BOOK_MAIN);

		book.click("[data-highlight-jump]");

		expect(book.isOpen()).toBe(false);
	});
});
