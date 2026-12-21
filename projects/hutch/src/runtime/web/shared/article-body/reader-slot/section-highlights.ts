import { ARTICLE_HIGHLIGHT_ID_PREFIX, type ArticleBody, type CandidateId, type Highlight, type HighlightId } from "@packages/domain/article";
import type { TextRange } from "@packages/domain/article/highlight";
import type { CanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import type { PreparedBookSection } from "../../../../providers/reader-book/reader-book";
import type { BookTextIndex } from "../../../../providers/reader-book/s3-reader-book";
import { readerTextOf } from "./reader-content";
import { readerPresentationFor } from "./reader-presentation";
import { sectionHref } from "./section-pages";

export interface SectionMark {
	place: TextRange;
	first: boolean;
	last: boolean;
}

export interface SectionHighlights {
	marks: ReadonlyMap<HighlightId, SectionMark>;
	jumpHrefs: ReadonlyMap<HighlightId, string>;
}

export interface PlacedSectionHighlights {
	marks: ReadonlyMap<HighlightId, SectionMark>;
	homes: ReadonlyMap<HighlightId, number>;
}

function intersection(a: TextRange, b: TextRange): TextRange | undefined {
	const start = Math.max(a.start, b.start);
	const end = Math.min(a.end, b.end);
	return start < end ? { start, end } : undefined;
}

function quoteOf(highlight: Highlight): string {
	return highlight.basisCandidateId === undefined ? highlight.exact : (highlight.basisQuote ?? highlight.exact);
}

function placeable(input: { highlight: Highlight; contentHash: string; candidateId: CandidateId | undefined }): boolean {
	const { highlight, contentHash, candidateId } = input;
	if (highlight.anchoredContentHash !== contentHash) return false;
	if (highlight.basisCandidateId !== undefined) return true;
	return candidateId === undefined || highlight.anchoredCandidateId === undefined || highlight.anchoredCandidateId === candidateId;
}

export function placeSectionHighlights(input: {
	rows: readonly Highlight[];
	ranges: readonly TextRange[];
	current: number;
	sectionText: string;
	contentHash: string;
	candidateId: CandidateId | undefined;
}): PlacedSectionHighlights | undefined {
	const { ranges, current, sectionText } = input;
	const range = ranges[current - 1];
	if (range === undefined || sectionText.length !== range.end - range.start) return undefined;
	const marks = new Map<HighlightId, SectionMark>();
	const homes = new Map<HighlightId, number>();
	for (const highlight of input.rows) {
		if (!placeable({ highlight, contentHash: input.contentHash, candidateId: input.candidateId })) return undefined;
		if (highlight.anchorState === "orphaned") continue;
		const quote = quoteOf(highlight);
		const stored = { start: highlight.start, end: highlight.end };
		if (quote.length !== stored.end - stored.start) return undefined;
		const touched = ranges.flatMap((candidate, index) => (intersection(candidate, stored) === undefined ? [] : [index + 1]));
		const home = touched[0];
		if (home === undefined) return undefined;
		homes.set(highlight.highlightId, home);
		const segment = intersection(range, stored);
		if (segment === undefined) continue;
		const local = { start: segment.start - range.start, end: segment.end - range.start };
		const words = quote.slice(segment.start - stored.start, segment.end - stored.start);
		if (sectionText.slice(local.start, local.end) !== words) return undefined;
		marks.set(highlight.highlightId, { place: local, first: home === current, last: touched[touched.length - 1] === current });
	}
	return { marks, homes };
}

export function bookContentHash(input: {
	snapshot: CanonicalSnapshot | undefined;
	index: BookTextIndex;
}): { contentHash: string; candidateId: CandidateId | undefined } | undefined {
	const { snapshot, index } = input;
	if (snapshot === undefined) return index.canonical === undefined ? { contentHash: index.textHash, candidateId: undefined } : undefined;
	const matches = index.canonical?.contentHash === snapshot.canonicalContentHash &&
		index.canonical.candidateId === snapshot.canonicalCandidateId;
	return matches ? { contentHash: snapshot.canonicalContentHash, candidateId: snapshot.canonicalCandidateId } : undefined;
}

export function bookSectionHighlights(input: {
	url: string;
	appOrigin: string;
	content: ArticleBody;
	book: PreparedBookSection;
	rows: readonly Highlight[];
	snapshot: CanonicalSnapshot | undefined;
	readerPath: string;
}): SectionHighlights | undefined {
	const index = input.book.text;
	if (index === undefined) return undefined;
	const identity = bookContentHash({ snapshot: input.snapshot, index });
	if (identity === undefined) return undefined;
	const placed = placeSectionHighlights({
		rows: input.rows,
		ranges: index.ranges,
		current: input.book.current,
		sectionText: readerTextOf({
			content: input.content,
			appOrigin: input.appOrigin,
			url: input.url,
			presentation: readerPresentationFor(input.url),
		}),
		...identity,
	});
	if (placed === undefined) return undefined;
	const jumpHrefs = new Map<HighlightId, string>();
	for (const [highlightId, home] of placed.homes) {
		if (placed.marks.get(highlightId)?.first === true) continue;
		jumpHrefs.set(highlightId, sectionHref({
			readerPath: input.readerPath,
			section: home,
			anchorId: `${ARTICLE_HIGHLIGHT_ID_PREFIX}${highlightId}`,
		}));
	}
	return { marks: placed.marks, jumpHrefs };
}
