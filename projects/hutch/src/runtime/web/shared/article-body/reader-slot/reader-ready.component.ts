import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FEED_LINKS_OPENING_TAG } from "@packages/crawl-article";
import { render } from "@packages/web-shell";
import { highlightActionUrl } from "../../../pages/readlist/highlight-surface";
import { READLIST_PATH } from "../../../pages/readlist/readlist.url";
import {
	type HighlightShareInput,
	type HighlightSharePayload,
	highlightSharePayload,
	renderHighlightPopovers,
} from "../highlight-popover/highlight-popover.component";
import { renderFeedLinks } from "../../feed-links/feed-links.component";
import { highlightTextFragment } from "../highlight-popover/highlight-text-fragment";
import type { HighlightFormScope } from "../highlights/highlight-note-dialog.component";
import { renderHighlightPreviews } from "../highlights/highlight-preview.component";
import {
	highlightsRailRowsFromStates,
	highlightsRailRowViews,
} from "../highlights-rail/highlights-rail.component";
import type { ReaderHighlightState, ReaderHighlights } from "./mark-highlights";
import { prepareReaderContent } from "./reader-content";
import type { ReaderPresentation } from "./reader-presentation";
import type { ArticleBody, HighlightId } from "@packages/domain/article";
import { sectionHref, type ReaderSectionInput, type SectionPage } from "./section-pages";

const TEMPLATE = readFileSync(
	join(__dirname, "reader-ready.template.html"),
	"utf-8",
);

const BOOK_PAGE_TEMPLATE = readFileSync(join(__dirname, "reader-book-page.template.html"), "utf-8");
const PAGER_TEMPLATE = readFileSync(join(__dirname, "reader-section-pager.template.html"), "utf-8");

export interface ScopedReaderHighlights extends ReaderHighlights {
	scope: HighlightFormScope | undefined;
	share: HighlightShareInput | undefined;
}

export interface ReaderReadyInput {
	content: ArticleBody;
	oob?: boolean;
	appOrigin: string;
	url: string;
	readerSection: ReaderSectionInput;
	presentation: ReaderPresentation;
	offersFeedLinks: boolean;
	highlights?: ScopedReaderHighlights;
}

type PreparedPage = ReturnType<typeof prepareReaderContent>;

interface RenderedReaderReady {
	html: string;
	states: readonly ReaderHighlightState[];
	page: SectionPage;
}

function highlightShares(input: {
	share: HighlightShareInput;
	scope: HighlightFormScope;
	page: PreparedPage;
}): ReadonlyMap<HighlightId, HighlightSharePayload> {
	const { page } = input;
	const beaconUrl = highlightActionUrl({
		path: `${READLIST_PATH}/${input.scope.articleId}/highlights/shared`,
		readlist: [],
		surface: input.scope.surface,
	});
	const shares = new Map<HighlightId, HighlightSharePayload>();
	for (const { highlight, shown, place, jumpHref } of page.states) {
		if (page.page.places.has(highlight.highlightId) || (place === undefined && jumpHref === undefined)) continue;
		shares.set(highlight.highlightId, highlightSharePayload({ share: input.share, passage: shown.quote, fragment: undefined, beaconUrl }));
	}
	for (const [highlightId, place] of page.page.places) {
		const fragment =
			page.kind === "paged" ? undefined : highlightTextFragment({ pageText: page.page.text, place });
		shares.set(
			highlightId,
			highlightSharePayload({
				share: input.share,
				passage: page.page.text.slice(place.start, place.end).trim(),
				fragment,
				beaconUrl,
			}),
		);
	}
	return shares;
}

function partsOf(page: SectionPage, section: ReaderSectionInput, continuation: boolean) {
	if (page.kind === "whole") return { content: page.html, pagerHtml: "" };
	const { current } = page.pager;
	const revision = section.book?.revision;
	const content = revision === undefined ? page.html : render(BOOK_PAGE_TEMPLATE, {
		content: page.html,
		revision,
		current,
		href: sectionHref({ readerPath: section.readerPath, section: current, anchorId: undefined }),
	}).trim();
	return {
		content,
		pagerHtml: render(PAGER_TEMPLATE, {
			...page.pager, revision, continuation, prior: current - 1,
			autoLoad: revision !== undefined && page.pager.nextHref !== undefined,
		}).trim(),
	};
}

export function renderBookContinuation(input: Omit<ReaderReadyInput, "offersFeedLinks">): string {
	const page = prepareReaderContent({ ...input, section: input.readerSection });
	const { content, pagerHtml } = partsOf(page, input.readerSection, true);
	return content + pagerHtml;
}

export function renderReaderReady(input: ReaderReadyInput): RenderedReaderReady {
	const page = prepareReaderContent({
		content: input.content,
		appOrigin: input.appOrigin,
		url: input.url,
		section: input.readerSection,
		presentation: input.presentation,
		highlights: input.highlights,
	});
	const rows = highlightsRailRowsFromStates(page.states);
	const scope = input.highlights?.scope;
	const share = input.highlights?.share;
	return {
		html: render(TEMPLATE, {
			...partsOf(page, input.readerSection, false),
			feedLinksHtml:
				input.offersFeedLinks && input.content.startsWith(FEED_LINKS_OPENING_TAG)
					? renderFeedLinks({ url: input.url })
					: "",
			emailIssue: input.presentation === "email-issue",
			previewsHtml: renderHighlightPreviews(rows),
			panelsHtml:
				scope === undefined
					? ""
					: renderHighlightPopovers({
							views: highlightsRailRowViews({ rows, scope, openNote: undefined }),
							shares: share === undefined ? undefined : highlightShares({ share, scope, page }),
						}),
			oob: input.oob === true,
		}),
		states: page.states,
		page,
	};
}
