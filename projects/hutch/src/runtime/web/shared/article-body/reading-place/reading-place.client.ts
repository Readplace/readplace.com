import { hasBox, readingBlocks, readingContent, wordsOf } from "./reading-blocks";

export interface ReadingPlaceDeps {
	document: Document;
	address: () => Pick<Location, "hash" | "search">;
	navigationType: () => string;
	edge: () => number;
	scrollY: () => number;
	scrollBy: (top: number) => void;
	addScrollListener: (listener: () => void) => void;
	addSettleListener: (listener: () => void) => void;
	addResizeListener: (listener: () => void) => void;
	requestFrame: (callback: () => void) => void;
}

interface Target {
	content: HTMLElement;
	block: number;
	within: number;
}

interface Hold {
	target: Target;
	shown: HTMLElement;
	scrollY: number;
	top: number;
}

const FORM = "[data-reading-place]";
const TARGET_PARAMS = ["section", "t", "note"];

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function pathOf(form: Element): string {
	return String(form.getAttribute("hx-post")).split("?")[0];
}

function storedValue(form: Element, name: string): string {
	const field = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	assert(field, `the reading place form must hold ${name}`);
	return field.value;
}

export function initReadingPlace(deps: ReadingPlaceDeps): void {
	const { document } = deps;
	let path: string | undefined;
	let hold: Hold | undefined;

	function linkNamesTarget(): boolean {
		const { hash, search } = deps.address();
		if (hash !== "" && hash !== "#top") return true;
		const params = new URLSearchParams(search);
		return TARGET_PARAMS.some((name) => params.has(name));
	}

	function storedTarget(form: Element): Target | undefined {
		const words = storedValue(form, "words");
		const content = readingContent(document);
		if (words === "" || content === null) return undefined;
		const texts = readingBlocks(content).map(wordsOf);
		const within = Number(storedValue(form, "within"));
		const block = Number(storedValue(form, "block"));
		if (texts[block] === words) return { content, block, within };
		const only = texts.indexOf(words);
		if (only === -1 || only !== texts.lastIndexOf(words)) return undefined;
		return { content, block: only, within };
	}

	function jumpTo(target: Target): HTMLElement | undefined {
		const blocks = readingBlocks(target.content);
		const shown = blocks.slice(target.block).find(hasBox);
		if (shown === undefined) return undefined;
		const box = shown.getBoundingClientRect();
		const share = shown === blocks[target.block] ? target.within / 100 : 0;
		deps.scrollBy(box.top + share * box.height - deps.edge());
		return shown;
	}

	function holdAt(target: Target): Hold | undefined {
		const shown = jumpTo(target);
		return shown && { target, shown, scrollY: deps.scrollY(), top: shown.getBoundingClientRect().top };
	}

	function continueFrom(block: HTMLElement): void {
		if (document.activeElement !== document.body) return;
		block.setAttribute("tabindex", "-1");
		block.addEventListener("blur", () => block.removeAttribute("tabindex"), { once: true });
		block.focus({ preventScroll: true });
	}

	function open(input: { browserPlaces: boolean }): void {
		const form = document.querySelector(FORM);
		const newPath = form === null ? undefined : pathOf(form);
		if (newPath === path) return;
		path = newPath;
		hold = undefined;
		if (form === null || input.browserPlaces || linkNamesTarget()) return;
		const target = storedTarget(form);
		if (target === undefined) return;
		hold = holdAt(target);
		if (hold !== undefined) continueFrom(hold.shown);
	}

	function browserKeptLine(held: Hold): boolean {
		return Math.abs(held.shown.getBoundingClientRect().top - held.top) <= 1;
	}

	function goesOn(held: Hold): boolean {
		return held.shown.isConnected && (Math.abs(deps.scrollY() - held.scrollY) <= 1 || browserKeptLine(held));
	}

	deps.addScrollListener(() => {
		if (hold !== undefined && !goesOn(hold)) hold = undefined;
	});
	deps.addResizeListener(() => {
		if (hold === undefined) return;
		hold = hold.shown.isConnected ? holdAt(hold.target) : undefined;
	});
	deps.addSettleListener(() => deps.requestFrame(() => open({ browserPlaces: false })));
	open({ browserPlaces: deps.navigationType() !== "navigate" });
}
