import type { HighlightCreatedEvent, HighlightOpenedEvent } from "@packages/web-analytics";
import { ARTICLE_HIGHLIGHT_CLASS } from "./article-highlight-class";
import { initHighlightPanels } from "./highlight-popover.client";
import { initHighlightShare, type WebShareData } from "./highlight-share.client";
import {
	type HighlightPreviews,
	initHighlightPreviews,
} from "./highlight-preview.client";
import { initNoteEditors, type NoteEditors } from "./note-editor.client";
import {
	assert,
	type HighlightAttempt,
	initPendingHighlights,
	type Passage,
	passageOf,
	passagesOf,
	type ReaderFetch,
	type SaveIntent,
} from "./pending-highlight.client";
import { type PassageRect, type PlacementViewport, placeClearOfPassage, TOOLBAR_GAP_PX } from "./place-clear-of-passage";
import {
	COARSE_POINTER_QUERY,
	initSentenceTap,
	type SentenceTapWindow,
} from "./sentence-tap.client";
import { initSelectionMode, type SelectionMode, withinPassage } from "./selection-mode.client";
import { placeNearSelection } from "./toolbar-placement-coarse";

export { initHighlightCopy } from "./highlight-copy.client";

export const SELECTION_DEBOUNCE_MS = 100;
export const POINTER_SETTLE_MS = 10;

const CONTENT_SELECTOR = ".article-body__content";
const TOOLBAR_SELECTOR = "[data-highlight-toolbar]";
const FLOOR_SELECTOR = "[data-highlight-toolbar-floor]";
const BUTTON_SELECTOR = "[data-highlight-toolbar-button]";
const FORM_SELECTOR = "[data-highlight-create-form]";
const NOTE_INPUT_SELECTOR = "textarea";
const NOTE_ERROR_SELECTOR = "[data-dialog-form-error]";
const PASSAGE_REFUSAL = "passage";
const JUMP_SELECTOR = "[data-highlight-jump]";
const OPENED_URL_ATTRIBUTE = "data-highlight-opened-url";
const OWNED_ATTRIBUTE = "data-highlight-toolbar-owned";
const LOCAL_FORM_ATTRIBUTE = "data-highlight-local";

interface ToolbarViewport extends PlacementViewport {
	addEventListener(type: "scroll" | "resize", listener: () => void): void;
}

interface HighlightToolbarWindow extends SentenceTapWindow {
	readonly visualViewport: ToolbarViewport;
	requestAnimationFrame(callback: () => void): unknown;
	addEventListener(
		type: "scroll",
		listener: () => void,
		options: { passive: boolean },
	): void;
	scrollBy(options: { top: number }): void;
}

interface HighlightToolbarTimers {
	setTimeout(callback: () => void, delayMs: number): unknown;
	clearTimeout(handle: unknown): void;
}

interface HighlightToolbarDeps {
	document: Document;
	window: HighlightToolbarWindow;
	timers: HighlightToolbarTimers;
	rectsOf: (range: Range) => readonly PassageRect[];
	isPopoverOpen: () => boolean;
	supportsPopover: () => boolean;
	showPopover: (panel: Element) => void;
	hidePopover: (panel: Element) => void;
	isOpen: (popover: Element) => boolean;
	isFocusVisible: (element: Element) => boolean;
	sendBeacon: (url: string) => void;
	share: ((data: WebShareData) => Promise<void>) | undefined;
	isAutoPopoverOpen: () => boolean;
	openBookPanel: () => Element | null;
	paintDraft: (range: Range) => void;
	clearDraft: () => void;
	paintPending: (range: Range) => boolean;
	clearPending: () => void;
	fetchReader: (url: string) => Promise<ReaderFetch>;
	parseHtml: (html: string) => Document;
	chromeBottom: () => number;
	newAttemptId: () => string;
}

function startToolbar(input: {
	deps: HighlightToolbarDeps;
	previews: HighlightPreviews;
	editors: NoteEditors;
	selectionMode: SelectionMode;
	selectionOf: () => Selection;
}): () => void {
	const { deps, previews, editors, selectionMode, selectionOf } = input;
	const { document } = deps;
	let shown: Range | undefined;
	let pending: unknown;

	const isCoarse = (): boolean => deps.window.matchMedia(COARSE_POINTER_QUERY).matches;

	const toolbarOf = (): HTMLElement | null => document.querySelector<HTMLElement>(TOOLBAR_SELECTOR);

	const sentenceTap = initSentenceTap({
		document,
		window: deps.window,
		isPopoverOpen: deps.isPopoverOpen,
		selectionOf,
		canHighlight: () => toolbarOf() !== null,
		isSelecting: selectionMode.isSelecting,
	});

	const pressOrigin = (range: Range): HighlightCreatedEvent["origin"] => {
		if (sentenceTap.isTapped(range)) return "tap";
		return isCoarse() ? "longpress" : "mouse";
	};

	const pendingHighlights = initPendingHighlights({
		document,
		timers: deps.timers,
		selectionOf,
		paintPending: deps.paintPending,
		clearPending: deps.clearPending,
		fetchReader: deps.fetchReader,
		parseHtml: deps.parseHtml,
		resubmit: ({ range, save }) =>
			submit({ range, origin: pressOrigin(range), formSelector: FORM_SELECTOR, after: "", save }),
	});

	const place = (range: Range): void => {
		const toolbar = toolbarOf();
		if (toolbar === null) return;
		const viewport = deps.window.visualViewport;
		const size = toolbar.getBoundingClientRect();
		const panel = { width: size.width, height: size.height };
		const visible = {
			width: viewport.width,
			height: viewport.height,
			offsetLeft: viewport.offsetLeft,
			offsetTop: viewport.offsetTop,
		};
		const { top, left } = isCoarse()
			? placeNearSelection({
					rects: deps.rectsOf(range),
					toolbar: panel,
					viewport: visible,
					floorTop: document.querySelector(FLOOR_SELECTOR)?.getBoundingClientRect().top,
				})
			: placeClearOfPassage({
					gap: TOOLBAR_GAP_PX,
					rects: deps.rectsOf(range),
					panel,
					viewport: visible,
					order: ["above", "below"],
					whenNoneFits: "last-side",
				});
		toolbar.style.top = `${top}px`;
		toolbar.style.left = `${left}px`;
	};

	const hide = (): void => {
		shown = undefined;
		const toolbar = toolbarOf();
		if (toolbar !== null) toolbar.hidden = true;
	};

	const show = (input: { toolbar: HTMLElement; range: Range }): void => {
		previews.hide();
		shown = input.range;
		input.toolbar.hidden = false;
		place(input.range);
	};

	const check = (): void => {
		const selection = selectionOf();
		if (selection.anchorNode === null) return;
		const content = document.querySelector(CONTENT_SELECTOR);
		const toolbar = toolbarOf();
		if (
			editors.isOpen() ||
			selection.isCollapsed ||
			content === null ||
			toolbar === null
		) {
			hide();
			return;
		}
		const range = selection.getRangeAt(0).cloneRange();
		const origin = selectionMode.originRange();
		const [passage, originPassage] = passagesOf({ ranges: origin === undefined ? [range] : [range, origin], content });
		if (passage === undefined) hide();
		else if (originPassage !== undefined && withinPassage({ inner: passage, outer: originPassage })) hide();
		else show({ toolbar, range });
	};

	const scheduleCheck = (delayMs: number): void => {
		deps.timers.clearTimeout(pending);
		pending = deps.timers.setTimeout(check, delayMs);
	};

	const fill = (input: {
		range: Range;
		origin: string;
		formSelector: string;
		fields: Record<string, string>;
	}): { form: HTMLFormElement; passage: Passage } | undefined => {
		const content = document.querySelector(CONTENT_SELECTOR);
		const form = document.querySelector<HTMLFormElement>(input.formSelector);
		if (content === null || form === null) return undefined;
		const passage = passageOf({ range: input.range, content });
		if (passage === undefined) return undefined;
		const values: Record<string, string> = {
			exact: passage.exact,
			start: String(passage.start),
			end: String(passage.end),
			origin: input.origin,
			...input.fields,
		};
		for (const [name, value] of Object.entries(values)) {
			const field = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
			assert(field, `the create form carries its ${name} field`);
			field.value = value;
		}
		return { form, passage };
	};

	const markAttempt = (input: { form: HTMLFormElement; save: SaveIntent }): HighlightAttempt => {
		const attempt = input.form.querySelector<HTMLInputElement>('input[name="attempt"]');
		const intent = input.form.querySelector<HTMLInputElement>('input[name="intent"]');
		if (attempt === null || intent === null) return { kind: "untracked" };
		const carried = input.save.kind === "gesture" ? { kind: "tracked" as const, id: deps.newAttemptId() } : input.save.attempt;
		attempt.value = carried.kind === "tracked" ? carried.id : "";
		intent.value = input.save.kind === "recovery" ? "recover" : "";
		return carried;
	};

	const submit = (input: {
		range: Range;
		origin: string;
		formSelector: string;
		after: "" | "note";
		save: SaveIntent;
	}): void => {
		const plainCreate = input.formSelector === FORM_SELECTOR && input.after === "";
		if (plainCreate && pendingHighlights.inFlight()) return;
		const filled = fill({ ...input, fields: { after: input.after } });
		if (filled === undefined) return;
		const { form, passage } = filled;
		const attempt = markAttempt({ form, save: input.save });
		if (plainCreate && !form.hasAttribute(LOCAL_FORM_ATTRIBUTE)) {
			pendingHighlights.begin({ form, range: input.range, passage, attempt, retried: input.save.kind === "recovery" });
		}
		form.requestSubmit();
		selectionOf().removeAllRanges();
		selectionMode.leave();
		hide();
	};

	const openNoteDialog = (input: { range: Range; origin: string; formSelector: string }): void => {
		if (!deps.supportsPopover()) {
			submit({
				range: input.range,
				origin: input.origin,
				formSelector: FORM_SELECTOR,
				after: "note",
				save: { kind: "gesture" },
			});
			return;
		}
		const filled = fill({ ...input, fields: {} });
		if (filled === undefined) return;
		const { form } = filled;
		const note = form.querySelector<HTMLTextAreaElement>(NOTE_INPUT_SELECTOR);
		const error = form.querySelector(NOTE_ERROR_SELECTOR);
		const dialog = form.closest<HTMLElement>("[popover]");
		assert(note, "the note form carries its note field");
		assert(error, "the note form carries its error line");
		assert(dialog, "the note form sits in its dialog");
		if (form.getAttribute("data-highlight-note-refusal") !== PASSAGE_REFUSAL) note.value = "";
		note.removeAttribute("aria-invalid");
		error.textContent = "";
		selectionMode.leave();
		editors.openCreate({
			panel: dialog,
			range: input.range,
			show: () => deps.showPopover(dialog),
		});
		hide();
	};

	const press = (button: Element): void => {
		if (shown === undefined) return;
		const formSelector = button.getAttribute("data-highlight-form");
		assert(formSelector, "each highlight toolbar button names its form");
		const pressed = { range: shown, origin: pressOrigin(shown), formSelector };
		if (button.getAttribute("data-highlight-commit") === "dialog") openNoteDialog(pressed);
		else submit({ ...pressed, after: "", save: { kind: "gesture" } });
	};

	const opened = (input: { highlightId: string | null; origin: HighlightOpenedEvent["origin"] }): void => {
		const toolbar = toolbarOf();
		if (toolbar === null) return;
		const url = toolbar.getAttribute(OPENED_URL_ATTRIBUTE);
		assert(url, "the highlight toolbar names its opened beacon");
		assert(input.highlightId, "an opened highlight carries its id");
		deps.sendBeacon(`${url}?${new URLSearchParams({ highlight: input.highlightId, origin: input.origin })}`);
	};


	hide();
	selectionMode.onChange(() => {
		deps.timers.clearTimeout(pending);
		hide();
	});
	document.addEventListener("selectionchange", () => scheduleCheck(SELECTION_DEBOUNCE_MS));
	document.addEventListener("pointerup", () => scheduleCheck(POINTER_SETTLE_MS));
	document.addEventListener("contextmenu", () => scheduleCheck(POINTER_SETTLE_MS));
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") hide();
	});
	document.addEventListener("pointerdown", (event) => {
		const toolbar = toolbarOf();
		if (toolbar === null || !event.composedPath().includes(toolbar)) hide();
	});
	document.addEventListener("htmx:afterSettle", check);
	document.addEventListener("click", (event) => {
		const path = event.composedPath();
		const buttons = Array.from(document.querySelectorAll(BUTTON_SELECTOR));
		const button = buttons.find((candidate) => path.includes(candidate));
		if (button !== undefined) {
			press(button);
			return;
		}
		const jump = Array.from(document.querySelectorAll(JUMP_SELECTOR)).find((candidate) => path.includes(candidate));
		if (jump !== undefined) {
			opened({ highlightId: jump.getAttribute("data-highlight-jump"), origin: "rail" });
			return;
		}
		const mark = Array.from(document.querySelectorAll(`.${ARTICLE_HIGHLIGHT_CLASS}`))
			.filter((candidate) => path.includes(candidate))
			.at(-1);
		if (mark === undefined || editors.isOpen() || selectionMode.isSelecting()) return;
		opened({
			highlightId: mark.getAttribute("data-highlight-id"),
			origin: "mark",
		});
	});
	return () => {
		if (shown !== undefined) place(shown);
	};
}

export function initHighlightToolbar(deps: HighlightToolbarDeps): void {
	const { document } = deps;
	const root = document.documentElement;
	if (root.hasAttribute(OWNED_ATTRIBUTE)) return;
	root.setAttribute(OWNED_ATTRIBUTE, "");
	let frameRequested = false;

	const selectionOf = (): Selection => {
		const selection = document.getSelection();
		assert(selection, "a live reader document always has a selection");
		return selection;
	};

	const reposition = (): void => {
		if (frameRequested) return;
		frameRequested = true;
		deps.window.requestAnimationFrame(() => {
			frameRequested = false;
			placeToolbar();
			selectionMode.reposition();
			previews.reposition();
			panels.reposition();
			editors.reposition();
		});
	};

	const panels = initHighlightPanels({
		document,
		window: deps.window,
		rectsOf: deps.rectsOf,
		showPopover: deps.showPopover,
		hidePopover: deps.hidePopover,
		isOpen: deps.isOpen,
	});

	initHighlightShare({ document, share: deps.share, sendBeacon: deps.sendBeacon, panels });

	const selectionMode = initSelectionMode({
		document,
		window: deps.window,
		selectionOf,
		supportsPopover: deps.supportsPopover,
		hasPanel: panels.has,
		chromeBottom: deps.chromeBottom,
	});

	const editors = initNoteEditors({
		document,
		window: deps.window,
		rectsOf: deps.rectsOf,
		hidePopover: deps.hidePopover,
		isAutoPopoverOpen: deps.isAutoPopoverOpen,
		openBookPanel: deps.openBookPanel,
		paintDraft: deps.paintDraft,
		clearDraft: deps.clearDraft,
		chromeBottom: deps.chromeBottom,
		hideOtherSurfaces: () => {
			previews.hide();
			panels.hide();
		},
		requestReposition: reposition,
	});

	const previews = initHighlightPreviews({
		document,
		window: deps.window,
		timers: deps.timers,
		rectsOf: deps.rectsOf,
		selectionOf,
		supportsPopover: deps.supportsPopover,
		showPopover: deps.showPopover,
		hidePopover: deps.hidePopover,
		isFocusVisible: deps.isFocusVisible,
		editorOpen: editors.isOpen,
		isSelecting: selectionMode.isSelecting,
		panels,
	});

	selectionMode.onChange(previews.hide);

	const placeToolbar = startToolbar({ deps, previews, editors, selectionMode, selectionOf });

	deps.window.visualViewport.addEventListener("scroll", reposition);
	deps.window.visualViewport.addEventListener("resize", reposition);
	deps.window.addEventListener("scroll", reposition, { passive: true });
}
