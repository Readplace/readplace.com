import assert from "node:assert";
import { DOMParser } from "linkedom";

interface Box {
	left: number;
	right: number;
	middle: number;
}

function attribute(node: Pick<Element, "getAttribute">, name: string): number {
	return Number(node.getAttribute(name));
}

function parseOcr(tsv: string, scale: number) {
	const words = [];
	for (const row of tsv.split("\n")) {
		const [level, , , , , , x, y, width, height, confidence, text] = row.split("\t");
		if (level === "5" && Number(confidence) >= 95 && /^\p{Script=Latin}+$/u.test(text)) {
			words.push({
				text,
				left: Number(x) / scale,
				right: (Number(x) + Number(width)) / scale,
				middle: (Number(y) + Number(height) / 2) / scale,
			});
		}
	}
	return words;
}

function wordBox(node: Element) {
	return {
		node,
		left: attribute(node, "xMin"),
		right: attribute(node, "xMax"),
		middle: (attribute(node, "yMin") + attribute(node, "yMax")) / 2,
	};
}

function nearLine(a: Box, b: Box): boolean {
	return Math.abs(a.middle - b.middle) <= 2;
}

export async function recoverGlyphs(input: {
	xml: string;
	glyphs: string;
	recognize: (dpi: number) => Promise<string>;
}): Promise<string> {
	const parser = new DOMParser();
	const doc = parser.parseFromString(input.xml, "text/xml");
	const page = doc.querySelector("page");
	assert(page, "Expected a PDF page with positioned words");
	const longestSide = Math.max(attribute(page, "width"), attribute(page, "height"));
	const dpi = Math.max(1, Math.min(216, Math.floor(2400 * 72 / longestSide)));
	const recognized = parseOcr(await input.recognize(dpi), dpi / 72);
	const words = Array.from(page.querySelectorAll("word"), wordBox);
	const glyphs = parser.parseFromString(input.glyphs, "text/xml");
	for (const node of glyphs.querySelectorAll("text")) {
		if (node.textContent !== "�") continue;
		const left = attribute(node, "left");
		const right = left + attribute(node, "width");
		const middle = attribute(node, "top") + attribute(node, "height") / 2;
		const glyph = { left, right, middle };
		const before = words.find(w => nearLine(w, glyph) && Math.abs(w.right - left) <= 1);
		const after = words.find(w => nearLine(w, glyph) && Math.abs(w.left - right) <= 1);
		const anchor = before ?? after;
		if (!anchor) continue;
		const start = before?.left ?? left;
		const end = after?.right ?? right;
		const matches = recognized.filter(w => nearLine(w, glyph) && Math.abs(w.left - start) <= 1 && Math.abs(w.right - end) <= 1);
		if (matches.length !== 1) continue;
		const text = matches[0].text;
		const prefix = before?.node.textContent ?? "";
		const suffix = after?.node.textContent ?? "";
		if (text.length <= prefix.length + suffix.length || !text.startsWith(prefix) || !text.endsWith(suffix)) continue;
		anchor.node.textContent = text;
		anchor.node.setAttribute("xMin", String(start));
		anchor.node.setAttribute("xMax", String(end));
		if (before && after) after.node.remove();
	}
	return doc.toString();
}
