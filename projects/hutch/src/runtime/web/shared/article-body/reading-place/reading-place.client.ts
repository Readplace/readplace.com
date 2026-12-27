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
	windowBottom: () => number;
	setTimer: (callback: () => void, delayMs: number) => number;
	clearTimer: (timer: number | undefined) => void;
	addHiddenListener: (listener: () => void) => void;
	addReaderInputListener: (listener: () => void) => void;
	send: (form: Element) => void;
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

interface Noted {
	path: string;
	fields: Fields;
}

type Fields = Record<"words" | "block" | "within", string>;

const REST_MS = 3_000;
const BETWEEN_SENDS_MS = 15_000;
const NO_PLACE: Fields = { words: "", block: "", within: "" };
const FORM = "[data-reading-place]";
const SPLIT_TEXT = ".article-body__section-pager";
const TARGET_PARAMS = ["section", "t", "note"];

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function pathOf(form: Element): string {
	return String(form.getAttribute("hx-post")).split("?")[0];
}

function fieldOf(form: Element, name: string): HTMLInputElement {
	const field = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	assert(field, `the reading place form must hold ${name}`);
	return field;
}

function storedValue(form: Element, name: string): string {
	return fieldOf(form, name).value;
}

export function initReadingPlace(deps: ReadingPlaceDeps): void {
	const { document } = deps;
	let path: string | undefined;
	let hold: Hold | undefined;
	let resting: number | undefined;
	let waiting: Noted | undefined;
	let betweenSends: number | undefined;
	let browserPlaced = false;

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
		browserPlaced = input.browserPlaces;
		hold = undefined;
		waiting = undefined;
		deps.clearTimer(resting);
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

	function linkHoldsLine(): boolean {
		const target = document.getElementById(decodeURIComponent(deps.address().hash.slice(1)));
		return target !== null && Math.abs(target.getBoundingClientRect().top - deps.edge()) <= 1;
	}

	function placeAtEdge(content: HTMLElement): Fields | undefined {
		const edge = deps.edge();
		const blocks = readingBlocks(content);
		const shown = blocks.filter(hasBox).map((block) => ({ block, box: block.getBoundingClientRect() }));
		if (shown.length === 0 || shown[0].box.bottom > edge) return undefined;
		const spanning = shown.filter(({ box }) => box.top <= edge && box.bottom > edge);
		const line = spanning.at(-1) ?? shown.find(({ box }) => box.top > edge);
		if (line === undefined) return undefined;
		const above = Math.max(0, edge - line.box.top) / line.box.height;
		return {
			words: wordsOf(line.block),
			block: String(blocks.indexOf(line.block)),
			within: String(Math.min(99, Math.floor(above * 100))),
		};
	}

	function send(form: Element, fields: Fields): void {
		waiting = undefined;
		for (const [name, value] of Object.entries(fields)) fieldOf(form, name).value = value;
		deps.send(form);
		deps.clearTimer(betweenSends);
		betweenSends = deps.setTimer(() => {
			betweenSends = undefined;
			sendWaiting();
		}, BETWEEN_SENDS_MS);
	}

	function sendWaiting(): void {
		const noted = waiting;
		waiting = undefined;
		const form = document.querySelector(FORM);
		if (noted === undefined || form === null || pathOf(form) !== noted.path) return;
		send(form, noted.fields);
	}

	function noteRest(): void {
		const form = document.querySelector(FORM);
		const content = readingContent(document);
		if (form === null || pathOf(form) !== path || content === null || !hasBox(content)) return;
		if (document.querySelector(SPLIT_TEXT) !== null || linkHoldsLine()) return;
		if (content.getBoundingClientRect().bottom <= deps.windowBottom()) {
			waiting = undefined;
			if (storedValue(form, "words") !== "") send(form, NO_PLACE);
			return;
		}
		const fields = placeAtEdge(content);
		if (fields === undefined) return;
		const stored = Object.entries(fields).every(([name, value]) => storedValue(form, name) === value);
		waiting = stored ? undefined : { path: pathOf(form), fields };
		if (betweenSends === undefined) sendWaiting();
	}

	deps.addScrollListener(() => {
		if (browserPlaced || (hold !== undefined && goesOn(hold))) return;
		hold = undefined;
		deps.clearTimer(resting);
		resting = deps.setTimer(noteRest, REST_MS);
	});
	deps.addHiddenListener(sendWaiting);
	deps.addReaderInputListener(() => {
		browserPlaced = false;
	});
	deps.addResizeListener(() => {
		if (hold === undefined) return;
		hold = hold.shown.isConnected ? holdAt(hold.target) : undefined;
	});
	deps.addSettleListener(() => deps.requestFrame(() => open({ browserPlaces: false })));
	open({ browserPlaces: deps.navigationType() !== "navigate" });
}
