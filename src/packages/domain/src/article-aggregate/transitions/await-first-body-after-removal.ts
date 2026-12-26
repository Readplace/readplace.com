import { calculateReadTime } from "../../article/estimated-read-time";
import { isPrivateItemUrl } from "../../article/private-item-access";
import { stubMetadataFor } from "../../article/stub-metadata";
import type { Article } from "../article.types";
import type { Effect } from "../effects.types";
import type { AggregateField } from "../storage.types";

export interface AwaitFirstBodyAfterRemovalInput {
	now: string;
	hostname: string;
}

function metadataWithoutTheRemovedCopy(params: { article: Article; hostname: string }): Article["metadata"] {
	const { article, hostname } = params;
	if (!isPrivateItemUrl(article.url)) return { ...stubMetadataFor(hostname), wordCount: 0 };
	return { title: article.metadata.title, siteName: article.metadata.siteName, excerpt: "", wordCount: 0 };
}

export function awaitFirstBodyAfterRemoval(
	article: Article,
	input: AwaitFirstBodyAfterRemovalInput,
): {
	article: Article;
	effects: readonly Effect[];
	writes: readonly AggregateField[];
} {
	const next: Article = {
		...article,
		metadata: metadataWithoutTheRemovedCopy({ article, hostname: input.hostname }),
		estimatedReadTime: calculateReadTime(0),
		freshness: { ...article.freshness, canonicalContentHash: undefined },
		crawl: { kind: "pending", pendingSince: input.now },
		summary: { kind: "pending", pendingSince: input.now },
	};
	return {
		article: next,
		effects: [],
		writes: ["metadata", "freshness", "crawl", "summary"],
	};
}
