const CONTENT = ".article-body__content";
const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, figcaption, dt, dd, th, td, div";
const SHOW_TEXT = 4;

export function readingContent(document: Document): HTMLElement | null {
	return document.querySelector<HTMLElement>(CONTENT);
}

export function readingBlocks(content: HTMLElement): HTMLElement[] {
	const blocks = new Set<HTMLElement>();
	const texts = content.ownerDocument.createTreeWalker(content, SHOW_TEXT);
	while (texts.nextNode()) {
		const text = texts.currentNode;
		if (String(text.nodeValue).trim() === "") continue;
		const block = text.parentElement?.closest<HTMLElement>(BLOCK);
		if (block && block !== content && content.contains(block)) blocks.add(block);
	}
	return [...blocks];
}

export function hasBox(block: HTMLElement): boolean {
	return block.getClientRects().length > 0;
}

const WORDS_LENGTH = 120;

export function wordsOf(block: HTMLElement): string {
	const words = String(block.textContent).replace(/\s+/g, " ").trim().slice(0, WORDS_LENGTH);
	return words.replace(/[\uD800-\uDBFF]$/, "");
}
