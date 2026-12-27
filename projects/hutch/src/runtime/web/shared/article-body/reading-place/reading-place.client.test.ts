import assert from "node:assert/strict";
import type { ReadingPlace } from "@packages/domain/article";
import { JSDOM } from "jsdom";
import { renderReadingPlace } from "./reading-place.component";
import { initReadingPlace } from "./reading-place.client";

interface Box {
	top: number;
	height: number;
}

type Layout = Record<string, Box | undefined>;

const CONTENT = `<div class="article-body__content">
	<p id="first">The first paragraph.</p>
	<p id="saved">The saved   paragraph.</p>
	<table><tr id="header"><th id="head">Stage</th></tr><tr><td id="cell">Crawl</td></tr></table>
	<p id="last">The last paragraph.</p>
</div>`;

const LAYOUT: Layout = {
	first: { top: 100, height: 200 },
	saved: { top: 400, height: 200 },
	head: undefined,
	cell: { top: 700, height: 40 },
	last: { top: 800, height: 100 },
};

const SAVED: ReadingPlace = { words: "The saved paragraph.", block: 1, within: 25 };
const SAVED_LINE = 450;
const TOP = 0;

function form(input: { article?: string; query?: string; place?: ReadingPlace }): string {
	return renderReadingPlace({ action: `/queue/${input.article ?? "abc"}/place${input.query ?? ""}`, place: input.place });
}

interface PageInput {
	main?: string;
	search?: string;
	hash?: string;
	navigationType?: string;
	edge?: number;
	focused?: boolean;
}

function open(input: PageInput = {}) {
	const main = input.main ?? CONTENT + form({ place: SAVED });
	const dom = new JSDOM(
		`<!DOCTYPE html><html><body><button id="toolbar">Mark as read</button><main>${main}</main></body></html>`,
		{ url: `https://readplace.com/queue/abc/view${input.search ?? ""}${input.hash ?? ""}` },
	);
	const { document } = dom.window;
	const page = { scrollY: 0, layout: structuredClone(LAYOUT) };
	const listeners = { scroll: () => {}, settle: () => {}, resize: () => {} };
	const { HTMLElement: ElementPrototype, DOMRect } = dom.window;
	const boxOf = (element: Element) => page.layout[element.id];
	Object.defineProperty(ElementPrototype.prototype, "getClientRects", {
		value: function rects(this: Element) {
			return boxOf(this) === undefined ? [] : [{}];
		},
	});
	Object.defineProperty(ElementPrototype.prototype, "getBoundingClientRect", {
		value: function rect(this: Element) {
			const box = boxOf(this);
			return box === undefined
				? DOMRect.fromRect()
				: DOMRect.fromRect({ x: 0, y: box.top - page.scrollY, width: 100, height: box.height });
		},
	});
	if (input.focused) document.querySelector("button")?.focus();
	const frames: (() => void)[] = [];
	const scrollTo = (top: number) => {
		page.scrollY = top;
		listeners.scroll();
	};
	initReadingPlace({
		document,
		address: () => dom.window.location,
		navigationType: () => input.navigationType ?? "navigate",
		edge: () => input.edge ?? 0,
		scrollY: () => page.scrollY,
		scrollBy: (top) => scrollTo(page.scrollY + top),
		addScrollListener: (listener) => {
			listeners.scroll = listener;
		},
		addSettleListener: (listener) => {
			listeners.settle = listener;
		},
		addResizeListener: (listener) => {
			listeners.resize = listener;
		},
		requestFrame: (callback) => frames.push(callback),
	});
	const swap = (next: { main: string; path?: string; scrolledTo?: number }) => {
		const current = document.querySelector("main");
		assert(current, "the page must hold a <main>");
		if (next.path !== undefined) dom.window.history.pushState(null, "", next.path);
		current.innerHTML = next.main;
		listeners.settle();
		if (next.scrolledTo !== undefined) scrollTo(next.scrolledTo);
		for (const frame of frames.splice(0)) frame();
	};
	const grow = (height: number) => {
		for (const box of Object.values(page.layout)) if (box) box.top += height;
	};
	const lateContent = (height: number) => {
		grow(height);
		listeners.resize();
	};
	const lateContentTheBrowserFollows = (height: number) => {
		grow(height);
		scrollTo(page.scrollY + height);
		listeners.resize();
	};
	return { document, page, scrollTo, swap, lateContent, lateContentTheBrowserFollows };
}

function element(document: Document, id: string): HTMLElement {
	const found = document.getElementById(id);
	assert(found, `#${id} must be on the page`);
	return found;
}

describe("Opening an article at the reader's place", () => {
	it("opens at the line the reader stopped at, under the pinned toolbar", () => {
		expect(open().page.scrollY).toBe(SAVED_LINE);
		expect(open({ edge: 72 }).page.scrollY).toBe(SAVED_LINE - 72);
	});

	it.each(["reload", "back_forward"])("leaves the position to the browser on a %s", (navigationType) => {
		const { page, swap } = open({ navigationType });
		expect(page.scrollY).toBe(TOP);

		swap({ main: CONTENT + form({ article: "next", place: SAVED }), path: "/queue/next/view" });

		expect(page.scrollY).toBe(SAVED_LINE);
	});

	it.each([
		{ hash: "#section-two" },
		{ hash: "#highlight-1" },
		{ search: "?section=2" },
		{ search: "?t=90" },
		{ search: "?note=1" },
	])("leaves the position to the link: $search$hash", (address) => {
		expect(open(address).page.scrollY).toBe(TOP);
	});

	it.each([{ hash: "#top" }, { search: "?queue=work&platform=ios" }])("reads no target from $search$hash", (address) => {
		expect(open(address).page.scrollY).toBe(SAVED_LINE);
	});

	it.each([
		{ title: "its number among blocks with the same words", content: '<div class="article-body__content"><p id="first">Same</p><p id="saved">Same</p></div>', place: { words: "Same", block: 1, within: 0 }, line: 400 },
		{ title: "the one block that has its words now", content: CONTENT, place: { ...SAVED, block: 0 }, line: SAVED_LINE },
		{ title: "the top when several blocks have its words", content: '<div class="article-body__content"><p id="saved">Same</p><p id="cell">Other</p><p id="last">Same</p></div>', place: { words: "Same", block: 1, within: 0 }, line: TOP },
		{ title: "the top when no block has its words", content: CONTENT, place: { ...SAVED, words: "Gone" }, line: TOP },
		{ title: "the top when the article has no text yet", content: "", place: SAVED, line: TOP },
		{ title: "the top when no place is stored", content: CONTENT, place: undefined, line: TOP },
	])("opens at $title", ({ content, place, line }) => {
		expect(open({ main: content + form({ place }) }).page.scrollY).toBe(line);
	});

	it("opens the next shown block when the stored one has no box", () => {
		expect(open({ main: CONTENT + form({ place: { words: "Stage", block: 2, within: 50 } }) }).page.scrollY).toBe(700);
	});

	it("opens at the top when nothing after the stored block is shown", () => {
		const { page } = open({ main: `<div class="article-body__content"><p id="hidden">Stage</p></div>${form({ place: { words: "Stage", block: 0, within: 50 } })}` });

		expect(page.scrollY).toBe(TOP);
	});

	it("goes on from the place with the keyboard, until the focus leaves", () => {
		const { document } = open();
		const saved = element(document, "saved");
		expect([document.activeElement?.id, saved.getAttribute("tabindex")]).toEqual(["saved", "-1"]);

		element(document, "toolbar").focus();

		expect(saved.hasAttribute("tabindex")).toBe(false);
	});

	it("leaves a focus the reader already has", () => {
		const { document, page } = open({ focused: true });

		expect([document.activeElement?.id, page.scrollY]).toEqual(["toolbar", SAVED_LINE]);
	});
});

describe("Opening another article in the same page", () => {
	it("opens at its place once the swap has scrolled to the top", () => {
		const { page, swap } = open({ main: "<p>The readlist</p>" });

		swap({ main: CONTENT + form({ place: SAVED }), path: "/queue/abc/view?queue=work", scrolledTo: 0 });

		expect(page.scrollY).toBe(SAVED_LINE);
	});

	it("does nothing when the same article is rendered again", () => {
		const { page, swap, scrollTo } = open();
		scrollTo(20);

		swap({ main: CONTENT + form({ place: SAVED, query: "?queue=work" }) });

		expect(page.scrollY).toBe(20);
	});

	it("opens at the place again after the readlist was on screen", () => {
		const { page, swap } = open();

		swap({ main: "<p>The readlist</p>", scrolledTo: 0 });
		expect(page.scrollY).toBe(TOP);
		swap({ main: CONTENT + form({ place: SAVED }) });

		expect(page.scrollY).toBe(SAVED_LINE);
	});
});

describe("Holding the place while late content arrives", () => {
	it("puts the line back every time the page grows", () => {
		const { page, lateContent } = open();

		lateContent(48);
		expect(page.scrollY).toBe(SAVED_LINE + 48);
		lateContent(300);
		expect(page.scrollY).toBe(SAVED_LINE + 348);
	});

	it("goes on through a scroll within a pixel", () => {
		const { page, lateContent, scrollTo } = open();
		scrollTo(SAVED_LINE + 1);

		lateContent(48);

		expect(page.scrollY).toBe(SAVED_LINE + 48);
	});

	it("goes on when the browser itself keeps the line in place", () => {
		const { page, lateContent, lateContentTheBrowserFollows } = open();

		lateContentTheBrowserFollows(124);
		lateContent(233);

		expect(page.scrollY).toBe(SAVED_LINE + 357);
	});

	it("ends when the reader scrolls", () => {
		const { page, lateContent, scrollTo } = open();
		scrollTo(SAVED_LINE + 2);

		lateContent(48);

		expect(page.scrollY).toBe(SAVED_LINE + 2);
	});

	it.each(["scroll", "resize"])("ends on a %s once the block has left the page", (event) => {
		const { document, page, lateContent, scrollTo } = open();
		element(document, "saved").remove();

		if (event === "scroll") scrollTo(SAVED_LINE);
		lateContent(48);
		lateContent(48);

		expect(page.scrollY).toBe(SAVED_LINE);
	});
});
