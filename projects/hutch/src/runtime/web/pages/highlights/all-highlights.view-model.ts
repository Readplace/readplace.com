import { hutchReader } from "@packages/translations/hutch-reader";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { type LocalTime, toAbsoluteDate, withInternalTracking } from "@packages/web-shell";
import { readerPermalinkPathInReadlist } from "../readlist/owner-reader-link";
import { formatTabTotal } from "../readlist/readlist-tab-total.component";
import { READLIST_PATH } from "../readlist/readlist.url";
import type { HighlightRun, ShownHighlight } from "./highlight-runs";

const { t, tPlural } = readerTranslator(hutchReader);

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

export interface AllHighlightsViewModel {
	state: "list" | "empty";
	isList: boolean;
	isEmpty: boolean;
	countLabel: string;
	runs: HighlightRunView[];
	readlistHref: string;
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

export function toAllHighlightsViewModel(input: {
	runs: readonly HighlightRun[];
	total: number;
}): AllHighlightsViewModel {
	const isEmpty = input.total === 0;
	return {
		state: isEmpty ? "empty" : "list",
		isList: !isEmpty,
		isEmpty,
		countLabel: tPlural("highlightsPage.count", { count: input.total, formatted: formatTabTotal(input.total) }),
		runs: input.runs.map(toRunView),
		readlistHref: withInternalTracking(READLIST_PATH, { source: ALL_HIGHLIGHTS_SOURCE, content: "empty" }),
	};
}
