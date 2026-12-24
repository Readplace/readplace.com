import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { calculateReadTime, isNonArticleHost, stubMetadataFor, isArchiveHost } from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { PendingCapture } from "@packages/domain/article";
import type { IdentifiedFreshnessResult, ResolvedFreshnessResult } from "@packages/provider-contracts/article-freshness";
import type { CrawlPendingMark, MarkCrawlPending, MeteredLegsMode } from "@packages/provider-contracts/article-crawl";
import type { MarkSummaryPending } from "@packages/provider-contracts/article-summary";
import type { PinContentSource, SaveArticle, UpdateArticleStatus, WrapperSourceBinding } from "@packages/provider-contracts/article-store";
import type {
	PublishLinkQueued,
	PublishSubmitLink,
	PublishLinkSaved,
	PublishQueueEntryCreated,
} from "@packages/provider-contracts/events";
import type { PublishUpdateFetchTimestamp } from "@packages/provider-contracts/events";
import type { UserId } from "@packages/domain/user";
import type { DailySaveCharge } from "@packages/provider-contracts/rate-limit";
import type { PersonalPickRequest, SaveAttemptId, SaveProvenance, SaveTrigger, SaveableUrl, SavedArticle } from "@packages/domain/article";

export interface SaveArticleFromUrlDependencies {
	saveArticle: SaveArticle;
	publishSubmitLink?: PublishSubmitLink;
	logError?: (message: string, error?: Error) => void;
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
	notFiledInto: readonly ReadlistSlug[];
	resurfacedFromRead: boolean;
};

async function markUnreadIfRead(
	saveTrigger: SaveTrigger,
	updateArticleStatus: UpdateArticleStatus,
	result: Omit<SaveOutcome, "resurfacedFromRead">,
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
	savedAt: Date;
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

async function saveByFreshness(
	deps: SaveArticleFromUrlDependencies,
	params: {
		userId: UserId;
		url: string;
		source?: WrapperSourceBinding;
		saveAttemptId: SaveAttemptId;
		freshness: ResolvedFreshnessResult;
		written: SaveOutcome;
		resurfacesEarlierSaves: boolean;
		meteredLegs: MeteredLegsMode;
	},
): Promise<SaveOutcome & { crawlPending: SaveCrawlPending }> {
	const { userId, url, source, saveAttemptId, freshness, written, resurfacesEarlierSaves, meteredLegs } = params;

	if (source !== undefined && isArchiveHost(source.contentSourceUrl)) {
		await deps.pinContentSource({ articleUrl: url, ...source });
	}

	if (freshness.action === "new") {
		if (isNonArticleHost(url)) {
			return { ...written, crawlPending: notAttempted };
		}
		const crawlPending = await deps.markCrawlPending({ url, measured: resurfacesEarlierSaves, meteredLegs });
		await deps.markSummaryPending({ url });
		await Promise.all([
			deps.publishUpdateFetchTimestamp({
				url,
				contentFetchedAt: new Date().toISOString(),
			}),
			deps.publishLinkSaved({ url, userId, saveAttemptId, captureUrl: source?.contentSourceUrl, sourceOriginalUrl: source?.sourceOriginalUrl }),
		]);
		return { ...written, crawlPending };
	}

	if (source === undefined && freshness.action === "refreshed" && freshness.article.article.content) {
		await deps.markSummaryPending({ url });
		await deps.publishLinkSaved({ url, userId, saveAttemptId });
	}

	if (source !== undefined) {
		await deps.publishLinkSaved({ url, userId, captureUrl: source.contentSourceUrl, sourceOriginalUrl: source.sourceOriginalUrl, saveAttemptId });
	}

	return { ...written, crawlPending: notAttempted };
}

const storedSaveTrigger = (save: { provenance: SaveProvenance; saveTrigger: SaveTrigger }): SaveTrigger =>
	save.provenance.kind === "import" ? "manual" : save.saveTrigger;

export function initSaveBookmark(
	deps: Pick<SaveArticleFromUrlDependencies, "saveArticle" | "publishSubmitLink" | "logError" | "updateArticleStatus" | "publishLinkQueued">,
): (params: Omit<Parameters<SaveArticleFromUrl>[0], "freshness">) => ReturnType<SaveArticleFromUrl> {
	return async (params) => {
		const { url, userId, provenance, saveTrigger, saveAttemptId, savedAt, personalPickAt, personalPickGesture } = params;
		const requestedAt = params.requestedAt ?? personalPickAt ?? savedAt.toISOString();
		const submission: Parameters<PublishSubmitLink>[0] = {
			url, userId, provenance, saveTrigger, saveAttemptId, requestedAt,
			personalPickAt, personalPickGesture, bulkSave: params.bulkSave,
			readlist: DEFAULT_READLIST_SLUG,
			bookmarkCommitted: true,
			pendingCapture: params.pendingCapture,
		};
		const written = await deps.saveArticle({
			...(params.dailySaveCharge && { dailySaveCharge: params.dailySaveCharge }),
			userId, url, provenance, savedAt, requestedAt: new Date(requestedAt),
			saveTrigger: storedSaveTrigger(params),
			personalPick: personalPickAt === undefined ? undefined : personalPickGesture ?? { requestedAt: personalPickAt, attemptId: saveAttemptId },
			bulkSave: provenance.kind === "import" ? true : params.bulkSave,
			metadata: { ...stubMetadataFor(new URL(url).hostname), wordCount: 0 },
			estimatedReadTime: calculateReadTime(0),
			bookmark: { submittedUrl: url, attemptId: saveAttemptId, status: "pending" },
			readlists: params.readlists,
			submission,
		});
		const result = await markUnreadIfRead(saveTrigger, deps.updateArticleStatus, written);
		const dispatch = written.dispatchStored === undefined ? written.wroteUserArticle : !written.dispatchStored;
		if (dispatch) {
			try {
				await deps.publishSubmitLink?.(submission);
			} catch (error) {
				deps.logError?.("Saved bookmark awaits submission", error instanceof Error ? error : undefined);
			}
		}
		try {
			await deps.publishLinkQueued({ url, userId });
		} catch (error) {
			deps.logError?.("Saved bookmark notification failed", error instanceof Error ? error : undefined);
		}
		return { ...result, canonicalUrl: url, meteredLegs: saveTrigger === "automatic" ? "deferred" : "run", crawlPending: notAttempted };
	};
}

export function initSaveArticleFromUrl(
	deps: SaveArticleFromUrlDependencies,
): SaveArticleFromUrl {
	const saveBookmark = initSaveBookmark(deps);
	return async (params) => {
		if (params.freshness.action === "unresolved") return saveBookmark(params);
		const { identity } = params.freshness;
		const { url } = identity;
		const source =
			identity.contentSourceUrl === undefined
				? undefined
				: { contentSourceUrl: identity.contentSourceUrl, sourceOriginalUrl: identity.sourceOriginalUrl };
		const bulkSave = params.bulkSave === true || params.provenance.kind === "import";
		const written = await deps.saveArticle({
			...(params.dailySaveCharge && { dailySaveCharge: params.dailySaveCharge }),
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
		const accepted = await markUnreadIfRead(params.saveTrigger, deps.updateArticleStatus, written);
		const resurfacesEarlierSaves = written.createdUserArticle && params.saveTrigger === "manual";
		const meteredLegs: MeteredLegsMode =
			params.saveTrigger === "automatic" && (source === undefined || !isArchiveHost(source.contentSourceUrl)) ? "deferred" : "run";
		const freshness = params.freshness;
		const enrich = async () => {
			if (freshness.action === "skip") await freshness.afterSave?.();
			return saveByFreshness(deps, {
				userId: params.userId,
				url,
				source,
				saveAttemptId: params.saveAttemptId,
				freshness,
				written: accepted,
				resurfacesEarlierSaves,
				meteredLegs,
			});
		};
		const report = (error: unknown) => {
			if (!deps.logError) throw error;
			deps.logError("Article saved, background request failed", error instanceof Error ? error : undefined);
		};
		const result = await enrich().catch(error => {
			report(error);
			return { ...accepted, crawlPending: notAttempted };
		});
		// The row is committed, so the save is accepted on every freshness branch —
		// including the skip that publishes no LinkSaved. Carries the submitted URL,
		// not the canonical one a consumer never saw.
		await deps.publishLinkQueued({ url: params.url, userId: params.userId }).catch(report);
		if (resurfacesEarlierSaves) {
			await deps.publishQueueEntryCreated({ url, userId: params.userId }).catch(report);
		}
		return { ...result, canonicalUrl: url, meteredLegs };
	};
}
