import assert from "node:assert/strict";
import { UserIdSchema } from "../user/user.schema";
import { discoveryCandidateOf, matchesArticleDiscovery, resolveArticleDiscovery } from "./article-discovery";
import { MinutesSchema } from "./article.schema";
import {
	articleDestinationUrl,
	articleDisplayMetadata,
	contentSavedFromHostExcerpt,
	imageSavedFromHostExcerpt,
	savedFromHostExcerpt,
} from "./article-site";
import type { SavedArticle } from "./article.types";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, generatedContentAccessFor } from "./generated-content";
import { type Highlight, HighlightIdSchema } from "./highlight/highlight";
import { ANONYMOUS_VIEWER } from "./private-item-access";
import { ReaderArticleHashId } from "./reader-article-hash-id";
import {
	groupHighlightsByArticle,
	type SearchMatch,
	searchableTextOf,
	searchMatchesOf,
	searchMatchOf,
	startsWordIn,
} from "./search-match";
import { type GeneratedSummary, shownSummary } from "./shown-summary";

const NOW = new Date("2026-12-27T12:00:00.000Z");

function savedArticle(input: {
	url?: string;
	displayUrl?: string;
	title?: string;
	siteName?: string;
	excerpt?: string;
}): SavedArticle {
	const url = input.url ?? "https://example.com/article";
	const destinationUrl = articleDestinationUrl({ url, displayUrl: input.displayUrl });
	return {
		id: ReaderArticleHashId.from(url),
		userId: UserIdSchema.parse("user-1"),
		url,
		destinationUrl,
		metadata: articleDisplayMetadata({
			url,
			destinationUrl,
			title: input.title ?? "Untitled",
			siteName: input.siteName ?? "Example",
			excerpt: input.excerpt ?? "",
			wordCount: 1000,
			imageUrl: undefined,
			publishedOn: undefined,
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
		}),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(5),
		status: "unread",
		savedAt: NOW,
	};
}

function highlight(input: {
	exact: string;
	basisQuote?: string;
	note?: string;
	orderKey?: number;
	highlightOf?: string;
	highlightId?: string;
}): Highlight {
	return {
		highlightId: HighlightIdSchema.parse(input.highlightId ?? crypto.randomUUID()),
		highlightOf: input.highlightOf ?? "example.com/article",
		exact: input.exact,
		prefix: "",
		suffix: "",
		start: 0,
		end: input.exact.length,
		anchoredContentHash: "hash",
		anchorState: "anchored",
		orderKey: input.orderKey ?? 0,
		createdAt: NOW,
		updatedAt: NOW,
		anchorRevision: 0,
		...(input.basisQuote === undefined ? {} : { basisQuote: input.basisQuote }),
		...(input.note === undefined ? {} : { note: input.note }),
	};
}

type Row = Parameters<typeof savedArticle>[0] & { highlights?: readonly Highlight[]; summary?: GeneratedSummary };

function textOf({ highlights = [], summary, ...input }: Row) {
	const article = savedArticle(input);
	return searchableTextOf({
		article,
		highlights,
		words: undefined,
		summary: shownSummary({
			url: article.url,
			summary,
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		}),
	});
}

const discoveryOf = (q: string) =>
	resolveArticleDiscovery({ q, time: [], saved: [], now: NOW, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });

const finds = (row: Row, q: string) =>
	matchesArticleDiscovery(
		discoveryCandidateOf({ article: savedArticle(row), text: textOf(row) }),
		discoveryOf(q),
	);

const matchOf = (row: Row, q: string): SearchMatch | undefined =>
	searchMatchOf({ text: textOf(row), terms: discoveryOf(q).terms });

const marked = (pieces: SearchMatch["pieces"]) =>
	pieces.map((piece) => (piece.matched ? `[${piece.text}]` : piece.text)).join("");

function lineOf(row: Row, q: string): string {
	const match = matchOf(row, q);
	assert(match, "the search must match outside the title, site and host");
	return marked(match.pieces);
}

function sentenceOf(row: Row, q: string): string {
	const match = matchOf(row, q);
	assert(match?.place === "summary", "the search must match in the summary");
	return marked(match.sentence);
}

const NOTE_ABOUT_THE_WALL = "Ask Dad about the harbour wall story";

describe("startsWordIn", () => {
	it.each([
		{ text: "the harbour wall", term: "harbour", starts: true },
		{ text: "the harbour wall", term: "harb", starts: true },
		{ text: "the harbour wall", term: "arbour", starts: false },
		{ text: "harbour", term: "harbour", starts: true },
		{ text: "airport, then a port", term: "port", starts: true },
		{ text: "airport", term: "port", starts: false },
		{ text: "gate 12", term: "12", starts: true },
		{ text: "gate b12", term: "12", starts: false },
		{ text: "2026", term: "26", starts: false },
		{ text: "η αθηνα", term: "αθη", starts: true },
		{ text: "η αθηνα", term: "θη", starts: false },
		{ text: "старый порт", term: "порт", starts: true },
		{ text: "аэропорт", term: "порт", starts: false },
		{ text: "旧東京駅", term: "東京", starts: true },
		{ text: "read-it-later", term: "later", starts: true },
		{ text: "l'harbour", term: "harbour", starts: true },
		{ text: "issue#42", term: "#42", starts: true },
		{ text: "𐐨port", term: "port", starts: false },
		{ text: "the harbour wall", term: "lamps", starts: false },
	])("says whether $term starts a word in $text: $starts", ({ text, term, starts }) => {
		assert.equal(startsWordIn({ text, term }), starts);
	});
});

describe("which places a typed word may match", () => {
	it("finds part of a word in a title and only the start of one in a description", () => {
		assert.equal(finds({ title: "The airport at night" }, "port"), true);
		assert.equal(finds({ excerpt: "The airport at night" }, "port"), false);
		assert.equal(finds({ excerpt: "The airport at night" }, "airp"), true);
	});

	it("finds a reader's note, a highlight and the words a highlight had before its passage was edited", () => {
		const highlights = [highlight({ exact: "the lamps were lit", basisQuote: "the lanterns were lit", note: NOTE_ABOUT_THE_WALL })];

		assert.equal(finds({ highlights }, "dad"), true);
		assert.equal(finds({ highlights }, "lamps"), true);
		assert.equal(finds({ highlights }, "lanterns"), true);
		assert.equal(finds({ highlights }, "amps"), false);
	});

	it("finds the start of a word in a summary and in its teaser", () => {
		const summary = { status: "ready", summary: "The airport moved.", excerpt: "Why the lamps went out" } as const;

		assert.equal(finds({ summary }, "airp"), true);
		assert.equal(finds({ summary }, "port"), false);
		assert.equal(finds({ summary }, "lamps"), true);
		assert.equal(finds({ summary }, "amps"), false);
	});

	it.each<{ name: string; summary: GeneratedSummary }>([
		{ name: "pending", summary: { status: "pending" } },
		{ name: "failed", summary: { status: "failed", reason: "harbour" } },
		{ name: "skipped", summary: { status: "skipped", reason: "harbour" } },
	])("finds nothing in a summary that is $name", ({ summary }) => {
		assert.equal(finds({ summary }, "harbour"), false);
		assert.equal(matchOf({ summary }, "harbour"), undefined);
	});

	it("finds nothing in a summary withheld from a reader in China mainland", () => {
		const article = savedArticle({});
		const summary = shownSummary({
			url: article.url,
			summary: { status: "ready", summary: "The harbour moved." },
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
			generatedContent: generatedContentAccessFor({ viewerCountry: "CN", storefront: undefined }),
		});
		const text = searchableTextOf({ article, highlights: [], summary, words: undefined });

		assert.equal(matchesArticleDiscovery(discoveryCandidateOf({ article, text }), discoveryOf("harbour")), false);
		assert.equal(searchMatchOf({ text, terms: ["harbour"] }), undefined);
	});

	it("needs every typed word, each in any place", () => {
		const row = {
			title: "The old town",
			excerpt: "Silt closed it.",
			highlights: [highlight({ exact: "the harbour" })],
			summary: { status: "ready", summary: "It moved twice." } as const,
		};

		assert.equal(finds(row, "town silt harbour twice"), true);
		assert.equal(finds(row, "town silt harbour lamps"), false);
	});

	it("never lets a typed word span two places", () => {
		const row = { excerpt: "deep", highlights: [highlight({ exact: "work", note: "deep" })] };

		assert.equal(finds(row, "deepwork"), false);
	});

	it.each([
		savedFromHostExcerpt("example.com"),
		contentSavedFromHostExcerpt("example.com"),
		imageSavedFromHostExcerpt("example.com"),
	])("does not search the stand-in for a missing description: %s", (excerpt) => {
		assert.equal(textOf({ excerpt }).description, "");
		assert.equal(finds({ excerpt }, "saved"), false);
	});

	it("does not search the stand-in of a page whose address changed after it was saved", () => {
		const moved = { url: "https://short.example/a", displayUrl: "https://www.example.com/story", excerpt: savedFromHostExcerpt("short.example") };

		assert.equal(textOf(moved).description, "");
	});

	it("leaves out the highlights of a webmail page", () => {
		const highlights = [highlight({ exact: "the harbour", note: NOTE_ABOUT_THE_WALL })];

		assert.deepEqual(textOf({ url: "https://mail.google.com/mail/u/0/", highlights }).highlights, []);
		assert.equal(finds({ url: "https://mail.google.com/mail/u/0/", highlights }, "harbour"), false);
	});
});

describe("straight and curly punctuation", () => {
	it.each([
		{ typed: "don't", written: "They don’t sleep" },
		{ typed: "don’t", written: "They don't sleep" },
		{ typed: '"quoted"', written: "A “quoted” word" },
		{ typed: "1914-1918", written: "The war of 1914–1918" },
		{ typed: "harbour-side", written: "A harbour—side" },
	])("finds $written by typing $typed, in a title and in a description", ({ typed, written }) => {
		assert.equal(finds({ title: written }, typed), true);
		assert.equal(finds({ excerpt: written }, typed), true);
	});
});

describe("which place the match line names", () => {
	it("names nothing when the title, site and host hold every typed word", () => {
		const highlights = [highlight({ exact: "the harbour" })];

		assert.equal(matchOf({ title: "Harbour lamps", siteName: "Coast", highlights }, "harbour coast example"), undefined);
	});

	it("names nothing when no place holds a word the title, site and host lack", () => {
		assert.equal(matchOf({ title: "Harbour", excerpt: "Silt closed it." }, "harbour lamps"), undefined);
	});

	it("prefers the note, then the highlight, then the summary, then the description on a tie", () => {
		const excerpt = "The harbour in the description";
		const summary = { status: "ready", summary: "The harbour in the summary." } as const;
		const quoted = highlight({ exact: "the harbour in the quote" });
		const noted = highlight({ exact: "nothing", note: "the harbour in the note" });

		assert.equal(matchOf({ excerpt, summary, highlights: [quoted, noted] }, "harbour")?.place, "note");
		assert.equal(matchOf({ excerpt, summary, highlights: [quoted] }, "harbour")?.place, "highlight");
		assert.equal(matchOf({ excerpt, summary }, "harbour")?.place, "summary");
		assert.equal(matchOf({ excerpt }, "harbour")?.place, "description");
	});

	it("counts the words of a summary and its teaser as one place", () => {
		const row = {
			highlights: [highlight({ exact: "the harbour" })],
			summary: { status: "ready", summary: "The harbour moved.", excerpt: "Why the lamps went out" } as const,
		};

		assert.equal(matchOf(row, "harbour lamps")?.place, "summary");
	});

	it("prefers the place with the most of the words the title, site and host lack", () => {
		const row = {
			title: "The town",
			excerpt: "Silt closed the harbour",
			highlights: [highlight({ exact: "nothing", note: "the harbour of the town" })],
		};

		assert.equal(matchOf(row, "town harbour")?.place, "note");
		assert.equal(matchOf(row, "town harbour silt")?.place, "description");
	});

	it("reads highlights in the order they stand in the article", () => {
		const highlights = [
			highlight({ exact: "the harbour, later", orderKey: 2 }),
			highlight({ exact: "the harbour, first", orderKey: 1 }),
		];

		assert.equal(lineOf({ highlights }, "harbour"), "the [harbour], first");
	});

	it("reads two highlights at the same place in the order of their ids, however they were listed", () => {
		const first = highlight({ exact: "the harbour, by the first id", highlightId: "00000000-0000-4000-8000-000000000001" });
		const second = highlight({ exact: "the harbour, by the second id", highlightId: "00000000-0000-4000-8000-000000000002" });

		assert.equal(lineOf({ highlights: [second, first] }, "harbour"), "the [harbour], by the first id");
		assert.equal(lineOf({ highlights: [first, second] }, "harbour"), "the [harbour], by the first id");
	});

	it("quotes the words a highlight had before its passage was edited when only they match", () => {
		const highlights = [highlight({ exact: "the lamps were lit", basisQuote: "the lanterns were lit" })];

		assert.deepEqual(matchOf({ highlights }, "lanterns"), {
			place: "highlight",
			pieces: [
				{ text: "the ", matched: false },
				{ text: "lanterns", matched: true },
				{ text: " were lit", matched: false },
			],
		});
	});
});

describe("the passage the match line quotes", () => {
	const filler = (words: number) => Array.from({ length: words }, () => "word").join(" ");

	it("collapses white space and marks every typed word, also one the title has", () => {
		const row = { title: "Lamps", excerpt: "  The harbour\n\n\tlamps and the harbour wall " };

		assert.equal(lineOf(row, "harbour lamps"), "The [harbour] [lamps] and the [harbour] wall");
	});

	it("marks words that overlap as one", () => {
		assert.equal(lineOf({ excerpt: "The harbour wall" }, "harb harbour"), "The [harbour] wall");
	});

	it("starts at the first word that begins in the 20 characters before the match", () => {
		const excerpt = `${filler(10)} alpha beta gamma delta harbour`;

		assert.equal(lineOf({ excerpt }, "harbour"), "…beta gamma delta [harbour]");
	});

	it("starts a match deep in a Japanese note 20 characters into the passage", () => {
		const note = `${"あ".repeat(60)}港町${"い".repeat(10)}`;

		assert.equal(
			lineOf({ highlights: [highlight({ exact: "x", note })] }, "港町"),
			`…${"あ".repeat(20)}[港町]${"い".repeat(10)}`,
		);
	});

	it("starts a match deep in a long address 20 characters into the passage", () => {
		const address = `https://example.org/${"a/".repeat(40)}harbour`;

		assert.equal(lineOf({ excerpt: address }, "harbour"), `…${"a/".repeat(10)}[harbour]`);
	});

	it("holds at most 160 characters, cut between words, with an ellipsis only at a cut end", () => {
		const cutAtTheEnd = lineOf({ excerpt: `harbour ${filler(60)}` }, "harbour");
		assert.equal(cutAtTheEnd, `[harbour] ${filler(30)}…`);

		assert.equal(lineOf({ excerpt: `harbour ${"w".repeat(152)}` }, "harbour"), `[harbour] ${"w".repeat(152)}`);
	});

	it("cuts inside a run without spaces when the match is all that stands before it", () => {
		assert.equal(lineOf({ excerpt: `harbour${"-".repeat(300)}` }, "harbour"), `[harbour]${"-".repeat(153)}…`);
	});

	it("never cuts the match itself off to end between words", () => {
		const address = `harbour.example/${"a".repeat(200)}`;

		assert.equal(
			lineOf({ excerpt: `see ${address} now` }, address),
			`see [${address.slice(0, 156)}]…`,
		);
	});

	it("quotes the passage whose first 55 characters hold the most typed words", () => {
		const excerpt = `The harbour ${filler(20)} the lamps by the harbour ${filler(20)}`;

		assert.equal(lineOf({ excerpt }, "harbour lamps"), `…word word word the [lamps] by the [harbour] ${filler(20)}`);
	});

	it("does not count a word that ends after the first 55 characters", () => {
		const later = "…word word word the [lamps] [harbour]";
		const endingAt = (end: number) =>
			lineOf({ excerpt: `lamps ${"x".repeat(end - 14)} harbour ${filler(40)} the lamps harbour` }, "harbour lamps");

		assert.equal(endingAt(55).startsWith(`[lamps] ${"x".repeat(41)} [harbour] word`), true);
		assert.equal(endingAt(56), later);
	});

	it("quotes the earliest passage on a tie", () => {
		const excerpt = `First harbour ${filler(40)} second harbour`;

		assert.equal(lineOf({ excerpt }, "harbour"), `First [harbour] ${filler(29)}…`);
	});

	it("quotes a word the title lacks, not a nearer one the title has", () => {
		const excerpt = `The town ${filler(40)} silt`;

		assert.equal(lineOf({ title: "The town", excerpt }, "town silt"), "…word word word word [silt]");
	});

	it("maps a match back over letters that change length when they are folded", () => {
		assert.equal(lineOf({ excerpt: "Cafe\u0301 de l’Étoile, à côté" }, "etoile cote"), "Cafe\u0301 de l’[Étoile], à [côté]");
		assert.equal(lineOf({ excerpt: "İstanbul harbour" }, "harbour"), "İstanbul [harbour]");
		assert.equal(lineOf({ excerpt: "오래된 항구" }, "하"), "오래된 [항]구");
		assert.equal(lineOf({ excerpt: "ΠΑΛΙΟΣ ΔΡΟΜΟΣ" }, "δρόμος"), "ΠΑΛΙΟΣ [ΔΡΟΜΟΣ]");
	});

	it("finds a Greek word by its first letters, whichever sigma ends them", () => {
		assert.equal(lineOf({ excerpt: "Το ΠΑΣΧΑ" }, "ΠΑΣ"), "Το [ΠΑΣ]ΧΑ");
		assert.equal(lineOf({ excerpt: "Ο δρόμος" }, "δρομοσ"), "Ο [δρόμος]");
		assert.equal(lineOf({ excerpt: "ΟΔΟΣ\uFEFFΑΒΓ" }, "οδοσ"), "[ΟΔΟΣ] ΑΒΓ");
	});

	it("never splits an emoji or an accent at the cut", () => {
		const family = "👨‍👩‍👧";
		const note = `${family.repeat(30)}港`;

		assert.equal(lineOf({ highlights: [highlight({ exact: "x", note })] }, "港"), `…${family.repeat(20)}[港]`);
	});
});

describe("the sentence of a summary the match line quotes", () => {
	const ready = (summary: string, excerpt?: string): Row => ({
		summary: { status: "ready", summary, ...(excerpt === undefined ? {} : { excerpt }) },
	});

	it("quotes the whole sentence, however long, and cuts only the passage", () => {
		const long = `The harbour ${Array.from({ length: 60 }, () => "word").join(" ")} and the lamps.`;
		const row = ready(`Nothing happened first. ${long} Nothing happened after.`);

		assert.equal(sentenceOf(row, "harbour lamps"), long.replace("harbour", "[harbour]").replace("lamps", "[lamps]"));
		assert.equal(lineOf(row, "harbour lamps").startsWith("…happened first. The [harbour] word"), true);
		assert.equal(lineOf(row, "harbour lamps").endsWith("word…"), true);
	});

	it("quotes the sentence with the most typed words, then the earliest", () => {
		const row = ready("The harbour moved. The lamps and the harbour stayed. The harbour lamps went out.");

		assert.equal(sentenceOf(row, "harbour"), "The [harbour] moved.");
		assert.equal(sentenceOf(row, "harbour lamps"), "The [lamps] and the [harbour] stayed.");
	});

	it("quotes the summary before its teaser, unless a sentence of the teaser holds more typed words", () => {
		const row = ready("The harbour moved. The lamps stayed.", "Lamps on the harbour, and why");

		assert.equal(sentenceOf(row, "harbour"), "The [harbour] moved.");
		assert.equal(sentenceOf(row, "harbour lamps"), "[Lamps] on the [harbour], and why");
		assert.equal(lineOf(row, "harbour lamps"), "[Lamps] on the [harbour], and why");
	});

	it("counts a typed word the title has, and never quotes a sentence for that word alone", () => {
		const row = { title: "The town", ...ready("The town slept. The harbour moved. The harbour of the town moved.") };

		assert.equal(sentenceOf(row, "town harbour"), "The [harbour] of the [town] moved.");
		assert.equal(sentenceOf({ title: "The town", ...ready("The town slept. The harbour moved.") }, "town harbour"), "The [harbour] moved.");
	});

	it("ends a sentence at a line break", () => {
		assert.equal(sentenceOf(ready("The old town\nThe harbour wall\nThe lamps"), "harbour"), "The [harbour] wall");
	});

	it("quotes on to the end of the match when a typed word runs over the end of a sentence", () => {
		assert.equal(sentenceOf(ready("It works on Yahoo!Mail today. The end."), "yahoo!mail"), "It works on [Yahoo!Mail] today.");
	});

	it("quotes a Japanese sentence whole", () => {
		assert.equal(sentenceOf(ready("町は静かだった。港町は二度動いた。灯りは消えた。"), "港町"), "[港町]は二度動いた。");
	});
});

describe("groupHighlightsByArticle", () => {
	it("hands each article its own highlights, whatever address it was saved under", () => {
		const onTheArticle = highlight({ exact: "the harbour" });
		const alsoOnTheArticle = highlight({ exact: "the lamps" });
		const elsewhere = highlight({ exact: "the wall", highlightOf: "example.com/other" });
		const highlightsOf = groupHighlightsByArticle([onTheArticle, elsewhere, alsoOnTheArticle]);

		assert.deepEqual(highlightsOf(savedArticle({ url: "http://example.com/article?utm_source=feed" })), [onTheArticle, alsoOnTheArticle]);
		assert.deepEqual(highlightsOf(savedArticle({ url: "https://example.com/other" })), [elsewhere]);
		assert.deepEqual(highlightsOf(savedArticle({ url: "https://example.com/unmarked" })), []);
	});
});

describe("searchMatchesOf", () => {
	const { terms } = discoveryOf("harbour");
	const idOf = (url: string) => ReaderArticleHashId.from(url).value;

	it("hands over a found article's match by its id, and none for one its title explains", () => {
		const found = [
			{ url: "https://example.com/a", excerpt: "The harbour wall" },
			{ url: "https://example.com/b", title: "The harbour" },
		].map((row) => ({ article: savedArticle(row), text: textOf(row) }));

		const matches = searchMatchesOf({ found, terms });

		assert.deepEqual(
			["https://example.com/a", "https://example.com/b", "https://example.com/not-found"].map((url) => matches.get(idOf(url))),
			[
				{
					place: "description",
					pieces: [
						{ text: "The ", matched: false },
						{ text: "harbour", matched: true },
						{ text: " wall", matched: false },
					],
				},
				undefined,
				undefined,
			],
		);
	});

	it("reads an article's text only when its match is asked for", () => {
		const read = new Set<string>();
		const found = ["https://example.com/a", "https://example.com/b"].map((url) => {
			const row = { url, excerpt: "The harbour wall" };
			const { title, ...text } = textOf(row);
			return {
				article: savedArticle(row),
				text: {
					...text,
					get title() {
						read.add(url);
						return title;
					},
				},
			};
		});

		const matches = searchMatchesOf({ found, terms });
		assert.deepEqual([...read], []);
		matches.get(idOf("https://example.com/b"));

		assert.deepEqual([...read], ["https://example.com/b"]);
	});
});
