import { hasBox, readingBlocks, readingContent } from "../reading-place/reading-blocks";

export interface TextSizeDeps {
	document: Document;
	edge: () => number;
	scrollBy: (top: number) => void;
}

const FORM = "[data-text-size]";
const SELECT = "select";
const ERROR_COPY = "data-copy-save-failed";
const SAVED = "data-saved";
const SIZE_CLASS_PREFIX = "reader--text-";
const SAVE_ANSWER = 204;

function detailOf(event: Event, key: string): unknown {
	return Reflect.get(Object(Reflect.get(event, "detail")), key);
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function isElement(node: unknown): node is Element {
	return typeof Reflect.get(Object(node), "closest") === "function";
}

export function initTextSize(deps: TextSizeDeps): void {
	const { document } = deps;

	function heldLine(): () => void {
		const content = readingContent(document);
		if (content === null) return () => {};
		const edge = deps.edge();
		const blocks = readingBlocks(content);
		const [first] = blocks.filter(hasBox);
		if (first === undefined || first.getBoundingClientRect().top >= edge) return () => {};
		const held = blocks.findIndex((block) => hasBox(block) && block.getBoundingClientRect().bottom > edge);
		if (held === -1) return () => {};
		const before = blocks[held].getBoundingClientRect();
		const share = Math.max(0, edge - before.top) / before.height;
		const line = before.top + share * before.height;
		return () => {
			const shown = blocks.slice(held).find(hasBox);
			if (shown === undefined) return;
			const after = shown.getBoundingClientRect();
			const within = shown === blocks[held] ? share * after.height : 0;
			deps.scrollBy(after.top + within - line);
		};
	}

	function currentForm(sender: unknown) {
		if (!isElement(sender) || sender.closest(FORM) === null) return undefined;
		const element = document.querySelector(FORM);
		if (element === null) return undefined;
		const select = element.querySelector<HTMLSelectElement>(SELECT);
		const error = element.querySelector(`[${ERROR_COPY}]`);
		assert(select !== null && error !== null, "the text size row holds a select and an error line");
		return { element, select, error };
	}

	function showSize(size: string): void {
		const main = document.querySelector("main");
		assert(main, "the reader always renders a <main>");
		const holdLine = heldLine();
		main.classList.remove(...[...main.classList].filter((name) => name.startsWith(SIZE_CLASS_PREFIX)));
		if (size !== "default") main.classList.add(`${SIZE_CLASS_PREFIX}${size}`);
		holdLine();
	}

	document.addEventListener("change", (event) => {
		const form = currentForm(event.target);
		if (form === undefined) return;
		form.error.textContent = "";
		showSize(form.select.value);
	});

	document.addEventListener("htmx:afterRequest", (event) => {
		const form = currentForm(detailOf(event, "elt"));
		if (form === undefined) return;
		const sent = Reflect.get(Object(Reflect.get(Object(detailOf(event, "requestConfig")), "parameters")), "textSize");
		if (Reflect.get(Object(detailOf(event, "xhr")), "status") === SAVE_ANSWER) {
			form.element.setAttribute(SAVED, String(sent));
			return;
		}
		if (form.select.value !== sent) return;
		const saved = String(form.element.getAttribute(SAVED));
		form.select.value = saved;
		showSize(saved);
		form.error.textContent = form.error.getAttribute(ERROR_COPY);
	});
}
