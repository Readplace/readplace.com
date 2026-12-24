import type { MeteredLegsMode } from "@packages/provider-contracts/article-crawl";
import type { AllocateSavedAt } from "@packages/provider-contracts/article-store";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { PendingCapture } from "@packages/domain/article";
import type { IdentifiedFreshnessResult } from "@packages/provider-contracts/article-freshness";
import type { PersonalPickRequest, SaveAttemptId, SaveProvenance, SaveTrigger, SaveableUrl, SavedArticle } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { DailySaveCharge } from "@packages/provider-contracts/rate-limit";
import type { SaveArticleFromUrl, SaveCrawlPending } from "./save-article-from-url";

interface SaveArticleAtReadlistTopDependencies {
	allocateSavedAt: AllocateSavedAt;
	saveArticleFromUrl: SaveArticleFromUrl;
}

export type SaveArticleAtReadlistTop = (params: {
	userId: UserId;
	url: SaveableUrl;
	freshness: IdentifiedFreshnessResult;
	readlists?: readonly ReadlistSlug[];
	pendingCapture?: PendingCapture;
	dailySaveCharge?: DailySaveCharge;
	provenance: SaveProvenance;
	saveTrigger: SaveTrigger;
	requestedAt?: string;
	personalPickAt?: string;
	personalPickGesture?: PersonalPickRequest;
	bulkSave?: true;
	saveAttemptId: SaveAttemptId;
}) => Promise<{
	saved: SavedArticle;
	canonicalUrl: string;
	createdUserArticle: boolean;
	wroteUserArticle: boolean;
	notFiledInto: readonly ReadlistSlug[];
	resurfacedFromRead: boolean;
	meteredLegs: MeteredLegsMode;
	crawlPending: SaveCrawlPending;
}>;

export function initSaveArticleAtReadlistTop(
	deps: SaveArticleAtReadlistTopDependencies,
): SaveArticleAtReadlistTop {
	return async (params) =>
		deps.saveArticleFromUrl({
			...params,
			savedAt: await deps.allocateSavedAt({ userId: params.userId }),
		});
}
