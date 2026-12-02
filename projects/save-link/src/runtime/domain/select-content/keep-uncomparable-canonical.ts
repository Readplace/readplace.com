import type { SaveAttemptId } from "@packages/domain/article";
import type { AggregateField, Article, ArticleFreshness, AttemptEndingResult, Effect } from "@packages/domain/article-aggregate";

type KeptCanonicalInput = { saveAttemptId: SaveAttemptId } & (
	| { mode: "save" | "recrawl" }
	| { mode: "refresh"; refreshed: Omit<ArticleFreshness, "canonicalContentHash"> }
);

function completionOf(article: Article, mode: "save" | "recrawl"): Effect {
	return mode === "save" ? { kind: "publish-crawl-article-completed", url: article.url } : { kind: "publish-recrawl-completed", url: article.url };
}

export function keepUncomparableCanonical(article: Article, input: KeptCanonicalInput): AttemptEndingResult {
	const attempt = { saveAttemptId: input.saveAttemptId, outcome: { kind: "kept", comparison: "uncomparable" } } as const;
	if (input.mode === "refresh") {
		const healed = article.crawl.kind === "failed";
		const writes: AggregateField[] = healed ? ["freshness", "crawl"] : ["freshness"];
		return {
			article: {
				...article,
				crawl: healed ? { kind: "ready" } : article.crawl,
				freshness: {
					etag: input.refreshed.etag,
					lastModified: input.refreshed.lastModified,
					contentFetchedAt: input.refreshed.contentFetchedAt,
					bodyHash: input.refreshed.bodyHash,
					canonicalContentHash: article.freshness.canonicalContentHash,
				},
			},
			effects: [],
			writes,
			attempt,
		};
	}
	return {
		article: { ...article, crawl: { kind: "ready" } },
		effects: [completionOf(article, input.mode)],
		writes: article.crawl.kind === "ready" ? [] : ["crawl"],
		attempt,
	};
}
