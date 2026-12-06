import { calculateReadTime, isNonArticleHost, stubMetadataFor, isArchiveHost } from "@packages/domain/article";
import type { ResolvedFreshnessResult } from "@packages/provider-contracts/article-freshness";
import type { CrawlPendingMark, MarkCrawlPending, MeteredLegsMode } from "@packages/provider-contracts/article-crawl";
import type { MarkSummaryPending } from "@packages/provider-contracts/article-summary";
import type { PinContentSource, SaveArticle, UpdateArticleStatus, WrapperSourceBinding } from "@packages/provider-contracts/article-store";
import type {
	PublishLinkQueued,
	PublishLinkSaved,
	PublishQueueEntryCreated,
} from "@packages/provider-contracts/events";
import type { PublishUpdateFetchTimestamp } from "@packages/provider-contracts/events";
import type { UserId } from "@packages/domain/user";
import type { PersonalPickRequest, SaveAttemptId, SaveProvenance, SaveTrigger, SaveableUrl, SavedArticle } from "@packages/domain/article";

export interface SaveArticleFromUrlDependencies {
	saveArticle: SaveArticle;
	updateArticleStatus: UpdateArticleStatus;
	markCrawlPending: MarkCrawlPending;
	markSummaryPending: MarkSummaryPending;
	pinContentSource: PinContentSource;
	publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp;
	publishLinkSaved: PublishLinkSaved;
	publishLinkQueued: PublishLinkQueued;
	publishQueueEntryCreated: PublishQueueEntryCreated;
}

export type SaveCrawlPending = CrawlPendingMark | { kind: "not-attempted" };

const notAttempted: SaveCrawlPending = { kind: "not-attempted" };

type SaveOutcome = {
	saved: SavedArticle;
	createdUserArticle: boolean;
	wroteUserArticle: boolean;
	resurfacedFromRead: boolean;
};

async function markUnreadIfRead(
	saveTrigger: SaveTrigger,
	updateArticleStatus: UpdateArticleStatus,
	result: { saved: SavedArticle; createdUserArticle: boolean; wroteUserArticle: boolean },
): Promise<SaveOutcome> {
	if (saveTrigger === "manual" && result.wroteUserArticle && result.saved.status === "read") {
		const { savedAt, readAt, statusRevision } = result.saved;
		const updated = await updateArticleStatus(result.saved.id, result.saved.userId, "unread", { savedAt, readAt, statusRevision });
		return {
			...result,
			saved: updated ?? result.saved,
			resurfacedFromRead: updated?.status === "unread",
		};
	}
	return { ...result, resurfacedFromRead: false };
}

export type SaveArticleFromUrl = (params: {
	userId: UserId;
	url: SaveableUrl;
	freshness: ResolvedFreshnessResult;
	provenance: SaveProvenance;
	saveTrigger: SaveTrigger;
	requestedAt?: string;
	personalPickAt?: string;
	personalPickGesture?: PersonalPickRequest;
	bulkSave?: true;
	savedAt: Date;
	saveAttemptId: SaveAttemptId;
}) => Promise<{
	saved: SavedArticle;
	canonicalUrl: string;
	createdUserArticle: boolean;
	wroteUserArticle: boolean;
	resurfacedFromRead: boolean;
	meteredLegs: MeteredLegsMode;
	crawlPending: SaveCrawlPending;
}>;

async function saveByFreshness(
	deps: SaveArticleFromUrlDependencies,
	params: {
		userId: UserId;
		url: string;
		source?: WrapperSourceBinding;
		saveAttemptId: SaveAttemptId;
		freshness: ResolvedFreshnessResult;
		written: { saved: SavedArticle; createdUserArticle: boolean; wroteUserArticle: boolean };
		resurfacesEarlierSaves: boolean;
		saveTrigger: SaveTrigger;
		meteredLegs: MeteredLegsMode;
	},
): Promise<SaveOutcome & { crawlPending: SaveCrawlPending }> {
	const { userId, url, source, saveAttemptId, freshness, written, resurfacesEarlierSaves, meteredLegs } = params;

	if (source !== undefined && isArchiveHost(source.contentSourceUrl)) {
		await deps.pinContentSource({ articleUrl: url, ...source });
	}

	if (freshness.action === "new") {
		if (isNonArticleHost(url)) {
			return { ...(await markUnreadIfRead(params.saveTrigger, deps.updateArticleStatus, written)), crawlPending: notAttempted };
		}
		const crawlPending = await deps.markCrawlPending({ url, measured: resurfacesEarlierSaves, meteredLegs });
		await deps.markSummaryPending({ url });
		const [outcome] = await Promise.all([
			markUnreadIfRead(params.saveTrigger, deps.updateArticleStatus, written),
			deps.publishUpdateFetchTimestamp({
				url,
				contentFetchedAt: new Date().toISOString(),
			}),
			deps.publishLinkSaved({ url, userId, saveAttemptId, captureUrl: source?.contentSourceUrl, sourceOriginalUrl: source?.sourceOriginalUrl }),
		]);
		return { ...outcome, crawlPending };
	}

	if (source === undefined && freshness.action === "refreshed" && freshness.article.article.content) {
		await deps.markSummaryPending({ url });
		await deps.publishLinkSaved({ url, userId, saveAttemptId });
	}

	if (source !== undefined) {
		await deps.publishLinkSaved({ url, userId, captureUrl: source.contentSourceUrl, sourceOriginalUrl: source.sourceOriginalUrl, saveAttemptId });
	}

	return { ...(await markUnreadIfRead(params.saveTrigger, deps.updateArticleStatus, written)), crawlPending: notAttempted };
}

const storedSaveTrigger = (save: { provenance: SaveProvenance; saveTrigger: SaveTrigger }): SaveTrigger =>
	save.provenance.kind === "import" ? "manual" : save.saveTrigger;

export function initSaveArticleFromUrl(
	deps: SaveArticleFromUrlDependencies,
): SaveArticleFromUrl {
	return async (params) => {
		const { identity } = params.freshness;
		const { url } = identity;
		const source =
			identity.contentSourceUrl === undefined
				? undefined
				: { contentSourceUrl: identity.contentSourceUrl, sourceOriginalUrl: identity.sourceOriginalUrl };
		const bulkSave = params.bulkSave === true || params.provenance.kind === "import";
		const written = await deps.saveArticle({
			userId: params.userId,
			url,
			metadata:
				params.freshness.action === "new"
					? { ...stubMetadataFor(new URL(url).hostname), wordCount: 0 }
					: { title: "", siteName: "", excerpt: "", wordCount: 0 },
			estimatedReadTime: calculateReadTime(0),
			provenance: params.provenance,
			savedAt: params.savedAt,
			saveTrigger: storedSaveTrigger(params),
			...(params.requestedAt ? { requestedAt: new Date(params.requestedAt) } : {}),
			...(bulkSave ? { bulkSave: true as const } : {}),
			...(params.personalPickAt === undefined ? {} : { personalPick: params.personalPickGesture ?? { requestedAt: params.personalPickAt, attemptId: params.saveAttemptId } }),
		});
		const resurfacesEarlierSaves = written.createdUserArticle && params.saveTrigger === "manual";
		const meteredLegs: MeteredLegsMode =
			params.saveTrigger === "automatic" && (source === undefined || !isArchiveHost(source.contentSourceUrl)) ? "deferred" : "run";
		const result = await saveByFreshness(deps, {
			userId: params.userId,
			url,
			source,
			saveAttemptId: params.saveAttemptId,
			freshness: params.freshness,
			written,
			saveTrigger: params.saveTrigger,
			resurfacesEarlierSaves,
			meteredLegs,
		});
		// The row is committed, so the save is accepted on every freshness branch —
		// including the skip that publishes no LinkSaved. Carries the submitted URL,
		// not the canonical one a consumer never saw.
		await deps.publishLinkQueued({ url: params.url, userId: params.userId });
		if (resurfacesEarlierSaves) {
			await deps.publishQueueEntryCreated({ url, userId: params.userId });
		}
		return { ...result, canonicalUrl: url, meteredLegs };
	};
}
