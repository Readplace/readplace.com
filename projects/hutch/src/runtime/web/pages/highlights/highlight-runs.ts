import type { Highlight, ReaderArticleHashId, StoredHighlightState } from "@packages/domain/article";
import { storedHighlightState } from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";

export interface HighlightedArticle {
	id: ReaderArticleHashId;
	title: string;
	site: string;
	wordCount: number;
	readlist?: ReadlistSlug;
}

export interface ArticleDetails {
	article: HighlightedArticle;
	contentHash: string | undefined;
}

export interface ShownHighlight {
	highlight: Highlight;
	shown: StoredHighlightState;
}

export interface HighlightRun {
	article: HighlightedArticle;
	highlights: ShownHighlight[];
}

export function newestFirst(highlights: readonly Highlight[]): Highlight[] {
	return [...highlights].sort(
		(a, b) =>
			b.createdAt.getTime() - a.createdAt.getTime() ||
			a.highlightOf.localeCompare(b.highlightOf) ||
			a.orderKey - b.orderKey,
	);
}

export function highlightRuns(input: {
	highlights: readonly Highlight[];
	articles: ReadonlyMap<string, ArticleDetails>;
}): HighlightRun[] {
	const runs: HighlightRun[] = [];
	for (const highlight of input.highlights) {
		const details = input.articles.get(highlight.highlightOf);
		if (details === undefined) continue;
		const { article, contentHash } = details;
		const listed = { highlight, shown: storedHighlightState({ highlight, contentHash }) };
		const current = runs.at(-1);
		if (current?.article.id.value === article.id.value) current.highlights.push(listed);
		else runs.push({ article, highlights: [listed] });
	}
	return runs;
}
