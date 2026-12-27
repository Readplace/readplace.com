import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { SavedArticle } from "./article.types";
import {
	articleDestinationHost,
	contentSavedFromHostExcerpt,
	imageSavedFromHostExcerpt,
	savedFromHostExcerpt,
} from "./article-site";
import type { ArticleWords } from "./article-words";
import type { Highlight } from "./highlight/highlight";
import { PUNCTUATION_FOLDS } from "./highlight/punctuation-folds";
import { sentenceBoundsAt } from "./highlight/sentence-bounds";
import { isNonArticleHost } from "./non-article-host";
import type { ShownSummary } from "./shown-summary";

const PASSAGE_LENGTH = 160;
const PASSAGE_OPENING_LENGTH = 55;
const PASSAGE_LEAD_LENGTH = 20;
const CUT = { text: "…", matched: false };

const PUNCTUATION = new RegExp(`[${[...PUNCTUATION_FOLDS.keys()].join("")}]`, "g");
const STARTS_IN_A_SCRIPT_WITH_SPACES = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]/u;
const ENDS_IN_LETTER_OR_DIGIT = /[\p{L}\p{Nd}]$/u;
const LONGEST_CHARACTER = 2;

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface SearchMatchPiece {
	text: string;
	matched: boolean;
}

interface PassageMatch {
	place: "note" | "highlight" | "description";
	pieces: readonly SearchMatchPiece[];
}

interface SummaryMatch {
	place: "summary";
	pieces: readonly SearchMatchPiece[];
	sentence: readonly SearchMatchPiece[];
}

export type SearchMatch = PassageMatch | SummaryMatch;

export type SearchMatches = Pick<ReadonlyMap<string, SearchMatch>, "get">;

export interface SearchableText {
	title: string;
	siteLabel: string;
	destinationHost: string;
	description: string;
	summary: ShownSummary | undefined;
	words: ArticleWords | undefined;
	highlights: readonly Pick<Highlight, "exact" | "basisQuote" | "note">[];
}

export function normalizeForSearch(text: string): string {
	return text
		.replace(PUNCTUATION, (mark) => {
			const folded = PUNCTUATION_FOLDS.get(mark);
			assert(folded !== undefined, "the pattern holds only the marks of the fold table");
			return folded;
		})
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLocaleLowerCase()
		.replaceAll("ς", "σ");
}

function* occurrencesOf(params: { text: string; term: string }): Generator<number> {
	const { text, term } = params;
	const startsWords = STARTS_IN_A_SCRIPT_WITH_SPACES.test(term);
	for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
		const before = text.slice(Math.max(0, at - LONGEST_CHARACTER), at);
		if (!startsWords || !ENDS_IN_LETTER_OR_DIGIT.test(before)) yield at;
	}
}

export function startsWordIn(params: { text: string; term: string }): boolean {
	return occurrencesOf(params).next().done === false;
}

function isStandInDescription(params: { description: string; host: string }): boolean {
	return [savedFromHostExcerpt, contentSavedFromHostExcerpt, imageSavedFromHostExcerpt].some(
		(standInOf) => params.description === standInOf(params.host),
	);
}

export function searchableTextOf(source: {
	article: SavedArticle;
	highlights: readonly Highlight[];
	summary: ShownSummary | undefined;
	words: ArticleWords | undefined;
}): SearchableText {
	const { article, summary, words } = source;
	const destinationHost = articleDestinationHost(article.destinationUrl);
	const description = article.metadata.excerpt;
	return {
		title: article.metadata.title,
		siteLabel: article.metadata.siteName,
		destinationHost,
		description: isStandInDescription({ description, host: destinationHost }) ? "" : description,
		summary,
		words,
		highlights: isNonArticleHost(article.url)
			? []
			: [...source.highlights]
					.sort((a, b) => a.orderKey - b.orderKey || a.highlightId.localeCompare(b.highlightId))
					.map(({ exact, basisQuote, note }) => ({ exact, basisQuote, note })),
	};
}

function termsOutsideTitle(search: { text: SearchableText; terms: readonly string[] }): readonly string[] {
	const { title, siteLabel, destinationHost } = search.text;
	const folded = normalizeForSearch([title, siteLabel, destinationHost].join("\n"));
	return search.terms.filter((term) => !folded.includes(term));
}

export function termsMissingFrom(search: { text: SearchableText; terms: readonly string[] }): readonly string[] {
	const lacking = termsOutsideTitle(search);
	if (lacking.length === 0) return lacking;
	const folded = foldedTextOf(placesOf(search.text).flatMap(({ texts }) => texts));
	return lacking.filter((term) => !startsWordIn({ text: folded, term }));
}

function passageStart(params: { letters: readonly string[]; at: number }): number {
	const earliest = Math.max(0, params.at - PASSAGE_LEAD_LENGTH);
	for (let index = earliest; index < params.at; index++) {
		if (index === 0 || params.letters[index - 1] === " ") return index;
	}
	return earliest;
}

function passageEnd(params: { letters: readonly string[]; start: number; matchEnd: number }): number {
	const limit = params.start + PASSAGE_LENGTH;
	if (params.letters.length <= limit) return params.letters.length;
	const lastSpace = params.letters.lastIndexOf(" ", limit);
	return lastSpace >= params.matchEnd ? lastSpace : limit;
}

function joinRuns(pieces: readonly SearchMatchPiece[]): readonly SearchMatchPiece[] {
	const runs: SearchMatchPiece[] = [];
	for (const piece of pieces) {
		const last = runs.at(-1);
		if (last?.matched === piece.matched) last.text += piece.text;
		else runs.push({ ...piece });
	}
	return runs;
}

interface MarkedText {
	letters: readonly string[];
	found: readonly { term: string; start: number; end: number }[];
}

function markedTextOf(search: { text: string; terms: readonly string[] }): MarkedText {
	const letters = Array.from(characters.segment(search.text), ({ segment }) => segment);
	const letterAt = letters.flatMap((letter, index) =>
		Array.from({ length: normalizeForSearch(letter).length }, () => index),
	);
	const folded = normalizeForSearch(search.text);
	const found = [...new Set(search.terms)].flatMap((term) =>
		Array.from(occurrencesOf({ text: folded, term }), (at) => ({
			term,
			start: letterAt[at],
			end: letterAt[at + term.length - 1] + 1,
		})),
	);
	return { letters, found };
}

function piecesBetween(params: { marked: MarkedText; start: number; end: number }): readonly SearchMatchPiece[] {
	const { marked, start, end } = params;
	return marked.letters.slice(start, end).map((letter, offset) => ({
		text: letter,
		matched: marked.found.some((match) => match.start <= start + offset && start + offset < match.end),
	}));
}

interface MatchedWords {
	terms: readonly string[];
	lacking: readonly string[];
}

function passageOf(search: MatchedWords & { text: string }): readonly SearchMatchPiece[] {
	const marked = markedTextOf({ text: search.text.replace(/\s+/g, " ").trim(), terms: search.terms });
	const { letters, found } = marked;
	const [{ start, matchEnd }] = found
		.filter(({ term }) => search.lacking.includes(term))
		.map((match) => {
			const from = passageStart({ letters, at: match.start });
			const opening = found.filter(
				(other) => other.start >= from && other.end <= from + PASSAGE_OPENING_LENGTH,
			);
			return { start: from, matchEnd: match.end, holds: new Set(opening.map(({ term }) => term)).size };
		})
		.sort((a, b) => b.holds - a.holds || a.start - b.start);
	const end = passageEnd({ letters, start, matchEnd });
	return joinRuns([
		...(start > 0 ? [CUT] : []),
		...piecesBetween({ marked, start, end }),
		...(end < letters.length ? [CUT] : []),
	]);
}

function sentencesHolding(search: { text: string; terms: readonly string[] }): readonly string[] {
	const { text } = search;
	const { letters, found } = markedTextOf(search);
	const offsets = [0];
	for (const letter of letters) offsets.push(offsets[offsets.length - 1] + letter.length);
	const sentenceAt = (offset: number) => {
		const bounds = sentenceBoundsAt({ text, offset });
		assert(bounds, "a word that matched stands in a sentence");
		return bounds;
	};
	const sentences: string[] = [];
	let reached = 0;
	for (const match of [...found].sort((a, b) => a.start - b.start)) {
		if (offsets[match.end] <= reached) continue;
		const { start } = sentenceAt(offsets[match.start]);
		const { end } = sentenceAt(offsets[match.end] - 1);
		sentences.push(text.slice(start, end));
		reached = end;
	}
	return sentences;
}

function summaryMatchOf(search: MatchedWords & { texts: readonly string[] }): SummaryMatch {
	const { texts, terms, lacking } = search;
	const [{ text, marked }] = texts
		.flatMap((text) => sentencesHolding({ text, terms: lacking }).map((sentence) => ({ text, sentence })))
		.map(({ text, sentence }) => ({ text, marked: markedTextOf({ text: sentence, terms }) }))
		.sort((a, b) => typedWordsIn(b.marked) - typedWordsIn(a.marked));
	return {
		place: "summary",
		pieces: passageOf({ text, terms, lacking }),
		sentence: joinRuns(piecesBetween({ marked, start: 0, end: marked.letters.length })),
	};
}

function typedWordsIn(marked: MarkedText): number {
	return new Set(marked.found.map(({ term }) => term)).size;
}

interface SearchedPlace {
	texts: readonly string[];
	matchOf: (search: MatchedWords) => SearchMatch;
}

function passagePlace(searched: { place: PassageMatch["place"]; text: string }): SearchedPlace {
	const { place, text } = searched;
	return { texts: [text], matchOf: (search) => ({ place, pieces: passageOf({ text, ...search }) }) };
}

function summaryPlace(summary: ShownSummary | undefined): SearchedPlace {
	const texts = summary?.status === "ready" ? [summary.summary, summary.excerpt].filter((text) => text !== undefined) : [];
	return { texts, matchOf: (search) => summaryMatchOf({ texts, ...search }) };
}

function placesOf(text: SearchableText): readonly SearchedPlace[] {
	const notes = text.highlights
		.map(({ note }) => note)
		.filter((note) => note !== undefined)
		.map((note) => passagePlace({ place: "note", text: note }));
	const quotes = text.highlights
		.flatMap(({ exact, basisQuote }) => [exact, basisQuote])
		.filter((quote) => quote !== undefined)
		.map((quote) => passagePlace({ place: "highlight", text: quote }));
	return [...notes, ...quotes, summaryPlace(text.summary), passagePlace({ place: "description", text: text.description })];
}

function foldedTextOf(texts: readonly string[]): string {
	return normalizeForSearch(texts.join("\n"));
}

export function searchMatchOf(search: {
	text: SearchableText;
	terms: readonly string[];
}): SearchMatch | undefined {
	const lacking = termsOutsideTitle(search);
	const [best] = placesOf(search.text)
		.map((place) => {
			const folded = foldedTextOf(place.texts);
			return { place, holds: lacking.filter((term) => startsWordIn({ text: folded, term })).length };
		})
		.filter(({ holds }) => holds > 0)
		.sort((a, b) => b.holds - a.holds);
	return best?.place.matchOf({ terms: search.terms, lacking });
}

export function groupHighlightsByArticle(
	highlights: readonly Highlight[],
): (article: SavedArticle) => readonly Highlight[] {
	const byArticle = new Map<string, Highlight[]>();
	for (const highlight of highlights) {
		const onTheSameArticle = byArticle.get(highlight.highlightOf);
		if (onTheSameArticle === undefined) byArticle.set(highlight.highlightOf, [highlight]);
		else onTheSameArticle.push(highlight);
	}
	return (article) => byArticle.get(ArticleResourceUniqueId.parse(article.url).value) ?? [];
}

export function searchMatchesOf(search: {
	found: readonly { article: SavedArticle; text: SearchableText }[];
	terms: readonly string[];
}): SearchMatches {
	const textOf = new Map(search.found.map(({ article, text }) => [article.id.value, text]));
	return {
		get: (articleId) => {
			const text = textOf.get(articleId);
			return text && searchMatchOf({ text, terms: search.terms });
		},
	};
}
