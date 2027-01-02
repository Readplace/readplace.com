import { bulkArticleRoutes } from "./bulk-articles.page";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import type { ReaderArticleHashId } from "@packages/domain/article";
import { UnreadCheckRunIdSchema } from "@packages/domain/readlist";
import type { Request, Router } from "express";
import express from "express";
import { keepAppSurface } from "@packages/web-shell";
import { initMapSenderToReadlist } from "../../../domain/gmail/resolve-readlist-mapping";
import { initStartGmailDiscovery } from "../integrations/gmail-discovery-start";
import { initSubmitNewsletterSenders } from "../integrations/gmail-submit-newsletter-senders";
import { initReadlistGmailSenders } from "./readlist-gmail-senders.page";
import { initReadReadlistGmailSources, initSaveReadlistGmailSenders } from "./readlist-gmail-senders.save";
import { initReadlistPreferencesRoutes } from "./readlist-preferences.page";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { initReadlistShared } from "./readlist-shared";
import { initReaderPageRoutes } from "./reader-page.page";
import { initSaveRefusalTrackingRoutes } from "./save-refusal-tracking.page";
import { initReadlistListingRoutes } from "./readlist-listing.page";
import { initReadlistSaveRoutes } from "./readlist-save.page";
import { initReadlistQueueRoutes } from "./readlist-queues.page";
import { initReaderPanelRoutes } from "./reader-panels.page";
import { initHighlightLanding } from "./highlight-landing";
import { initHighlightNoteRoutes } from "./highlight-note.page";
import { initHighlightRoutes } from "./highlights.page";
import { initReadingPlaceRoutes } from "./reading-place.page";
import { initReadlistCardRoutes } from "./readlist-card.page";
import { initBuildArticleEpub } from "../../shared/epub/article-epub";

export function initReadlistRoutes(deps: ReadlistDependencies): Router {
	const router = express.Router();
	const shared = initReadlistShared(deps);
	const { findNonEmptyReadlists, resolveOnboardingSignals } = shared;
	const buildArticleEpub = initBuildArticleEpub({
		readArticleImage: deps.readArticleImage,
		logError: deps.logError,
		now: deps.now,
	});

	const readerPage = initReaderPageRoutes(
		{
			findArticleUrlById: deps.findArticleUrlById,
			findArticleByUrl: deps.findArticleByUrl,
			findItemOwner: deps.findItemOwner,
			presignMediaImage: deps.presignMediaImage,
			presignEnclosure: deps.presignEnclosure,
			findArticleById: deps.findArticleById,
			listUserSavesForUrl: deps.listUserSavesForUrl,
			appOrigin: deps.appOrigin,
			listIssueLinks: deps.listIssueLinks,
			findIssueLinkSaveStates: deps.findIssueLinkSaveStates,
			dualAuth: deps.dualAuth,
			listReadlistDefinitions: deps.listReadlistDefinitions,
			getOnboardingSignals: deps.getOnboardingSignals,
			now: deps.now,
			findRelatedArticles: deps.findRelatedArticles,
			logError: deps.logError,
			findPastReads: deps.findPastReads,
			resolveReaderProvenance: deps.resolveReaderProvenance,
			markdownBearerAuth: deps.markdownBearerAuth,
			buildBannerState: deps.buildBannerState,
			recordEngagementActivity: deps.recordEngagementActivity,
			findUserById: deps.findUserById,
			chromelessReader: deps.chromelessReader,
			webReader: deps.webReader,
			resolveOwnedArticle: deps.resolveOwnedArticle,
			findArticleCrawlStatus: deps.findArticleCrawlStatus,
			findGeneratedSummary: deps.findGeneratedSummary,
			readBookSection: deps.readBookSection,
			readArticleContent: deps.readArticleContent,
			requestResolutionOnView: deps.requestResolutionOnView,
			requestIssueLinksOnView: deps.requestIssueLinksOnView,
			findIssueLinkSweep: deps.findIssueLinkSweep,
			listArticleHighlights: deps.listArticleHighlights,
			findReadingPlace: deps.findReadingPlace,
			readCanonicalSnapshot: deps.readCanonicalSnapshot,
			getEffectiveAccess: deps.getEffectiveAccess,
			buildArticleEpub,
		},
		shared,
	);
	router.use(readerPage.router);
	const highlightLandingFor = initHighlightLanding(deps);
	router.use(
		initSaveRefusalTrackingRoutes({
			recordUngatedAnalyticsEvent: deps.recordUngatedAnalyticsEvent,
			now: deps.now,
			salt: deps.salt,
		}),
	);

	router.use(deps.dualAuth);
	router.use(deps.resolveVerificationStatus);
	router.use(bulkArticleRoutes(deps, shared, deps.bulkArticles));
	const findOwnedArticle = (req: Request, id: ReaderArticleHashId) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		return shared.storeFor(shared.requestReadlistContext(req).state.readlist).findArticleById(id, req.userId);
	};
	router.use(
		initHighlightRoutes(
			{
				readArticleContent: deps.readArticleContent,
				readBookHighlightSource: deps.readBookHighlightSource,
				readCanonicalSnapshot: deps.readCanonicalSnapshot,
				createReaderHighlight: deps.createReaderHighlight,
				deleteHighlight: deps.deleteHighlight,
				recordAnalyticsEvent: deps.recordAnalyticsEvent,
				salt: deps.salt,
				now: deps.now,
				appOrigin: deps.appOrigin,
			},
			{
				findOwnedArticle,
				renderOwnerReader: readerPage.renderOwnerReader,
				readerSectionFor: shared.ownerReaderSection,
				highlightLandingFor,
			},
		),
	);
	router.use(
		initHighlightNoteRoutes(
			{
				updateHighlightNote: deps.updateHighlightNote,
				recordAnalyticsEvent: deps.recordAnalyticsEvent,
				salt: deps.salt,
				now: deps.now,
			},
			{
				findOwnedArticle,
				highlightLandingFor,
			},
		),
	);
	router.use(
		initReadingPlaceRoutes(
			{ saveReadingPlace: deps.saveReadingPlace, deleteReadingPlace: deps.deleteReadingPlace },
			{ findOwnedArticle },
		),
	);

	const { gmail } = deps;
	const readlistGmail =
		gmail === undefined
			? undefined
			: initReadlistGmailSenders({
				gmail,
				listReadlistDefinitions: deps.listReadlistDefinitions,
				getEffectiveAccess: deps.getEffectiveAccess,
				requirePaidFeatures: deps.requirePaidFeatures,
				startGmailDiscovery: initStartGmailDiscovery({ gmail }),
				save: initSaveReadlistGmailSenders({
					gmail,
					listReadlistDefinitions: deps.listReadlistDefinitions,
					readSources: initReadReadlistGmailSources({ gmail, getEffectiveAccess: deps.getEffectiveAccess }),
					mapSenderToReadlist: initMapSenderToReadlist({
						mappings: gmail.gmailMappingStore,
						getOrCreateReadlistAddress: gmail.getOrCreateReadlistAddress,
						cancelGmailHistoryImports: gmail.cancelGmailHistoryImports,
					}),
					submitNewsletterSenders: initSubmitNewsletterSenders(gmail),
				}),
			});
	router.use("/queues/:slug/preferences", keepAppSurface);
	if (readlistGmail !== undefined) {
		router.use(readlistGmail.routes);
	}

	router.use(
		initReadlistPreferencesRoutes({
			findHomeReadlist: deps.findHomeReadlist,
			listReadlistDefinitions: deps.listReadlistDefinitions,
			setSmartReadlistRule: deps.setSmartReadlistRule,
			turnOffSmartReadlistMatching: deps.turnOffSmartReadlistMatching,
			startUnreadCheck: deps.startUnreadCheck,
			stopUnreadCheck: deps.stopUnreadCheck,
			findUnreadCheck: deps.findUnreadCheck,
			publishCheckUnreadSaves: deps.publishCheckUnreadSaves,
			newUnreadCheckRunId: () => UnreadCheckRunIdSchema.parse(randomUUID()),
			listReadlistFitOverrides: deps.listReadlistFitOverrides,
			deleteReadlistFitOverride: deps.deleteReadlistFitOverride,
			listInboxAddresses: deps.listInboxAddresses,
			setInboxAddressReadlist: deps.setInboxAddressReadlist,
			createRoutedInboxAddress: deps.createRoutedInboxAddress,
			logError: deps.logError,
			getEffectiveAccess: deps.getEffectiveAccess,
			buildBannerState: deps.buildBannerState,
			requirePaidFeatures: deps.requirePaidFeatures,
			findNonEmptyReadlists,
			now: deps.now,
			resolveOnboarding: async (req, userId, access, definitions, active) =>
				(await resolveOnboardingSignals(req, userId, access, definitions, active)).onboarding,
			loadGmailSenders: readlistGmail?.load,
		}),
	);

	router.use(
		initReadlistListingRoutes(
			{
				findHomeReadlist: deps.findHomeReadlist,
				setHomeReadlist: deps.setHomeReadlist,
				listReadlistDefinitions: deps.listReadlistDefinitions,
				listArticleHighlights: deps.listArticleHighlights,
				listReceivedSenders: deps.listReceivedSenders,
				readPersonalDecision: deps.readPersonalDecision,
				resolveCanonicalIdentity: deps.resolveCanonicalIdentity,
				now: deps.now,
				setKeepOfferDismissed: deps.setKeepOfferDismissed,
				recordNativeAppAnyActivity: deps.recordNativeAppAnyActivity,
				resolveReaderProvenances: deps.resolveReaderProvenances,
				findArticleCrawlStatuses: deps.findArticleCrawlStatuses,
				logError: deps.logError,
				findGeneratedSummaries: deps.findGeneratedSummaries,
				findUserById: deps.findUserById,
				findGmailConnectionByUserId: deps.findGmailConnectionByUserId,
				getEffectiveAccess: deps.getEffectiveAccess,
				recordEmailStepMarkedDone: deps.recordEmailStepMarkedDone,
				recordGmailStepDismissed: deps.recordGmailStepDismissed,
				secureCookies: deps.secureCookies,
			},
			shared,
		),
	);
	router.use(
		initReadlistSaveRoutes(
			{
				saveArticleKeepingPosition: deps.saveArticleKeepingPosition,
				saveArticleWithoutActivity: deps.saveArticleWithoutActivity,
				saveArticleKeepingPositionWithoutActivity: deps.saveArticleKeepingPositionWithoutActivity,
				recordNativeAppSavedArticle: deps.recordNativeAppSavedArticle,
				secureCookies: deps.secureCookies,
				recordAnalyticsEvent: deps.recordAnalyticsEvent,
				now: deps.now,
				salt: deps.salt,
				publishSubmitLink: deps.publishSubmitLink,
				putPendingPdf: deps.putPendingPdf,
				publishSaveLinkRawPdfCommand: deps.publishSaveLinkRawPdfCommand,
				readPendingUploadPrefix: deps.readPendingUploadPrefix,
				putPendingHtml: deps.putPendingHtml,
				publishSaveLinkRawHtmlCommand: deps.publishSaveLinkRawHtmlCommand,
				claimDailySaves: deps.claimDailySaves,
				hasNoOcrPagesLeft: deps.hasNoOcrPagesLeft,
				validateNewSaveUrl: deps.validateNewSaveUrl,
				findArticlesByUser: deps.findArticlesByUser,
				findArticleCrawlStatuses: deps.findArticleCrawlStatuses,
				logError: deps.logError,
				findGeneratedSummaries: deps.findGeneratedSummaries,
				refreshArticleIfStale: deps.refreshArticleIfStale,
				fileArticleIntoReadlist: deps.fileArticleIntoReadlist,
				refreshArticleIfStaleStored: deps.refreshArticleIfStaleStored,
				findSavedUrls: deps.findSavedUrls,
				allocateSavedAtSequence: deps.allocateSavedAtSequence,
				recordEngagementActivity: deps.recordEngagementActivity,
				allocateSavedAt: deps.allocateSavedAt,
				validateSaveableUrl: deps.validateSaveableUrl,
				statPendingUpload: deps.statPendingUpload,
				resolveSaveIdentity: deps.resolveSaveIdentity,
				createUploadSlot: deps.createUploadSlot,
				updateArticleStatus: deps.updateArticleStatus,
				markCrawlPending: deps.markCrawlPending,
				markSummaryPending: deps.markSummaryPending,
				pinContentSource: deps.pinContentSource,
				publishUpdateFetchTimestamp: deps.publishUpdateFetchTimestamp,
				publishLinkSaved: deps.publishLinkSaved,
				publishLinkQueued: deps.publishLinkQueued,
				publishQueueEntryCreated: deps.publishQueueEntryCreated,
				publishComputeRelatedPasses: deps.publishComputeRelatedPasses,
				publishComputeRelatedPastReads: deps.publishComputeRelatedPastReads,
				readRelatedPassRequestState: deps.readRelatedPassRequestState,
				markRelatedPassesRequested: deps.markRelatedPassesRequested,
				getEffectiveAccess: deps.getEffectiveAccess,
			},
			shared,
		),
	);
	router.use(
		initReadlistQueueRoutes(
			{
				findReadlistArticles: deps.findReadlistArticles,
				upsertReadlist: deps.upsertReadlist,
				listReadlistDefinitions: deps.listReadlistDefinitions,
				renameReadlistDefinition: deps.renameReadlistDefinition,
				pinReadlistDefinition: deps.pinReadlistDefinition,
				unpinReadlistDefinition: deps.unpinReadlistDefinition,
				moveReadlistArticles: deps.moveReadlistArticles,
				purgeReadlistFitOverrides: deps.purgeReadlistFitOverrides,
				deleteReadlistDefinition: deps.deleteReadlistDefinition,
				requirePaidFeatures: deps.requirePaidFeatures,
				setSmartReadlistRule: deps.setSmartReadlistRule,
				now: deps.now,
			},
			shared,
		),
	);
	router.use(
		initReaderPanelRoutes(
			{
				secureCookies: deps.secureCookies,
				findArticleById: deps.findArticleById,
				markArticleViewed: deps.markArticleViewed,
				now: deps.now,
				resolveReaderProvenance: deps.resolveReaderProvenance,
				findRelatedArticles: deps.findRelatedArticles,
				logError: deps.logError,
				markRelatedDismissed: deps.markRelatedDismissed,
				findIssueLink: deps.findIssueLink,
				validateNewSaveUrl: deps.validateNewSaveUrl,
				requirePaidFeatures: deps.requirePaidFeatures,
				claimDailySaves: deps.claimDailySaves,
				refreshArticleIfStale: deps.refreshArticleIfStale,
				appOrigin: deps.appOrigin,
				findPastReads: deps.findPastReads,
				publishComputeRelatedPastReads: deps.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: deps.publishComputeRelatedPasses,
				readRelatedPassRequestState: deps.readRelatedPassRequestState,
				markRelatedPassesRequested: deps.markRelatedPassesRequested,
				recordEngagementActivity: deps.recordEngagementActivity,
				markSummaryToggled: deps.markSummaryToggled,
				setUserTextSize: deps.setUserTextSize,
				recordAnalyticsEvent: deps.recordAnalyticsEvent,
				salt: deps.salt,
				listArticleHighlights: deps.listArticleHighlights,
				readCanonicalSnapshot: deps.readCanonicalSnapshot,
				getEffectiveAccess: deps.getEffectiveAccess,
			},
			shared,
		),
	);
	router.use(
		initReadlistCardRoutes(
			{
				listArticleHighlights: deps.listArticleHighlights,
				logError: deps.logError,
				changePersonalPick: deps.changePersonalPick,
				appOrigin: deps.appOrigin,
				findArticleById: deps.findArticleById,
				findSearchableText: deps.findSearchableText,
				findArticleCrawlStatus: deps.findArticleCrawlStatus,
				findGeneratedSummary: deps.findGeneratedSummary,
				resolveReaderProvenance: deps.resolveReaderProvenance,
				getOnboardingSignals: deps.getOnboardingSignals,
				now: deps.now,
				recordMarkReadAcrossQueuesAcknowledged:
					deps.recordMarkReadAcrossQueuesAcknowledged,
				updateArticleStatusAcrossReadlists:
					deps.updateArticleStatusAcrossReadlists,
				recordEngagementActivity: deps.recordEngagementActivity,
				recordAnalyticsEvent: deps.recordAnalyticsEvent,
				salt: deps.salt,
				recordDeleteArticleAcknowledged: deps.recordDeleteArticleAcknowledged,
				addArticleToReadlist: deps.addArticleToReadlist,
				listReadlistDefinitions: deps.listReadlistDefinitions,
				listUserSavesForUrls: deps.listUserSavesForUrls,
				upsertReadlist: deps.upsertReadlist,
				listUserSavesForUrl: deps.listUserSavesForUrl,
				publishRemoveMyContent: deps.publishRemoveMyContent,
			},
			shared,
		),
	);

	return router;
}
