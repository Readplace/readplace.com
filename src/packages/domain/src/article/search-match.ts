import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { SavedArticle } from "./article.types";
import {
	articleDestinationHost,
	contentSavedFromHostExcerpt,
	imageSavedFromHostExcerpt,
	savedFromHostExcerpt,
} from "./article-site";
import type { Highlight } from "./highlight/highlight";
import { PUNCTUATION_FOLDS } from "./highlight/punctuation-folds";
import { isNonArticleHost } from "./non-article-host";

const PASSAGE_LENGTH = 160;
const PASSAGE_OPENING_LENGTH = 55;
const PASSAGE_LEAD_LENGTH = 20;
const CUT = { text: "…", matched: false };

const PUNCTUATION = new RegExp(`[${[...PUNCTUATION_FOLDS.keys()].join("")}]`, "g");
const STARTS_IN_A_SCRIPT_WITH_SPACES = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]/u;
const ENDS_IN_LETTER_OR_DIGIT = /[\p{L}\p{Nd}]$/u;
const LONGEST_CHARACTER = 2;

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type SearchMatchPlace = "note" | "highlight" | "description";

export interface SearchMatchPiece {
	text: string;
	matched: boolean;
}

export interface SearchMatch {
	place: SearchMatchPlace;
	pieces: readonly SearchMatchPiece[];
}

export type SearchMatches = Pick<ReadonlyMap<string, SearchMatch>, "get">;

export interface SearchableText {
	title: string;
	siteLabel: string;
	destinationHost: string;
	description: string;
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
}): SearchableText {
	const { article } = source;
	const destinationHost = articleDestinationHost(article.destinationUrl);
	const description = article.metadata.excerpt;
	return {
		title: article.metadata.title,
		siteLabel: article.metadata.siteName,
		destinationHost,
		description: isStandInDescription({ description, host: destinationHost }) ? "" : description,
		highlights: isNonArticleHost(article.url)
			? []
			: [...source.highlights]
					.sort((a, b) => a.orderKey - b.orderKey || a.highlightId.localeCompare(b.highlightId))
					.map(({ exact, basisQuote, note }) => ({ exact, basisQuote, note })),
	};
}

interface SearchedPlace {
	place: SearchMatchPlace;
	text: string;
}

function placesOf(text: SearchableText): readonly SearchedPlace[] {
	const notes = text.highlights.map(({ note }) => ({ place: "note" as const, text: note }));
	const quotes = text.highlights
		.flatMap(({ exact, basisQuote }) => [exact, basisQuote])
		.map((quote) => ({ place: "highlight" as const, text: quote }));
	const description = { place: "description" as const, text: text.description };
	return [...notes, ...quotes, description].flatMap(({ place, text }) => (text === undefined ? [] : [{ place, text }]));
}

function termsOutsideTitle(search: { text: SearchableText; terms: readonly string[] }): readonly string[] {
	const { title, siteLabel, destinationHost } = search.text;
	const folded = normalizeForSearch([title, siteLabel, destinationHost].join("\n"));
	return search.terms.filter((term) => !folded.includes(term));
}

export function termsMissingFrom(search: { text: SearchableText; terms: readonly string[] }): readonly string[] {
	const lacking = termsOutsideTitle(search);
	if (lacking.length === 0) return lacking;
	const folded = normalizeForSearch(
		placesOf(search.text)
			.map((place) => place.text)
			.join("\n"),
	);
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

function passageOf(search: {
	text: string;
	terms: readonly string[];
	lacking: readonly string[];
}): readonly SearchMatchPiece[] {
	const text = search.text.replace(/\s+/g, " ").trim();
	const letters = Array.from(characters.segment(text), ({ segment }) => segment);
	const letterAt = letters.flatMap((letter, index) =>
		Array.from({ length: normalizeForSearch(letter).length }, () => index),
	);
	const folded = normalizeForSearch(text);
	const found = [...new Set(search.terms)].flatMap((term) =>
		Array.from(occurrencesOf({ text: folded, term }), (at) => ({
			term,
			start: letterAt[at],
			end: letterAt[at + term.length - 1] + 1,
		})),
	);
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
		...letters.slice(start, end).map((letter, offset) => ({
			text: letter,
			matched: found.some((match) => match.start <= start + offset && start + offset < match.end),
		})),
		...(end < letters.length ? [CUT] : []),
	]);
}

export function searchMatchOf(search: {
	text: SearchableText;
	terms: readonly string[];
}): SearchMatch | undefined {
	const lacking = termsOutsideTitle(search);
	const [best] = placesOf(search.text)
		.map((place) => {
			const folded = normalizeForSearch(place.text);
			return { ...place, holds: lacking.filter((term) => startsWordIn({ text: folded, term })).length };
		})
		.filter(({ holds }) => holds > 0)
		.sort((a, b) => b.holds - a.holds);
	if (best === undefined) return undefined;
	return { place: best.place, pieces: passageOf({ text: best.text, terms: search.terms, lacking }) };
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
