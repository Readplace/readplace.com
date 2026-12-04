import type { SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "./article.types";
import type { CanonicalCommit, ContentSelectionSnapshot, SelectionExpected } from "./content-selection.types";

/* Scopes the aggregate save so concurrent inline writers on untouched axes are not clobbered. */
export type AggregateField =
	| "metadata"
	| "freshness"
	| "summary"
	| "crawl"
	| "summaryAutoHeal"
	| "readerAvailability"
	| "operatorRecrawl";

export type LoadArticle = (url: string) => Promise<Article | undefined>;
export type SaveArticle = (params: {
	article: Article;
	writes: readonly AggregateField[];
	canonicalCommit?: CanonicalCommit;
	selectionExpected?: SelectionExpected;
	unpublishedExpected?: { snapshot: ContentSelectionSnapshot | undefined };
	operatorRecrawlExpected?: SaveAttemptId;
	resolutionClaimExpected?: string;
}) => Promise<void>;

export interface ArticleStore {
	load: LoadArticle;
	save: SaveArticle;
}
