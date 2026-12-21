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

function aligned({ column, cell }: { column: Cell; cell: Cell }): boolean {
	const left = cell.left - column.left;
	const right = cell.right - column.right;
	if (Math.min(Math.abs(left), Math.abs(right)) < 5) return true;
	const narrower = Math.min(cell.right - cell.left, column.right - column.left);
	return narrower < 25 && Math.abs(left + right) < 2;
}

function padColumn({ grid, cells }: { grid: Cell[]; cells: Cell[] }): Cell[] {
	if (grid.length !== cells.length + 1) return cells;
	const gap = cells.findIndex((cell, index) => cell.left > grid[index].left + 5 && !aligned({ column: grid[index], cell }));
	if (gap <= 0) return cells;
	const padded = cells.slice();
	padded.splice(gap, 0, { ...grid[gap], html: "" });
	return padded;
}

function sharedColumns({ first, next }: { first: Cell[]; next: Cell[] }): Cell[] | undefined {
	const [grid, cells] = first.length >= next.length ? [first, next] : [next, first];
	if (cells.length < 3) return undefined;
	const padded = padColumn({ grid, cells });
	return grid.length === padded.length && grid.every((column, index) => aligned({ column, cell: padded[index] }))
		? grid : undefined;
}

function alignedTotal(grid: Cell[], rows: Row[], end: number): boolean {
	const row = rows[end];
	if (row.cells.length !== 2 || !/^\p{N}[\p{N},.]*$/u.test(row.cells[1].html)) return false;
	const last = rows[end - 1].words[0].middle;
	const spacing = last - rows[end - 2].words[0].middle;
	if (row.words[0].middle - last > spacing * 1.35) return false;
	const [label, amount] = row.cells;
	const index = grid.findIndex((column, i) => i + 1 < grid.length &&
		aligned({ column, cell: label }) && aligned({ column: grid[i + 1], cell: amount }));
	if (index === -1) return false;
	row.cells = grid.map(column => ({ ...column, html: "" }));
	row.cells.splice(index, 2, label, amount);
	return true;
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
		if (end - start >= 2 && end < rows.length && alignedTotal(grid, rows, end)) end++;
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

function columnLayout(blocks: Word[][]) {
	const spans = blocks.filter(words => words.length > 0).map(words => ({
		words,
		left: words.reduce((x, word) => Math.min(x, word.left), Infinity),
		right: words.reduce((x, word) => Math.max(x, word.right), -Infinity),
		top: words.reduce((y, word) => Math.min(y, word.middle - word.height / 2), Infinity),
		bottom: words.reduce((y, word) => Math.max(y, word.middle + word.height / 2), -Infinity),
	}));
	const start = Math.min(...spans.map(span => span.left));
	const end = Math.max(...spans.map(span => span.right));
	const middle = (start + end) / 2;
	const left = spans.filter(span => span.right < middle);
	const right = spans.filter(span => span.left > middle);
	const wide = (span: typeof spans[number]) => span.right - span.left >= (end - start) / 4;
	const leftBody = left.filter(wide);
	const rightBody = right.filter(wide);
	if (leftBody.length < 2 || rightBody.length < 2) return undefined;
	const staggered = leftBody.some(a => rightBody.some(b =>
		a.top < b.bottom && b.top < a.bottom && Math.abs(a.top - b.top) > 1,
	));
	if (!staggered) return undefined;
	const body = left.concat(right);
	const top = Math.min(...body.map(span => span.top));
	const bottom = Math.max(...body.map(span => span.bottom));
	const spanning = spans.filter(span => span.left <= middle && span.right >= middle);
	if (spanning.some(span => span.bottom > top && span.top < bottom)) return undefined;
	return {
		header: spanning.filter(span => span.bottom <= top).map(span => span.words),
		left: left.map(span => span.words),
		right: right.map(span => span.words),
		footer: spanning.filter(span => span.top >= bottom).map(span => span.words),
	};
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

interface Fragment {
	anchor: Word;
	html: string;
	table: boolean;
}

function renderBlocks(blocks: Word[][], inSection: boolean): Fragment[] {
	const tables = tablesByWord(tableRows(blocks.flat()));
	const sortByPosition = inSection || tables.size > 0;
	const emitted = new Set<Row[]>();
	const fragments: Fragment[] = [];
	for (const block of sortByPosition ? blocks : proseColumns(blocks)) {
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
				fragments.push({ anchor: table[0].words[0], html: `${html}</tbody></table>`, table: true });
			}
		}
		if (prose.length > 0) {
			fragments.push({ anchor: prose[0], html: paragraph(prose), table: false });
		}
	}
	if (sortByPosition) {
		fragments.sort((a, b) => a.anchor.middle - b.anchor.middle || a.anchor.left - b.anchor.left);
	}
	return fragments;
}

function startsWithCaptionedTable(section: Fragment[]): boolean {
	return section.length >= 2 && section[0].table && /^Table\b/iu.test(section[1].anchor.text);
}

function readingOrder(blocks: Word[][]): Fragment[] {
	const layout = columnLayout(blocks);
	if (!layout) return renderBlocks(blocks, false);
	const left = renderBlocks(layout.left, true);
	const right = renderBlocks(layout.right, true);
	const tables = startsWithCaptionedTable(left) && startsWithCaptionedTable(right)
		? [...left.splice(0, 2), ...right.splice(0, 2)] : [];
	return [...renderBlocks(layout.header, true), ...tables, ...left, ...right, ...renderBlocks(layout.footer, true)];
}

export function positionedText(xml: string | ReturnType<DOMParser["parseFromString"]>): { html: string; needsImage: boolean } | undefined {
	const doc = typeof xml === "string" ? new DOMParser().parseFromString(xml, "text/xml") : xml;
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
	const fragments = readingOrder(blocks);
	return {
		html: fragments.map(fragment => fragment.html).join(""),
		needsImage: fragments.some(fragment => fragment.table) || broken > 0 || /[=+∑∏√∫∈≥≤±→⊗∥∞∂×]/u.test(text),
	};
}
