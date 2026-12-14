import { escapeHtmlText } from "@packages/crawl-article";
import { DOMParser } from "linkedom";

interface Word {
	text: string;
	left: number;
	right: number;
	middle: number;
	height: number;
	line: Element | null;
}

interface PdfWordElement {
	readonly textContent: string;
	readonly parentElement: Element | null;
	getAttribute(name: string): string | null;
}

interface Cell {
	left: number;
	right: number;
	html: string;
}

interface Row {
	words: Word[];
	cells: Cell[];
}

function splitCells(words: Word[]): Cell[] {
	const cells: Cell[] = [];
	for (const [index, word] of words.entries()) {
		const cell = cells.at(-1);
		if (cell && words[index - 1].line === word.line && word.left - cell.right < word.height) {
			cell.right = word.right;
			cell.html += adjacentText(words[index - 1], word);
		} else {
			cells.push({ left: word.left, right: word.right, html: escapeHtmlText(word.text) });
		}
	}
	return cells;
}

function characterCells({ glyphs, codes }: { glyphs: Word[]; codes: Word[] }): Cell[] | undefined {
	if (codes.length < 3 || !codes.every(word => /^[0-9A-F]{4,6}$/.test(word.text))) return undefined;
	const cells = codes.map(code => ({
		left: code.left,
		right: code.right,
		html: code.text,
	}));
	const labels: Cell[] = [];
	let matched = 0;
	let column = 0;
	for (const glyph of glyphs) {
		const center = (glyph.left + glyph.right) / 2;
		while (column < codes.length && codes[column].right < center) column++;
		if (column < codes.length && codes[column].left <= center) {
			const code = codes[column].text;
			if (glyph.text.codePointAt(0) === Number.parseInt(code, 16)) {
				matched++;
				cells[column].html = `${escapeHtmlText(glyph.text)}<br>${code}`;
			}
			column++;
		} else {
			labels.push({ left: glyph.left, right: glyph.right, html: escapeHtmlText(glyph.text) });
		}
	}
	return matched > codes.length / 2 ? labels.concat(cells) : undefined;
}

function tableRows(words: Word[]): Row[] {
	const groups: Word[][] = [];
	for (const word of [...words].sort((a, b) => a.middle - b.middle)) {
		const group = groups.at(-1);
		if (group && word.middle - group[0].middle <= Math.min(word.height, group[0].height) / 2) {
			group.push(word);
		} else {
			groups.push([word]);
		}
	}
	const rows: Row[] = [];
	for (const group of groups) {
		group.sort((a, b) => a.left - b.left);
		const prior = rows.at(-1);
		const paired = prior && characterCells({ glyphs: prior.words, codes: group });
		if (prior && paired) {
			prior.cells = paired;
			prior.words = prior.words.concat(group);
		} else {
			rows.push({ words: group, cells: splitCells(group) });
		}
	}
	return rows;
}

function padColumn({ grid, cells }: { grid: Cell[]; cells: Cell[] }): Cell[] {
	if (grid.length !== cells.length + 1) return cells;
	const gap = cells.findIndex((cell, index) => cell.left > grid[index].left + 5);
	if (gap <= 0) return cells;
	const padded = cells.slice();
	padded.splice(gap, 0, { ...grid[gap], html: "" });
	return padded;
}

function sharedColumns({ first, next }: { first: Cell[]; next: Cell[] }): Cell[] | undefined {
	const [grid, cells] = first.length >= next.length ? [first, next] : [next, first];
	if (cells.length < 3) return undefined;
	const padded = padColumn({ grid, cells });
	const aligned = grid.length === padded.length && grid.every((cell, index) => {
		const other = padded[index];
		return Math.min(Math.abs(cell.left - other.left), Math.abs(cell.right - other.right)) < 5;
	});
	return aligned ? grid : undefined;
}

function tablesByWord(rows: Row[]): Map<Word, Row[]> {
	const byWord = new Map<Word, Row[]>();
	for (let start = 0; start < rows.length;) {
		let end = start + 1;
		let grid = rows[start].cells;
		while (end < rows.length) {
			const shared = sharedColumns({ first: grid, next: rows[end].cells });
			if (!shared) break;
			grid = shared;
			end++;
		}
		if (end - start >= 3) {
			const table = rows.slice(start, end);
			for (const row of table) {
				row.cells = padColumn({ grid, cells: row.cells });
				for (const word of row.words) byWord.set(word, table);
			}
		}
		start = end;
	}
	return byWord;
}

function proseColumns(blocks: Word[][]): Word[][] {
	const spans = blocks.map((words, index) => ({
		index,
		left: words.reduce((x, word) => Math.min(x, word.left), Infinity),
		right: words.reduce((x, word) => Math.max(x, word.right), -Infinity),
	})).sort((a, b) => a.left - b.left);
	const columns: { right: number; indices: number[] }[] = [];
	for (const span of spans) {
		const column = columns.at(-1);
		if (column && span.left <= column.right) {
			column.indices.push(span.index);
			column.right = Math.max(column.right, span.right);
		} else {
			columns.push({ right: span.right, indices: [span.index] });
		}
	}
	if (columns.length < 2 || columns.some(column => column.indices.length < 2)) return blocks;
	return columns.flatMap(column => column.indices.sort((a, b) => a - b).map(index => blocks[index]));
}

function adjacentText(previous: Word, word: Word): string {
	const text = escapeHtmlText(word.text);
	if (previous.line === word.line && Math.abs(word.left - previous.right) < previous.height * 0.08) {
		const offset = (word.middle - previous.middle) / previous.height;
		if (word.height < previous.height * 0.78 && Math.abs(offset) > 0.15) {
			return offset > 0 ? `<sub>${text}</sub>` : `<sup>${text}</sup>`;
		}
		return text;
	}
	return ` ${text}`;
}

function paragraph(words: Word[]): string {
	let html = escapeHtmlText(words[0].text);
	for (let i = 1; i < words.length; i++) {
		const previous = words[i - 1];
		const word = words[i];
		if (word.line !== previous.line && /\p{L}[-\u00ad]$/u.test(previous.text) && /^\p{Ll}/u.test(word.text)) {
			html = html.slice(0, -1) + escapeHtmlText(word.text);
		} else {
			html += adjacentText(previous, word);
		}
	}
	return `<p>${html}</p>`;
}

function renderBlocks(blocks: Word[][], tables: Map<Word, Row[]>): string {
	const emitted = new Set<Row[]>();
	const fragments: { anchor: Word; html: string }[] = [];
	for (const block of tables.size === 0 ? proseColumns(blocks) : blocks) {
		const prose: Word[] = [];
		for (const word of block) {
			const table = tables.get(word);
			if (!table) {
				prose.push(word);
			} else if (!emitted.has(table)) {
				emitted.add(table);
				let html = "<table><tbody>";
				for (const row of table) {
					html += `<tr>${row.cells.map(cell => `<td>${cell.html}</td>`).join("")}</tr>`;
				}
				fragments.push({ anchor: table[0].words[0], html: `${html}</tbody></table>` });
			}
		}
		if (prose.length > 0) {
			fragments.push({ anchor: prose[0], html: paragraph(prose) });
		}
	}
	if (tables.size > 0) {
		fragments.sort((a, b) => a.anchor.middle - b.anchor.middle || a.anchor.left - b.anchor.left);
	}
	return fragments.map(fragment => fragment.html).join("");
}

export function positionedText(xml: string): { html: string; needsImage: boolean } | undefined {
	const doc = new DOMParser().parseFromString(xml, "text/xml");
	const blocks = Array.from(doc.querySelectorAll("page block"), block =>
		Array.from(block.querySelectorAll("word"), (node: PdfWordElement) => {
			const top = Number(node.getAttribute("yMin"));
			const bottom = Number(node.getAttribute("yMax"));
			return {
				text: node.textContent,
				left: Number(node.getAttribute("xMin")),
				right: Number(node.getAttribute("xMax")),
				middle: (top + bottom) / 2,
				height: bottom - top,
				line: node.parentElement,
			};
		}),
	);
	const words = blocks.flat();
	const text = words.map(word => word.text).join(" ");
	const readable = Array.from(text.matchAll(/[\p{L}\p{N}]/gu)).length;
	const broken = Array.from(text.matchAll(/[\p{Co}\uFFFD]/gu)).length;
	if (readable < 24 || broken * 10 > readable) return undefined;
	const tables = tablesByWord(tableRows(words));
	return {
		html: renderBlocks(blocks, tables),
		needsImage: tables.size > 0 || broken > 0 || /[=+∑∏√∫∈≥≤±→⊗∥∞∂×]/u.test(text),
	};
}
