import type { NativePageLayout } from "../pdf-page-ocr/pdf-page-ocr-output";
import { restoreNativeLayout } from "./restore-native-layout";

type Candidate = NativePageLayout["headings"][number];
type Indent = NativePageLayout["indents"][number];
type Font = NativePageLayout["fonts"][number];

const body = { style: "serif-10", size: 10, characters: 2000, numbers: [] };
const main = { style: "bold-12", size: 12, characters: 40, numbers: ["1", "2"] };
const minor = { style: "bold-10", size: 10, characters: 35, numbers: ["2.1", "2.2"] };
const title = { style: "display-14", size: 14, characters: 48, numbers: [] };

function heading(paragraph: number, number: string | null, changes: Partial<Candidate> = {}): Candidate {
	return { paragraph, number, style: main.style, pair: false, title: false, standalone: false, ...changes };
}

function page(input: {
	html: string;
	fonts?: Font[];
	headings?: Candidate[];
	heights?: NativePageLayout["heights"];
	indents?: Indent[];
}) {
	const { html, fonts = [body], headings = [], heights = [], indents = [] } = input;
	return { html, layout: { fonts, headings, heights, indents } };
}

const first = page({
	html: "<p>1 Introduction</p><p>2 Materials</p>",
	fonts: [body, main],
	headings: [heading(0, "1"), heading(1, "2")],
});
const last = page({
	html: "<p>2.1 Sample</p><p>2.2 Procedure</p><p>3 Results</p>",
	fonts: [body, minor, { ...main, numbers: ["3"] }],
	headings: [heading(0, "2.1", { style: minor.style }), heading(1, "2.2", { style: minor.style }), heading(2, "3")],
});

describe("restoreNativeLayout", () => {
	it("aggregates fonts across positioned pages, leaving intervening scans and table cells alone", () => {
		const table = "<table><tbody><tr><td>3</td><td>4</td></tr></tbody></table>";
		const opening = page({
			html: `<p>A study of A &amp; B</p><p>across two regions</p><p>Abstract</p><p>1</p><p>Introduction</p>${table}<p>2 Materials</p>`,
			fonts: [body, title, main],
			headings: [
				heading(0, null, { style: title.style, title: true }),
				heading(1, null, { style: title.style, title: true }),
				heading(2, null, { standalone: true }),
				heading(3, "1", { pair: true }),
				heading(4, null, { standalone: true }),
				heading(5, "2"),
			],
		});
		const end = page({
			html: "<p>References</p>",
			fonts: [body, { ...main, numbers: [] }],
			headings: [heading(0, null, { standalone: true })],
		});
		const result = restoreNativeLayout([opening, undefined, last, end]);
		expect(Array.from(result)).toEqual([
			[0, `<h2>A study of A &amp; B across two regions</h2><h2>Abstract</h2><h2>1 Introduction</h2>${table}<h2>2 Materials</h2>`],
			[2, "<h3>2.1 Sample</h3><h3>2.2 Procedure</h3><h2>3 Results</h2>"],
			[3, "<h2>References</h2>"],
		]);
	});

	it("keeps exercise labels, mid-document labels, unusually small or prevalent styles and ordinary text out of the outline", () => {
		const supplementary = page({
			html: "<p>Guide</p><p>Figure caption</p><p>Body</p><p>Contact</p><p>Solution</p>",
			fonts: [
				body, main,
				{ ...minor, style: "small", size: 7 },
				{ ...minor, style: "common", characters: 1200 },
				{ ...minor, style: "rare", numbers: ["1"] },
			],
			headings: [
				heading(0, null, { standalone: true }),
				heading(1, "2.1", { style: "small" }),
				heading(2, "2.2", { style: "common" }),
				heading(3, "1", { style: "rare" }),
				heading(4, null),
			],
		});
		expect(restoreNativeLayout([first, supplementary, last])).toEqual(new Map([
			[0, "<h2>1 Introduction</h2><h2>2 Materials</h2>"],
			[2, "<h3>2.1 Sample</h3><h3>2.2 Procedure</h3><h2>3 Results</h2>"],
		]));
	});

	it("keeps the first page byline as prose when the first numbered heading appears later", () => {
		const byline = page({
			html: "<p>Faculty of Science</p>",
			fonts: [body, { ...main, numbers: [] }],
			headings: [heading(0, null, { standalone: true })],
		});
		expect(restoreNativeLayout([byline, first, last])).toEqual(new Map([
			[1, "<h2>1 Introduction</h2><h2>2 Materials</h2>"],
			[2, "<h3>2.1 Sample</h3><h3>2.2 Procedure</h3><h2>3 Results</h2>"],
		]));
	});

	it.each([
		["missing main section", "4"],
		["out-of-order subsection", "2.4"],
		["orphan subsection", "3.1"],
		["unsupported depth", "2.1.1"],
	])("rejects an outline with a %s", (_, number) => {
		const extra = page({ html: `<p>${number} More</p>`, fonts: [main], headings: [heading(0, number)] });
		expect(restoreNativeLayout([first, extra, last])).toEqual(new Map());
	});

	it("rejects truncated headings even when the section numbers are in sequence", () => {
		const incomplete = { ...last, html: `${last.html.replace("Results", "Observa-")}<p>tions</p>` };
		expect(restoreNativeLayout([first, incomplete])).toEqual(new Map());
	});

	it("rejects a numbered list without subsections or a sequence appearing entirely on one page", () => {
		const list = page({ html: "<p>3 Repeat</p>", fonts: [{ ...main, numbers: ["3"] }], headings: [heading(0, "3")] });
		expect(restoreNativeLayout([first, list])).toEqual(new Map());
		const single = page({
			html: first.html + last.html,
			fonts: [body, { ...main, numbers: ["1", "2", "3"] }, minor],
			headings: [...first.layout.headings, ...last.layout.headings.map(h => ({ ...h, paragraph: h.paragraph + 2 }))],
		});
		expect(restoreNativeLayout([single])).toEqual(new Map());
	});

	it("rejects an outline with too many standalone labels", () => {
		const labels = ["Red", "Green", "Blue", "Yellow", "Violet"];
		const end = page({
			html: labels.map(label => `<p>${label}</p>`).join(""),
			fonts: [main],
			headings: labels.map((_, paragraph) => heading(paragraph, null, { standalone: true })),
		});
		expect(restoreNativeLayout([first, last, end])).toEqual(new Map());
	});
});

function indent(input: Pick<Indent, "paragraph" | "offset"> & Partial<Indent>): Indent {
	return { height: 10, indent: 8, returnShift: 0, ...input };
}

const repeated = page({
	html: "<p>One. Two. Three.</p><p>Four. Five.</p>",
	heights: [[14, 2], [9, 6]],
	indents: [indent({ paragraph: 0, offset: 4 }), indent({ paragraph: 0, offset: 9 }), indent({ paragraph: 1, offset: 5 })],
});
const shortEnd = page({
	html: "<p>Result. Conclusion.</p>",
	heights: [[11, 4]],
	indents: [indent({ paragraph: 0, offset: 7, returnShift: null })],
});

describe("native paragraph starts", () => {
	it("uses the document median, recurring returns and a terminal line to restore multiple boundaries", () => {
		const result = restoreNativeLayout([repeated, shortEnd]);
		expect(Array.from(result)).toEqual([
			[0, "<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p><p>Five.</p>"],
			[1, "<p>Result.</p><p>Conclusion.</p>"],
		]);
	});

	it("does not promote an unconfirmed indent from block endings alone", () => {
		const noReturn = page({ html: shortEnd.html, heights: [[10, 8]], indents: shortEnd.layout.indents });
		expect(restoreNativeLayout([noReturn, noReturn, noReturn])).toEqual(new Map());
	});

	it("preserves inline superscripts, entities and unrelated regions while rejecting indent outliers", () => {
		const table = "<table><tbody><tr><td>54</td><td>72</td></tr></tbody></table>";
		const indented = page({
			html: `<p>A<sup>2</sup> &amp; B. Next &lt;part&gt; H<sub>2</sub>O</p>${table}<p>Tiny. Label.</p><p>List. Item.</p><p>New. Entry.</p><p>One. More.</p><p>Last. Line.</p>`,
			heights: [[10, 9]],
			indents: [
				indent({ paragraph: 0, offset: 7, indent: 8.25, returnShift: 1 }),
				indent({ paragraph: 1, offset: 5, height: 8 }),
				indent({ paragraph: 2, offset: 5, returnShift: 8 }),
				indent({ paragraph: 3, offset: 4, indent: 17 }),
				indent({ paragraph: 4, offset: 4, indent: 4 }),
				indent({ paragraph: 5, offset: 5, indent: 12 }),
			],
		});
		const result = restoreNativeLayout([repeated, indented]);
		expect(result.get(1)).toBe(indented.html.replace("B. Next", "B.</p><p>Next"));
	});

	it("keeps the original pages if font extraction was unavailable throughout the document", () => {
		const noFonts = page({ ...repeated.layout, fonts: [], html: repeated.html, heights: [[10, 24]] });
		expect(restoreNativeLayout([noFonts])).toEqual(new Map());
	});

	it("leaves an inline element and missing or stale text boundaries untouched", () => {
		const stale = page({
			html: "<p><em>One. Two.</em></p><p>NoSpace</p><p>End.</p>",
			heights: [[10, 14]],
			indents: [indent({ paragraph: 0, offset: 4 }), indent({ paragraph: 1, offset: 2 }), indent({ paragraph: 2, offset: 5 })],
		});
		expect(restoreNativeLayout([stale])).toEqual(new Map());
	});

	it("applies reliable paragraph boundaries even if the outline fails", () => {
		const mixed = page({
			html: "<p>1 Introduction</p><p>2 Materials</p><p>Third. Start.</p>",
			heights: [[10, 11]],
			fonts: [body, { ...main, numbers: ["1", "2", "3"] }],
			headings: first.layout.headings,
			indents: [indent({ paragraph: 0, offset: 1 }), indent({ paragraph: 2, offset: 6 })],
		});
		expect(restoreNativeLayout([mixed, repeated]).get(0)).toBe("<p>1 Introduction</p><p>2 Materials</p><p>Third.</p><p>Start.</p>");
	});
});
