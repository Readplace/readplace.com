import assert from "node:assert";
import { parseHTML } from "linkedom";
import type { NativePageLayout } from "../pdf-page-ocr/pdf-page-ocr-output";

interface Page {
	html: string;
	layout: NativePageLayout;
}

interface Font {
	size: number;
	characters: number;
	numbers: Set<string>;
}

interface Heading {
	page: number;
	parts: HTMLElement[];
	number: string | null;
	title: boolean;
}

function headingStyles(layouts: NativePageLayout[]) {
	const fonts = new Map<string, Font>();
	let total = 0;
	let largest = 0;
	for (const { fonts: runs } of layouts) {
		for (const { style, size, characters, numbers } of runs) {
			const font = fonts.get(style) ?? { size, characters: 0, numbers: new Set<string>() };
			font.characters += characters;
			for (const number of numbers) font.numbers.add(number);
			fonts.set(style, font);
			total += characters;
			largest = Math.max(largest, size);
		}
	}
	const [body] = [...fonts.values()].sort((a, b) => b.characters - a.characters);
	const active = new Set<string>();
	const major = new Set<string>();
	const titles = new Set<string>();
	for (const [style, font] of fonts) {
		if (font.size === largest && font.size >= 1.2 * body.size) titles.add(style);
		if (font === body || font.size < body.size || font.characters >= 0.07 * total || font.numbers.size < 2) continue;
		active.add(style);
		if (["1", "2", "3"].every(id => font.numbers.has(id))) major.add(style);
	}
	return { active, major, titles };
}

function headingCandidates(input: {
	layout: NativePageLayout;
	index: number;
	pageCount: number;
	styles: ReturnType<typeof headingStyles>;
}) {
	const { layout, index, pageCount, styles } = input;
	if (!styles.major.size) return [];
	return layout.headings.filter(candidate => {
		const { style, title, number, standalone } = candidate;
		if (title && styles.titles.has(style)) return true;
		if (number) return styles.active.has(style);
		if (!standalone || !styles.major.has(style)) return false;
		if (index === 0) return layout.fonts.some(font => font.style === style && font.numbers.includes("1"));
		return index + 1 >= 0.8 * pageCount;
	}).sort((a, b) => a.paragraph - b.paragraph);
}

function completeOutline(headings: Heading[]): boolean {
	let parent = 0;
	let child = 0;
	let labels = 0;
	let hasSubsection = false;
	const sections = new Set<number>();
	for (const { page, parts, number } of headings) {
		if (/[-–—‐\u00ad]$/u.test(parts.map(p => p.textContent).join(" ").trim())) return false;
		if (number === null) {
			labels++;
			if (labels > 4) return false;
			continue;
		}
		const ids = number.split(".").map(Number);
		if (ids.length === 1) {
			if (ids[0] !== parent + 1) return false;
			parent++;
			child = 0;
			sections.add(page);
		} else {
			if (ids.length !== 2 || !parent || ids[0] !== parent || ids[1] !== child + 1) return false;
			child++;
			hasSubsection = true;
		}
	}
	return parent >= 3 && sections.size >= 2 && hasSubsection;
}

function medianHeight(layouts: NativePageLayout[]): number {
	const heights = layouts.flatMap(layout => layout.heights).sort(([a], [b]) => a - b);
	const count = heights.reduce((sum, [, words]) => sum + words, 0);
	if (!count) return 0;
	function at(index: number) {
		const group = heights.find(([, words]) => {
			index -= words;
			return index < 0;
		});
		assert(group);
		return group[0];
	}
	return (at(Math.floor((count - 1) / 2)) + at(Math.floor(count / 2))) / 2;
}

function recurringIndents(layouts: NativePageLayout[]) {
	const height = medianHeight(layouts);
	const counts = new Map<number, number>();
	function bucket(line: NativePageLayout["indents"][number]) {
		const ratio = line.indent / height;
		if (ratio < 0.5 || ratio > 1.6 || Math.abs(line.height / height - 1) > 0.05) return undefined;
		if (line.returnShift !== null && line.returnShift > 0.25 * height) return undefined;
		return Math.round(ratio * 5);
	}
	for (const { indents } of layouts) {
		for (const line of indents) {
			const key = bucket(line);
			if (key !== undefined && line.returnShift !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	return (line: NativePageLayout["indents"][number]) => {
		const key = bucket(line);
		return key !== undefined && (counts.get(key) ?? 0) >= 3;
	};
}

function splitParagraph(paragraph: HTMLElement, offset: number): boolean {
	const nodes = Array.from(paragraph.childNodes);
	for (const [index, node] of nodes.entries()) {
		const text = node.textContent;
		assert(text !== null);
		if (offset < text.length) {
			if (node.nodeType !== 3 || text[offset] !== " ") return false;
			const next = paragraph.ownerDocument.createElement("p");
			next.append(text.slice(offset + 1), ...nodes.slice(index + 1));
			node.textContent = text.slice(0, offset);
			paragraph.after(next);
			return true;
		}
		offset -= text.length;
	}
	return false;
}

export function restoreNativeLayout(pages: readonly (Page | undefined)[]): Map<number, string> {
	const layouts = pages.flatMap(page => page ? [page.layout] : []);
	if (layouts.every(layout => layout.fonts.length === 0)) return new Map();
	const styles = headingStyles(layouts);
	const recurring = recurringIndents(layouts);
	const headings: Heading[] = [];
	const bodies = new Map<number, HTMLElement>();
	const changed = new Set<number>();
	for (const [index, page] of pages.entries()) {
		if (!page) continue;
		const candidates = headingCandidates({ layout: page.layout, index, pageCount: pages.length, styles });
		const breaks = page.layout.indents.filter(recurring);
		if (!candidates.length && !breaks.length) continue;
		const { document } = parseHTML(`<html><body>${page.html}</body></html>`);
		const paragraphs = document.body.querySelectorAll("p");
		bodies.set(index, document.body);
		const claimed = new Set<number>();
		for (const candidate of candidates) {
			const { paragraph, pair, number } = candidate;
			if (claimed.has(paragraph)) continue;
			const title = candidate.title && styles.titles.has(candidate.style);
			const first = paragraphs[paragraph];
			const previous = headings.at(-1);
			if (title && previous?.title && previous.parts[previous.parts.length - 1].nextSibling === first) {
				previous.parts.push(first);
			} else {
				const parts = pair ? [first, paragraphs[paragraph + 1]] : [first];
				headings.push({ page: index, parts, number, title });
			}
			claimed.add(paragraph);
			if (pair) claimed.add(paragraph + 1);
		}
		for (const { paragraph, offset } of breaks.sort((a, b) => b.offset - a.offset)) {
			if (claimed.has(paragraph)) continue;
			if (splitParagraph(paragraphs[paragraph], offset)) changed.add(index);
		}
	}
	if (completeOutline(headings)) {
		for (const { page, parts: [first, ...others], number } of headings) {
			const heading = first.ownerDocument.createElement(number?.includes(".") ? "h3" : "h2");
			heading.append(...first.childNodes);
			first.replaceWith(heading);
			for (const part of others) {
				heading.append(" ", ...part.childNodes);
				part.remove();
			}
			changed.add(page);
		}
	}
	const rendered = new Map<number, string>();
	for (const [index, body] of bodies) {
		if (changed.has(index)) rendered.set(index, body.innerHTML);
	}
	return rendered;
}
