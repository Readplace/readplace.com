import { hasBox, readingBlocks, readingContent, wordsOf } from "./reading-blocks";

export interface ReadingPlaceDeps {
	document: Document;
	address: () => Pick<Location, "hash" | "search" | "href">;
	history: Pick<History, "state" | "replaceState">;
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
	announceAddress: (path: string) => void;
}

interface Target {
	page: HTMLElement;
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

type Fields = Record<"words" | "block" | "within" | "heading" | "part" | "parts", string>;

const FOLLOWING = 4;
const REST_MS = 3_000;
const BETWEEN_SENDS_MS = 15_000;
const NO_PLACE: Fields = { words: "", block: "", within: "", heading: "", part: "", parts: "" };
const FORM = "[data-reading-place]";
const PAGER = ".article-body__section-pager";
const PAGE = "[data-book-page]";
const SECTION_HEADING = 'h2[id^="section-"], h3[id^="section-"]';
const SECTION = "section";
const TARGET_PARAMS = ["t", "note"];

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
	let readerMoved = false;

	function linkNamesTarget(): boolean {
		const { hash, search } = deps.address();
		if (hash !== "" && hash !== "#top") return true;
		const params = new URLSearchParams(search);
		const linksToSection = params.has(SECTION) && params.get("platform") !== "ios";
		return linksToSection || TARGET_PARAMS.some((name) => params.has(name));
	}

	function nameOpenedPage(): void {
		const pager = document.querySelector<HTMLElement>(PAGER);
		const url = new URL(deps.address().href);
		if (path === undefined || pager === null) return;
		if ([SECTION, ...TARGET_PARAMS].some((name) => url.searchParams.has(name))) return;
		url.searchParams.set(SECTION, String(pager.dataset.sectionCurrent));
		deps.history.replaceState(deps.history.state, "", url.href);
		deps.announceAddress(url.pathname + url.search);
	}

	function storedTarget(form: Element): Target | undefined {
		const words = storedValue(form, "words");
		const content = readingContent(document);
		if (words === "" || content === null) return undefined;
		const page = content.querySelector<HTMLElement>(PAGE) ?? content;
		const texts = readingBlocks(page).map(wordsOf);
		const within = Number(storedValue(form, "within"));
		const block = Number(storedValue(form, "block"));
		if (texts[block] === words) return { page, block, within };
		const only = texts.indexOf(words);
		if (only === -1 || only !== texts.lastIndexOf(words)) return undefined;
		return { page, block: only, within };
	}

	function jumpTo(target: Target): HTMLElement | undefined {
		const blocks = readingBlocks(target.page);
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
		readerMoved = false;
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

	function headingAt(input: { content: HTMLElement; block: HTMLElement }): string {
		const above = Array.from(input.content.querySelectorAll(SECTION_HEADING)).filter(
			(heading) => heading === input.block || heading.compareDocumentPosition(input.block) & FOLLOWING,
		);
		return String(above.at(-1)?.id ?? "");
	}

	function placeAtEdge(input: { content: HTMLElement; pager: HTMLElement | null }): Fields | undefined {
		const { content, pager } = input;
		const edge = deps.edge();
		const blocks = readingBlocks(content);
		const shown = blocks.filter(hasBox).map((block) => ({ block, box: block.getBoundingClientRect() }));
		if (shown.length === 0 || shown[0].box.bottom > edge) return undefined;
		const spanning = shown.filter(({ box }) => box.top <= edge && box.bottom > edge);
		const line = spanning.at(-1) ?? shown.find(({ box }) => box.top > edge);
		if (line === undefined) return undefined;
		const page = line.block.closest<HTMLElement>(PAGE);
		const above = Math.max(0, edge - line.box.top) / line.box.height;
		return {
			words: wordsOf(line.block),
			block: String(readingBlocks(page ?? content).indexOf(line.block)),
			within: String(Math.min(99, Math.floor(above * 100))),
			heading: headingAt({ content, block: line.block }),
			part: pager === null ? "" : String(page?.dataset.bookPage ?? pager.dataset.sectionCurrent),
			parts: pager === null ? "" : String(pager.dataset.sectionTotal),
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
		if (linkHoldsLine()) return;
		const pager = document.querySelector<HTMLElement>(PAGER);
		const lastPage = pager === null || pager.querySelector('[rel="next"]') === null;
		if (lastPage && content.getBoundingClientRect().bottom <= deps.windowBottom()) {
			waiting = undefined;
			if (storedValue(form, "words") !== "") send(form, NO_PLACE);
			return;
		}
		const fields = placeAtEdge({ content, pager });
		if (fields === undefined) return;
		const stored = Object.entries(fields).every(([name, value]) => storedValue(form, name) === value);
		waiting = stored ? undefined : { path: pathOf(form), fields };
		if (betweenSends === undefined) sendWaiting();
	}

	deps.addScrollListener(() => {
		if (browserPlaced || (hold !== undefined && (!readerMoved || goesOn(hold)))) return;
		hold = undefined;
		deps.clearTimer(resting);
		resting = deps.setTimer(noteRest, REST_MS);
	});
	deps.addHiddenListener(sendWaiting);
	deps.addReaderInputListener(() => {
		browserPlaced = false;
		readerMoved = true;
	});
	deps.addResizeListener(() => {
		if (hold === undefined) return;
		hold = hold.shown.isConnected ? holdAt(hold.target) : undefined;
	});
	function show(input: { browserPlaces: boolean }): void {
		open(input);
		nameOpenedPage();
	}

	deps.addSettleListener(() => deps.requestFrame(() => show({ browserPlaces: false })));
	show({ browserPlaces: deps.navigationType() !== "navigate" });
}
