import { randomUUID } from "node:crypto";
import { initLocalBulkOperations } from "./bulk-articles/local-operations";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import request from "supertest";
import { ADMIN_MFA_PATH } from "@packages/admin-gate";
import { totpCodeAt } from "./web/pages/admin/totp";
import type { ReadTimedDuration } from "@packages/domain";
import { MEDIA_KINDS, type MediaKindManifest, type MediaKindName, type Meter } from "@packages/media-contracts";
import {
	initInMemoryTranscriptCharge,
	initInMemoryTranscriptLedger,
	initInMemoryTranscriptQuotaRows,
} from "@packages/test-fixtures/providers/transcript-quota";
import { GUEST_UPLOAD_KINDS } from "./web/pages/upload/upload-review.page";
import { initRequestResolutionOnView } from "./domain/resolve-on-view/request-resolution-on-view";
import { initHasPreviewAccess, initRequestIssueLinksOnView } from "./domain/resolve-on-view/request-issue-links-on-view";
import { initRequestStaleCheck } from "./domain/stale-check/request-stale-check";
import { PLAN_OFFERS } from "@packages/web-shell";
import express, { type Express } from "express";
import { type Logger, noopLogger } from "@packages/logger";
import { initRefreshWithSaveIdentity, initResolveCanonicalIdentity, initResolveSaveIdentity, initReplaySaveIdentity } from "@packages/save-article";
import type { GetSessionUserId } from "@packages/provider-contracts/auth";
import type { OAuthModel } from "@packages/provider-contracts/oauth";
import type {
	ArticleCrawlBundle,
	ArticleStoreBundle,
	AuthBundle,
	BotDefenseBundle,
	ConversionsBundle,
	EmailBundle,
	EmailVerificationBundle,
	PasswordResetBundle,
	BrowserHandoffBundle,
	PaymentMethodsBundle,
	PendingHtmlBundle,
	PendingPdfBundle,
	PendingUploadBundle,
	MediaUploadBundle,
	PendingSignupBundle,
	RunningServer,
	HostedCheckoutBundle,
	SubscriptionBillingBundle,
	SubscriptionProvidersBundle,
	TestAppFixture,
	TrialSchedulerBundle,
	WrapperTargetBundle,
} from "@packages/web-test-harness";
import { useTestServer as useServerForFixture } from "@packages/web-test-harness";
import { initReadArticleImageByIdentity } from "./providers/read-article-image-by-identity";
import { initInMemoryPendingViewHighlights } from "./providers/pending-view-highlights/in-memory-pending-view-highlights";
import { createApp } from "./server";
import { initFetchFirefoxDownloadUrl, type FetchFirefoxDownloadUrl } from "./web/pages/install";
import { batchFromSingular } from "./batch-from-singular";
import { readplaceUnwrapPreprocessor } from "./web/pages/view/readplace-unwrap-preprocessor";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "./web/shared/article-body/reader-slot/section-pages";
import { unwrappedPreProcessors, withUnwrapPreprocessing } from "./web/unwrap-preprocessors";
import { isStaticAssetRequestPath } from "./web/static-asset-paths";
import { type AnalyticsEvent, createAnalyticsMiddleware } from "@packages/web-analytics";
import { createViewerIdentityMiddleware } from "@packages/viewer-identity";
import { DEFAULT_INBOX_ADDRESS_PURPOSE, DEFAULT_INBOX_ALIAS, LinkSweepIdSchema, NEW_CUSTOM_EMAIL_DELIVERY_MODE } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type {
	SubscriptionLogEvent,
	SubscriptionLogEventView,
} from "./observability/subscription-events";
import type { ActivationThresholdReachedEvent } from "./domain/engagement/funnel-events";
import type { LifecycleEmailSentEvent } from "./observability/lifecycle-email-events";
import type { PasswordResetRefusedEvent } from "./web/auth/request-password-reset";

export const TEST_EDGE_SECRET = "test-edge-secret";
export const TEST_KEEP_OFFER_COUPON_ID = "coupon_test_keep_offer";
export { loginAgent } from "@packages/web-test-harness";
export { TEST_APP_ORIGIN } from "@packages/test-fixtures";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import { type EffectiveAccess, initGetEffectiveAccess, isDailyLimited } from "@packages/subscription-access";

interface TestAppOverrides {
	sendMetaConversion?: Parameters<typeof createApp>[0]["sendMetaConversion"];
	metaEpubEnrollment?: Parameters<typeof createApp>[0]["metaEpubEnrollment"];
	readBookSection?: Parameters<typeof createApp>[0]["readBookSection"];
	readBookHighlightSource?: Parameters<typeof createApp>[0]["readBookHighlightSource"];
	readArticleContent?: Parameters<typeof createApp>[0]["readArticleContent"];
	bulkArticles?: Parameters<typeof createApp>[0]["bulkArticles"];
	isDailyLimited?: (access: EffectiveAccess) => boolean;
	drawRandomByte?: () => number;
	getSessionUserId?: GetSessionUserId;
	resolveCanonicalIdentity?: (url: string) => Promise<string>;
	fetchFirefoxDownloadUrl?: FetchFirefoxDownloadUrl;
	keepOfferEndsAt?: Date;
	readerSectionThresholdBytes?: number;
	mediaKinds?: ReadonlyMap<MediaKindName, MediaKindManifest>;
	readDurationByMeter?: ReadonlyMap<Meter, ReadTimedDuration>;
	signupLogger?: Logger;
	uploadLogger?: Logger;
	authDiagnosticsLogger?: Logger.Typed<Record<string, unknown>>;
}

export const TEST_TRANSCRIPT_ALLOWANCE_SECONDS = 1250;

const readOneMinute: ReadTimedDuration = async () => ({ durationSeconds: 60, hasAudio: true, hasVideo: false });

export const TEST_FIREFOX_XPI_FILENAME = "abc123-1.0.0.xpi";

/** Answers the Firefox latest-pointer lookup the way the S3 pointer object
 * would, so the install page never leaves the process under test. */
export function fakeFirefoxPointerFetch(body: string, status = 200): typeof fetch {
	return async () => new Response(body, { status });
}

export interface AnalyticsBundle {
	logger: Logger.Typed<AnalyticsEvent>;
	events: AnalyticsEvent[];
}

export interface SubscriptionEventsBundle {
	logger: Logger.Typed<SubscriptionLogEvent>;
	events: SubscriptionLogEventView[];
}

export interface FunnelEventsBundle {
	logger: Logger.Typed<ActivationThresholdReachedEvent | LifecycleEmailSentEvent>;
	events: (ActivationThresholdReachedEvent | LifecycleEmailSentEvent)[];
}

export interface PasswordResetRefusalsBundle {
	logger: Logger.Typed<PasswordResetRefusedEvent>;
	events: PasswordResetRefusedEvent[];
}

export interface TestAppResult {
	app: Express;
	auth: AuthBundle;
	articleStore: ArticleStoreBundle;
	articleCrawl: ArticleCrawlBundle;
	wrapperTarget: WrapperTargetBundle;
	pendingHtml: PendingHtmlBundle;
	pendingPdf: PendingPdfBundle;
	pendingUpload: PendingUploadBundle;
	mediaUpload: MediaUploadBundle;
	oauthModel: OAuthModel;
	email: EmailBundle;
	emailVerification: EmailVerificationBundle;
	passwordReset: PasswordResetBundle;
	browserHandoff: BrowserHandoffBundle;
	hostedCheckout: HostedCheckoutBundle;
	pendingSignup: PendingSignupBundle;
	subscriptionProviders: SubscriptionProvidersBundle;
	trialScheduler: TrialSchedulerBundle;
	subscriptionBilling: SubscriptionBillingBundle;
	paymentMethods: PaymentMethodsBundle;
	botDefense: BotDefenseBundle;
	conversions: ConversionsBundle;
	analytics: AnalyticsBundle;
	subscriptionEvents: SubscriptionEventsBundle;
	funnelEvents: FunnelEventsBundle;
	passwordResetRefusals: PasswordResetRefusalsBundle;
}

function flattenFixtureToAppDependencies(
	fixture: TestAppFixture,
	analyticsBundle: AnalyticsBundle,
	subscriptionBundle: SubscriptionEventsBundle,
	funnelBundle: FunnelEventsBundle,
	passwordResetRefusalsBundle: PasswordResetRefusalsBundle,
): Parameters<typeof createApp>[0] {
	const transcriptQuotaRows = initInMemoryTranscriptQuotaRows();
	const saveIdentityDeps = {
		validateUrl: fixture.shared.validateSaveableUrl,
		findIdentityRow: fixture.articleStore.findIdentityRow,
		claimAlias: fixture.articleStore.claimAlias,
		now: fixture.shared.now,
	};
	const resolveSaveIdentity = initReplaySaveIdentity(saveIdentityDeps);
	const resolveNetworkSaveIdentity = initResolveSaveIdentity({ ...saveIdentityDeps, resolveWrapperTarget: fixture.wrapperTarget.resolveWrapperTarget });
	const { refreshArticleIfStale } = initRefreshWithSaveIdentity({ resolveSaveIdentity, refreshArticleIfStale: fixture.freshness.refreshArticleIfStale });
	return {
		validateSaveableUrl: withUnwrapPreprocessing(
			fixture.shared.validateSaveableUrl,
			unwrappedPreProcessors(readplaceUnwrapPreprocessor),
			{ selfHost: new URL(fixture.shared.appOrigin).host },
		),
		appOrigin: fixture.shared.appOrigin,
		readerSectionThresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES,
		staticBaseUrl: fixture.shared.staticBaseUrl,
		baseUrl: fixture.shared.appOrigin,
		logError: fixture.shared.logError,
		hashPassword: fixture.auth.hashPassword,
		createUserWithPasswordHash: fixture.auth.createUserWithPasswordHash,
		createGoogleUser: fixture.auth.createGoogleUser,
		createAppleUser: fixture.auth.createAppleUser,
		saveAppleRefreshToken: fixture.auth.saveAppleRefreshToken,
		findUserByEmail: fixture.auth.findUserByEmail,
		verifyCredentials: fixture.auth.verifyCredentials,
		createSession: fixture.auth.createSession,
		renewSession: fixture.auth.renewSession,
		getSessionUserId: fixture.auth.getSessionUserId,
		destroySession: fixture.auth.destroySession,
		destroyUserSessions: fixture.auth.destroyUserSessions,
		destroyOAuthGrantSessions: fixture.auth.destroyOAuthGrantSessions,
		markAccountDeleted: fixture.auth.markAccountDeleted,
		countEarlyIntentionalSave: fixture.auth.countEarlyIntentionalSave,
		markActivationThresholdReached: fixture.auth.markActivationThresholdReached,
		setKeepOfferDismissed: fixture.auth.setKeepOfferDismissed,
		markEmailVerified: fixture.auth.markEmailVerified,
		markAgeLocked: fixture.auth.markAgeLocked,
		clearAgeLock: fixture.auth.clearAgeLock,
		markSessionEmailVerified: fixture.auth.markSessionEmailVerified,
		setSessionReadlistFilter: fixture.auth.setSessionReadlistFilter,
		findSessionReadlistFilter: fixture.auth.findSessionReadlistFilter,
		findSessionOAuthGrant: fixture.auth.findSessionOAuthGrant,
		markSessionAdminMfaVerified: fixture.auth.markSessionAdminMfaVerified,
		findSessionAdminMfaVerifiedAt: fixture.auth.findSessionAdminMfaVerifiedAt,
		findUserById: fixture.auth.findUserById,
		findUserPasswordStatus: fixture.auth.findUserPasswordStatus,
		findHomeReadlist: fixture.auth.findHomeReadlist,
		setHomeReadlist: fixture.auth.setHomeReadlist,
		setUserAppearance: fixture.auth.setUserAppearance,
		setUserTextSize: fixture.auth.setUserTextSize,
		setUserLocale: fixture.auth.setUserLocale,
		recordSystemLocale: fixture.auth.recordSystemLocale,
		recordMainlandChinaSeen: fixture.auth.recordMainlandChinaSeen,
		setQueueDigestOptOut: fixture.auth.setQueueDigestOptOut,
		setKindleAddress: fixture.auth.setKindleAddress,
		setUserDisplayName: fixture.auth.setUserDisplayName,
		updatePassword: fixture.auth.updatePassword,
		findEmailByUserId: fixture.auth.findEmailByUserId,
		findArticleById: fixture.articleStore.findArticleById,
		findArticleByUrl: fixture.articleStore.findArticleByUrl,
		findArticleFreshness: fixture.articleStore.findArticleFreshness,
		findArticleCrawlVersions: fixture.articleStore.findArticleCrawlVersions,
		findArticleUrlById: fixture.articleStore.findArticleUrlById,
		findArticlesByUser: fixture.articleStore.findArticlesByUser,
		findArticlesAcrossReadlists: fixture.articleStore.findArticlesAcrossReadlists,
		countArticlesByUser: fixture.articleStore.countArticlesByUser,
		saveArticle: fixture.articleStore.saveArticle,
		saveArticleKeepingPosition: fixture.articleStore.saveArticleKeepingPosition,
		allocateSavedAt: fixture.articleStore.allocateSavedAt,
		allocateSavedAtSequence: fixture.articleStore.allocateSavedAtSequence,
		findSavedUrls: fixture.articleStore.findSavedUrls,
		saveArticleGlobally: fixture.articleStore.saveArticleGlobally,
		readPersonalDecision: fixture.articleStore.readPersonalDecision,
		changePersonalPick: fixture.articleStore.changePersonalPick,
		deleteArticle: fixture.articleStore.deleteArticle,
		updateArticleStatus: fixture.articleStore.updateArticleStatus,
		markArticleViewed: fixture.articleStore.markArticleViewed,
		findReadlistArticles: fixture.articleStore.findReadlistArticles,
		countReadlistArticles: fixture.articleStore.countReadlistArticles,
		findReadlistArticleById: fixture.articleStore.findReadlistArticleById,
		updateArticleStatusAcrossReadlists: fixture.articleStore.updateArticleStatusAcrossReadlists,
		deleteReadlistArticle: fixture.articleStore.deleteReadlistArticle,
		purgeReadlistArticle: fixture.articleStore.purgeReadlistArticle,
		markReadlistArticleViewed: fixture.articleStore.markReadlistArticleViewed,
		listUserSavesForUrl: fixture.articleStore.listUserSavesForUrl,
		countSmartReadlistArticles: fixture.articleStore.countSmartReadlistArticles,
		listUserSavesForUrls: fixture.articleStore.listUserSavesForUrls,
		deleteArticleHighlights: fixture.highlights.deleteArticleHighlights,
		listArticleHighlights: fixture.highlights.listArticleHighlights,
		listAllUserHighlights: fixture.highlights.listAllUserHighlights,
		findSearchableText: fixture.articleStore.findSearchableText,
		readCanonicalSnapshot: fixture.articleStore.readCanonicalSnapshot,
		createHighlight: fixture.highlights.createHighlight,
		deleteHighlight: fixture.highlights.deleteHighlight,
		updateHighlightNote: fixture.highlights.updateHighlightNote,
		saveReadingPlace: fixture.readingPlaces.saveReadingPlace,
		findReadingPlace: fixture.readingPlaces.findReadingPlace,
		deleteReadingPlace: fixture.readingPlaces.deleteReadingPlace,
		assignSavedArticleToReadlist: fixture.articleStore.assignSavedArticleToReadlist,
		saveReadlistArticle: fixture.articleStore.saveReadlistArticle,
		moveReadlistArticles: fixture.articleStore.moveReadlistArticles,
		listReadlistDefinitions: fixture.articleStore.listReadlistDefinitions,
		renameReadlistDefinition: fixture.articleStore.renameReadlistDefinition,
		pinReadlistDefinition: fixture.articleStore.pinReadlistDefinition,
		unpinReadlistDefinition: fixture.articleStore.unpinReadlistDefinition,
		setSmartReadlistRule: fixture.articleStore.setSmartReadlistRule,
		turnOffSmartReadlistMatching: fixture.articleStore.turnOffSmartReadlistMatching,
		startUnreadCheck: fixture.articleStore.startUnreadCheck,
		stopUnreadCheck: fixture.articleStore.stopUnreadCheck,
		findUnreadCheck: fixture.articleStore.findUnreadCheck,
		createReadlistDefinition: fixture.articleStore.createReadlistDefinition,
		deleteReadlistDefinition: fixture.articleStore.deleteReadlistDefinition,
		purgeReadlistFitOverrides: fixture.articleStore.purgeReadlistFitOverrides,
		listReadlistFitOverrides: fixture.articleStore.listReadlistFitOverrides,
		deleteReadlistFitOverride: fixture.articleStore.deleteReadlistFitOverride,
		markSummaryToggled: fixture.articleStore.markSummaryToggled,
		recordEngagementActivity: fixture.engagementStarter.recordEngagementActivity,
		markRelatedDismissed: fixture.articleStore.markRelatedDismissed,
		readBookSection: async () => undefined,
		readBookHighlightSource: async () => undefined,
		readArticleContent: fixture.articleStore.readArticleContent,
		findItemOwner: fixture.articleStore.findItemOwner,
		readArticleImage: initReadArticleImageByIdentity({
			shared: fixture.articleStore.readArticleImage,
			private: fixture.articleStore.readArticleImage,
		}),
		findArticleCrawlStatus: fixture.articleCrawl.findArticleCrawlStatus,
		findArticleCrawlStatuses: batchFromSingular(fixture.articleCrawl.findArticleCrawlStatus),
		markCrawlPending: fixture.articleCrawl.markCrawlPending,
		startOperatorRecrawl: fixture.articleCrawl.startOperatorRecrawl,
		findOperatorRecrawl: fixture.articleCrawl.findOperatorRecrawl,
		failOperatorRecrawlDispatch: fixture.articleCrawl.failOperatorRecrawlDispatch,
		publishLinkSaved: fixture.events.publishLinkSaved,
		publishLinkQueued: fixture.events.publishLinkQueued,
		publishLinkDequeued: fixture.events.publishLinkDequeued,
		publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
		publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
		publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
		requestResolutionOnView: initRequestResolutionOnView({
			claimResolutionOnView: fixture.resolutionOnView.claimResolutionOnView,
			publishResolveArticleOnView: fixture.resolutionOnView.publishResolveArticleOnView,
			findArticleCrawlStatus: fixture.articleCrawl.findArticleCrawlStatus,
			findGeneratedSummary: fixture.summary.findGeneratedSummary,
			logger: noopLogger,
			now: () => new Date(),
		}),
		requestIssueLinksOnView: initRequestIssueLinksOnView({
			claimLinkSweep: fixture.inboxEmail.inboxEmailStore.claimLinkSweep,
			releaseLinkSweep: fixture.inboxEmail.inboxEmailStore.releaseLinkSweep,
			publishRecrawlEmailIssueLinks: fixture.recrawlEmailIssueLinks.publishRecrawlEmailIssueLinks,
			hasPreviewAccess: initHasPreviewAccess(initGetEffectiveAccess({ findSubscriptionByUserId: fixture.subscriptionProviders.findByUserId, now: fixture.shared.now })),
			newSweepId: () => LinkSweepIdSchema.parse(randomUUID()),
			logger: noopLogger,
			now: fixture.shared.now,
		}),
		findIssueLinkSweep: fixture.inboxEmail.inboxEmailStore.findLinkSweep,
		publishRecrawlLinkInitiated: fixture.events.publishRecrawlLinkInitiated,
		publishRemoveMyContent: fixture.events.publishRemoveMyContent,
		publishSaveAnonymousLink: fixture.events.publishSaveAnonymousLink,
		publishSubmitLink: fixture.submitLink.publishSubmitLink,
		publishCheckUnreadSaves: fixture.checkUnreadSaves.publishCheckUnreadSaves,
		requestStaleCheck: initRequestStaleCheck({
			consumeRateLimit: fixture.rateLimit.consumeRateLimit,
			rule: fixture.rateLimit.rules.staleCheck,
			publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
			getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: fixture.subscriptionProviders.findByUserId, now: fixture.shared.now }),
			logger: noopLogger,
		}).requestStaleCheck,
		publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
		publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
		publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
		publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
		findExportRecipient: fixture.auth.findExportRecipient,
		publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
		publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
		putPendingHtml: fixture.pendingHtml.putPendingHtml,
		putPendingPdf: fixture.pendingPdf.putPendingPdf,
		createUploadSlot: fixture.pendingUpload.createUploadSlot,
		statPendingUpload: fixture.pendingUpload.statPendingUpload,
		readPendingUploadPrefix: fixture.pendingUpload.readPendingUploadPrefix,
		findRelatedArticles: fixture.relatedArticles.findRelatedArticles,
		readRelatedPassRequestState: fixture.relatedArticles.readRelatedPassRequestState,
		markRelatedPassesRequested: fixture.relatedArticles.markRelatedPassesRequested,
		findPastReads: fixture.pastReads.findPastReads,
		findGeneratedSummary: fixture.summary.findGeneratedSummary,
		findGeneratedSummaries: ({ urls, viewer, generatedContent }) =>
			batchFromSingular((url: string) => fixture.summary.findGeneratedSummary({ url, viewer, generatedContent }))(urls),
		markSummaryPending: fixture.summary.markSummaryPending,
		refreshArticleIfStale,
		refreshArticleIfStaleStored: refreshArticleIfStale,
		resolveCanonicalIdentity: initResolveCanonicalIdentity({ findIdentityRow: fixture.articleStore.findIdentityRow }),
		findIdentityRow: fixture.articleStore.findIdentityRow,
		resolveFirstVisitIdentity: resolveNetworkSaveIdentity,
		resolveWrapperTarget: fixture.wrapperTarget.resolveWrapperTarget,
		pinContentSource: fixture.articleStore.pinContentSource,
		findContentSourceUrl: fixture.articleStore.findContentSourceUrl,
		oauthModel: fixture.oauth.oauthModel,
		revokeAllUserOAuthTokens: fixture.oauth.revokeAllUserOAuthTokens,
		revokeOtherUserOAuthGrants: fixture.oauth.revokeOtherUserOAuthGrants,
		listUserOAuthClients: fixture.oauth.listUserOAuthClients,
		revokeUserOAuthClient: fixture.oauth.revokeUserOAuthClient,
		validateAccessToken: fixture.oauth.validateAccessToken,
		findOAuthClient: fixture.oauth.findClient,
		validateOAuthRedirectUri: fixture.oauth.validateRedirectUri,
		registerOAuthClient: fixture.oauth.registerClient,
		sendEmail: fixture.email.sendEmail,
		createVerificationToken: fixture.emailVerification.createVerificationToken,
		verifyEmailToken: fixture.emailVerification.verifyEmailToken,
		createAgeUnlockToken: fixture.emailVerification.createAgeUnlockToken,
		consumeAgeUnlockToken: fixture.emailVerification.consumeAgeUnlockToken,
		createPasswordResetToken: fixture.passwordReset.createPasswordResetToken,
		verifyPasswordResetToken: fixture.passwordReset.verifyPasswordResetToken,
		mintBrowserHandoffCode: fixture.browserHandoff.mintBrowserHandoffCode,
		redeemBrowserHandoffCode: fixture.browserHandoff.redeemBrowserHandoffCode,
		consumeRateLimit: fixture.rateLimit.consumeRateLimit,
		consumeRateLimitOnce: fixture.rateLimit.consumeRateLimitOnce,
		claimRateLimitUnits: fixture.rateLimit.claimRateLimitUnits,
		readOcrPagesLeft: fixture.rateLimit.readOcrPagesLeft,
		rateLimitRules: fixture.rateLimit.rules,
		isDailyLimited,
		getOnboardingSignals: fixture.onboardingSignals.getOnboardingSignals,
		recordNativeAppAnyActivity: fixture.onboardingSignals.recordNativeAppAnyActivity,
		recordNativeAppSavedArticle: fixture.onboardingSignals.recordNativeAppSavedArticle,
		recordSmartReadlistMinimumReached: fixture.onboardingSignals.recordSmartReadlistMinimumReached,
		recordNextReadMinimumReached: fixture.onboardingSignals.recordNextReadMinimumReached,
		recordEmailStepMarkedDone: fixture.onboardingSignals.recordEmailStepMarkedDone,
		recordGmailStepDismissed: fixture.onboardingSignals.recordGmailStepDismissed,
		recordOnboardingOutstandingVersion: fixture.onboardingSignals.recordOnboardingOutstandingVersion,
		recordMarkReadAcrossQueuesAcknowledged:
			fixture.onboardingSignals.recordMarkReadAcrossQueuesAcknowledged,
		recordDeleteArticleAcknowledged: fixture.onboardingSignals.recordDeleteArticleAcknowledged,
		googleAuth: fixture.google,
		gmailIntegration: fixture.gmailIntegration,
		readNewsletterCatalog: fixture.newsletterCatalog.readNewsletterCatalog,
		writeNewsletterCatalog: fixture.newsletterCatalog.writeNewsletterCatalog,
		newsletterCatalogSeed: fixture.newsletterCatalog.newsletterCatalogSeed,
		findCanaryReport: fixture.canaryReports.findCanaryReport,
		appleAuth: fixture.apple,
		adminEmails: fixture.admin.adminEmails,
		readAdminTotpSecrets: async () => fixture.admin.totpSecrets,
		adminMfaAttemptRule: fixture.admin.secondFactorAttemptRule,
		recrawlServiceToken: fixture.admin.recrawlServiceToken,
		importSessionStore: fixture.importSession.importSessionStore,
		savePrivateItem: fixture.articleStore.savePrivateItem,
		...initInMemoryPendingViewHighlights({ now: fixture.shared.now }),
		...fixture.mediaUpload,
		mediaKinds: MEDIA_KINDS,
		readDurationByMeter: new Map([["transcript-seconds" as const, readOneMinute]]),
		transcriptAllowanceSeconds: TEST_TRANSCRIPT_ALLOWANCE_SECONDS,
		...initInMemoryTranscriptCharge({
			rows: transcriptQuotaRows,
			allowanceSeconds: TEST_TRANSCRIPT_ALLOWANCE_SECONDS,
			now: fixture.shared.now,
		}),
		refundUnstartedCharge: initInMemoryTranscriptLedger({ rows: transcriptQuotaRows }).refundUnstartedCharge,
		extractLinksFromPageUrl: fixture.importSession.extractLinksFromPageUrl,
		provisionInboxAddress: (userId: UserId) =>
			fixture.inboxAddress.inboxAddressStore
				.createAddress({
					userId,
					domain: fixture.inboxAddress.inboxAddressDomain,
					name: DEFAULT_INBOX_ALIAS,
					purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
					deliveryMode: NEW_CUSTOM_EMAIL_DELIVERY_MODE,
				})
				.then(() => undefined),
		listInboxAddresses: fixture.inboxAddress.inboxAddressStore.listAddressesByUserId,
		setInboxAddressReadlist: fixture.inboxAddress.inboxAddressStore.setAddressReadlist,
		createRoutedInboxAddress: (input) =>
			fixture.inboxAddress.inboxAddressStore.createRoutedAddress({
				...input,
				domain: fixture.inboxAddress.inboxAddressDomain,
				purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
				deliveryMode: NEW_CUSTOM_EMAIL_DELIVERY_MODE,
			}),
		clearReadlistFromAddresses: fixture.inboxAddress.inboxAddressStore.clearReadlistFromAddresses,
		listReceivedSenders: fixture.inboxEmail.inboxEmailStore.listReceivedSenders,
		bulkArticles: initLocalBulkOperations({ articles: fixture.articleStore, findArticleById: fixture.articleStore.findArticleById,
			findUserById: fixture.auth.findUserById,
			publishLinkQueued: fixture.events.publishLinkQueued, publishLinkDequeued: fixture.events.publishLinkDequeued, now: fixture.shared.now }),
		listIssueLinks: fixture.inboxEmail.inboxEmailLinkStore.listLinksByEmail,
		findIssueLink: fixture.inboxEmail.inboxEmailLinkStore.getLink,
		findIssueLinkSaveStates: fixture.inboxEmail.inboxSavedLinkStore.findSavedLinks,
		now: fixture.shared.now,
		drawRandomByte: () => 0,
		retrieveCheckoutSession: fixture.hostedCheckout.retrieveCheckoutSession,
		createCheckoutSession: fixture.hostedCheckout.createCheckoutSession,
		findPendingSignup: fixture.pendingSignup.findPendingSignup,
		claimPendingSignup: fixture.pendingSignup.claimPendingSignup,
		storePendingSignup: fixture.pendingSignup.storePendingSignup,
		subscriptionProviders: {
			upsertActive: fixture.subscriptionProviders.upsertActive,
			recordFounderNote: fixture.subscriptionProviders.recordFounderNote,
			upsertTrialing: fixture.subscriptionProviders.upsertTrialing,
			findByUserId: fixture.subscriptionProviders.findByUserId,
			markActive: fixture.subscriptionProviders.markActive,
			setNextCharge: fixture.subscriptionProviders.setNextCharge,
		},
		trialScheduler: {
			createTrialEndSchedule: fixture.trialScheduler.createTrialEndSchedule,
			deleteTrialEndSchedule: fixture.trialScheduler.deleteTrialEndSchedule,
			deleteDeferredCancellationSchedule:
				fixture.trialScheduler.deleteDeferredCancellationSchedule,
			deleteTrialFeedbackEmailSchedule:
				fixture.trialScheduler.deleteTrialFeedbackEmailSchedule,
			createTrialReminderSchedule: fixture.trialScheduler.createTrialReminderSchedule,
			deleteTrialReminderSchedule: fixture.trialScheduler.deleteTrialReminderSchedule,
			createAgeLockDeletionSchedule: fixture.trialScheduler.createAgeLockDeletionSchedule,
			deleteAgeLockDeletionSchedule: fixture.trialScheduler.deleteAgeLockDeletionSchedule,
			createTrialNudgeSchedule: fixture.trialScheduler.createTrialNudgeSchedule,
			createChargeReminderSchedule: fixture.trialScheduler.createChargeReminderSchedule,
		},
		createSubscriptionOnExistingCustomer:
			fixture.subscriptionBilling.createSubscriptionOnExistingCustomer,
		findSubscriptionNextCharge:
			fixture.subscriptionBilling.findSubscriptionNextCharge,
		findSubscriptionPaymentMethod:
			fixture.subscriptionBilling.findSubscriptionPaymentMethod,
		listInvoices: fixture.subscriptionBilling.listInvoices,
		reverseScheduledCancellation:
			fixture.subscriptionBilling.reverseScheduledCancellation,
		paymentMethods: {
			listCards: fixture.paymentMethods.listCards,
			beginAddCard: fixture.paymentMethods.beginAddCard,
			getCardSetupResult: fixture.paymentMethods.getCardSetupResult,
			removeCard: fixture.paymentMethods.removeCard,
			setPrimaryCard: fixture.paymentMethods.setPrimaryCard,
		},
		resolvePriceId: fixture.resolvePriceId,
		stripePublishableKey: fixture.stripePublishableKey,
		botDefenseLogger: fixture.botDefense.logger,
		conversionLogger: fixture.conversions.logger,
		subscriptionLogger: subscriptionBundle.logger,
		funnelLogger: funnelBundle.logger,
		passwordResetLogger: passwordResetRefusalsBundle.logger,
		analytics: analyticsBundle.logger,
		authDiagnosticsLogger: noopLogger,
		signupLogger: noopLogger,
		uploadLogger: noopLogger,
		salt: "test-analytics-salt",
		keepOfferCouponId: TEST_KEEP_OFFER_COUPON_ID,
		keepOfferEndsAt: PLAN_OFFERS.firstYear49.endsAt,
		guestUploadKinds: GUEST_UPLOAD_KINDS,
		fetchFirefoxDownloadUrl: initFetchFirefoxDownloadUrl({
			fetch: fakeFirefoxPointerFetch(TEST_FIREFOX_XPI_FILENAME),
		}),
	};
}

export const BROWSER_REQUEST_HEADERS: Record<string, string> = {
	"User-Agent": BROWSER_USER_AGENT,
	"Accept-Language": "en-US,en;q=0.9",
	"Sec-CH-UA": '"Chromium";v="145", "Google Chrome";v="145", "Not?A_Brand";v="24"',
	"Sec-Fetch-Mode": "navigate",
	"Sec-Fetch-Dest": "document",
};

/** `overrides` lets a test swap a single dependency without rebuilding the whole
 * fixture — `getSessionUserId` (so a test can make the session
 * lookup throw and assert the request still degrades to guest),
 * and `resolveCanonicalIdentity`. */
export function createTestApp(
	fixture: TestAppFixture,
	overrides?: TestAppOverrides,
): TestAppResult {
	const analyticsEvents: AnalyticsEvent[] = [];
	const captureAnalytics = (data: AnalyticsEvent) => { analyticsEvents.push(data); };
	const analyticsBundle: AnalyticsBundle = {
		logger: { info: captureAnalytics, error: captureAnalytics, warn: captureAnalytics, debug: captureAnalytics },
		events: analyticsEvents,
	};
	const subscriptionLogEvents: SubscriptionLogEventView[] = [];
	const captureSubscription = (data: SubscriptionLogEvent) => { subscriptionLogEvents.push(data); };
	const subscriptionBundle: SubscriptionEventsBundle = {
		logger: { info: captureSubscription, error: captureSubscription, warn: captureSubscription, debug: captureSubscription },
		events: subscriptionLogEvents,
	};
	const funnelLogEvents: FunnelEventsBundle["events"] = [];
	const captureFunnel = (data: ActivationThresholdReachedEvent | LifecycleEmailSentEvent) => { funnelLogEvents.push(data); };
	const funnelBundle: FunnelEventsBundle = {
		logger: { info: captureFunnel, error: captureFunnel, warn: captureFunnel, debug: captureFunnel },
		events: funnelLogEvents,
	};
	const passwordResetRefusalEvents: PasswordResetRefusedEvent[] = [];
	const capturePasswordResetRefusal = (data: PasswordResetRefusedEvent) => { passwordResetRefusalEvents.push(data); };
	const passwordResetRefusalsBundle: PasswordResetRefusalsBundle = {
		logger: {
			info: capturePasswordResetRefusal,
			error: capturePasswordResetRefusal,
			warn: capturePasswordResetRefusal,
			debug: capturePasswordResetRefusal,
		},
		events: passwordResetRefusalEvents,
	};
	fixture.articleStore.readSummariesFrom(fixture.summary.findGeneratedSummary);
	const app = express()
		.disable("x-powered-by")
		.use(createViewerIdentityMiddleware({ edgeSecret: TEST_EDGE_SECRET }))
		.use(createAnalyticsMiddleware({
			logger: analyticsBundle.logger,
			salt: "test-analytics-salt",
			now: fixture.shared.now,
			isStaticAssetPath: isStaticAssetRequestPath,
			ownHost: new URL(fixture.shared.appOrigin).hostname,
		}))
		.use(createApp({ ...flattenFixtureToAppDependencies(fixture, analyticsBundle, subscriptionBundle, funnelBundle, passwordResetRefusalsBundle), ...overrides }));
	return {
		app,
		auth: fixture.auth,
		articleStore: fixture.articleStore,
		articleCrawl: fixture.articleCrawl,
		wrapperTarget: fixture.wrapperTarget,
		pendingHtml: fixture.pendingHtml,
		pendingPdf: fixture.pendingPdf,
		pendingUpload: fixture.pendingUpload,
		mediaUpload: fixture.mediaUpload,
		oauthModel: fixture.oauth.oauthModel,
		email: fixture.email,
		emailVerification: fixture.emailVerification,
		passwordReset: fixture.passwordReset,
		browserHandoff: fixture.browserHandoff,
		hostedCheckout: fixture.hostedCheckout,
		pendingSignup: fixture.pendingSignup,
		subscriptionProviders: fixture.subscriptionProviders,
		trialScheduler: fixture.trialScheduler,
		subscriptionBilling: fixture.subscriptionBilling,
		paymentMethods: fixture.paymentMethods,
		botDefense: fixture.botDefense,
		conversions: fixture.conversions,
		analytics: analyticsBundle,
		subscriptionEvents: subscriptionBundle,
		funnelEvents: funnelBundle,
		passwordResetRefusals: passwordResetRefusalsBundle,
	};
}

export interface TestAppHarness extends TestAppResult, RunningServer {}

export function useTestServer(overrides?: TestAppOverrides): (fixture: TestAppFixture) => TestAppHarness {
	return useServerForFixture((fixture) => createTestApp(fixture, overrides));
}

export async function signInPassingAdminChallenge(input: {
	server: Server;
	email: string;
	password: string;
	secret: Buffer;
	atMs: number;
}) {
	const agent = request.agent(input.server);
	await agent.post("/login").type("form").send({ email: input.email, password: input.password });
	const challenge = await agent
		.post(ADMIN_MFA_PATH)
		.type("form")
		.send({ code: totpCodeAt({ secret: input.secret, atMs: input.atMs }) });
	assert.equal(challenge.status, 303);
	assert.equal(challenge.headers.location, "/admin");
	return agent;
}
