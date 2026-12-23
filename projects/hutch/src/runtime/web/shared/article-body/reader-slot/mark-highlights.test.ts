import assert from "node:assert/strict";
import { type Highlight, HighlightIdSchema } from "@packages/domain/article";
import * as highlightText from "@packages/domain/article/highlight";
import {
	collectTextChunks,
	describeRange,
	normaliseText,
} from "@packages/domain/article/highlight";
import { JSDOM } from "jsdom";
import { parseHTML } from "linkedom";
import { markHighlights } from "./mark-highlights";
import { servedContentHash } from "./served-content-hash";

const CANONICAL_HASH = "canonical-hash";
const FIRST_ID = HighlightIdSchema.parse(
	"0b8f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e",
);
const SECOND_ID = HighlightIdSchema.parse(
	"1c9a7d2f-3e4b-4c6d-9e0f-1a2b3c4d5e6f",
);

function servedTextOf(html: string): string {
	const { document } = parseHTML(
		`<!DOCTYPE html><html><body><div id="probe">${html}</div></body></html>`,
	);
	const root = document.querySelector("div#probe");
	assert(root);
	return normaliseText(collectTextChunks<Node>(root)).text;
}

function highlightOn(input: {
	html: string;
	exact: string;
	highlightId: Highlight["highlightId"];
	anchoredContentHash?: string;
}): Highlight {
	const text = servedTextOf(input.html);
	const start = text.indexOf(input.exact);
	assert.ok(start >= 0, `"${input.exact}" must be in the served text`);
	const described = describeRange({
		text,
		start,
		end: start + input.exact.length,
	});
	return {
		highlightId: input.highlightId,
		highlightOf: "https://example.com/article",
		exact: described.exact,
		prefix: described.prefix,
		suffix: described.suffix,
		start: described.start,
		end: described.end,
		anchoredContentHash: input.anchoredContentHash ?? CANONICAL_HASH,
		anchorState: "anchored",
		orderKey: 0,
		createdAt: new Date("2026-11-01T00:00:00.000Z"),
		updatedAt: new Date("2026-11-01T00:00:00.000Z"),
		anchorRevision: 0,
	};
}

function marksOf(html: string): HTMLElement[] {
	const doc = new JSDOM(`<!doctype html><html><body>${html}</body></html>`)
		.window.document;
	return Array.from(doc.querySelectorAll<HTMLElement>("mark"));
}

describe("markHighlights", () => {
	it("marks a passage across an <em> with one id and a data-highlight-id on every piece", () => {
		const html = "<p>Alpha <em>beta</em> gamma</p>";
		const highlight = highlightOn({
			html,
			exact: "pha beta gam",
			highlightId: FIRST_ID,
		});

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		const marks = marksOf(marked.html);
		expect(marks.map((mark) => mark.textContent)).toEqual([
			"pha ",
			"beta",
			" gam",
		]);
		expect(marks.map((mark) => mark.getAttribute("data-highlight-id"))).toEqual(
			[FIRST_ID, FIRST_ID, FIRST_ID],
		);
		expect(marks.map((mark) => mark.getAttribute("id"))).toEqual([
			`highlight-${FIRST_ID}`,
			null,
			null,
		]);
		expect(
			marks.every((mark) => mark.getAttribute("class") === "article-highlight"),
		).toBe(true);
		expect(marked.states).toEqual([
			{
				highlight,
				place: { start: highlight.start, end: highlight.end },
				shown: { state: "anchored", edited: false, quote: highlight.exact },
			},
		]);
	});

	it("marks two highlights in one paragraph, each with its own id", () => {
		const html = "<p>One two three four</p>";
		const first = highlightOn({ html, exact: "two", highlightId: FIRST_ID });
		const second = highlightOn({ html, exact: "four", highlightId: SECOND_ID });

		const marked = markHighlights({
			html,
			highlights: {
				rows: [second, first],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		const marks = marksOf(marked.html);
		expect(
			marks.map((mark) => [mark.textContent, mark.getAttribute("id")]),
		).toEqual([
			["two", `highlight-${FIRST_ID}`],
			["four", `highlight-${SECOND_ID}`],
		]);
	});

	it("nests the marks where two highlights overlap, so each keeps every piece", () => {
		const html = "<p>One two three</p>";
		const first = highlightOn({
			html,
			exact: "One two",
			highlightId: FIRST_ID,
		});
		const second = highlightOn({
			html,
			exact: "two three",
			highlightId: SECOND_ID,
		});

		const marked = markHighlights({
			html,
			highlights: {
				rows: [first, second],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		const pieces = (highlightId: string) =>
			marksOf(marked.html)
				.filter(
					(mark) => mark.getAttribute("data-highlight-id") === highlightId,
				)
				.map((mark) => mark.textContent)
				.join("");
		expect(pieces(FIRST_ID)).toBe("One two");
		expect(pieces(SECOND_ID)).toBe("two three");
	});

	it("gives identical and overlapping ranges each their own first mark, their own text and the passage text kept", () => {
		const html = "<p>Alpha beta gamma delta</p>";
		const THIRD_ID = HighlightIdSchema.parse(
			"2d0b8e3a-4f5c-4d7e-8f1a-2b3c4d5e6f70",
		);
		const first = highlightOn({
			html,
			exact: "beta gamma",
			highlightId: FIRST_ID,
		});
		const identical = highlightOn({
			html,
			exact: "beta gamma",
			highlightId: SECOND_ID,
		});
		const overlapping = highlightOn({
			html,
			exact: "gamma delta",
			highlightId: THIRD_ID,
		});

		const marked = markHighlights({
			html,
			highlights: {
				rows: [first, identical, overlapping],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		const marks = marksOf(marked.html);
		for (const [highlightId, text] of [
			[FIRST_ID, "beta gamma"],
			[SECOND_ID, "beta gamma"],
			[THIRD_ID, "gamma delta"],
		]) {
			const own = marks.filter(
				(mark) => mark.getAttribute("data-highlight-id") === highlightId,
			);
			expect(own[0].getAttribute("id")).toBe(`highlight-${highlightId}`);
			expect(own.slice(1).map((mark) => mark.getAttribute("id"))).toEqual(
				own.slice(1).map(() => null),
			);
			expect(own.map((mark) => mark.textContent).join("")).toBe(text);
		}
		const doc = new JSDOM(
			`<!doctype html><html><body>${marked.html}</body></html>`,
		).window.document;
		expect(doc.body.textContent).toBe("Alpha beta gamma delta");
	});

	it("marks a passage across two table rows inside the cells only", () => {
		const html =
			"<table><tbody><tr><td>One</td></tr>\n  <tr><td>Two</td></tr></tbody></table>";
		const highlight = highlightOn({
			html,
			exact: "One\nTwo",
			highlightId: FIRST_ID,
		});

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		const marks = marksOf(marked.html);
		expect(marks.map((mark) => mark.textContent)).toEqual(["One", "Two"]);
		expect(marks.every((mark) => mark.parentElement?.tagName === "TD")).toBe(
			true,
		);
	});

	it("leaves an orphaned highlight unmarked and reports it in the states", () => {
		const html = "<p>Nothing to see</p>";
		const highlight: Highlight = {
			...highlightOn({ html, exact: "Nothing", highlightId: FIRST_ID }),
			exact: "absent passage",
			anchorState: "orphaned",
		};

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		expect(marksOf(marked.html)).toEqual([]);
		expect(marked.states.map((state) => [state.place, state.shown.state])).toEqual([
			[undefined, "orphaned"],
		]);
	});

	it("keeps the offsets of a passage after an emoji", () => {
		const html = "<p>Hello 😀 world wide</p>";
		const highlight = highlightOn({
			html,
			exact: "world",
			highlightId: FIRST_ID,
		});

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		expect(highlight.start).toBe(9);
		expect(marksOf(marked.html).map((mark) => mark.textContent)).toEqual([
			"world",
		]);
		expect(marked.states[0].place).toEqual({ start: 9, end: 14 });
	});

	it("strips the class, id and data-highlight-id a publisher's own mark carries", () => {
		const html = `<p><mark class="article-highlight" id="highlight-${SECOND_ID}" data-highlight-id="${SECOND_ID}">theirs</mark></p>`;

		const marked = markHighlights({
			html,
			highlights: { rows: [], canonicalContentHash: undefined },
		});

		expect(marked.html).toBe("<p><mark>theirs</mark></p>");
		expect(marked.states).toEqual([]);
	});

	it("marks every segment of a noted highlight as having a note and only its last as the note's end", () => {
		const html = "<p>Alpha <em>beta</em> gamma</p>";
		const highlight = {
			...highlightOn({ html, exact: "pha beta", highlightId: FIRST_ID }),
			note: "My thought",
		};

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		const marks = marksOf(marked.html);
		expect(marks.map((mark) => mark.getAttribute("class"))).toEqual([
			"article-highlight article-highlight--has-note",
			"article-highlight article-highlight--has-note article-highlight--note-end",
		]);
		expect(marks.map((mark) => mark.getAttribute("id"))).toEqual([
			`highlight-${FIRST_ID}`,
			null,
		]);
	});

	it("gives a highlight without a note the plain highlight class only", () => {
		const html = "<p>One two three</p>";
		const highlight = highlightOn({ html, exact: "two", highlightId: FIRST_ID });

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: CANONICAL_HASH },
		});

		expect(marksOf(marked.html).map((mark) => mark.getAttribute("class"))).toEqual([
			"article-highlight",
		]);
	});

	it("marks a noted outer highlight's segments and leaves an un-noted inner one plain", () => {
		const html = "<p>One two three</p>";
		const outer = {
			...highlightOn({ html, exact: "One two three", highlightId: FIRST_ID }),
			note: "Outer thought",
		};
		const inner = highlightOn({ html, exact: "two", highlightId: SECOND_ID });

		const marked = markHighlights({
			html,
			highlights: {
				rows: [outer, inner],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		expect(
			marksOf(marked.html).map((mark) => [
				mark.getAttribute("data-highlight-id"),
				mark.getAttribute("class"),
			]),
		).toEqual([
			[FIRST_ID, "article-highlight article-highlight--has-note"],
			[FIRST_ID, "article-highlight article-highlight--has-note"],
			[SECOND_ID, "article-highlight"],
			[
				FIRST_ID,
				"article-highlight article-highlight--has-note article-highlight--note-end",
			],
		]);
	});

	it("marks the note's end on each of two noted highlights that end on the same character", () => {
		const html = "<p>One two three</p>";
		const first = {
			...highlightOn({ html, exact: "two three", highlightId: FIRST_ID }),
			note: "First thought",
		};
		const second = {
			...highlightOn({ html, exact: "three", highlightId: SECOND_ID }),
			note: "Second thought",
		};

		const marked = markHighlights({
			html,
			highlights: {
				rows: [first, second],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		const lastSegmentClassOf = (highlightId: string) =>
			marksOf(marked.html)
				.filter((mark) => mark.getAttribute("data-highlight-id") === highlightId)
				.at(-1)
				?.getAttribute("class");
		expect([lastSegmentClassOf(FIRST_ID), lastSegmentClassOf(SECOND_ID)]).toEqual([
			"article-highlight article-highlight--has-note article-highlight--note-end",
			"article-highlight article-highlight--has-note article-highlight--note-end",
		]);
		expect(marked.noteEnds).toEqual(new Set([FIRST_ID, SECOND_ID]));
	});

	it("leaves an orphaned noted highlight unmarked and keeps its note in the states", () => {
		const html = "<p>Nothing to see here</p>";
		const orphaned: Highlight = {
			...highlightOn({ html, exact: "Nothing", highlightId: FIRST_ID }),
			exact: "absent passage",
			anchorState: "orphaned",
			note: "Lost thought",
		};
		const anchored = {
			...highlightOn({ html, exact: "see", highlightId: SECOND_ID }),
			note: "Kept thought",
		};

		const marked = markHighlights({
			html,
			highlights: {
				rows: [orphaned, anchored],
				canonicalContentHash: CANONICAL_HASH,
			},
		});

		expect(
			marksOf(marked.html).map((mark) => mark.getAttribute("data-highlight-id")),
		).toEqual([SECOND_ID]);
		expect(marked.noteEnds).toEqual(new Set([SECOND_ID]));
		expect(
			marked.states.map((state) => [
				state.highlight.highlightId,
				state.shown.state,
				state.highlight.note,
			]),
		).toEqual([
			[FIRST_ID, "orphaned", "Lost thought"],
			[SECOND_ID, "anchored", "Kept thought"],
		]);
	});

	it("moves a noted highlight's note end with the passage when re-anchoring finds it elsewhere", () => {
		const original = "<p>Alpha beta gamma delta</p>";
		const highlight = {
			...highlightOn({
				html: original,
				exact: "beta gamma",
				highlightId: FIRST_ID,
			}),
			note: "My thought",
		};
		const moved = "<p>A new opening paragraph.</p><p>Alpha beta gamma delta</p>";

		const marked = markHighlights({
			html: moved,
			highlights: { rows: [highlight], canonicalContentHash: "new-hash" },
		});

		const doc = new JSDOM(
			`<!doctype html><html><body>${marked.html}</body></html>`,
		).window.document;
		expect(doc.querySelectorAll("p")[1].outerHTML).toBe(
			`<p>Alpha <mark id="highlight-${FIRST_ID}" data-highlight-id="${FIRST_ID}" class="article-highlight article-highlight--has-note article-highlight--note-end">beta gamma</mark> delta</p>`,
		);
	});

	it("uses the served text's own hash as the fast path's hash when the article has no canonical hash", () => {
		const html = "<p>x said a x</p>";
		const highlight = {
			...highlightOn({
				html,
				exact: "x",
				highlightId: FIRST_ID,
				anchoredContentHash: servedContentHash(servedTextOf(html)),
			}),
			start: 9,
			end: 10,
		};

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight], canonicalContentHash: undefined },
		});

		expect(marked.states[0].place).toEqual({ start: 9, end: 10 });
	});

	it("keeps each placed passage in the page's own dashes and curly quotes, with blocks on their own lines", () => {
		const html = "<p>Lead in. It\u2019s a \u201cfine\u201d day \u2014 or   so</p><p>they say \u2013 often.</p><p>Tail.</p>";
		const highlight = highlightOn({
			html,
			exact: `It's a "fine" day - or so\nthey say - often.`,
			highlightId: FIRST_ID,
		});
		const orphan: Highlight = {
			...highlightOn({ html, exact: "Tail.", highlightId: SECOND_ID }),
			exact: "absent passage",
			anchorState: "orphaned",
		};

		const marked = markHighlights({
			html,
			highlights: { rows: [highlight, orphan], canonicalContentHash: CANONICAL_HASH },
		});

		const place = marked.page.places.get(FIRST_ID);
		assert(place);
		expect(marked.page.text.slice(place.start, place.end)).toBe(
			"It\u2019s a \u201cfine\u201d day \u2014 or so\nthey say \u2013 often.",
		);
		expect(marked.page.text).toBe(
			"Lead in. It\u2019s a \u201cfine\u201d day \u2014 or so\nthey say \u2013 often.\nTail.",
		);
		expect([...marked.page.places.keys()]).toEqual([FIRST_ID]);
	});
});

describe("the page text behind a shared highlight", () => {
	function shared(input: { html: string; rows: readonly Highlight[] }) {
		const { page } = markHighlights({ html: input.html, highlights: { rows: input.rows, canonicalContentHash: CANONICAL_HASH } });
		return {
			text: page.text,
			passages: Array.from(page.places.values(), ({ start, end }) => page.text.slice(start, end)),
		};
	}

	it.each([
		{ name: "after an emoji", html: "<p>Hi \ud83d\ude00 there wide world</p>", exact: "wide", passage: "wide", text: "Hi \ud83d\ude00 there wide world" },
		{ name: "holding an emoji", html: "<p>Say hi \ud83d\ude00 now</p>", exact: "hi \ud83d\ude00 now", passage: "hi \ud83d\ude00 now", text: "Say hi \ud83d\ude00 now" },
		{ name: "holding a no-break space", html: "<p>Ten\u00a0km a day</p>", exact: "Ten km", passage: "Ten km", text: "Ten km a day" },
		{ name: "holding a combining mark", html: "<p>The cafe\u0301 opens</p>", exact: "caf\u00e9", passage: "cafe\u0301", text: "The cafe\u0301 opens" },
		{ name: "before a combining mark on a space", html: "<p>One \u0301two</p>", exact: "One", passage: "One", text: "One  \u0301two" },
		{ name: "in a node that opens with a zero-width character", html: "<p><em>Al</em>\u200bpha beta</p>", exact: "pha", passage: "pha", text: "Alpha beta" },
		{ name: "across element boundaries and blocks", html: "<p>One <em>two</em> three</p><p>four</p>", exact: "two three\nfour", passage: "two three\nfour", text: "One two three\nfour" },
	])("is what the page shows for a passage $name", ({ html, exact, passage, text }) => {
		expect(shared({ html, rows: [highlightOn({ html, exact, highlightId: FIRST_ID })] })).toEqual({ text, passages: [passage] });
	});

	const FIVE_WORDS = "<p>One two</p><p>three <strong>four</strong> five</p>";
	it.each([
		{ name: "one at the start", exacts: ["One"] },
		{ name: "two side by side", exacts: ["One", " two"] },
		{ name: "three across blocks", exacts: ["One", "two", "three"] },
		{ name: "four, the last at the end", exacts: ["One", "two", "three", "four five"] },
	])("places $name on its own words", ({ exacts }) => {
		const rows = exacts.map((exact, index) =>
			highlightOn({ html: FIVE_WORDS, exact, highlightId: HighlightIdSchema.parse(`00000000-0000-4000-8000-00000000000${index}`) }),
		);

		expect(shared({ html: FIVE_WORDS, rows })).toEqual({ text: "One two\nthree four five", passages: exacts });
	});

	it("runs to the end of the article when a stored highlight ends past its text", () => {
		const html = "<p>One two three</p>";
		const highlight = { ...highlightOn({ html, exact: "two three", highlightId: FIRST_ID }), end: 400 };

		expect(shared({ html, rows: [highlight] }).passages).toEqual(["two three"]);
	});
});

const PUBLISHED_ARTICLE = [
	`<h2>Caf\u00e9 notes</h2>`,
	`<p>Lead <mark class="article-highlight" id="highlight-${SECOND_ID}" data-highlight-id="${SECOND_ID}">their <em>own</em> mark</mark> and <strong>bold</strong> words.</p>`,
	"<p>It\u2019s a \u201cfine\u201d day \u2014 or   so \u2013 the \ufb01nal na\u0457ve cafe\u0301 \ud83d\ude00 bit.</p>",
	"<table><tbody><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>Free</td></tr></tbody></table>",
	"<p>Shown<span hidden> hidden words</span> after.</p>",
].join("");

function orphanOf(html: string): Highlight {
	return {
		...highlightOn({ html, exact: "Plan", highlightId: FIRST_ID }),
		exact: "absent passage",
		anchorState: "orphaned",
	};
}

describe("markHighlights with no highlights", () => {
	let normalisations: jest.SpiedFunction<typeof highlightText.normaliseText>;

	beforeEach(() => {
		normalisations = jest.spyOn(highlightText, "normaliseText");
	});

	afterEach(() => {
		normalisations.mockRestore();
	});

	it("serves the html, the served text and the page text the highlighting pass serves for the same article", () => {
		const reference = markHighlights({
			html: PUBLISHED_ARTICLE,
			highlights: { rows: [orphanOf(PUBLISHED_ARTICLE)], canonicalContentHash: CANONICAL_HASH },
		});

		const marked = markHighlights({
			html: PUBLISHED_ARTICLE,
			highlights: { rows: [], canonicalContentHash: undefined },
		});

		expect(marked.html).toBe(reference.html);
		expect(marked.text).toBe(reference.text);
		expect(marked.page.text).toBe(reference.page.text);
		expect(marked.text).toContain("their own mark");
		expect(marked.page.text).toContain("\u201cfine\u201d day \u2014 or so \u2013");
	});

	it("strips the publisher's mark attributes and keeps its words, with every highlight collection empty", () => {
		const marked = markHighlights({
			html: PUBLISHED_ARTICLE,
			highlights: { rows: [], canonicalContentHash: undefined },
		});

		expect(marksOf(marked.html).map((mark) => [mark.attributes.length, mark.textContent])).toEqual([
			[0, "their own mark"],
		]);
		expect(marked.states).toEqual([]);
		expect(marked.noteEnds.size).toBe(0);
		expect(marked.page.places.size).toBe(0);
	});

	it("normalises no text while only the html, states, note ends and places are read", () => {
		const marked = markHighlights({
			html: PUBLISHED_ARTICLE,
			highlights: { rows: [], canonicalContentHash: undefined },
		});
		const { html, states, noteEnds } = marked;

		expect([html.length > 0, states.length, noteEnds.size, marked.page.places.size]).toEqual([true, 0, 0, 0]);
		expect(normalisations).not.toHaveBeenCalled();
	});

	it.each([
		["the served text first", (marked: ReturnType<typeof markHighlights>) => [marked.text, marked.page.text, marked.text]],
		["the page text first", (marked: ReturnType<typeof markHighlights>) => [marked.page.text, marked.text, marked.page.text]],
	])("normalises the article once when %s is read", (_order, read) => {
		const marked = markHighlights({
			html: PUBLISHED_ARTICLE,
			highlights: { rows: [], canonicalContentHash: undefined },
		});

		read(marked);

		expect(normalisations).toHaveBeenCalledTimes(1);
	});

	it("normalises an article with no text once however often its empty text is read", () => {
		const marked = markHighlights({
			html: "<p></p>",
			highlights: { rows: [], canonicalContentHash: undefined },
		});

		expect([marked.text, marked.page.text, marked.text, marked.page.text]).toEqual(["", "", "", ""]);
		expect(normalisations).toHaveBeenCalledTimes(1);
	});
});
