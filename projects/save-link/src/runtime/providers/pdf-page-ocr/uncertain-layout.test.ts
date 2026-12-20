import { uncertainLayout } from "./uncertain-layout";

interface Box {
	left: number;
	text: string;
	width?: number;
	height?: number;
	shift?: number;
	confidence?: number;
}

function scan(rows: Box[][]): string {
	const words = rows.flatMap((boxes, row) => boxes.map((box, column) => [
		5, 1, 1, 1, row + 1, column + 1, box.left, 50 * row + 50 + (box.shift ?? 0),
		box.width ?? 40, box.height ?? 20, box.confidence ?? 95, box.text,
	].join("\t")));
	return ["1\t1\t0\t0\t0\t0\t0\t0\t1000\t1400\t-1\t", ...words.reverse()].join("\r\n");
}

describe("uncertainLayout", () => {
	it("recognizes six aligned rows even with extra words, cells and a staggered baseline", () => {
		const rows: Box[][] = Array.from({ length: 6 }, (_, row) => [
			{ left: 50, text: "абзац" },
			{ left: 118, text: "49" },
			{ left: 300, text: "two" },
			{ left: 346, text: "words" },
			{ left: 700 + row * 29, text: "note" },
		]);
		rows[5] = [
			{ left: 67, text: "end" },
			{ left: 135, text: "51" },
			{ left: 220, text: "more" },
			{ left: 317, text: "text" },
		];
		rows[5][3].shift = 13;
		expect(uncertainLayout(scan(rows))).toBe(true);
		rows[5][3].shift = 14;
		expect(uncertainLayout(scan(rows))).toBe(false);
	});

	it("requires six rows with three distinct column starts, separated by at least 1.4 word heights", () => {
		const rows = Array.from({ length: 6 }, () => [
			{ left: 50, text: "left" },
			{ left: 118, text: "middle" },
			{ left: 910, text: "right" },
		]);
		expect(uncertainLayout(scan(rows))).toBe(true);
		expect(uncertainLayout(scan(rows.slice(0, 5)))).toBe(false);
		rows[5][1].left = 117;
		expect(uncertainLayout(scan(rows))).toBe(false);
		rows[5][1].left = 136;
		expect(uncertainLayout(scan(rows))).toBe(false);
	});

	it("ignores gutter fragments and isolated punctuation next to two prose columns", () => {
		const rows = Array.from({ length: 7 }, () => [
			{ left: 49, text: "noise" },
			{ left: 180, text: "First" },
			{ left: 260, text: "..." },
			{ left: 580, text: "Second" },
			{ left: 911, text: "noise" },
		]);
		expect(uncertainLayout(scan(rows))).toBe(false);
	});

	it("flags low-confidence right-aligned page references, including non-Latin digits", () => {
		const rows = [99, 99, 74, 85, 60, 62].map((confidence, row) => [
			{ left: 100, text: "Раздел", confidence: 98 },
			{ left: row === 5 ? 820 : 800, text: "١٢٣٤", confidence },
		]);
		expect(uncertainLayout(scan(rows))).toBe(true);
		rows[2][1].confidence = 75;
		expect(uncertainLayout(scan(rows))).toBe(false);
		rows[2][1].confidence = 74;
		rows[5][1].left = 821;
		expect(uncertainLayout(scan(rows))).toBe(false);
	});

	it("requires a wide gap or leader dots and an alphabetic label before a short number", () => {
		const references = (label: string) => Array.from({ length: 6 }, () => [
			{ left: 100, text: label },
			{ left: 160, text: "54", confidence: 79.8 },
		]);
		expect(uncertainLayout(scan(references("Chapter")))).toBe(false);
		expect(uncertainLayout(scan(references("2...")))).toBe(false);
		const rows = references("Chapter...");
		expect(uncertainLayout(scan(rows))).toBe(true);
		rows[4][1].text = "12345";
		expect(uncertainLayout(scan(rows))).toBe(false);
	});

	it("excludes tiny and oversized numbers from the page-reference column", () => {
		const rows: Box[][] = Array.from({ length: 6 }, () => [
			{ left: 75, text: "Item" },
			{ left: 450, text: "78", confidence: 11 },
		]);
		rows[5][1].height = 9;
		expect(uncertainLayout(scan(rows))).toBe(false);
		rows[5][1].height = 41;
		expect(uncertainLayout(scan(rows))).toBe(false);
		rows[5][1].height = 40;
		expect(uncertainLayout(scan(rows))).toBe(true);
	});

	it("does not count several symbols on one physical line as separate contents rows", () => {
		const repeated = Array.from({ length: 6 }, (_, row) => [
			{ left: 100, text: "Label", shift: -row * 50 },
			{ left: 850, text: "33", confidence: 43, shift: -row * 50 },
		]);
		expect(uncertainLayout(scan(repeated))).toBe(false);
	});

	it("declines pages with missing or unusable geometry and sparse text", () => {
		expect(uncertainLayout("")).toBe(false);
		expect(uncertainLayout(scan([[{ left: 100, text: "Cover" }]]))).toBe(false);
		for (const cell of [{ width: 0 }, { height: 0 }, { shift: -400 }, { shift: 1400 }, { confidence: 101 }]) {
			const rows = Array.from({ length: 6 }, () => [
				{ left: 100, text: "Title" },
				{ left: 850, text: "1", confidence: 30, ...cell },
			]);
			expect(uncertainLayout(scan(rows))).toBe(false);
		}
	});
});
