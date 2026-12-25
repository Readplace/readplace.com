import type { EpubFormStep } from "@packages/web-analytics";
import { EPUB_FORM_STEP_FIELD } from "../epub-form-step/epub-form-step-tracking";

export interface EpubFormDeps {
	document: Document;
	sendBeacon: (url: string) => void;
}

const FORM_SELECTOR = "form[data-epub-form]";
const ACTION_SELECTOR = "[data-epub-action]";
const FIELD_SELECTOR = 'input:not([type="hidden"])';
const STEP_PATH_ATTRIBUTE = "data-epub-form-step";
const FAILURE_EVENTS = ["htmx:responseError", "htmx:sendError", "htmx:timeout"];

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function find<T extends Element>(root: ParentNode, selector: string): T {
	const element = root.querySelector<T>(selector);
	assert(element, `the converter form's markup always carries ${selector}`);
	return element;
}

function initConversionStates(form: HTMLFormElement, page: { document: Document; view: Window & typeof globalThis; statusSelector: string }): void {
	const { document, view, statusSelector } = page;

	const statusLine = () => find<HTMLElement>(document, statusSelector);
	const action = () => find<HTMLElement>(form, ACTION_SELECTOR);
	const idleStatusLine = statusLine().cloneNode(true);
	const idleAction = action().cloneNode(true);

	function fill(name: "starting" | "failed"): void {
		const template = find<HTMLTemplateElement>(form, `template[data-epub-fragment="${name}"]`);
		const fragment = document.importNode(template.content, true);
		const nextStatusLine = find<HTMLElement>(fragment, statusSelector);
		const nextAction = find<HTMLElement>(fragment, ACTION_SELECTOR);

		const liveStatusLine = statusLine();
		for (const { name: attribute, value } of Array.from(nextStatusLine.attributes)) {
			liveStatusLine.setAttribute(attribute, value);
		}
		liveStatusLine.replaceChildren(...Array.from(nextStatusLine.childNodes));

		const liveAction = action();
		const hadFocus = liveAction === document.activeElement;
		liveAction.replaceWith(nextAction);
		if (hadFocus) nextAction.focus();
	}

	function reset(): void {
		for (const requester of [form, statusLine()]) {
			requester.dispatchEvent(new view.CustomEvent("htmx:abort", { bubbles: true, detail: {} }));
		}
		statusLine().replaceWith(idleStatusLine.cloneNode(true));
		action().replaceWith(idleAction.cloneNode(true));
	}

	form.addEventListener("htmx:beforeRequest", () => fill("starting"));
	for (const failure of FAILURE_EVENTS) {
		form.addEventListener(failure, () => fill("failed"));
	}
	form.querySelector(FIELD_SELECTOR)?.addEventListener("input", () => {
		if (statusLine().childElementCount > 0) reset();
	});
}

function initStepCounting(form: HTMLFormElement, input: { reported: Set<EpubFormStep>; sendBeacon: (url: string) => void }): void {
	const path = form.getAttribute(STEP_PATH_ATTRIBUTE);
	if (path === null) return;
	const field = find<HTMLInputElement>(form, FIELD_SELECTOR);

	function report(step: EpubFormStep): void {
		if (input.reported.has(step)) return;
		input.reported.add(step);
		input.sendBeacon(`${path}?${EPUB_FORM_STEP_FIELD}=${step}`);
	}

	field.addEventListener("focus", () => {
		if (!input.reported.has("invalid")) report("focus");
	});
	field.addEventListener("paste", () => report("paste"));
	field.addEventListener("invalid", () => report("invalid"));
	form.addEventListener("submit", () => report("submit"));
}

export function initEpubForm(deps: EpubFormDeps): void {
	const reported = new Set<EpubFormStep>();
	for (const form of deps.document.querySelectorAll<HTMLFormElement>(FORM_SELECTOR)) {
		const view = deps.document.defaultView;
		assert(view, "the converter form is always in a window");
		const statusSelector = form.getAttribute("hx-target");
		assert(statusSelector, "the converter form always names its status line");
		initConversionStates(form, { document: deps.document, view, statusSelector });
		initStepCounting(form, { reported, sendBeacon: deps.sendBeacon });
	}
}
