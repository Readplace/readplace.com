import type { CrawlFailureReason } from "@packages/article-state-types";
import type { Article } from "../article.types";
import type { TransitionResult } from "../settle-crawl-attempt";

export interface SettleIgnoredPrivateClaimInput {
	claimedAt: string;
}

const PRIVATE_DESTINATION: CrawlFailureReason = { kind: "fetch-failed", detail: "private-destination" };

export function ownedResolutionOnViewClaim(article: Article): string | undefined {
	const { crawl, summary, resolutionOnViewClaimedAt } = article;
	if (crawl.kind !== "pending" || summary.kind !== "pending") return undefined;
	if (crawl.pendingSince !== resolutionOnViewClaimedAt || summary.pendingSince !== resolutionOnViewClaimedAt) return undefined;
	return resolutionOnViewClaimedAt;
}

export function settleIgnoredPrivateClaim(article: Article, input: SettleIgnoredPrivateClaimInput): TransitionResult {
	if (ownedResolutionOnViewClaim(article) !== input.claimedAt) return { article, effects: [], writes: [] };
	return {
		article: {
			...article,
			crawl: { kind: "failed", reason: PRIVATE_DESTINATION },
			summary: { kind: "failed", reason: { kind: "crawl-failed" } },
		},
		effects: [],
		writes: ["crawl", "summary"],
		resolutionClaimExpected: input.claimedAt,
		attempt: { saveAttemptId: undefined, outcome: { kind: "failed", reason: PRIVATE_DESTINATION }, withdrawal: "unless-published" },
	};
}
