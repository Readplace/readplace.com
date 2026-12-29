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

const CONTENT = `<div class="article-body__content" id="content">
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
	content: { top: 100, height: 900 },
};

const SAVED: ReadingPlace = { words: "The saved paragraph.", block: 1, within: 25 };
const SAVED_LINE = 450;
const TOP = 0;
const WINDOW_HEIGHT = 300;
const REST = 3_000;
const BETWEEN_SENDS = 15_000;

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
	const listeners = { scroll: () => {}, settle: () => {}, resize: () => {}, hidden: () => {}, input: () => {} };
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
	const clock = { now: 0, nextTimer: 1, timers: new Map<number, { at: number; callback: () => void }>() };
	const sent: Record<string, string>[] = [];
	const announced: string[] = [];
	const wait = (ms: number) => {
		const until = clock.now + ms;
		for (;;) {
			const due = [...clock.timers].filter(([, timer]) => timer.at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
			if (due === undefined) break;
			const [id, timer] = due;
			clock.timers.delete(id);
			clock.now = timer.at;
			timer.callback();
		}
		clock.now = until;
	};
	const scrollTo = (top: number) => {
		page.scrollY = top;
		listeners.scroll();
	};
	initReadingPlace({
		document,
		address: () => dom.window.location,
		history: dom.window.history,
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
		windowBottom: () => WINDOW_HEIGHT,
		setTimer: (callback, delayMs) => {
			const id = clock.nextTimer++;
			clock.timers.set(id, { at: clock.now + delayMs, callback });
			return id;
		},
		clearTimer: (timer) => {
			if (timer !== undefined) clock.timers.delete(timer);
		},
		addHiddenListener: (listener) => {
			listeners.hidden = listener;
		},
		addReaderInputListener: (listener) => {
			listeners.input = listener;
		},
		send: (sentForm) => {
			const value = (name: string) => String(sentForm.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value);
			sent.push({
				path: String(sentForm.getAttribute("hx-post")),
				words: value("words"),
				block: value("block"),
				within: value("within"),
				...Object.fromEntries(["heading", "part", "parts"].map((name) => [name, value(name)]).filter(([, set]) => set !== "")),
			});
		},
		announceAddress: (path) => announced.push(path),
	});
	const rest = (top: number) => {
		scrollTo(top);
		wait(REST);
	};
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
	return { document, page, scrollTo, swap, announced, window: dom.window, lateContent, lateContentTheBrowserFollows, wait, rest, sent, hide: () => listeners.hidden(), touch: () => listeners.input() };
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

	it("goes on through a scroll the reader did not make", () => {
		const { page, lateContent, scrollTo } = open();
		scrollTo(SAVED_LINE + 2);

		lateContent(48);

		expect(page.scrollY).toBe(SAVED_LINE + 48);
	});

	it("ends when the reader scrolls", () => {
		const { page, lateContent, scrollTo, touch } = open();
		touch();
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

const UNREAD = { main: CONTENT + form({ place: undefined }) };
const PLACE_PATH = "/queue/abc/place";
const SAVED_AT_QUARTER = { path: PLACE_PATH, words: "The saved paragraph.", block: "1", within: "25" };
const SAVED_AT_HALF = { ...SAVED_AT_QUARTER, within: "50" };
const CLEARED = { path: PLACE_PATH, words: "", block: "", within: "" };
const END = 700;

describe("Noting where the reader stops", () => {
	it("sends the line at the top edge after 3 seconds without scrolling", () => {
		const { scrollTo, wait, sent } = open(UNREAD);
		scrollTo(500);
		wait(REST - 1);
		scrollTo(SAVED_LINE);
		wait(REST - 1);
		expect(sent).toEqual([]);

		wait(1);

		expect(sent).toEqual([SAVED_AT_QUARTER]);
	});

	it("measures from under the pinned toolbar", () => {
		const { rest, sent } = open({ ...UNREAD, edge: 72 });

		rest(SAVED_LINE - 72);

		expect(sent).toEqual([SAVED_AT_QUARTER]);
	});

	it("notes the next paragraph when the edge is between two", () => {
		const { rest, sent } = open(UNREAD);

		rest(350);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, within: "0" }]);
	});

	it("notes a whole percent, never the whole paragraph", () => {
		const { rest, sent } = open(UNREAD);

		rest(599.9);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, within: "99" }]);
	});

	it("never notes a block without a box", () => {
		const { rest, sent } = open(UNREAD);

		rest(650);

		expect(sent).toEqual([{ path: PLACE_PATH, words: "Crawl", block: "3", within: "0" }]);
	});

	it("sends once in 15 seconds, with the latest place", () => {
		const { rest, wait, sent } = open(UNREAD);
		rest(500);
		expect(sent).toEqual([SAVED_AT_HALF]);
		rest(550);
		rest(SAVED_LINE);

		wait(BETWEEN_SENDS - 2 * REST - 1);
		expect(sent).toHaveLength(1);
		wait(1);

		expect(sent).toEqual([SAVED_AT_HALF, SAVED_AT_QUARTER]);
	});

	it("sends a waiting place at once when the page is hidden, and only once", () => {
		const { rest, wait, hide, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);

		hide();
		hide();
		wait(BETWEEN_SENDS);

		expect(sent).toEqual([SAVED_AT_HALF, SAVED_AT_QUARTER]);
	});

	it("sends nothing for a waiting place the reader left again for the stored one", () => {
		const { rest, wait, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);
		rest(500);

		wait(BETWEEN_SENDS);

		expect(sent).toEqual([SAVED_AT_HALF]);
	});

	it("sends into the form that replaced the one it opened with", () => {
		const { rest, wait, swap, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);

		swap({ main: CONTENT + form({ place: undefined, query: "?queue=work" }) });
		wait(BETWEEN_SENDS);

		expect(sent).toEqual([SAVED_AT_HALF, { ...SAVED_AT_QUARTER, path: `${PLACE_PATH}?queue=work` }]);
	});
});

describe("Clearing the place at the end of the text", () => {
	it("clears a stored place after 3 seconds at the end of the text", () => {
		const { scrollTo, wait, sent } = open();
		scrollTo(END);
		wait(REST - 1);
		expect(sent).toEqual([]);

		wait(1);

		expect(sent).toEqual([CLEARED]);
	});

	it("clears within 15 seconds of a send, and drops the waiting place", () => {
		const { rest, wait, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);

		rest(END);
		expect(sent).toEqual([SAVED_AT_HALF, CLEARED]);
		wait(BETWEEN_SENDS);

		expect(sent).toHaveLength(2);
	});

	it("waits 15 seconds after the clear before the next place", () => {
		const { rest, wait, sent, touch } = open();
		touch();
		rest(END);

		rest(500);
		expect(sent).toEqual([CLEARED]);
		wait(BETWEEN_SENDS - REST);

		expect(sent).toEqual([CLEARED, SAVED_AT_HALF]);
	});

	it("keeps the place just before the end", () => {
		const { rest, sent } = open();

		rest(END - 1);

		expect(sent).toEqual([{ path: PLACE_PATH, words: "Crawl", block: "3", within: "0" }]);
	});

	it("sends nothing at the end when no place is stored", () => {
		const { rest, sent } = open(UNREAD);

		rest(END);

		expect(sent).toEqual([]);
	});
});

describe("Noting nothing", () => {
	it("while the page holds the stored line", () => {
		const { wait, lateContent, sent } = open();
		lateContent(48);

		wait(REST);

		expect(sent).toEqual([]);
	});

	it.each(["reload", "back_forward"])("on a %s until the reader's own input", (navigationType) => {
		const { rest, touch, sent } = open({ ...UNREAD, navigationType });
		rest(500);
		expect(sent).toEqual([]);

		touch();
		rest(SAVED_LINE);

		expect(sent).toEqual([SAVED_AT_QUARTER]);
	});

	it("when the reader rests at the stored place again", () => {
		const { rest, scrollTo, sent } = open();
		scrollTo(20);

		rest(SAVED_LINE);

		expect(sent).toEqual([]);
	});

	it.each([
		{ title: "a page without a form", main: CONTENT },
		{ title: "an article without text", main: form({ place: SAVED }) },
		{ title: "a text whose blocks have no box", main: `<div class="article-body__content" id="content"><p>Hidden</p></div>${form({ place: SAVED })}` },
	])("on $title", ({ main }) => {
		const { rest, sent } = open({ main });

		rest(500);

		expect(sent).toEqual([]);
	});

	it("while the text itself is hidden", () => {
		const { page, rest, sent } = open();
		page.layout.content = undefined;

		rest(500);

		expect(sent).toEqual([]);
	});

	it("while a link's target is at the edge", () => {
		const { rest, sent } = open({ ...UNREAD, hash: "#saved" });

		rest(401);
		expect(sent).toEqual([]);
		rest(402);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, within: "1" }]);
	});

	it("before the first paragraph has left the page", () => {
		const { rest, sent } = open(UNREAD);

		rest(299);
		expect(sent).toEqual([]);
		rest(300);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, within: "0" }]);
	});

	it("when the text ends above the edge but not above the window's bottom", () => {
		const { page, rest, sent } = open(UNREAD);
		page.layout.content = { top: 100, height: 5_000 };

		rest(900);

		expect(sent).toEqual([]);
	});

	it.each([
		{ title: "the reader rested", leave: (_wait: (ms: number) => void) => {} },
		{ title: "the reader was still resting", leave: (wait: (ms: number) => void) => wait(REST - 1) },
	])("for an article that another one replaced after $title", ({ leave }) => {
		const { rest, scrollTo, wait, swap, hide, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);
		scrollTo(550);
		leave(wait);

		swap({ main: CONTENT + form({ article: "next", place: undefined }), path: "/queue/next/view" });
		hide();
		wait(BETWEEN_SENDS);

		expect(sent).toEqual([SAVED_AT_HALF]);
	});

	it("for an article that has replaced another one but has not settled yet", () => {
		const { document, rest, scrollTo, wait, hide, sent } = open(UNREAD);
		rest(500);
		rest(SAVED_LINE);
		scrollTo(550);
		const main = document.querySelector("main");
		assert(main, "the page must hold a <main>");

		main.innerHTML = CONTENT + form({ article: "next", place: undefined });
		wait(REST);
		hide();

		expect(sent).toEqual([SAVED_AT_HALF]);
	});
});

function pager(input: { current: number; total: number; next: boolean }): string {
	const next = input.next ? '<a rel="next" href="/queue/abc/view?section=next">Next</a>' : "";
	return `<nav class="article-body__section-pager" data-section-current="${input.current}" data-section-total="${input.total}">${next}</nav>`;
}

const TWO_PAGES = `<div class="article-body__content" id="content">
	<div data-book-page="2"><h2 id="section-two">Two</h2><p id="first">The first paragraph.</p></div>
	<div data-book-page="3"><p id="cell">Crawl</p><p id="saved">The saved paragraph.</p><h3 id="section-three">Three</h3><p id="last">The last paragraph.</p></div>
</div>`;
const PAGES_LAYOUT: Layout = {
	content: { top: 100, height: 900 },
	"section-two": { top: 100, height: 50 },
	first: { top: 150, height: 150 },
	cell: { top: 300, height: 50 },
	saved: { top: 400, height: 200 },
	"section-three": { top: 600, height: 100 },
	last: { top: 800, height: 100 },
};

function openPages(input: { next: boolean; place?: ReadingPlace }) {
	const opened = open({ main: TWO_PAGES + pager({ current: 3, total: 5, next: input.next }) + form({ place: input.place }) });
	opened.page.layout = structuredClone(PAGES_LAYOUT);
	return opened;
}

describe("Noting a place in a split text", () => {
	it("counts paragraphs within their page", () => {
		const { rest, sent } = openPages({ next: true });

		rest(SAVED_LINE);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, heading: "section-two", part: "3", parts: "5" }]);
	});

	it("counts paragraphs in the whole text when the page names no book page", () => {
		const { rest, sent } = open({ main: CONTENT + pager({ current: 2, total: 4, next: true }) + form({ place: undefined }) });

		rest(SAVED_LINE);

		expect(sent).toEqual([{ ...SAVED_AT_QUARTER, part: "2", parts: "4" }]);
	});

	it("clears only after the last page", () => {
		const place: ReadingPlace = { words: "Crawl", block: 0, within: 0 };
		const before = openPages({ next: true, place });
		before.rest(END);
		expect(before.sent).toEqual([{ path: PLACE_PATH, words: "The last paragraph.", block: "3", within: "0", heading: "section-three", part: "3", parts: "5" }]);

		const last = openPages({ next: false, place });
		last.rest(END);

		expect(last.sent).toEqual([CLEARED]);
	});

	it.each([
		{ title: "the paragraph's own section- id when it is an h3", line: 650, heading: "section-three" },
		{ title: "the nearest one above the paragraph", line: 450, heading: "section-two" },
	])("records $title, on split and unsplit text", ({ line, heading }) => {
		for (const nav of [pager({ current: 3, total: 5, next: true }), ""]) {
			const { page, rest, sent } = open({ main: TWO_PAGES + nav + form({ place: undefined }) });
			page.layout = structuredClone(PAGES_LAYOUT);

			rest(line);

			expect(sent).toEqual([expect.objectContaining({ heading })]);
		}
	});
});

describe("Naming the opened page in the address", () => {
	const PAGED = (input: { place?: ReadingPlace }) => CONTENT + pager({ current: 1, total: 3, next: true }) + form(input);

	it("names the opened page in the address and keeps the history state", () => {
		const { window, page, swap, announced } = open();
		window.history.replaceState({ htmx: true }, "");

		window.history.pushState({ htmx: true }, "", "/queue/next/view?queue=work#top");
		swap({ main: CONTENT + pager({ current: 3, total: 5, next: true }) + form({ article: "next", place: SAVED }), scrolledTo: 0 });

		expect(window.location.href).toBe("https://readplace.com/queue/next/view?queue=work&section=3#top");
		expect(window.history.state).toEqual({ htmx: true });
		expect(announced).toEqual(["/queue/next/view?queue=work&section=3"]);
		expect(page.scrollY).toBe(SAVED_LINE);
	});

	it("names page 1 on the first load, after opening at the place", () => {
		const { window, page } = open({ main: PAGED({ place: SAVED }) });

		expect(window.location.search).toBe("?section=1");
		expect(page.scrollY).toBe(SAVED_LINE);
	});

	it("names the page when the pager arrives in a later settle of the same path", () => {
		const { window, swap } = open({ main: form({ place: undefined }) });
		expect(window.location.search).toBe("");

		swap({ main: PAGED({ place: undefined }) });

		expect(window.location.search).toBe("?section=1");
	});

	it.each(["?section=2", "?t=90", "?note=1"])("leaves an address with %s alone", (search) => {
		const { window, announced } = open({ main: PAGED({ place: SAVED }), search });

		expect(window.location.search).toBe(search);
		expect(announced).toEqual([]);
	});

	it("leaves an unsplit article's address alone", () => {
		const { window, announced } = open();

		expect(window.location.search).toBe("");
		expect(announced).toEqual([]);
	});

	it("leaves a page without the reading place form alone", () => {
		expect(open({ main: CONTENT + pager({ current: 1, total: 3, next: true }) }).window.location.search).toBe("");
	});
});

describe("Opening the page the server's redirect named", () => {
	it("opens the stored line on an iPhone address that names its section", () => {
		expect(open({ search: "?platform=ios&section=2" }).page.scrollY).toBe(SAVED_LINE);
	});

	it("leaves the position to a highlight link on the same address", () => {
		expect(open({ search: "?platform=ios&section=2", hash: "#highlight-1" }).page.scrollY).toBe(TOP);
	});

	it("finds the paragraph by its number within the opened page", () => {
		const main = `<div class="article-body__content"><p id="first">Same</p><div data-book-page="3"><p id="cell">Same</p><p id="saved">Same</p></div></div>`;

		expect(open({ main: main + form({ place: { words: "Same", block: 1, within: 0 } }) }).page.scrollY).toBe(400);
	});
});
