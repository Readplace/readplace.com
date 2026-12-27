import assert from "node:assert/strict";
import { type Highlight, HighlightIdSchema } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { articleBody } from "@packages/test-fixtures";
import { type DOMWindow, JSDOM } from "jsdom";
import { parseHTML } from "linkedom";
import { renderReaderReady } from "../reader-slot/reader-ready.component";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "../reader-slot/section-pages";
import { HIGHLIGHTS_RENDERED_EVENT } from "./highlights-rendered-event";
import { initHighlightToolbar, SELECTION_DEBOUNCE_MS } from "./highlight-toolbar.client";
import { renderHighlightToolbar } from "./highlight-toolbar.component";
import {
	HOLD_ATTRIBUTE,
	SELECTING_ATTRIBUTE,
	SELECTION_OPEN_ATTRIBUTE,
	TOUCH_ATTRIBUTE,
	withinPassage,
} from "./selection-mode.client";

const READER_SECTION = { requested: undefined, readerPath: "/queue/abc/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };
const READER_URL = "https://example.com/post";
const SCOPE = { articleId: "abc", readlist: [], surface: [] };
const FIRST = HighlightIdSchema.parse("11111111-1111-4111-8111-111111111111");
const LINKED = HighlightIdSchema.parse("22222222-2222-4222-8222-222222222222");
const CONTENT =
	'<p>Alpha beta gamma delta epsilon.</p><p>Zeta <a href="https://example.com/x">eta theta</a> iota kappa.</p><p>Lambda mu nu.</p>';

interface Spec {
	id: Highlight["highlightId"];
	exact: string;
}

const BOTH: readonly Spec[] = [
	{ id: FIRST, exact: "beta gamma" },
	{ id: LINKED, exact: "theta iota" },
];

function servedText(content: string): string {
	const { document } = parseHTML(`<!doctype html><html><body><div id="root">${content}</div></body></html>`);
	const root = document.querySelector("#root");
	assert(root);
	return normaliseText(collectTextChunks<Node>(root)).text;
}

function rowOf(input: { spec: Spec; text: string; orderKey: number }): Highlight {
	const start = input.text.indexOf(input.spec.exact);
	assert(start >= 0);
	return {
		highlightId: input.spec.id,
		highlightOf: READER_URL,
		exact: input.spec.exact,
		prefix: "",
		suffix: "",
		start,
		end: start + input.spec.exact.length,
		anchoredContentHash: "hash",
		anchorState: "anchored",
		orderKey: input.orderKey,
		createdAt: new Date("2026-11-01T00:00:00.000Z"),
		updatedAt: new Date("2026-11-01T00:00:00.000Z"),
		anchorRevision: 0,
	};
}

function mainHtml(input: { content?: string; highlights: readonly Spec[]; scoped?: boolean }): string {
	const content = input.content ?? CONTENT;
	const text = servedText(content);
	const reader = renderReaderReady({
		presentation: "article",
		offersFeedLinks: false,
		readerSection: READER_SECTION,
		url: READER_URL,
		content: articleBody(content),
		appOrigin: "https://readplace.com",
		highlights: {
			rows: input.highlights.map((spec, orderKey) => rowOf({ spec, text, orderKey })),
			canonicalContentHash: "hash",
			scope: input.scoped === false ? undefined : SCOPE,
			share: undefined,
		},
	}).html;
	const toolbar = renderHighlightToolbar({ scope: SCOPE, rowNoteOpen: false, section: undefined, refusal: undefined });
	return `${toolbar}${reader}<button type="button" popovertarget="elsewhere" id="opener">Open</button>`;
}

interface Options {
	content?: string;
	highlights?: readonly Spec[];
	scoped?: boolean;
	coarse?: boolean;
	popover?: boolean;
}

interface Harness {
	doc: Document;
	window: DOMWindow;
	open: Set<Element>;
	beacons: string[];
	submitted: HTMLFormElement[];
	chromeBottom: number;
	viewport: { width: number; height: number; offsetLeft: number; offsetTop: number };
	caret: { node: Node; offset: number } | null;
	runTimer(delayMs: number): void;
	scroll(): void;
	swap(input: { content?: string; highlights: readonly Spec[] }): void;
}

function harness(options: Options = {}): Harness {
	const highlights = options.highlights ?? BOTH;
	const dom = new JSDOM(
		`<!doctype html><html><body><p id="outside" tabindex="-1">Outside</p><main>${mainHtml({ content: options.content, highlights, scoped: options.scoped })}</main></body></html>`,
	);
	const doc = dom.window.document;
	const timers = new Map<number, { callback: () => void; delayMs: number }>();
	let nextHandle = 1;
	const frames: (() => void)[] = [];
	const scrollListeners: (() => void)[] = [];
	const submitted: HTMLFormElement[] = [];
	dom.window.HTMLFormElement.prototype.requestSubmit = function (this: HTMLFormElement) {
		submitted.push(this);
	};
	const sizeSurfaces = (): void => {
		for (const surface of Array.from(doc.querySelectorAll("[data-highlight-popover], [data-test-highlight-toolbar]"))) {
			Object.defineProperty(surface, "getBoundingClientRect", { value: () => ({ width: 200, height: 100 }), configurable: true });
		}
	};
	const h: Harness = {
		doc,
		window: dom.window,
		open: new Set(),
		beacons: [],
		submitted,
		chromeBottom: 0,
		viewport: { width: 390, height: 800, offsetLeft: 0, offsetTop: 0 },
		caret: null,
		runTimer(delayMs) {
			for (const [handle, timer] of timers) {
				if (timer.delayMs !== delayMs) continue;
				timers.delete(handle);
				timer.callback();
			}
		},
		scroll() {
			for (const listener of scrollListeners) listener();
			for (const frame of frames.splice(0)) frame();
		},
		swap(next) {
			doc.dispatchEvent(new dom.window.Event("htmx:beforeSwap", { bubbles: true }));
			const main = doc.querySelector("main");
			assert(main);
			main.innerHTML = mainHtml({ content: next.content, highlights: next.highlights });
			sizeSurfaces();
			doc.dispatchEvent(new dom.window.Event("htmx:afterSettle", { bubbles: true }));
		},
	};
	Object.defineProperty(doc, "caretRangeFromPoint", {
		value: () => (h.caret === null ? null : { startContainer: h.caret.node, startOffset: h.caret.offset }),
	});
	sizeSurfaces();
	initHighlightToolbar({
		document: doc,
		window: {
			visualViewport: {
				get width() {
					return h.viewport.width;
				},
				get height() {
					return h.viewport.height;
				},
				get offsetLeft() {
					return h.viewport.offsetLeft;
				},
				get offsetTop() {
					return h.viewport.offsetTop;
				},
				addEventListener: () => undefined,
			},
			requestAnimationFrame: (callback) => frames.push(callback),
			matchMedia: (query) => ({ matches: query === "(pointer: coarse)" && options.coarse !== false }),
			addEventListener: (_type, listener) => scrollListeners.push(listener),
			scrollBy: () => undefined,
		},
		timers: {
			setTimeout: (callback, delayMs) => {
				const handle = nextHandle++;
				timers.set(handle, { callback, delayMs });
				return handle;
			},
			clearTimeout: (handle) => {
				timers.delete(Number(handle));
			},
		},
		rectsOf: () => [{ top: 300, bottom: 320, left: 40, width: 200 }],
		isPopoverOpen: () => h.open.size > 0,
		supportsPopover: () => options.popover !== false,
		showPopover: (panel) => {
			h.open.add(panel);
			panel.querySelector<HTMLElement>("[autofocus]")?.focus();
		},
		hidePopover: (panel) => {
			h.open.delete(panel);
		},
		isOpen: (popover) => h.open.has(popover),
		isFocusVisible: () => false,
		sendBeacon: (url) => h.beacons.push(url),
		share: undefined,
		isAutoPopoverOpen: () => false,
		openBookPanel: () => null,
		paintDraft: () => undefined,
		clearDraft: () => undefined,
		paintPending: () => false,
		clearPending: () => undefined,
		fetchReader: async () => ({ ok: false, html: "" }),
		parseHtml: (html) => new JSDOM(html).window.document,
		chromeBottom: () => h.chromeBottom,
		newAttemptId: () => "00000000-0000-4000-8000-0000000000a1",
	});
	return h;
}

function root(h: Harness): HTMLElement {
	return h.doc.documentElement;
}

function segmentsOf(h: Harness, id: string): HTMLElement[] {
	return Array.from(h.doc.querySelectorAll<HTMLElement>(`mark[data-highlight-id="${id}"]`));
}

function elementOf(h: Harness, selector: string): HTMLElement {
	const element = h.doc.querySelector<HTMLElement>(selector);
	assert(element, `no element matches ${selector}`);
	return element;
}

function barOf(h: Harness): HTMLElement {
	return elementOf(h, "[data-test-highlight-selecting]");
}

function doneOf(h: Harness): HTMLElement {
	return elementOf(h, '[data-test-action="highlight-selecting-done"]');
}

function toolbarOf(h: Harness): HTMLElement {
	return elementOf(h, "[data-test-highlight-toolbar]");
}

function panelOf(h: Harness, id: string): HTMLElement {
	return elementOf(h, `#manage-highlight-${id}`);
}

function selectionOf(h: Harness): Selection {
	const selection = h.doc.getSelection();
	assert(selection);
	return selection;
}

function click(h: Harness, target: Element): void {
	target.dispatchEvent(new h.window.MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 }));
}

function pointerDown(h: Harness, input: { target: Element; pointerType?: string }): void {
	const event = new h.window.Event("pointerdown", { bubbles: true });
	Object.defineProperty(event, "pointerType", { value: input.pointerType });
	input.target.dispatchEvent(event);
}

function key(h: Harness, name: string): void {
	h.doc.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: name, bubbles: true }));
}

function textNodeContaining(h: Harness, needle: string): Node {
	const walker = h.doc.createTreeWalker(elementOf(h, ".article-body__content"), h.window.NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node.nodeValue?.includes(needle)) return node;
	}
	throw new Error(`no text node holds "${needle}"`);
}

function pointAt(h: Harness, input: { needle: string; after?: boolean }): { node: Node; offset: number } {
	const node = textNodeContaining(h, input.needle);
	const index = (node.nodeValue ?? "").indexOf(input.needle);
	return { node, offset: input.after ? index + input.needle.length : index };
}

function selectWords(h: Harness, input: { from: string; to: string }): void {
	const start = pointAt(h, { needle: input.from });
	const end = pointAt(h, { needle: input.to, after: true });
	selectionOf(h).setBaseAndExtent(start.node, start.offset, end.node, end.offset);
	h.doc.dispatchEvent(new h.window.Event("selectionchange", { bubbles: true }));
	h.runTimer(SELECTION_DEBOUNCE_MS);
}

function openPanel(h: Harness, id: string): void {
	const [segment] = segmentsOf(h, id);
	assert(segment);
	click(h, segment);
	assert.ok(h.open.has(panelOf(h, id)), "tapping the highlight opens its actions");
}

function selectText(h: Harness, id: string = FIRST): void {
	openPanel(h, id);
	click(h, elementOf(h, `#manage-highlight-${id} [data-test-action="highlight-panel-select-text"]`));
}

describe("withinPassage", () => {
	it("holds a passage inside or equal to the outer one and refuses one that reaches past either end", () => {
		const outer = { exact: "", start: 10, end: 20 };
		expect(withinPassage({ inner: { exact: "", start: 10, end: 20 }, outer })).toBe(true);
		expect(withinPassage({ inner: { exact: "", start: 12, end: 15 }, outer })).toBe(true);
		expect(withinPassage({ inner: { exact: "", start: 9, end: 15 }, outer })).toBe(false);
		expect(withinPassage({ inner: { exact: "", start: 12, end: 21 }, outer })).toBe(false);
	});
});

describe("holding a highlight on a touch-first reader", () => {
	it("marks the reader as touch-first once the script runs on a coarse pointer that supports popovers", () => {
		expect(root(harness()).hasAttribute(TOUCH_ATTRIBUTE)).toBe(true);
	});

	it("leaves a fine-pointer reader's selection alone", () => {
		expect(root(harness({ coarse: false })).hasAttribute(TOUCH_ATTRIBUTE)).toBe(false);
	});

	it("never suppresses selection where popovers are unsupported, because the actions could not open", () => {
		const h = harness({ popover: false });
		pointerDown(h, { target: h.doc.body, pointerType: "touch" });

		expect(root(h).hasAttribute(TOUCH_ATTRIBUTE)).toBe(false);
	});

	it("follows the pointer actually used on a mixed-input device", () => {
		const h = harness({ coarse: false });

		pointerDown(h, { target: h.doc.body, pointerType: "touch" });
		expect(root(h).hasAttribute(TOUCH_ATTRIBUTE)).toBe(true);

		pointerDown(h, { target: h.doc.body, pointerType: "pen" });
		expect(root(h).hasAttribute(TOUCH_ATTRIBUTE)).toBe(true);

		pointerDown(h, { target: h.doc.body, pointerType: "mouse" });
		expect(root(h).hasAttribute(TOUCH_ATTRIBUTE)).toBe(false);
	});

	it("holds every segment of a managed highlight but never one inside a link", () => {
		const h = harness();

		expect(segmentsOf(h, FIRST).map((segment) => segment.hasAttribute(HOLD_ATTRIBUTE))).toEqual([true]);
		const linked = segmentsOf(h, LINKED);
		expect(linked.map((segment) => segment.closest("a") !== null)).toEqual([true, false]);
		expect(linked.map((segment) => segment.hasAttribute(HOLD_ATTRIBUTE))).toEqual([false, true]);
	});

	it("never holds a segment that holds an interactive element", () => {
		const h = harness();
		const [segment] = segmentsOf(h, FIRST);
		assert(segment);
		segment.append(h.doc.createElement("button"));
		h.doc.dispatchEvent(new h.window.Event(HIGHLIGHTS_RENDERED_EVENT));

		expect(segment.hasAttribute(HOLD_ATTRIBUTE)).toBe(false);
	});

	it("never holds a highlight that has no actions, or a publisher's own mark", () => {
		const h = harness({ scoped: false, content: "<p>Alpha <mark>beta</mark> gamma delta.</p>", highlights: [{ id: FIRST, exact: "gamma" }] });

		expect(Array.from(h.doc.querySelectorAll(`[${HOLD_ATTRIBUTE}]`))).toEqual([]);
	});

	it("lets a selection that began in ordinary text run across a highlight", () => {
		const h = harness();

		selectWords(h, { from: "Alpha", to: "delta" });
		expect(root(h).hasAttribute(SELECTION_OPEN_ATTRIBUTE)).toBe(true);

		selectionOf(h).removeAllRanges();
		h.doc.dispatchEvent(new h.window.Event("selectionchange", { bubbles: true }));
		expect(root(h).hasAttribute(SELECTION_OPEN_ATTRIBUTE)).toBe(false);
	});
});

describe("Select text", () => {
	it("closes the actions and offers native selection with a Done button below the reader chrome", () => {
		const h = harness();
		h.chromeBottom = 56;
		selectText(h);

		expect(h.open.has(panelOf(h, FIRST))).toBe(false);
		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
		expect(barOf(h).hidden).toBe(false);
		expect(barOf(h).textContent).toContain("Touch and hold a word to select it.");
		expect(barOf(h).style.top).toBe("72px");
		expect(barOf(h).style.left).toBe("16px");
		expect(barOf(h).style.maxWidth).toBe("358px");
		expect(h.doc.activeElement).toBe(doneOf(h));
	});

	it("clears the reader's own action row while it is on screen", () => {
		const h = harness();
		const actions = h.doc.createElement("div");
		actions.className = "article-body__actions article-body__actions--top";
		Object.defineProperty(actions, "getBoundingClientRect", { value: () => ({ bottom: 68 }) });
		elementOf(h, "main").prepend(actions);
		h.chromeBottom = 0;

		selectText(h);

		expect(barOf(h).style.top).toBe("84px");
	});

	it("keeps Done inside the visual viewport while the reader scrolls and zooms", () => {
		const h = harness();
		selectText(h);
		h.viewport = { width: 200, height: 400, offsetLeft: 30, offsetTop: 500 };
		h.scroll();

		expect(barOf(h).style.top).toBe("516px");
		expect(barOf(h).style.left).toBe("46px");
		expect(barOf(h).style.maxWidth).toBe("168px");
	});

	it("opens no actions, preview or beacon when a highlight is tapped while selecting", () => {
		const h = harness();
		selectText(h);
		h.beacons.length = 0;
		const [segment] = segmentsOf(h, FIRST);
		assert(segment);

		click(h, segment);

		expect(h.open.size).toBe(0);
		expect(h.beacons).toEqual([]);
		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
	});

	it("records a highlight opening once for a real activation", () => {
		const h = harness();
		openPanel(h, FIRST);

		expect(h.beacons.filter((url) => url.includes("/highlights/opened"))).toHaveLength(1);
	});

	it("does not turn a tap on ordinary text into a sentence selection while selecting", () => {
		const h = harness();
		selectText(h);
		const target = textNodeContaining(h, "Lambda");
		h.caret = { node: target, offset: 2 };
		const block = target.parentElement;
		assert(block);
		pointerDown(h, { target: block, pointerType: "touch" });
		click(h, block);

		expect(selectionOf(h).isCollapsed).toBe(true);
	});

	it("hides Highlight and Add note while the selection stays inside the originating highlight", () => {
		const h = harness();
		selectText(h);

		selectWords(h, { from: "gamma", to: "gamma" });

		expect(toolbarOf(h).hidden).toBe(true);
		expect(selectionOf(h).toString()).toBe("gamma");
	});

	it("offers Highlight and Add note once the selection reaches beyond the originating highlight, and hides them when it retracts", () => {
		const h = harness();
		selectText(h);

		selectWords(h, { from: "gamma", to: "delta" });
		expect(toolbarOf(h).hidden).toBe(false);

		selectWords(h, { from: "beta", to: "gamma" });
		expect(toolbarOf(h).hidden).toBe(true);
	});

	it("offers Highlight and Add note for a word selected elsewhere in the article", () => {
		const h = harness();
		selectText(h);

		selectWords(h, { from: "Lambda", to: "Lambda" });

		expect(toolbarOf(h).hidden).toBe(false);
	});

	it("keeps selection mode through repeated word selections", () => {
		const h = harness();
		selectText(h);

		selectWords(h, { from: "beta", to: "beta" });
		selectionOf(h).removeAllRanges();
		selectWords(h, { from: "gamma", to: "gamma" });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
	});

	it("leaves selection mode when the extended selection is highlighted", () => {
		const h = harness();
		selectText(h);
		selectWords(h, { from: "gamma", to: "delta" });

		click(h, elementOf(h, '[data-test-action="highlight"]'));

		expect(h.submitted).toHaveLength(1);
		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(barOf(h).hidden).toBe(true);
	});

	it("leaves selection mode when the extended selection opens a note", () => {
		const h = harness();
		selectText(h);
		selectWords(h, { from: "gamma", to: "delta" });

		click(h, elementOf(h, '[data-test-action="add-note"]'));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
	});

	it("drops a toolbar check that was waiting when selection mode starts", () => {
		const h = harness();
		openPanel(h, FIRST);
		const start = pointAt(h, { needle: "Alpha" });
		const end = pointAt(h, { needle: "Alpha", after: true });
		selectionOf(h).setBaseAndExtent(start.node, start.offset, end.node, end.offset);
		h.doc.dispatchEvent(new h.window.Event("selectionchange", { bubbles: true }));
		click(h, elementOf(h, `#manage-highlight-${FIRST} [data-test-action="highlight-panel-select-text"]`));
		selectionOf(h).setBaseAndExtent(start.node, start.offset, end.node, end.offset);

		h.runTimer(SELECTION_DEBOUNCE_MS);

		expect(toolbarOf(h).hidden).toBe(true);
	});
});

describe("leaving selection mode", () => {
	it("Done clears the selection and returns focus to the originating highlight", () => {
		const h = harness();
		selectText(h);
		selectWords(h, { from: "beta", to: "beta" });

		click(h, doneOf(h));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(barOf(h).hidden).toBe(true);
		expect(selectionOf(h).toString()).toBe("");
		expect(h.doc.activeElement).toBe(segmentsOf(h, FIRST)[0]);
	});

	it("Escape leaves selection mode the same way, and is quiet while reading", () => {
		const h = harness();
		key(h, "Escape");
		selectText(h);
		key(h, "Enter");
		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);

		key(h, "Escape");

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(h.doc.activeElement).toBe(segmentsOf(h, FIRST)[0]);
	});

	it("restores normal reading so the next tap opens the actions again", () => {
		const h = harness();
		selectText(h);
		click(h, doneOf(h));

		openPanel(h, FIRST);
	});

	it("leaves without moving focus when another dialog is opened", () => {
		const h = harness();
		selectText(h);

		click(h, elementOf(h, "#opener"));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(h.doc.activeElement).toBe(doneOf(h));
	});

	it("stays put for a click on anything else", () => {
		const h = harness();
		selectText(h);

		click(h, elementOf(h, "#outside"));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
	});

	it("resets when history is restored", () => {
		const h = harness();
		selectText(h);

		h.doc.dispatchEvent(new h.window.Event("htmx:historyRestore", { bubbles: true }));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
	});

	it("resets when a redraw removes the originating highlight", () => {
		const h = harness();
		selectText(h);

		h.swap({ highlights: [{ id: LINKED, exact: "theta iota" }] });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(barOf(h).hidden).toBe(true);
	});

	it("survives a Done press after the highlight vanished without a redraw", () => {
		const h = harness();
		selectText(h);
		for (const segment of segmentsOf(h, FIRST)) segment.replaceWith(...Array.from(segment.childNodes));

		selectWords(h, { from: "gamma", to: "gamma" });
		expect(toolbarOf(h).hidden).toBe(false);
		click(h, doneOf(h));

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
	});
});

describe("selection mode across a refresh of the same article", () => {
	it("keeps the mode and the reader's selection when a save swaps the reader", () => {
		const h = harness();
		selectText(h);
		selectWords(h, { from: "gamma", to: "gamma" });

		h.swap({ highlights: BOTH });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
		expect(barOf(h).hidden).toBe(false);
		expect(selectionOf(h).toString()).toBe("gamma");
		expect(h.doc.activeElement).toBe(doneOf(h));
	});

	it("keeps the mode without a selection to restore, and leaves focus the reader moved elsewhere", () => {
		const h = harness();
		selectText(h);
		elementOf(h, "#outside").focus();

		h.swap({ highlights: BOTH });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
		expect(selectionOf(h).isCollapsed).toBe(true);
		expect(h.doc.activeElement).toBe(elementOf(h, "#outside"));
	});

	it("drops a selection whose passage no longer matches the refreshed text", () => {
		const h = harness();
		selectText(h);
		selectWords(h, { from: "gamma", to: "gamma" });

		h.swap({ content: CONTENT.replace("Alpha", "Alphas"), highlights: BOTH });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(true);
		expect(selectionOf(h).isCollapsed).toBe(true);
	});

	it("stays in normal reading when a save swaps the reader outside selection mode", () => {
		const h = harness();
		selectWords(h, { from: "Lambda", to: "Lambda" });

		h.swap({ highlights: BOTH });

		expect(root(h).hasAttribute(SELECTING_ATTRIBUTE)).toBe(false);
		expect(barOf(h).hidden).toBe(true);
		expect(segmentsOf(h, FIRST).map((segment) => segment.hasAttribute(HOLD_ATTRIBUTE))).toEqual([true]);
	});

	it("reapplies the hold to highlights a local redraw adds", () => {
		const h = harness();
		const [segment] = segmentsOf(h, FIRST);
		assert(segment);
		segment.removeAttribute(HOLD_ATTRIBUTE);

		h.doc.dispatchEvent(new h.window.Event(HIGHLIGHTS_RENDERED_EVENT));

		expect(segment.hasAttribute(HOLD_ATTRIBUTE)).toBe(true);
	});
});

describe("scrolling while reading", () => {
	it("leaves the hidden selecting bar where it is", () => {
		const h = harness();
		h.viewport = { width: 200, height: 400, offsetLeft: 0, offsetTop: 10 };

		h.scroll();

		expect(barOf(h).style.top).toBe("");
	});
});
