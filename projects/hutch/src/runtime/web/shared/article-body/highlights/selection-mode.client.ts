import { ARTICLE_HIGHLIGHT_CLASS } from "./article-highlight-class";
import { highlightTabStop, PANEL_ATTRIBUTE } from "./highlight-popover.client";
import { HIGHLIGHTS_RENDERED_EVENT } from "./highlights-rendered-event";
import { assert, boundariesOf, type Passage, passageOf } from "./pending-highlight.client";
import { type PlacementViewport, VIEWPORT_GUTTER_PX } from "./place-clear-of-passage";

export const TOUCH_ATTRIBUTE = "data-highlight-touch";
export const SELECTING_ATTRIBUTE = "data-highlight-selecting";
export const SELECTION_OPEN_ATTRIBUTE = "data-highlight-selection-open";
export const HOLD_ATTRIBUTE = "data-highlight-hold";

const COARSE_POINTER_QUERY = "(pointer: coarse)";
const CONTENT_SELECTOR = ".article-body__content";
const SEGMENT_SELECTOR = `${CONTENT_SELECTOR} .${ARTICLE_HIGHLIGHT_CLASS}[data-highlight-id]`;
const INTERACTIVE_SELECTOR = "a[href], button, input, select, textarea, summary, label";
const SELECT_TEXT_SELECTOR = "[data-highlight-select-text]";
const BAR_SELECTOR = "[data-highlight-selecting-bar]";
const DONE_SELECTOR = "[data-highlight-selecting-done]";
const OPENER_SELECTOR = "[popovertarget]";
const READER_ACTIONS_SELECTOR = ".article-body__actions--top";

interface SelectionModeDeps {
	document: Document;
	window: {
		readonly visualViewport: PlacementViewport;
		matchMedia(query: string): { readonly matches: boolean };
	};
	selectionOf: () => Selection;
	supportsPopover: () => boolean;
	hasPanel: (id: string) => boolean;
	chromeBottom: () => number;
}

export interface SelectionMode {
	isSelecting(): boolean;
	originRange(): Range | undefined;
	leave(): void;
	reposition(): void;
	onChange(listener: () => void): void;
}

function isElement(target: unknown): target is Element {
	return typeof Reflect.get(Object(target), "closest") === "function";
}

export function withinPassage(input: { inner: Passage; outer: Passage }): boolean {
	return input.inner.start >= input.outer.start && input.inner.end <= input.outer.end;
}

export function initSelectionMode(deps: SelectionModeDeps): SelectionMode {
	const { document } = deps;
	const root = document.documentElement;
	const listeners: (() => void)[] = [];
	let origin: string | undefined;
	let kept: Passage | undefined;

	const segmentsOf = (id: string): Element[] =>
		Array.from(document.querySelectorAll(`.${ARTICLE_HIGHLIGHT_CLASS}[data-highlight-id="${id}"]`));

	const barOf = (): HTMLElement => {
		const bar = document.querySelector<HTMLElement>(BAR_SELECTOR);
		assert(bar, "a reader that offers Select text renders the selecting bar");
		return bar;
	};

	const doneOf = (bar: HTMLElement): HTMLElement => {
		const done = bar.querySelector<HTMLElement>(DONE_SELECTOR);
		assert(done, "the selecting bar carries its Done button");
		return done;
	};

	const applyHold = (): void => {
		for (const segment of Array.from(document.querySelectorAll(SEGMENT_SELECTOR))) {
			const holds =
				deps.hasPanel(String(segment.getAttribute("data-highlight-id"))) &&
				segment.closest(INTERACTIVE_SELECTOR) === null &&
				segment.querySelector(INTERACTIVE_SELECTOR) === null;
			segment.toggleAttribute(HOLD_ATTRIBUTE, holds);
		}
	};

	const place = (): void => {
		if (origin === undefined) return;
		const bar = barOf();
		const viewport = deps.window.visualViewport;
		const actionBottoms = Array.from(
			document.querySelectorAll(READER_ACTIONS_SELECTOR),
			(actions) => actions.getBoundingClientRect().bottom,
		);
		bar.style.top = `${Math.max(deps.chromeBottom(), viewport.offsetTop, ...actionBottoms) + VIEWPORT_GUTTER_PX}px`;
		bar.style.left = `${viewport.offsetLeft + VIEWPORT_GUTTER_PX}px`;
		bar.style.maxWidth = `${viewport.width - 2 * VIEWPORT_GUTTER_PX}px`;
	};

	const showBar = (): HTMLElement => {
		const bar = barOf();
		bar.hidden = false;
		place();
		return bar;
	};

	const notify = (): void => {
		for (const listener of listeners) listener();
	};

	const enter = (id: string): void => {
		origin = id;
		root.setAttribute(SELECTING_ATTRIBUTE, "");
		deps.selectionOf().removeAllRanges();
		notify();
		doneOf(showBar()).focus({ preventScroll: true });
	};

	const exit = (input: { restoreFocus: boolean }): void => {
		const left = origin;
		if (left === undefined) return;
		origin = undefined;
		kept = undefined;
		root.removeAttribute(SELECTING_ATTRIBUTE);
		deps.selectionOf().removeAllRanges();
		barOf().hidden = true;
		notify();
		if (input.restoreFocus) highlightTabStop({ document, id: left })?.focus({ preventScroll: true });
	};

	const contentOf = (): Element => {
		const content = document.querySelector(CONTENT_SELECTOR);
		assert(content, "a reader in selection mode renders its article content");
		return content;
	};

	const restoreKept = (passage: Passage): void => {
		const bounds = boundariesOf({ content: contentOf(), passage });
		if (bounds === undefined) return;
		deps.selectionOf().setBaseAndExtent(bounds.start.node, bounds.start.offset, bounds.end.node, bounds.end.offset);
	};

	const reconcile = (): void => {
		applyHold();
		if (origin === undefined) return;
		if (segmentsOf(origin).length === 0) {
			exit({ restoreFocus: false });
			return;
		}
		const bar = showBar();
		if (document.activeElement === document.body) doneOf(bar).focus({ preventScroll: true });
		if (kept !== undefined) restoreKept(kept);
		kept = undefined;
	};

	const keep = (): void => {
		if (origin === undefined) return;
		const selection = deps.selectionOf();
		if (selection.isCollapsed) return;
		kept = passageOf({ range: selection.getRangeAt(0), content: contentOf() });
	};

	const markPointer = (event: Event): void => {
		const type = Reflect.get(event, "pointerType");
		if (type === "touch") root.setAttribute(TOUCH_ATTRIBUTE, "");
		if (type === "mouse") root.removeAttribute(TOUCH_ATTRIBUTE);
	};

	if (deps.supportsPopover()) {
		if (deps.window.matchMedia(COARSE_POINTER_QUERY).matches) root.setAttribute(TOUCH_ATTRIBUTE, "");
		document.addEventListener("pointerdown", markPointer, true);
	}

	document.addEventListener("selectionchange", () => {
		root.toggleAttribute(SELECTION_OPEN_ATTRIBUTE, !deps.selectionOf().isCollapsed);
	});

	document.addEventListener("click", (event) => {
		const elements = event.composedPath().filter(isElement);
		const selectText = elements.find((element) => element.matches(SELECT_TEXT_SELECTOR));
		if (selectText !== undefined) {
			const panel = selectText.closest(`[${PANEL_ATTRIBUTE}]`);
			assert(panel, "a Select text item sits in its highlight's panel");
			enter(String(panel.getAttribute(PANEL_ATTRIBUTE)));
			return;
		}
		if (origin === undefined) return;
		if (elements.some((element) => element.matches(DONE_SELECTOR))) exit({ restoreFocus: true });
		else if (elements.some((element) => element.matches(OPENER_SELECTOR))) exit({ restoreFocus: false });
	});

	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") exit({ restoreFocus: true });
	});

	document.addEventListener("htmx:beforeSwap", keep);
	document.addEventListener("htmx:afterSettle", reconcile);
	document.addEventListener(HIGHLIGHTS_RENDERED_EVENT, reconcile);
	document.addEventListener("htmx:historyRestore", () => exit({ restoreFocus: false }));

	applyHold();

	return {
		isSelecting: () => origin !== undefined,
		originRange: () => {
			if (origin === undefined) return undefined;
			const segments = segmentsOf(origin);
			if (segments.length === 0) return undefined;
			const range = document.createRange();
			range.setStartBefore(segments[0]);
			range.setEndAfter(segments[segments.length - 1]);
			return range;
		},
		leave: () => exit({ restoreFocus: false }),
		reposition: place,
		onChange: (listener) => {
			listeners.push(listener);
		},
	};
}
