import { DOMParser, parseHTML } from "linkedom";
import type { NativePageLayout } from "../../domain/pdf-page-ocr/pdf-page-ocr-output";

const sectionNumber = /^(\d{1,2}(?:\.\d{1,2})*)\.?\s+\p{L}/u;
const label = /^\d{1,2}(?:\.\d{1,2})*\.?$/;

function normalized(text: string) {
	return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function headingParagraphs(paragraphs: HTMLParagraphElement[]) {
	return paragraphs.flatMap((node, paragraph) => {
		if (node.children.length) return [];
		const text = node.textContent;
		const next = paragraphs[paragraph + 1];
		const pair = label.test(text) && node.nextSibling === next && !next.children.length;
		const full = pair ? `${text} ${next.textContent}` : text;
		if (full.length < 2 || full.length > 140 || full.includes("@") || full.includes("://")) return [];
		const prior = paragraph > 0 ? paragraphs[paragraph - 1].textContent.trim() : "";
		const detached = prior.length === 1 || label.test(prior);
		return [{ paragraph, pair, detached, full, key: normalized(full) }];
	});
}

function fontRuns(xml: string) {
	const doc = new DOMParser().parseFromString(xml, "text/xml");
	const byId = new Map<string, NativePageLayout["fonts"][number]>();
	for (const font of doc.querySelectorAll("fontspec")) {
		const size = Number(font.getAttribute("size"));
		const family = String(font.getAttribute("family")).split("+").at(-1);
		byId.set(String(font.getAttribute("id")), { style: `${size}:${family}`, size, characters: 0, numbers: [] });
	}
	const runs = [];
	for (const node of doc.querySelectorAll("text")) {
		const font = byId.get(String(node.getAttribute("font")));
		const text = String(node.textContent).replace(/\s+/gu, " ").trim();
		if (!font || !text) continue;
		font.characters += text.length;
		const left = Number(node.getAttribute("left"));
		const top = Number(node.getAttribute("top"));
		const right = left + Number(node.getAttribute("width"));
		runs.push({ font, left, right, top, text });
	}
	return { runs, fonts: Array.from(byId.values()).filter(font => font.characters > 0) };
}

type Run = ReturnType<typeof fontRuns>["runs"][number];

function headingsFor(input: { runs: Run[]; paragraphs: HTMLParagraphElement[]; pageIndex: number; pageHeight: number }) {
	const { runs, pageIndex, pageHeight } = input;
	const headings: NativePageLayout["headings"] = [];
	const paragraphs = headingParagraphs(input.paragraphs);
	for (const run of runs) {
		const { font, right, top } = run;
		let text = run.text;
		if (text.length > 140) continue;
		if (label.test(text)) {
			const next = runs.filter(other => other.left > run.left && Math.abs(other.top - top) <= 1 &&
				other.left >= right - 1 && other.left <= right + 2 * font.size &&
				other.font.style === font.style && /^\p{L}/u.test(other.text),
			).sort((a, b) => a.left - b.left)[0];
			if (!next) continue;
			text += ` ${next.text}`;
		}
		const number = sectionNumber.exec(text)?.[1] ?? null;
		if (number) {
			if (runs.some(other => Math.abs(other.top - top) <= 1 &&
				other.left > right + 5 * font.size && /^\d+$/.test(other.text))) continue;
			if (!font.numbers.includes(number)) font.numbers.push(number);
		}
		const title = pageIndex === 0 && top < pageHeight / 3 && text.length > 16;
		const standalone = !number && text.length <= 42 && !/\d/u.test(text) && /\p{Ll}.*\p{Ll}/u.test(text) &&
			top <= pageHeight * 0.9 && (pageIndex !== 0 ||
				!runs.some(other => other.text.includes("@") && other.top > top && other.top - top < 8 * font.size));
		if (!number && !title && !standalone) continue;
		const key = normalized(text);
		const matches = paragraphs.filter(p => number
			? p.key.startsWith(key) && sectionNumber.test(p.full)
			: p.key === key && !p.detached,
		);
		if (matches.length !== 1) continue;
		const { paragraph, pair } = matches[0];
		headings.push({ paragraph, pair, style: font.style, number, title, standalone });
	}
	return headings;
}

interface XmlElement {
	readonly textContent: string;
	getAttribute(name: string): string | null;
	querySelectorAll(selector: string): Iterable<XmlElement>;
}

function wordHeight(word: XmlElement) {
	return Number(word.getAttribute("yMax")) - Number(word.getAttribute("yMin"));
}

function lineHeight(words: XmlElement[]) {
	const heights = words.map(wordHeight).sort((a, b) => a - b);
	return (heights[Math.floor((heights.length - 1) / 2)] + heights[Math.floor(heights.length / 2)]) / 2;
}

function paragraphBreaks(input: { page: XmlElement; paragraphs: HTMLParagraphElement[] }) {
	const { page, paragraphs } = input;
	const indents: NativePageLayout["indents"] = [];
	for (const block of page.querySelectorAll("block")) {
		const lines = Array.from(block.querySelectorAll("line"), line => ({
			left: Number(line.getAttribute("xMin")),
			words: Array.from(line.querySelectorAll("word")),
		}));
		for (let i = 1; i < lines.length; i++) {
			const previous = lines[i - 1];
			const { left, words } = lines[i];
			const indent = left - previous.left;
			const prior = previous.words.at(-1)?.textContent;
			if (indent <= 0 || !prior || !/[.!?]$/u.test(prior) || words.length < 3) continue;
			const start = words.slice(0, 5).map(word => word.textContent).join(" ");
			if (!/^\p{Lu}/u.test(start)) continue;
			const next = lines[i + 1];
			if (!next && i < 2) continue;
			const anchor = `${prior} ${start}`;
			const matches = paragraphs.filter(p => p.textContent.includes(anchor));
			if (matches.length !== 1) continue;
			const index = paragraphs.indexOf(matches[0]);
			const text = paragraphs[index].textContent;
			const first = text.indexOf(anchor);
			if (text.length < 115 || first !== text.lastIndexOf(anchor)) continue;
			indents.push({
				paragraph: index,
				offset: first + prior.length,
				height: lineHeight(words),
				indent,
				returnShift: next ? Math.abs(next.left - previous.left) : null,
			});
		}
	}
	return indents;
}

export function nativePageLayout(input: {
	page: XmlElement;
	pageIndex: number;
	fontXml: string;
	html: string;
}): NativePageLayout {
	const { page, pageIndex, fontXml, html } = input;
	const { runs, fonts } = fontRuns(fontXml);
	const { document } = parseHTML(html);
	const paragraphs = Array.from(document.querySelectorAll("p"));
	const counts = new Map<number, number>();
	for (const word of page.querySelectorAll("word")) {
		const height = Math.round(10 * wordHeight(word)) / 10;
		counts.set(height, (counts.get(height) ?? 0) + 1);
	}
	return {
		heights: Array.from(counts),
		fonts,
		headings: headingsFor({ runs, pageIndex, paragraphs, pageHeight: Number(page.getAttribute("height")) }),
		indents: paragraphBreaks({ page, paragraphs }),
	};
}
