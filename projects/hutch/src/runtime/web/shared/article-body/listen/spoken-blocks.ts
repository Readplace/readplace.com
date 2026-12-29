import { visibleText } from "../reader-slot/visible-text";

export interface SpokenBlock {
	readonly text: string;
	readonly nodes: readonly Text[];
}

const LONGEST_BLOCK = 2000;
const TITLE_AND_ONE_MORE = 2;

const BLOCK_ELEMENTS: ReadonlySet<string> = new Set([
	"address",
	"article",
	"aside",
	"blockquote",
	"caption",
	"dd",
	"details",
	"div",
	"dl",
	"dt",
	"figcaption",
	"figure",
	"footer",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hr",
	"li",
	"main",
	"nav",
	"ol",
	"p",
	"pre",
	"section",
	"summary",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
	"ul",
]);

const UNSPOKEN_SELECTOR = "pre, math, script, style, .reader-video-placeholder";
const FOOTNOTE_MARK = /^(?:\d+(?:[,–-] ?\d+)*|(?:\[[^[\]]+\][, ]*)+)$/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const SENTENCE_END = /[.!?…]["'”’»›)\]}]*(?= )|[。！？][」』）】]*/g;
const STARTS_WITH_SURROGATE_PAIR = /^[\u{10000}-\u{10FFFF}]/u;

function isText(node: Node): node is Text {
	return node.nodeType === node.TEXT_NODE;
}

function isElement(node: Node): node is Element {
	return node.nodeType === node.ELEMENT_NODE;
}

function isUnspoken(element: Element): boolean {
	if (element.matches(UNSPOKEN_SELECTOR)) return true;
	return element.localName === "sup" && FOOTNOTE_MARK.test(visibleText(String(element.textContent)));
}

function hasOwnHeadings(table: Element): boolean {
	return Array.from(table.querySelectorAll("th")).some((heading) => heading.closest("table") === table);
}

function spokenChildrenOf(element: Element): Node[] {
	if (element.localName === "table" && hasOwnHeadings(element)) {
		return Array.from(element.children).filter((child) => child.localName === "caption");
	}
	return Array.from(element.childNodes);
}

function cutPoint(text: string): number {
	const window = text.slice(0, LONGEST_BLOCK + 1);
	const sentenceEnds = Array.from(window.matchAll(SENTENCE_END), (match) => match.index + match[0].length);
	const lastSentenceEnd = Math.max(0, ...sentenceEnds.filter((end) => end <= LONGEST_BLOCK));
	if (lastSentenceEnd > 0) return lastSentenceEnd;
	const lastSpace = window.lastIndexOf(" ");
	if (lastSpace > 0) return lastSpace;
	return STARTS_WITH_SURROGATE_PAIR.test(text.slice(LONGEST_BLOCK - 1)) ? LONGEST_BLOCK - 1 : LONGEST_BLOCK;
}

function cutToLength(text: string): string[] {
	const parts: string[] = [];
	let rest = text;
	while (rest.length > LONGEST_BLOCK) {
		const end = cutPoint(rest);
		parts.push(rest.slice(0, end).trim());
		rest = rest.slice(end).trim();
	}
	return [...parts, rest];
}

function firstBlocksIn(content: Element, enough: number): SpokenBlock[] {
	const blocks: SpokenBlock[] = [];
	let text = "";
	let nodes: Text[] = [];
	let afterLineBreak = false;

	const endBlock = (): void => {
		const cleaned = visibleText(text);
		if (LETTER_OR_DIGIT.test(cleaned)) blocks.push({ text: cleaned, nodes });
		text = "";
		nodes = [];
		afterLineBreak = false;
	};

	const visit = (node: Node): void => {
		if (blocks.length >= enough) return;
		if (isText(node)) {
			text += node.data;
			if (visibleText(node.data) === "") return;
			nodes.push(node);
			afterLineBreak = false;
			return;
		}
		if (!isElement(node)) return;
		if (node.localName === "br") {
			if (afterLineBreak) endBlock();
			text += " ";
			afterLineBreak = true;
			return;
		}
		const isBlock = BLOCK_ELEMENTS.has(node.localName);
		if (isBlock) endBlock();
		if (!isUnspoken(node)) spokenChildrenOf(node).forEach(visit);
		if (isBlock) endBlock();
	};

	content.childNodes.forEach(visit);
	endBlock();
	return blocks;
}

function withoutTitle(blocks: SpokenBlock[], title: string): SpokenBlock[] {
	return blocks[0]?.text === visibleText(title) ? blocks.slice(1) : blocks;
}

export function hasSpokenBlocks(content: Element, title: string): boolean {
	return withoutTitle(firstBlocksIn(content, TITLE_AND_ONE_MORE), title).length > 0;
}

export function spokenBlocks(content: Element, title: string): SpokenBlock[] {
	return withoutTitle(firstBlocksIn(content, Number.POSITIVE_INFINITY), title).flatMap((block) =>
		cutToLength(block.text).map((part) => ({ text: part, nodes: block.nodes })),
	);
}
