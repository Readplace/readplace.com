import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	type AggregateField,
	type Article,
	type ArticleStore,
	ArticleChangedSinceLoadError,
	SelectionSnapshotChangedError,
	isCanonicalCandidateRevoked,
	ownedResolutionOnViewClaim,
} from "@packages/domain/article-aggregate";

interface SavedCall {
	article: Article;
	writes: readonly AggregateField[];
}

/**
 * In-memory ArticleStore for tests. Stores aggregates keyed on the normalized
 * URL (the same key the production DynamoDB store uses) so a `save({url:
 * "https://example.com/a?utm=x"})` followed by `load("https://example.com/a")`
 * reads the same row — mirroring DynamoDB's normalization at the boundary.
 */
export function initInMemoryArticleStore(): ArticleStore & {
	seed: (article: Article) => void;
	savedCalls: readonly SavedCall[];
} {
	const rows = new Map<string, Article>();
	const savedCalls: SavedCall[] = [];

	function key(url: string): string {
		return ArticleResourceUniqueId.parse(url).value;
	}

	const store: ArticleStore = {
		load: async (url) => {
			const stored = rows.get(key(url));
			if (!stored) return undefined;
			return { ...stored, url };
		},
		save: async ({ article, writes, canonicalCommit, selectionExpected, unpublishedExpected, operatorRecrawlExpected, resolutionClaimExpected }) => {
			const current = rows.get(key(article.url));
			const expected = canonicalCommit === undefined ? selectionExpected : { snapshot: canonicalCommit.expected };
			const guarded = unpublishedExpected !== undefined || operatorRecrawlExpected !== undefined || resolutionClaimExpected !== undefined;
			if ((expected !== undefined || guarded) && current?.purgedAt !== undefined) return;
			const selection = current?.contentSelection;
			if (unpublishedExpected !== undefined) {
				const sameCanonical = selection?.candidateId === unpublishedExpected.snapshot?.candidateId && selection?.contentLocation === unpublishedExpected.snapshot?.contentLocation;
				if (current?.crawl.kind === "ready" || !sameCanonical) throw new ArticleChangedSinceLoadError();
			}
			if (operatorRecrawlExpected !== undefined && current?.operatorRecrawl?.attemptId !== operatorRecrawlExpected) throw new ArticleChangedSinceLoadError();
			if (resolutionClaimExpected !== undefined && (current === undefined || ownedResolutionOnViewClaim(current) !== resolutionClaimExpected)) throw new ArticleChangedSinceLoadError();
			if (expected?.scope === "canonical-content") {
				if (isCanonicalCandidateRevoked(selection)) throw new SelectionSnapshotChangedError("candidate-revoked");
				const sameCanonical = selection?.candidateId === expected.snapshot?.candidateId && selection?.contentLocation === expected.snapshot?.contentLocation;
				if (!sameCanonical) throw new SelectionSnapshotChangedError("canonical-content-changed");
			} else if (expected !== undefined) {
				if (canonicalCommit !== undefined && selection?.revokedCandidateIds?.includes(canonicalCommit.candidateId)) throw new SelectionSnapshotChangedError("candidate-revoked");
				for (const field of ["revision", "contentLocation", "displayUrl", "contentSourceUrl", "sourceOriginalUrl"] as const) {
					if (selection?.[field] !== expected.snapshot?.[field]) throw new SelectionSnapshotChangedError("selection-changed");
				}
			}
			if (canonicalCommit !== undefined) {
				article = { ...article, contentSelection: {
					...current?.contentSelection,
					revision: (current?.contentSelection?.revision ?? 0) + 1,
					contentLocation: canonicalCommit.contentLocation,
					candidateId: canonicalCommit.candidateId,
					tier: canonicalCommit.tier,
				} };
			}
			savedCalls.push({ article, writes });
			rows.set(key(article.url), article);
		},
	};

	return {
		...store,
		seed: (article) => {
			rows.set(key(article.url), article);
		},
		savedCalls,
	};
}
