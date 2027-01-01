import type { PreparedBookSection } from "../../../../providers/reader-book/reader-book";
import type { ReaderBook } from "../../../../providers/reader-book/s3-reader-book";
import { isChapterSectionId, isPrivateItemUrl, type ReadingPlace } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { withInternalTracking } from "@packages/web-shell";
import { parseFragmentRoot } from "../parse-fragment-root";
import { serialiseWithEscapedAttributes } from "./label-unsaved-images";
import type { SectionHighlights } from "./section-highlights";
import { z } from "zod";

export const READER_SECTION_PAGE_THRESHOLD_BYTES = 5_380_000;

// The transport ceiling above still applies to downloads and native readers.
// The web reader also pages books that fit in the response but stall on open.
export const WEB_BOOK_THRESHOLD_BYTES = 1_000_000;
const CHAPTER_TEXT_LIMIT = 80_000;

const ReaderSectionQuery = z.coerce.number().int().min(1).optional();

export type ReaderSectionRequest = z.infer<typeof ReaderSectionQuery>;

export interface ReaderSectionInput {
	requested: ReaderSectionRequest;
	book?: PreparedBookSection;
	highlights?: SectionHighlights;
	readerPath: string;
	thresholdBytes: number;
}

type ReaderSectionSplit = "every-heading" | "chapter-headings";

export function requestedReaderSection(value: unknown): ReaderSectionRequest {
	const parsed = ReaderSectionQuery.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

export function readerSectionSplitFor(url: string): ReaderSectionSplit {
	return isPrivateItemUrl(url) ? "chapter-headings" : "every-heading";
}

export function pageOfPlace(input: {
	place: ReadingPlace | undefined;
	total: number;
	pageOfAnchor: ReadonlyMap<string, number>;
}): number {
	const { place, total, pageOfAnchor } = input;
	if (place?.part !== undefined && place.parts === total && place.part <= total) return place.part;
	return (place?.heading === undefined ? undefined : pageOfAnchor.get(place.heading)) ?? 1;
}

interface SectionPager {
	current: number;
	total: number;
	previousHref: string | undefined;
	nextHref: string | undefined;
}

export type SectionPage =
	| { kind: "whole"; html: string }
	| {
			kind: "paged";
			html: string;
			wholeHtml: string;
			pager: SectionPager;
			pageOfAnchor: ReadonlyMap<string, number>;
		};

const SECTION_LINK_ATTRIBUTES = {
	"hx-boost": "true",
	"hx-target": "main",
	"hx-select": "main",
	"hx-swap": "outerHTML show:none",
};

const PARSE_ORIGIN = "https://readplace.invalid";

export function sectionHref(input: { readerPath: string; section: number; anchorId: string | undefined }): string {
	const url = new URL(input.readerPath, PARSE_ORIGIN);
	url.searchParams.set("section", String(input.section));
	url.hash = input.anchorId ?? "";
	return withInternalTracking(`${url.pathname}${url.search}${url.hash}`, {
		source: "reader",
		content: "section-pager",
	});
}

function pageStartsIn(input: { root: Element; split: ReaderSectionSplit }): ReadonlySet<Node> {
	const headings = Array.from(input.root.children).filter((element) => element.nodeName === "H2");
	if (input.split === "every-heading") return new Set<Node>(headings);
	return new Set<Node>(headings.filter((heading) => isChapterSectionId(heading.id)));
}

function withoutLoneWrappers(element: Element): Element {
	const [onlyChild] = element.children;
	const wrapsEverything = element.children.length === 1 && onlyChild.textContent.trim() === element.textContent.trim();
	return wrapsEverything ? withoutLoneWrappers(onlyChild) : element;
}

interface SplitInput {
	html: string;
	split: ReaderSectionSplit;
	thresholdBytes: number;
}

function isElement(node: ChildNode): node is Element {
	return node.nodeType === 1;
}

// Some crawled chapters group hundreds of paragraphs in each plain div.
// Keep structural containers (tables, lists, attributed blocks) intact.
function paragraphBlocks(root: Element): ChildNode[] {
	return Array.from(root.childNodes).flatMap((node) =>
		isElement(node) &&
		node.nodeName === "DIV" && !node.hasAttributes() &&
		Array.from(node.children).every((child) => child.nodeName === "P")
			? Array.from(node.childNodes) : [node],
	);
}

function splitPages(input: SplitInput) {
	if (Buffer.byteLength(input.html) <= input.thresholdBytes) return undefined;
	const wrapper = parseFragmentRoot(input.html);
	const root = withoutLoneWrappers(wrapper);
	const pages: Element[] = [wrapper.ownerDocument.createElement("div")];
	const pageStarts = pageStartsIn({ root, split: input.split });
	let firstHeadingSeen = false;
	let characters = 0;
	const breakLongChapters = input.thresholdBytes === WEB_BOOK_THRESHOLD_BYTES;
	const blocks = breakLongChapters ? paragraphBlocks(root) : Array.from(root.childNodes);
	for (const node of blocks) {
		const heading = pageStarts.has(node);
		// Count text so a reader's mark tags cannot move a paragraph across pages.
		if ((heading && firstHeadingSeen) || (breakLongChapters && characters >= CHAPTER_TEXT_LIMIT && node.nodeName === "P")) {
			pages.push(wrapper.ownerDocument.createElement("div"));
			characters = 0;
		}
		if (heading) firstHeadingSeen = true;
		if (breakLongChapters) characters += String(node.textContent).length;
		pages[pages.length - 1].appendChild(node);
	}
	if (pages.length === 1) return undefined;

	const pageOfAnchor = new Map<string, number>();
	pages.forEach((page, index) => {
		for (const element of Array.from(page.querySelectorAll("[id]"))) pageOfAnchor.set(element.id, index + 1);
	});
	return { pages, pageOfAnchor };
}

// A section can repeat verbatim. Measure its position from the preceding
// sections, allowing one normalised block break before the next heading or paragraph.
export function highlightSectionStarts(input: SplitInput): readonly number[] {
	const split = splitPages(input);
	if (!split) return [];
	const starts = [0];
	let offset = 0;
	for (const page of split.pages.slice(0, -1)) {
		const { text } = normaliseText(collectTextChunks<Node>(page));
		if (text.length > 0) offset += text.length + 1;
		starts.push(offset);
	}
	return starts;
}

export function splitReaderBook(input: SplitInput): ReaderBook | undefined {
	const split = splitPages(input);
	if (!split) return undefined;
	return {
		pages: split.pages.map((page) => page.innerHTML),
		anchors: Array.from(split.pageOfAnchor),
		outlineHtml: split.pages.flatMap((page) => Array.from(page.querySelectorAll("h2,h3"), (heading) => heading.outerHTML)).join(""),
	};
}

export function pageReaderSections(input: {
	html: string;
	section: ReaderSectionInput;
	split: ReaderSectionSplit;
}): SectionPage {
	const { readerPath, book } = input.section;
	if (book) {
		return linkedPage({
			readerPath, current: book.current, total: book.total, pageOfAnchor: new Map(book.anchors),
			page: parseFragmentRoot(input.html), wholeHtml: book.outlineHtml,
		});
	}
	const split = splitPages({ html: input.html, split: input.split, thresholdBytes: input.section.thresholdBytes });
	if (!split) return { kind: "whole", html: input.html };
	const { pages, pageOfAnchor } = split;
	const total = pages.length;
	const requested = input.section.requested ?? 1;
	const current = requested <= total ? requested : 1;
	return linkedPage({ readerPath, current, total, pageOfAnchor, page: pages[current - 1], wholeHtml: input.html });
}

function linkedPage(input: {
	readerPath: string;
	current: number;
	total: number;
	pageOfAnchor: ReadonlyMap<string, number>;
	page: Element;
	wholeHtml: string;
}): SectionPage {
	const { readerPath, current, total, pageOfAnchor, page } = input;
	for (const link of Array.from(page.querySelectorAll('a[href^="#"]'))) {
		const anchorId = String(link.getAttribute("href")).slice(1);
		const targetPage = pageOfAnchor.get(anchorId);
		if (targetPage === undefined || targetPage === current) continue;
		link.setAttribute("href", sectionHref({ readerPath, section: targetPage, anchorId }));
		for (const [name, value] of Object.entries(SECTION_LINK_ATTRIBUTES)) link.setAttribute(name, value);
	}
	return {
		kind: "paged",
		html: serialiseWithEscapedAttributes(page),
		wholeHtml: input.wholeHtml,
		pageOfAnchor,
		pager: {
			current,
			total,
			previousHref: current > 1 ? sectionHref({ readerPath, section: current - 1, anchorId: undefined }) : undefined,
			nextHref: current < total ? sectionHref({ readerPath, section: current + 1, anchorId: undefined }) : undefined,
		},
	};
}
