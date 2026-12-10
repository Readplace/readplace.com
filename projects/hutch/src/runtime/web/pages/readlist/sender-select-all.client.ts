export interface SenderSelectAllDeps {
	document: Document;
}

const ALL = "[data-sender-all]";
const CHOICE = "[data-sender-choice]";

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function isElement(node: EventTarget | null): node is Element {
	return typeof Reflect.get(Object(node), "closest") === "function";
}

function formOf(input: HTMLInputElement): HTMLFormElement {
	const form = input.form;
	assert(form, "a sender checkbox always sits in the Filters form");
	return form;
}

function choicesOf(all: HTMLInputElement): HTMLInputElement[] {
	return Array.from(formOf(all).querySelectorAll<HTMLInputElement>(CHOICE));
}

function sync(all: HTMLInputElement): void {
	all.indeterminate = !all.checked && choicesOf(all).some((choice) => choice.checked);
}

function syncAll(document: Document): void {
	const boxes = document.querySelectorAll<HTMLInputElement>(ALL);
	for (let i = 0; i < boxes.length; i++) sync(boxes[i]);
}

function selectAll(all: HTMLInputElement): void {
	for (const choice of choicesOf(all)) choice.checked = all.checked;
	sync(all);
}

function chooseOne(choice: HTMLInputElement): void {
	const all = formOf(choice).querySelector<HTMLInputElement>(ALL);
	assert(all, "a sender checklist always carries its Select all");
	if (!choice.checked) all.checked = false;
	sync(all);
}

export function initSenderSelectAll(deps: SenderSelectAllDeps): void {
	syncAll(deps.document);
	deps.document.addEventListener("change", (event) => {
		const target = event.target;
		if (!isElement(target)) return;
		const all = target.closest<HTMLInputElement>(ALL);
		if (all !== null) {
			selectAll(all);
			return;
		}
		const choice = target.closest<HTMLInputElement>(CHOICE);
		if (choice !== null) chooseOne(choice);
	});
	deps.document.addEventListener("reset", () => queueMicrotask(() => syncAll(deps.document)));
	deps.document.addEventListener("htmx:afterSettle", () => syncAll(deps.document));
}
