import {
	type ArticleBody,
	type HighlightId,
	sanitizeArticleHtml,
} from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import { labelUnsavedImages } from "./label-unsaved-images";
import {
	markHighlights,
	type PageText,
	type ReaderHighlightState,
	type ReaderHighlights,
} from "./mark-highlights";
import { presentEmailIssue, type ReaderPresentation } from "./reader-presentation";
import { describeReaderTables, type ReaderLayout } from "./reader-tables";
import { rememberLastCall } from "./remember-last-call";
import { keepSameHostLinksInSamePage } from "./same-host-links";
import { anchorArticleSections } from "./section-anchors";
import {
	pageReaderSections,
	type ReaderSectionInput,
	readerSectionSplitFor,
	type SectionPage,
} from "./section-pages";

interface PrepareReaderContentInput {
	content: ArticleBody;
	appOrigin: string;
	url: string;
	section: ReaderSectionInput;
	presentation: ReaderPresentation;
	highlights?: ReaderHighlights;
}

type PreparedReaderContent = SectionPage & {
	text: string;
	page: PageText;
	states: readonly ReaderHighlightState[];
	noteEnds: ReadonlySet<HighlightId>;
};

const NO_HIGHLIGHTS: ReaderHighlights = {
	rows: [],
	canonicalContentHash: undefined,
};

function highlightsToMark(highlights: ReaderHighlights | undefined): ReaderHighlights {
	return highlights === undefined || highlights.rows.length === 0 ? NO_HIGHLIGHTS : highlights;
}

function highlightsKey(highlights: ReaderHighlights | undefined): readonly unknown[] {
	const { rows, canonicalContentHash } = highlightsToMark(highlights);
	return [rows, canonicalContentHash];
}

function readerLayoutFor(url: string): ReaderLayout {
	return parseEmailIssueArticleUrl(url) === undefined ? "article" : "email";
}

const preparedWholeHtml = rememberLastCall({
	keyOf: (input: PrepareReaderContentInput) => [
		input.content,
		input.appOrigin,
		readerLayoutFor(input.url),
		input.presentation,
		...highlightsKey(input.highlights),
		input.section.highlights,
	],
	compute: (input: PrepareReaderContentInput) => {
		const layout = readerLayoutFor(input.url);
		const retargeted = keepSameHostLinksInSamePage({
			html: input.content,
			appHost: new URL(input.appOrigin).host,
		});
		const anchored = anchorArticleSections(sanitizeArticleHtml(retargeted));
		const marked = markHighlights({
			html: describeReaderTables(anchored, { layout }),
			highlights: highlightsToMark(input.highlights),
			section: input.section.highlights,
		});
		const sanitized = sanitizeArticleHtml(marked.html);
		const presented = input.presentation === "email-issue" ? presentEmailIssue(sanitized) : sanitized;
		return {
			html: layout === "email" ? labelUnsavedImages(presented) : presented,
			get text() {
				return marked.text;
			},
			page: marked.page,
			states: marked.states,
			noteEnds: marked.noteEnds,
		};
	},
});

export const WHOLE_DOCUMENT_SECTION: ReaderSectionInput = { requested: undefined, readerPath: "/", thresholdBytes: Number.POSITIVE_INFINITY };

export function readerTextOf(input: { content: ArticleBody; appOrigin: string; url: string; presentation: ReaderPresentation }): string {
	return preparedWholeHtml({ ...input, section: WHOLE_DOCUMENT_SECTION, highlights: undefined }).text;
}

export const prepareReaderContent = rememberLastCall({
	keyOf: (input: PrepareReaderContentInput) => [
		input.content,
		input.appOrigin,
		input.url,
		input.section.book,
		input.section.highlights,
		input.section.requested,
		input.section.readerPath,
		input.section.thresholdBytes,
		input.presentation,
		...highlightsKey(input.highlights),
	],
	compute: (input: PrepareReaderContentInput): PreparedReaderContent => {
		const whole = preparedWholeHtml(input);
		return {
			...pageReaderSections({
				html: whole.html,
				section: input.section,
				split: readerSectionSplitFor(input.url),
			}),
			get text() {
				return whole.text;
			},
			page: whole.page,
			states: whole.states,
			noteEnds: whole.noteEnds,
		};
	},
});
