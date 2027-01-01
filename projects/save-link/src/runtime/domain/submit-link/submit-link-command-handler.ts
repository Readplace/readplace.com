import assert from "node:assert";
import type { StagePdfToS3 } from "../article-parser/pdf-page-ocr-invoker.types";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { SaveAttemptId, ValidateSaveableUrl } from "@packages/domain/article";
import { EventEnvelope } from "@packages/domain/event-envelope";
import {
	type AllocateSavedAt,
	ArticlePurgedAfterRequest,
	type AssignSavedArticleToReadlist,
	type SaveArticleAsRequested,
	type SaveReadlistArticleAsRequested,
	type UpdateArticleStatusAcrossReadlists,
} from "@packages/provider-contracts/article-store";
import type { RefreshIdentifiedArticleIfStale } from "@packages/provider-contracts/article-freshness";
import type { RecordInboxArticleQueued } from "@packages/provider-contracts/onboarding-signals";
import type { PublishLinkSaved } from "@packages/provider-contracts/events";
import { isWrapperUrl, prepareNewSaveUrl, SaveProvenanceSchema, stubMetadataFor, calculateReadTime, type SavedBookmark } from "@packages/domain/article";
import type { Logger } from "@packages/logger";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import {
	EmailOutputSavedToAllEvent,
	LinkQueuedEvent,
	LinkQueueFailedEvent,
	QueueEntryCreatedEvent,
	SubmitLinkCommand,
	BookmarkHtmlCaptureBoundEvent,
	BookmarkPdfCaptureBoundEvent,
	TierContentExtractedEvent,
} from "@packages/infra-components";
import type { LogCrawlOutcome, LogParseError } from "@packages/infra-components";
import {
	initFileArticleIntoReadlist,
	initSaveArticleAtReadlistTop,
	initSaveArticleFromUrl,
	type SaveArticleFromUrlDependencies,
} from "@packages/save-article";
import type { CrawlAndFinalizeArticle } from "@packages/finalize-article";
import type { MarkCrawlStage } from "../../domain/crawl-article-state/crawl-stage.types";
import type { PutTierSource } from "@packages/tier-source";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import type { EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import type { AdoptCanonicalIdentity } from "../save-link/adopt-canonical-identity";
import type { UpdateFetchTimestamp } from "../save-link/update-fetch-timestamp-handler";
import { ClassifiedCrawlError, initSaveLinkWork, logRecordFailure } from "../save-link/save-link-work";
import { initCrawlArchiveCapture } from "../save-link/crawl-archive-capture";
import { withRefusedConnectionRetry } from "../save-link/retry-refused-connection";
import { initResolveWrapperTargetOnce, type ResolveWrapperTarget, type VerifyWrapperSource } from "@packages/save-article";
import { initCrawlSaveCandidates } from "../save-link/crawl-save-candidates";
import { SUBMIT_LINK_MAX_RECEIVE_COUNT } from "./max-receive-count";
import type { ResolveSubmitterStanding } from "./resolve-submitter-standing";

class WrapperOriginalUnresolvedError extends Error {
	readonly url: string;

	constructor(url: string) {
		super("The wrapper original could not be resolved");
		this.name = "WrapperOriginalUnresolvedError";
		this.url = url;
	}
}

export type SubmitSourceIdentity = {
	refreshArticleIfStale: RefreshIdentifiedArticleIfStale;
	resolveOriginalUrl: (url: string) => Promise<string>;
	verifyWrapperSource: VerifyWrapperSource;
};

export function initSubmitLinkCommandHandler(deps: {
	validateSaveableUrl: ValidateSaveableUrl;
	saveArticleAsRequested: SaveArticleAsRequested;
	saveReadlistArticleAsRequested: SaveReadlistArticleAsRequested;
	updateArticleStatusAcrossReadlists: UpdateArticleStatusAcrossReadlists;
	assignSavedArticleToReadlist: AssignSavedArticleToReadlist;
	resolveSubmitterStanding: ResolveSubmitterStanding;
	updateArticleStatus: SaveArticleFromUrlDependencies["updateArticleStatus"];
	markCrawlPending: SaveArticleFromUrlDependencies["markCrawlPending"];
	markSummaryPending: SaveArticleFromUrlDependencies["markSummaryPending"];
	publishUpdateFetchTimestamp: SaveArticleFromUrlDependencies["publishUpdateFetchTimestamp"];
	resolveWrapperTarget: ResolveWrapperTarget;
	sourceIdentityFor: (resolveWrapperTarget: ResolveWrapperTarget) => SubmitSourceIdentity;
	allocateSavedAt: AllocateSavedAt;
	recordInboxArticleQueued: RecordInboxArticleQueued;
	pinContentSource: SaveArticleFromUrlDependencies["pinContentSource"];
	crawlAndFinalizeArticle: CrawlAndFinalizeArticle;
	delay: (milliseconds: number) => Promise<unknown>;
	emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported;
	stagePdf: StagePdfToS3;
	putTierSource: PutTierSource;
	updateFetchTimestamp: UpdateFetchTimestamp;
	transitionAndPersist: TransitionAndPersist;
	markCrawlStage: MarkCrawlStage;
	adoptCanonicalIdentity: AdoptCanonicalIdentity;
	isSiteRuleUrl: (url: string) => boolean;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { publishEvent, logger } = deps;
	const logPrefix = "[SubmitLinkCommand]";

	function initRecordCrawls(identity: SubmitSourceIdentity) {
		const { saveLinkWork } = initSaveLinkWork({
			crawlAndFinalizeArticle: deps.crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported: deps.emitSimpleCrawlUnsupported,
			putTierSource: deps.putTierSource,
			publishEvent,
			updateFetchTimestamp: deps.updateFetchTimestamp,
			transitionAndPersist: deps.transitionAndPersist,
			markCrawlStage: deps.markCrawlStage,
			adoptCanonicalIdentity: deps.adoptCanonicalIdentity,
			isSiteRuleUrl: deps.isSiteRuleUrl,
			now: deps.now,
			logger,
			logParseError: deps.logParseError,
			logCrawlOutcome: deps.logCrawlOutcome,
			readTierSnapshot: deps.readTierSnapshot,
			logPrefix,
			resolveOriginalUrl: identity.resolveOriginalUrl,
			stagePdf: deps.stagePdf,
		});

		const crawlArchiveCapture = initCrawlArchiveCapture({
			crawlAndFinalizeArticle: withRefusedConnectionRetry({ crawlAndFinalizeArticle: deps.crawlAndFinalizeArticle, delay: deps.delay, logger }),
			putTierSource: deps.putTierSource,
			readTierSnapshot: deps.readTierSnapshot,
			logCrawlOutcome: deps.logCrawlOutcome,
			publishEvent,
			logger,
			now: deps.now,
			verifyWrapperSource: identity.verifyWrapperSource,
		});

		const crawlSaveCandidates = initCrawlSaveCandidates({ crawlArchiveCapture, saveLinkWork, emitSimpleCrawlUnsupported: deps.emitSimpleCrawlUnsupported, logger, logPrefix });

		async function crawlCapture(link: { url: string; userId: UserId; captureUrl: string; sourceOriginalUrl?: string; saveAttemptId: SaveAttemptId }): Promise<void> {
			const result = await crawlSaveCandidates(link);
			if ("deferredTo" in result) {
				logger.info(`${logPrefix} tier-1 deferred to comprehensive Lambda`, { url: link.url, carriedCandidates: result.carriedCandidates });
				return;
			}
			await publishEvent(TierContentExtractedEvent, {
				url: link.url,
				userId: link.userId,
				saveAttemptId: link.saveAttemptId,
				...result,
				extractedAt: deps.now().toISOString(),
			});
		}

		async function crawlTier1(link: { url: string; userId: UserId; saveAttemptId: SaveAttemptId }): Promise<void> {
			const result = await saveLinkWork(link.url, { userId: link.userId, saveAttemptId: link.saveAttemptId });
			if (typeof result === "object" && "deferred" in result) {
				logger.info(`${logPrefix} tier-1 deferred to comprehensive Lambda`, { url: link.url, unsupportedReason: result.deferred });
				return;
			}
			if (result === "tier-1-terminal") {
				logger.info(`${logPrefix} tier-1 terminal — origin no longer serves the page`, {
					url: link.url,
				});
				return;
			}
			await publishEvent(TierContentExtractedEvent, {
				url: link.url,
				userId: link.userId,
				saveAttemptId: link.saveAttemptId,
				candidates: [result.candidate],
				liveAttempt: { outcome: "body" },
				extractedAt: deps.now().toISOString(),
			});
			logger.info(`${logPrefix} emitted TierContentExtractedEvent`, {
				url: link.url,
				tier: "tier-1",
			});
		}

		return { crawlCapture, crawlTier1 };
	}

	return initSqsRecordHandler({
		definition: SubmitLinkCommand,
		logger,
		failure: {
			report: ({ record, error }) => {
				if (error instanceof WrapperOriginalUnresolvedError) {
					logger.info(`${logPrefix} wrapper original unresolved — retrying`, {
						url: error.url,
						messageId: record.messageId,
						receiveCount: record.receiveCount,
					});
					return;
				}
				logRecordFailure({ logger, logPrefix, record, error });
			},
		},
		malformed: { policy: "retry" },
		handle: async (detail, record) => {
			const { saveAttemptId } = detail;
			assert(
				detail.rawHtml === undefined,
				`${logPrefix} rawHtml (tier-0) submissions have no handler yet`,
			);
			assert("userId" in detail, `${logPrefix} anonymous submissions have no handler yet`);
			const { userId } = detail;
			const requestedAt = new Date(detail.requestedAt ?? detail.personalPickAt ?? EventEnvelope.parse(JSON.parse(record.body)).time);
			const identity = deps.sourceIdentityFor(initResolveWrapperTargetOnce(deps.resolveWrapperTarget));
			const { crawlCapture, crawlTier1 } = initRecordCrawls(identity);
			const provenance = SaveProvenanceSchema.parse(detail.provenance);
			const readlist = ReadlistSlugSchema.parse(detail.readlist);

			const validation = deps.validateSaveableUrl(detail.url);
			assert(
				validation.status === "SUCCESS",
				`${logPrefix} url is not saveable: ${detail.url}`,
			);
			const url = prepareNewSaveUrl(validation.url);
			const receiveCount = record.receiveCount;
			const refusal = {
				messageId: record.messageId,
				requestedAt: requestedAt.toISOString(),
				receiveCount,
				saveAttemptId,
				userId,
			};
			const refuse = async (reason: "purged-after-request") => {
				logger.warn(`${logPrefix} save refused`, { ...refusal, reason, url: detail.url });
				await publishEvent(LinkQueueFailedEvent, { url: detail.url, userId, reason, receiveCount });
			};

			const standing = await deps.resolveSubmitterStanding(userId);
			if (standing === "account-gone") {
				assert(receiveCount >= SUBMIT_LINK_MAX_RECEIVE_COUNT, "The submitter's account is not live");
				logger.warn(`${logPrefix} save refused`, { ...refusal, reason: standing });
				return;
			}

			const bookmark: SavedBookmark = { submittedUrl: url, status: "pending", attemptId: saveAttemptId };
			const privateSave = detail.bookmarkCommitted || isWrapperUrl(url);
			const writeBookmark = async (status: SavedBookmark["status"]) => deps.saveArticleAsRequested({
				userId, url, provenance, requestedAt, saveTrigger: detail.saveTrigger, savedAt: requestedAt,
				metadata: { ...stubMetadataFor(new URL(url).hostname), wordCount: 0 }, estimatedReadTime: calculateReadTime(0),
				bookmark: { ...bookmark, status }, readlists: [readlist], bulkSave: detail.bulkSave,
				personalPick: detail.personalPickGesture ?? (detail.personalPickAt ? { requestedAt: detail.personalPickAt, attemptId: saveAttemptId } : undefined),
			});
			const enrichment: Parameters<PublishLinkSaved>[0][] = [];
			const saveArticleFromUrl = initSaveArticleFromUrl({
				saveArticle: (params) => deps.saveArticleAsRequested({ ...params, requestedAt, ...(privateSave && { resolvingBookmark: bookmark }) }),
				updateArticleStatus: deps.updateArticleStatus,
				markCrawlPending: deps.markCrawlPending,
				markSummaryPending: deps.markSummaryPending,
				publishUpdateFetchTimestamp: deps.publishUpdateFetchTimestamp,
				pinContentSource: deps.pinContentSource,
				publishLinkSaved: async (params) => {
					enrichment.push(params);
				},
				publishLinkQueued: async (params) => {
					if (!privateSave) await deps.publishEvent(LinkQueuedEvent, params);
				},
				publishQueueEntryCreated: (params) =>
					deps.publishEvent(QueueEntryCreatedEvent, params),
			});

			const saveArticleAtReadlistTop = initSaveArticleAtReadlistTop({
				allocateSavedAt: deps.allocateSavedAt,
				saveArticleFromUrl,
			});
			const fileArticleIntoReadlist = initFileArticleIntoReadlist({
				allocateSavedAt: deps.allocateSavedAt,
				saveReadlistArticle: (params) => deps.saveReadlistArticleAsRequested({ ...params, requestedAt }),
				updateArticleStatusAcrossReadlists: deps.updateArticleStatusAcrossReadlists,
			});
			try {
				if (privateSave && !detail.bookmarkCommitted) {
					const accepted = await writeBookmark("pending");
					if (accepted.wroteUserArticle) await publishEvent(LinkQueuedEvent, { url, userId });
				}
				const freshness = await identity.refreshArticleIfStale({ url, requester: { account: userId } });
				if (freshness.action === "unresolved") {
					if (!privateSave) await writeBookmark("pending");
					if (!detail.recovery && receiveCount < SUBMIT_LINK_MAX_RECEIVE_COUNT) throw new WrapperOriginalUnresolvedError(url);
					await writeBookmark("exhausted");
					logger.warn(`${logPrefix} wrapper original unresolved on the final receive — bookmark retained`, { saveAttemptId });
					if (detail.emailOutput) await publishEvent(EmailOutputSavedToAllEvent, { userId, ...detail.emailOutput });
					return;
				}
				const { saved, canonicalUrl, meteredLegs, crawlPending } = await saveArticleAtReadlistTop({
					userId,
					url,
					freshness,
					provenance,
					saveTrigger: detail.saveTrigger,
					personalPickAt: detail.personalPickAt,
					personalPickGesture: detail.personalPickGesture,
					bulkSave: detail.bulkSave,
					saveAttemptId,
				});
				if (detail.pendingCapture) {
					const capture = {
						url: canonicalUrl, sourceUrl: url, pendingUrl: url, sourceOriginalUrl: freshness.identity.originalUrl,
						saveAttemptId, userId, title: detail.pendingCapture.title,
					};
					if (detail.pendingCapture.mediaType === "text/html") {
						await publishEvent(BookmarkHtmlCaptureBoundEvent, { ...capture, captureTrigger: detail.pendingCapture.captureTrigger });
					} else await publishEvent(BookmarkPdfCaptureBoundEvent, capture);
				}
				logger.info(`${logPrefix} saved`, {
					url: canonicalUrl,
					saveTrigger: detail.saveTrigger,
					freshness: freshness.action,
					meteredLegs,
					contentSource: freshness.identity.contentSourceUrl !== undefined,
					crawlPending,
				});
				if ("emailOutput" in detail && detail.emailOutput !== undefined) {
					await publishEvent(EmailOutputSavedToAllEvent, { userId, ...detail.emailOutput });
				}
				if (!privateSave && readlist !== DEFAULT_READLIST_SLUG && saved.status === "read") {
					await deps.assignSavedArticleToReadlist({
						userId,
						readlist,
						from: DEFAULT_READLIST_SLUG,
						url: saved.url,
						savedAt: await deps.allocateSavedAt({ userId }),
					});
				} else if (!privateSave && readlist !== DEFAULT_READLIST_SLUG) {
					await fileArticleIntoReadlist({ userId, readlist, article: saved, provenance });
				}
			} catch (error) {
				if (!(error instanceof ArticlePurgedAfterRequest)) throw error;
				if (privateSave) {
					try {
						await writeBookmark("exhausted");
					} catch (settlementError) {
						if (!(settlementError instanceof ArticlePurgedAfterRequest)) throw settlementError;
					}
				} else await refuse("purged-after-request");
				return;
			}

			if (provenance.kind === "email") {
				try {
					await deps.recordInboxArticleQueued({ userId });
				} catch (error) {
					logger.warn(`${logPrefix} inbox onboarding stamp failed — continuing`, {
						url,
						error: String(error),
					});
				}
			}

			for (const link of enrichment) {
				try {
					if (link.captureUrl !== undefined) await crawlCapture({ ...link, captureUrl: link.captureUrl });
					else await crawlTier1(link);
				} catch (error) {
					const classified = error instanceof ClassifiedCrawlError;
					if (!classified && receiveCount < SUBMIT_LINK_MAX_RECEIVE_COUNT) throw error;
					logger.warn(`${logPrefix} tier-1 crawl failed — terminalising in-process`, {
						url: link.url,
						error: String(error),
					});
					await deps.transitionAndPersist(markCrawlExhausted, {
						url: link.url,
						input: {
							reason: classified ? error.crawlFailureReason : { kind: "exhausted-retries", receiveCount },
							receiveCount,
							saveAttemptId: link.saveAttemptId,
						},
					});
				}
			}
		},
	});
}
