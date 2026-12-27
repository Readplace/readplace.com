import { z } from "zod";
import type { SavedArticle } from "./article.types";
import { listedWords } from "./article-words";
import { readTimeMinutes } from "./displayable-read-time";
import type { GeneratedContentAccess } from "./generated-content";
import { normalizeForSearch, type SearchableText, startsWordIn, termsMissingFrom } from "./search-match";

const DAY_MS = 24 * 60 * 60 * 1000;

export const READ_TIME_BUCKETS = [
	{ id: "under-5", belowMinutes: 5 },
	{ id: "5-10", minMinutes: 5, belowMinutes: 10 },
	{ id: "10-20", minMinutes: 10, belowMinutes: 20 },
	{ id: "20-plus", minMinutes: 20 },
] as const;

export type ReadTimeBucketId = (typeof READ_TIME_BUCKETS)[number]["id"];

export const SAVED_WINDOWS = [
	{ id: "today", withinMs: DAY_MS },
	{ id: "week", withinMs: 7 * DAY_MS },
	{ id: "month", withinMs: 30 * DAY_MS },
	{ id: "older", olderThanMs: 30 * DAY_MS },
] as const;

export type SavedWindowId = (typeof SAVED_WINDOWS)[number]["id"];

export const SenderSelectionSchema = z.union([z.literal("all"), z.array(z.string().min(1).max(320)).min(1)]);

export type SenderSelection = z.infer<typeof SenderSelectionSchema>;

export function isSenderSelected(input: { senders: SenderSelection; sender: string }): boolean {
	return input.sender !== "" && (input.senders === "all" || input.senders.includes(input.sender));
}

export interface ReadlistFilter {
	managedSource?: "picked" | "bulk" | "unknown" | "sender";
	senders?: SenderSelection;
	time: ReadTimeBucketId[];
	saved: SavedWindowId[];
}

export function readlistFilterOf(input: { time: readonly string[]; saved: readonly string[] }): ReadlistFilter {
	return {
		time: READ_TIME_BUCKETS.map((bucket) => bucket.id).filter((id) => input.time.includes(id)),
		saved: SAVED_WINDOWS.map((window) => window.id).filter((id) => input.saved.includes(id)),
	};
}

export const ReadlistFilterSchema = z
	.object({ time: z.array(z.string()), saved: z.array(z.string()), managedSource: z.enum(["picked", "bulk", "unknown", "sender"]).optional(), senders: SenderSelectionSchema.optional() })
	.transform(({ time, saved, ...source }) => ({ ...readlistFilterOf({ time, saved }), ...source }));

interface MinutesRange {
	minMinutes?: number;
	belowMinutes?: number;
}

interface SavedAtRange {
	from?: Date;
	before?: Date;
}

export interface ArticleDiscoveryQuery {
	terms: readonly string[];
	generatedContent: GeneratedContentAccess;
	readTimeRanges: readonly MinutesRange[];
	savedAtRanges: readonly SavedAtRange[];
}

interface ArticleDiscoveryCandidate {
	text: SearchableText;
	readTimeMinutes: number | undefined;
	savedAt: Date;
}

function searchTerms(q: string | undefined): string[] {
	if (q === undefined) return [];
	return normalizeForSearch(q).split(/\s+/).filter((term) => term.length > 0);
}

function savedAtRangeOf(window: (typeof SAVED_WINDOWS)[number], now: Date): SavedAtRange {
	if ("olderThanMs" in window) return { before: new Date(now.getTime() - window.olderThanMs) };
	return { from: new Date(now.getTime() - window.withinMs) };
}

export function resolveArticleDiscovery(input: {
	q?: string;
	time: readonly ReadTimeBucketId[];
	saved: readonly SavedWindowId[];
	now: Date;
	generatedContent: GeneratedContentAccess;
}): ArticleDiscoveryQuery {
	return {
		terms: searchTerms(input.q),
		generatedContent: input.generatedContent,
		readTimeRanges: READ_TIME_BUCKETS.filter((bucket) => input.time.includes(bucket.id)),
		savedAtRanges: SAVED_WINDOWS.filter((window) => input.saved.includes(window.id)).map((window) =>
			savedAtRangeOf(window, input.now),
		),
	};
}

function matchesTerms(text: SearchableText, terms: readonly string[]): boolean {
	return terms.length === 0 || termsMissingFrom({ text, terms }).length === 0;
}

function matchesReadTime(minutes: number | undefined, ranges: readonly MinutesRange[]): boolean {
	if (ranges.length === 0) return true;
	if (minutes === undefined) return false;
	return ranges.some(
		(range) =>
			(range.minMinutes === undefined || minutes >= range.minMinutes) &&
			(range.belowMinutes === undefined || minutes < range.belowMinutes),
	);
}

export function matchesSavedAtRanges(savedAt: Date, ranges: readonly SavedAtRange[]): boolean {
	if (ranges.length === 0) return true;
	return ranges.some(
		(range) =>
			(range.from === undefined || savedAt >= range.from) &&
			(range.before === undefined || savedAt < range.before),
	);
}

export function matchesArticleDiscovery(
	candidate: ArticleDiscoveryCandidate,
	query: ArticleDiscoveryQuery,
): boolean {
	return (
		matchesTerms(candidate.text, query.terms) &&
		matchesReadTime(candidate.readTimeMinutes, query.readTimeRanges) &&
		matchesSavedAtRanges(candidate.savedAt, query.savedAtRanges)
	);
}

export function foundOnlyInText(candidate: ArticleDiscoveryCandidate, query: ArticleDiscoveryQuery): boolean {
	const { text, readTimeMinutes: minutes, savedAt } = candidate;
	if (text.words === undefined) return false;
	if (!matchesReadTime(minutes, query.readTimeRanges) || !matchesSavedAtRanges(savedAt, query.savedAtRanges)) return false;
	const missing = termsMissingFrom({ text, terms: query.terms });
	if (missing.length === 0) return false;
	const listed = listedWords(text.words);
	return missing.every((term) => startsWordIn({ text: listed, term }));
}

export function discoveryNeedsArticle(query: ArticleDiscoveryQuery): boolean {
	return query.terms.length > 0 || query.readTimeRanges.length > 0;
}

export function discoveryCandidateOf(source: {
	article: SavedArticle;
	text: SearchableText;
}): ArticleDiscoveryCandidate {
	return {
		text: source.text,
		readTimeMinutes: readTimeMinutes(source.article),
		savedAt: source.article.savedAt,
	};
}
