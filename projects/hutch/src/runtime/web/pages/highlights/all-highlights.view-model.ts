import { hutchReader } from "@packages/translations/hutch-reader";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { type LocalTime, toAbsoluteDate, withInternalTracking } from "@packages/web-shell";
import { readerPermalinkPathInReadlist } from "../readlist/owner-reader-link";
import { buildReadlistPageLinks, type ReadlistPageLink, showingLabel } from "../readlist/readlist-counts.component";
import { READLIST_PAGE_SIZE } from "../readlist/readlist-page-size";
import { formatTabTotal } from "../readlist/readlist-tab-total.component";
import { READLIST_PATH } from "../readlist/readlist.url";
import type { HighlightRun, ShownHighlight } from "./highlight-runs";

const { t, tPlural } = readerTranslator(hutchReader);

const ALL_HIGHLIGHTS_PATH = "/highlights";
const ALL_HIGHLIGHTS_SOURCE = "highlights-page";

interface HighlightView {
	id: string;
	state: ShownHighlight["shown"]["state"];
	quote: string;
	edited: string | undefined;
	note: string | undefined;
	notFound: boolean;
	highlightedOn: LocalTime;
}

interface HighlightRunView {
	title: string;
	site: string;
	href: string;
	highlights: HighlightView[];
}

export type AllHighlightsPagerState = "visible" | "hidden";

interface AllHighlightsPager {
	state: AllHighlightsPagerState;
	showingLabel: string;
	pages: readonly ReadlistPageLink[];
	previousHref: string | undefined;
	nextHref: string | undefined;
}

export interface AllHighlightsViewModel {
	state: "list" | "empty";
	isList: boolean;
	isEmpty: boolean;
	countLabel: string;
	runs: HighlightRunView[];
	readlistHref: string;
	pager: AllHighlightsPager;
}

export function allHighlightsPath(page: number): string {
	return page === 1 ? ALL_HIGHLIGHTS_PATH : `${ALL_HIGHLIGHTS_PATH}?page=${page}`;
}

function toHighlightView({ highlight, shown }: ShownHighlight): HighlightView {
	return {
		id: highlight.highlightId,
		state: shown.state,
		quote: shown.quote,
		edited: shown.edited ? t("articleBody.highlightsRail.edited", { quote: highlight.exact }) : undefined,
		note: highlight.note,
		notFound: shown.state === "orphaned",
		highlightedOn: toAbsoluteDate({ iso: highlight.createdAt.toISOString(), locale: currentReaderLocale() }),
	};
}

function toRunView({ article, highlights }: HighlightRun): HighlightRunView {
	return {
		title: article.title,
		site: article.site,
		href: withInternalTracking(readerPermalinkPathInReadlist(article.id, { query: {}, readlist: article.readlist }), {
			source: ALL_HIGHLIGHTS_SOURCE,
			content: "article",
		}),
		highlights: highlights.map(toHighlightView),
	};
}

function toPager(input: {
	runs: readonly HighlightRun[];
	total: number;
	page: number;
	totalPages: number;
}): AllHighlightsPager {
	const { page, total, totalPages } = input;
	const pageHref = (target: { page: number; content: string }): string =>
		withInternalTracking(allHighlightsPath(target.page), { source: ALL_HIGHLIGHTS_SOURCE, content: target.content });
	return {
		state: total > READLIST_PAGE_SIZE ? "visible" : "hidden",
		showingLabel: showingLabel({ rowsOnPage: input.runs.reduce((rows, run) => rows + run.highlights.length, 0), total }),
		pages: buildReadlistPageLinks({
			page,
			totalPages,
			hrefFor: (number) => pageHref({ page: number, content: `page-${number}` }),
		}),
		previousHref: page > 1 ? pageHref({ page: page - 1, content: "previous" }) : undefined,
		nextHref: page < totalPages ? pageHref({ page: page + 1, content: "next" }) : undefined,
	};
}

export function toAllHighlightsViewModel(input: {
	runs: readonly HighlightRun[];
	total: number;
	page: number;
	totalPages: number;
}): AllHighlightsViewModel {
	const isEmpty = input.total === 0;
	return {
		state: isEmpty ? "empty" : "list",
		isList: !isEmpty,
		isEmpty,
		countLabel: tPlural("highlightsPage.count", { count: input.total, formatted: formatTabTotal(input.total) }),
		runs: input.runs.map(toRunView),
		readlistHref: withInternalTracking(READLIST_PATH, { source: ALL_HIGHLIGHTS_SOURCE, content: "empty" }),
		pager: toPager(input),
	};
}
