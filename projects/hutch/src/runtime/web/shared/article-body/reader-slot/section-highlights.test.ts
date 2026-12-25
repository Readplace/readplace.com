import assert from "node:assert/strict";
import { CandidateIdSchema, type Highlight, HighlightIdSchema } from "@packages/domain/article";
import { articleBody } from "@packages/test-fixtures";
import type { PreparedBookSection } from "../../../../providers/reader-book/reader-book";
import { bookContentHash, bookSectionHighlights, placeSectionHighlights } from "./section-highlights";

const HASH = "canonical";
const CANDIDATE = CandidateIdSchema.parse("candidate-1");
const OTHER = CandidateIdSchema.parse("candidate-0");
const A = HighlightIdSchema.parse("0b8f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e");
const B = HighlightIdSchema.parse("1c9a7d2f-3e4b-4c6d-9e0f-1a2b3c4d5e6f");
const SECTIONS = ["Alpha beta gamma", "Delta beta epsilon", "Zeta eta"];
const WHOLE = SECTIONS.join("\n");
const RANGES = [{ start: 0, end: 16 }, { start: 17, end: 35 }, { start: 36, end: 44 }];

function highlight(input: Partial<Highlight> & { exact: string; start?: number }): Highlight {
	const start = input.start ?? WHOLE.indexOf(input.exact);
	return {
		highlightId: A,
		highlightOf: "https://example.com/book",
		prefix: "",
		suffix: "",
		end: start + input.exact.length,
		anchoredContentHash: HASH,
		anchoredCandidateId: CANDIDATE,
		anchorState: "anchored",
		orderKey: 0,
		createdAt: new Date("2026-12-01T00:00:00.000Z"),
		updatedAt: new Date("2026-12-01T00:00:00.000Z"),
		anchorRevision: 0,
		...input,
		start,
	};
}

function place(rows: readonly Highlight[], current: number, sectionText = SECTIONS[current - 1]) {
	return placeSectionHighlights({ rows, ranges: RANGES, current, sectionText, contentHash: HASH, candidateId: CANDIDATE });
}

describe("placeSectionHighlights", () => {
	it("translates a verified document range into the section that holds it", () => {
		const placed = place([highlight({ exact: "epsilon" })], 2);
		assert.deepEqual(placed?.marks.get(A), { place: { start: 11, end: 18 }, first: true, last: true });
		assert.equal(placed?.homes.get(A), 2);
		const elsewhere = place([highlight({ exact: "epsilon" })], 1);
		assert.equal(elsewhere?.marks.size, 0);
		assert.equal(elsewhere?.homes.get(A), 2);
	});

	it("places a repeated word by its stored position, never by searching the section", () => {
		const second = WHOLE.indexOf("beta", 10);
		const placed = place([highlight({ exact: "beta", start: second })], 2);
		assert.deepEqual(placed?.marks.get(A)?.place, { start: 6, end: 10 });
		assert.equal(place([highlight({ exact: "beta", start: second })], 1)?.marks.size, 0);
	});

	it("marks each segment of a passage that crosses sections under one identity", () => {
		const row = highlight({ exact: "gamma\nDelta beta epsilon\nZeta", note: "Spans" });
		assert.deepEqual(place([row], 1)?.marks.get(A), { place: { start: 11, end: 16 }, first: true, last: false });
		assert.deepEqual(place([row], 2)?.marks.get(A), { place: { start: 0, end: 18 }, first: false, last: false });
		assert.deepEqual(place([row], 3)?.marks.get(A), { place: { start: 0, end: 4 }, first: false, last: true });
		assert.equal(place([row], 3)?.homes.get(A), 1);
		const fromSeparator = highlight({ exact: "\nDelta" });
		assert.deepEqual(place([fromSeparator], 2)?.marks.get(A), { place: { start: 0, end: 5 }, first: true, last: true });
		assert.equal(place([fromSeparator], 2)?.homes.get(A), 2);
	});

	it("keeps an orphaned highlight out of the text and accepts an edited passage with a verified basis", () => {
		const orphan = highlight({ exact: "missing", start: 3, anchorState: "orphaned" });
		const edited = highlight({ highlightId: B, exact: "Zeta etc", start: 36, end: 44, basisCandidateId: OTHER, basisQuote: "Zeta eta" });
		const placed = place([orphan, edited], 3);
		assert.equal(placed?.homes.has(A), false);
		assert.deepEqual(placed?.marks.get(B)?.place, { start: 0, end: 8 });
	});

	it("refuses to place what only the whole-document path can prove", () => {
		const cases: [Highlight, number][] = [
			[highlight({ exact: "epsilon", anchoredContentHash: "older" }), 1],
			[highlight({ exact: "epsilon", anchoredCandidateId: OTHER }), 1],
			[highlight({ exact: "epsilon", start: 5 }), 1],
			[highlight({ exact: "epsilon", end: 40 }), 2],
			[highlight({ exact: "\n", start: 16 }), 1],
			[highlight({ exact: "after", start: 50 }), 3],
			[highlight({ exact: "Zeta etc", start: 36, basisCandidateId: OTHER }), 3],
		];
		for (const [row, current] of cases) assert.equal(place([row], current), undefined, row.exact);
		assert.equal(place([highlight({ exact: "epsilon" })], 2, "Delta beta epsilon!"), undefined);
		assert.equal(place([highlight({ exact: "epsilon" })], 4, ""), undefined);
	});

	it("accepts a fresh highlight whose candidate is unknown on either side", () => {
		assert.equal(place([highlight({ exact: "epsilon", anchoredCandidateId: undefined })], 2)?.marks.size, 1);
		const placed = placeSectionHighlights({
			rows: [highlight({ exact: "epsilon", anchoredCandidateId: OTHER })],
			ranges: RANGES, current: 2, sectionText: SECTIONS[1], contentHash: HASH, candidateId: undefined,
		});
		assert.equal(placed?.marks.size, 1);
	});
});

describe("bookContentHash", () => {
	const index = { ranges: RANGES, textHash: "text", canonical: { contentHash: HASH, candidateId: "candidate-1" } };

	it("uses the canonical only while it is the one the index was prepared from", () => {
		const snapshot = { canonicalContentHash: HASH, canonicalCandidateId: CANDIDATE };
		assert.deepEqual(bookContentHash({ snapshot, index }), { contentHash: HASH, candidateId: CANDIDATE });
		assert.equal(bookContentHash({ snapshot: { ...snapshot, canonicalContentHash: "edited" }, index }), undefined);
		assert.equal(bookContentHash({ snapshot: { canonicalContentHash: HASH }, index }), undefined);
		assert.equal(bookContentHash({ snapshot, index: { ...index, canonical: undefined } }), undefined);
		assert.equal(bookContentHash({ snapshot: undefined, index }), undefined);
		assert.deepEqual(bookContentHash({ snapshot: undefined, index: { ...index, canonical: undefined } }), { contentHash: "text", candidateId: undefined });
	});
});

describe("bookSectionHighlights", () => {
	const html = "<p>Delta beta epsilon</p>";
	const book: PreparedBookSection = {
		html, current: 2, total: 3, wholeBytes: 90, anchors: [], outlineHtml: "", revision: "r",
		text: { ranges: RANGES, textHash: HASH, canonical: undefined },
	};
	const input = {
		url: "https://example.com/book", appOrigin: "https://readplace.test", content: articleBody(html),
		book, snapshot: undefined, readerPath: "/queue/abc/view",
	};

	it("links each highlight that starts in another section to that section", () => {
		const crossing = highlight({ highlightId: B, exact: "gamma\nDelta" });
		const marks = bookSectionHighlights({ ...input, rows: [highlight({ exact: "epsilon" }), crossing] });
		assert(marks);
		assert.deepEqual([...marks.marks.keys()], [A, B]);
		assert.deepEqual([...marks.jumpHrefs.keys()], [B]);
		assert.match(String(marks.jumpHrefs.get(B)), new RegExp(`^/queue/abc/view\\?section=1.*#highlight-${B}$`));
	});

	it("keeps the whole-document path without an index, a matching canonical or a verified passage", () => {
		const rows = [highlight({ exact: "epsilon" })];
		assert.equal(bookSectionHighlights({ ...input, rows, book: { ...book, text: undefined } }), undefined);
		assert.equal(bookSectionHighlights({ ...input, rows, snapshot: { canonicalContentHash: HASH } }), undefined);
		assert.equal(bookSectionHighlights({ ...input, rows: [highlight({ exact: "epsilon", anchoredContentHash: "older" })] }), undefined);
	});
});
