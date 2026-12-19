interface Word {
	left: number;
	right: number;
	middle: number;
	height: number;
	confidence: number;
	text: string;
}

function pageWords(tsv: string): Word[] {
	const page = /^1\t(?:\d+\t){7}(\d+)\t(\d+)\t/m.exec(tsv);
	if (!page) return [];
	const pageWidth = Number(page[1]);
	const pageHeight = Number(page[2]);
	const words: Word[] = [];
	for (const match of tsv.matchAll(/^5\t(?:\d+\t){5}(\d+)\t(\d+)\t(\d+)\t(\d+)\t(\d+(?:\.\d+)?)\t(.+)$/gm)) {
		const [left, top, width, height, confidence] = match.slice(1, 6).map(Number);
		const text = match[6];
		const right = left + width;
		if (width === 0 || height === 0 || top + height > pageHeight || confidence > 100) continue;
		if (left < pageWidth * 0.05 || right > pageWidth * 0.95 || !/[\p{L}\p{N}]/u.test(text)) continue;
		words.push({ left, right, middle: top + height / 2, height, confidence, text });
	}
	return words;
}

function median(values: number[]): number {
	values.sort((a, b) => a - b);
	return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

function hasGrid(lines: number[][], height: number): boolean {
	const tolerance = 0.85 * height;
	for (const pattern of lines) {
		let matches = 0;
		for (const line of lines) {
			let column = 0;
			let aligned = 0;
			for (const start of pattern) {
				while (column < line.length && line[column] < start - tolerance) column++;
				if (column < line.length && Math.abs(line[column] - start) <= tolerance) {
					column++;
					aligned++;
				}
			}
			if (aligned >= 3) matches++;
			if (matches >= 6) return true;
		}
	}
	return false;
}

function hasUncertainReferences(endings: Word[], height: number): boolean {
	for (const number of endings) {
		const group = endings.filter(word => Math.abs(word.right - number.right) <= height);
		if (group.length >= 6 && median(group.map(word => word.confidence)) < 80) return true;
	}
	return false;
}

export function uncertainLayout(tsv: string): boolean {
	const words = pageWords(tsv);
	if (words.length < 12) return false;
	const height = median(words.map(word => word.height));
	const rows: Word[][] = [];
	for (const word of words.sort((a, b) => a.middle - b.middle)) {
		const row = rows.at(-1);
		if (row && word.middle - row[0].middle <= 0.65 * height) row.push(word);
		else rows.push([word]);
	}

	const lines: number[][] = [];
	const endings: Word[] = [];
	for (const row of rows) {
		if (row.length < 2) continue;
		row.sort((a, b) => a.left - b.left);
		const cells = row.filter((word, i) => i === 0 || word.left - row[i - 1].right >= 1.4 * height);
		if (cells.length >= 3) lines.push(cells.map(word => word.left));

		const last = row[row.length - 1];
		if (!/^\p{Nd}{1,4}$/u.test(last.text) || last.height < height / 2 || last.height > 2 * height) continue;
		const label = row.slice(0, -1);
		if (!label.some(word => /\p{L}/u.test(word.text))) continue;
		if (last.left - row[row.length - 2].right > height || label.some(word => word.text.includes("."))) {
			endings.push(last);
		}
	}
	return hasUncertainReferences(endings, height) || hasGrid(lines, height);
}
