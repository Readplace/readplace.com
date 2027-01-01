/* c8 ignore start -- composition root, no logic to test */
import { RunBulkArticlesCommand, CancelSubscriptionCommand, CheckUnreadSavesCommand, ComputeRelatedPassesCommand, ComputeRelatedPastReadsCommand, DeleteAccountCommand, ExportUserDataCommand, LinkDequeuedEvent, LinkQueuedEvent, SaveLinkCommand, MediaUploadCommittedEvent, MediaUploadStagedEvent, QueueEntryCreatedEvent, RecrawlLinkInitiatedEvent, RemoveMyContentCommand, RecrawlEmailIssueLinksCommand, ResolveArticleOnViewCommand, SaveAnonymousLinkCommand, SaveLinkRawHtmlCommand, SaveLinkRawPdfCommand, StaleCheckRequestedEvent, SubmitLinkCommand, UpdateFetchTimestampCommand } from "@packages/infra-components";
import { initDynamoBulkSelections } from "../bulk-articles/selection-store";
import { SSMClient } from "@aws-sdk/client-ssm";
import { initSendMetaConversion } from "../meta-conversions";
import { initMetaEpubEnrollment } from "../meta-epub-enrollment";
import { initSsmAdminTotpSecrets } from "./admin-totp-secrets/ssm-admin-totp-secrets";
import {
	ADMIN_TOTP_SECRETS_PARAMETER_NAME,
	parseAdminTotpSecretsParameter,
} from "../web/pages/admin/admin-totp-secrets";
import { initAuthDiagnosticRecorder } from "../auth-diagnostics/record";
import assert from "node:assert";
import {
	initRecordEngagementActivity,
	type EngagementEvent,
} from "../domain/engagement/engagement-events";
import { initRecoverAuthenticatedToken } from "../oauth-refresh/authenticate";
import { CredentialHistory } from "../oauth-refresh/evidence";
import { initVerifyRefreshRecovery } from "../oauth-refresh/recovery";
import { initDynamoRefreshOutcomes } from "../oauth-refresh/dynamodb-outcomes";
import { defineDynamoTable } from "@packages/storage-client";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initDynamoDbAuth } from "./auth/dynamodb-auth";
import { parseDynamoTables } from "./dynamodb-tables";
import { initOnboardingSignals } from "@packages/onboarding-signals";
import {
	initDynamoDbCanaryReports,
	initDynamoDbEngagementStarter,
	initDynamoDbReadlistDefinitions,
	initDynamoDbReadlistFitOverrides,
	initDynamoDbSavedArticleStore,
	initDynamoDbUnreadCheck,
	initDynamoDbHighlights,
	initDynamoDbReadingPlaces,
} from "@packages/article-store";
import { CRAWL_PERSONAS, DEFAULT_CRAWL_HEADERS, fallbackLinkTarget, initCrawlFetch, initFetchRedirectHop, initFetchTrackerHop, initResolveAppleNewsStoryUrl } from "@packages/crawl-article";
import { initExtractLinksFromPageUrl } from "@packages/extract-links-from-page";
import {
	WRAPPER_RESOLVE_BUDGETS,
	neverResolveChallengedTracker,
	initResolveCanonicalIdentity,
	initResolveSaveIdentity,
	initResolveWrapperTarget,
	initSubmitFreshness,
	initReplaySaveIdentity,
} from "@packages/save-article";
import { initDynamoDbOAuthModel } from "./oauth/dynamodb-oauth-model";
import { initDynamoDbOAuthClients } from "./oauth/dynamodb-oauth-clients";
import { initOAuthClientLookup } from "@packages/domain/oauth";
import { createValidateAccessToken } from "@packages/web-session";
import { initResendEmail } from "./email/resend-email";
import { initSkipReservedDomain } from "./email/skip-reserved-domain";
import { initDynamoDbEmailVerification } from "./email-verification/dynamodb-email-verification";
import { initDynamoDbPasswordReset } from "./password-reset/dynamodb-password-reset";
import { initDynamoDbBrowserHandoff } from "./browser-handoff/dynamodb-browser-handoff";
import { parseRateLimitRules } from "./rate-limit-rules";
import { initDynamoDbRateLimit } from "./rate-limit/dynamodb-rate-limit";
import { initDynamoDbOcrPagesLeft } from "./ocr-pages-left/dynamodb-ocr-pages-left";
import {
	initDynamoDbGeneratedSummary,
	initDynamoDbPastReads,
	initDynamoDbRelatedArticles,
	initDynamoDbRelatedPassRequests,
} from "@packages/article-store";
import { initDynamoDbArticleCrawl, initDynamoDbClaimResolutionOnView } from "@packages/article-store";
import { S3Client } from "@aws-sdk/client-s3";
import { SchedulerClient } from "@aws-sdk/client-scheduler";
import { initS3ReaderBook } from "./reader-book/s3-reader-book";
import { BOOK_MINIMUM_WORDS, initReadBookHighlightSource, initReadBookSection } from "./reader-book/reader-book";
import { initReadBookLocation, initS3ReadContent, initS3ReadArticleImage, initReadContentLocation, initReadCanonicalSnapshot } from "@packages/article-store";
import { initStripeSubscriptions } from "./stripe-subscriptions/stripe-subscriptions";
import { initStripePrices } from "./stripe-prices/stripe-prices";
import { initStripePaymentMethods } from "./stripe-payment-methods/stripe-payment-methods";
import { initAwsTrialScheduler } from "./trial-scheduler/aws-trial-scheduler";
import { initDynamoDbFindItemOwner, initReadArticleContent } from "@packages/article-store";
import { initCanonicalAliasStore, initClaimSavedBookmarkRecovery } from "@packages/article-store";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { initRequestResolutionOnView } from "../domain/resolve-on-view/request-resolution-on-view";
import { initHasPreviewAccess, initRequestIssueLinksOnView, skipIssueLinksOnView } from "../domain/resolve-on-view/request-issue-links-on-view";
import { initRequestStaleCheck } from "../domain/stale-check/request-stale-check";
import { initPutPendingHtml } from "./pending-html/put-pending-html";
import { initPutPendingPdf } from "./pending-pdf/put-pending-pdf";
import { initS3PendingUpload } from "./pending-upload/s3-pending-upload";
import { createPresignerClient } from "./pending-upload/mint-upload-url";
import { UPLOAD_SLOT_TTL_SECONDS } from "../web/pages/readlist/upload-slot-ttl";
import { initDynamoDbImportSession } from "./import-session/dynamodb-import-session";
import { initDynamoDbMediaUploadSessions } from "./media-upload-session/dynamodb-media-upload-sessions";
import { initDynamoDbAnonymousMediaUpload } from "./media-upload-session/dynamodb-anonymous-media-upload";
import { initS3MediaPending } from "./media-pending/s3-media-pending";
import { initS3PresignMediaImage } from "./media-image/s3-presign-media-image";
import { initS3PresignEnclosure } from "./media-objects/s3-presign-enclosure";
import { initS3ReadMediaImage } from "./media-image/s3-read-media-image";
import { initReadArticleImageByIdentity } from "./read-article-image-by-identity";
import { initDynamoDbPrivateItem } from "@packages/article-store";
import { MEDIA_KINDS, mintUploadId } from "@packages/media-contracts";
import { initDynamoDbTranscriptCharge, initDynamoDbTranscriptLedger } from "@packages/transcript-quota";
import { initS3ReadTimedDuration } from "./media-duration/s3-read-timed-duration";
import { transcriptAllowanceSecondsFromEnv } from "./transcript-allowance-env";
import { initExchangeGoogleCode } from "./google-auth/google-token";
import { initGmailAccountEmail } from "./gmail-api/gmail-account";
import { initExchangeGmailCode } from "./gmail-oauth/gmail-token";
import { deriveGmailStateSigningSecret } from "./gmail-oauth/gmail-state-secret";
import {
	initDynamoDbGmailConnection,
	initDynamoDbGmailCredentials,
	initDynamoDbGmailMapping,
	initDynamoDbGmailSender,
	initDynamoDbGmailDiscovery,
	initDynamoDbGmailMonitoring,
	initDynamoDbGmailHistoryImport,
	initDynamoDbGmailMessageUpdate,
} from "@packages/inbox-store";
import {
	DisconnectGmailCommand,
	RewriteGmailFilterCommand,
	StartGmailHistoryImportCommand,
	GmailModifyPermissionGrantedEvent,
	StartGmailSenderDiscoveryCommand,
	SubmitNewsletterSenderCommand,
} from "@packages/infra-components";
import { randomBytes, randomUUID } from "node:crypto";
import {
	type ForwardableSender,
	type GmailAccountEmail,
	type GmailHistoryImportJobId,
	GmailHistoryImportJobIdSchema,
} from "@packages/domain/gmail";
import { initCancelGmailHistoryImports } from "../domain/gmail/cancel-gmail-history-imports";
import { initS3NewsletterCatalog } from "./newsletter-catalog/s3-newsletter-catalog";
import { initExchangeAppleCode } from "./apple-auth/apple-token";
import { initCreateAppleClientSecret } from "./apple-auth/apple-client-secret";
import { deriveStateSigningSecret } from "./apple-auth/apple-state-secret";
import { initStripeCheckout } from "./stripe-checkout/stripe-checkout";
import { initDynamoDbPendingSignup } from "./pending-signup/dynamodb-pending-signup";
import { initDynamoDbSubscriptionRead, initGetEffectiveAccess } from "@packages/subscription-access";
import { initDynamoDbSubscriptionWrites } from "./subscription-providers/dynamodb-subscription-writes";
import { Logger, consoleLogger, formatErrorLogLine } from "@packages/logger";
import { initRecoverPendingBookmarks } from "./recover-pending-bookmarks";
import { isBlockedIpAddress, validateSaveableUrl } from "@packages/domain/article";
import { requireEnv } from "@packages/require-env";
import { initDynamoDbInboxAddress, initDynamoDbInboxEmail, initDynamoDbInboxEmailLink, initDynamoDbInboxSavedLink } from "@packages/inbox-store";
import { DEFAULT_INBOX_ADDRESS_PURPOSE, DEFAULT_INBOX_ALIAS, GMAIL_FORWARDING_ALIAS, LinkSweepIdSchema, NEW_CUSTOM_EMAIL_DELIVERY_MODE } from "@packages/domain/inbox";
import type { CreateRoutedInboxAddress } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type { ReadlistSlug } from "@packages/domain/readlist";
import { initReportReadlistCap } from "../observability/readlist-cap";
import type { ReadlistCapApproachedLine } from "../observability/events";
import { initDynamoDbPendingViewHighlights } from "./pending-view-highlights/dynamodb-pending-view-highlights";
import type { PublishCancelSubscriptionCommand, PublishCheckUnreadSaves, PublishComputeRelatedPasses, PublishComputeRelatedPastReads, PublishDeleteAccountCommand, PublishExportUserDataCommand, PublishLinkDequeued, PublishLinkQueued, PublishLinkSaved, PublishQueueEntryCreated, PublishRecrawlLinkInitiated, PublishRemoveMyContent, PublishResolveArticleOnView, PublishSaveAnonymousLink, PublishSaveLinkRawHtmlCommand, PublishSaveLinkRawPdfCommand, PublishStaleCheckRequested, PublishSubmitLink, PublishUpdateFetchTimestamp } from "@packages/provider-contracts/events";
import type { PublishMediaUploadCommitted, PublishMediaUploadStaged } from "@packages/domain";

/** `appOrigin` is threaded in rather than read from the environment because the
 * dev server may have bound a different port than `APP_ORIGIN` names, and every
 * absolute URL handed to a client has to point back at this process. */
export function initProdProviders(input: { appOrigin: string }) {
	const logger = Logger.from(consoleLogger);
	const logError = (message: string, error?: Error) => logger.error(formatErrorLogLine({ message, error, now: () => new Date() }));
	const logInfo = (message: string) => logger.info(JSON.stringify({ level: "INFO", timestamp: new Date().toISOString(), message }));

	const crawlFetch = initCrawlFetch({ fetch: globalThis.fetch, personas: CRAWL_PERSONAS, isBlocked: isBlockedIpAddress, logInfo, egress: { kind: "direct" } });

	const tables = parseDynamoTables(requireEnv("DYNAMODB_TABLES"));
	const articlesTable = tables.articles;
	const userArticlesTable = tables.userArticles;
	const usersTable = tables.users;
	const sessionsTable = tables.sessions;
	const oauthTable = tables.oauth;
	const verificationTokensTable = tables.verificationTokens;
	const passwordResetTokensTable = tables.passwordResetTokens;
	const pendingSignupsTable = tables.pendingSignups;
	const googleClientId = requireEnv("GOOGLE_LOGIN_CLIENT_ID");
	const googleClientSecret = requireEnv("GOOGLE_LOGIN_CLIENT_SECRET");
	const gmailClientId = requireEnv("GMAIL_INTEGRATION_CLIENT_ID");
	const gmailClientSecret = requireEnv("GMAIL_INTEGRATION_CLIENT_SECRET");
	const gmailStateSeed = requireEnv("GMAIL_INTEGRATION_STATE_SECRET");
	const appleClientId = requireEnv("APPLE_LOGIN_CLIENT_ID");
	const appleTeamId = requireEnv("APPLE_LOGIN_TEAM_ID");
	const appleKeyId = requireEnv("APPLE_LOGIN_KEY_ID");
	const applePrivateKeyPem = Buffer.from(requireEnv("APPLE_LOGIN_PRIVATE_KEY_BASE64"), "base64").toString("utf8");
	assert(applePrivateKeyPem.includes("BEGIN PRIVATE KEY"), "APPLE_LOGIN_PRIVATE_KEY_BASE64 must decode to a PKCS#8 PEM");
	const appOriginForRedirect = input.appOrigin;
	const resendApiKey = requireEnv("RESEND_API_KEY");
	const stripeApiKey = requireEnv("STRIPE_SECRET_KEY");
	const stripePublishableKey = requireEnv("STRIPE_PUBLISHABLE_KEY");
	const eventBusName = requireEnv("EVENT_BUS_NAME");
	const contentBucketName = requireEnv("CONTENT_BUCKET_NAME");
	const pendingHtmlBucketName = requireEnv("PENDING_HTML_BUCKET_NAME");
	const pendingPdfBucketName = requireEnv("PENDING_PDF_BUCKET_NAME");
	const importSessionsTable = tables.importSessions;
	const inboxAddressesTable = tables.inboxAddresses;
	const inboxEmailLinksTable = tables.inboxEmailLinks;
	const inboxSavedLinksTable = tables.inboxSavedLinks;
	const inboxAddressDomain = requireEnv("INBOX_ADDRESS_DOMAIN");
	const subscriptionProvidersTable = tables.subscriptionProviders;
	const onboardingTable = tables.onboarding;
	const rateLimitsTable = tables.rateLimits;
	const trialSchedulerGroupName = requireEnv("TRIAL_SCHEDULER_GROUP_NAME");
	const trialSchedulerRoleArn = requireEnv("TRIAL_SCHEDULER_ROLE_ARN");
	const eventBusArn = requireEnv("EVENT_BUS_ARN");
	const client = createDynamoDocumentClient();
	const ssmClient = new SSMClient({});
	const metaEpubEnabled = requireEnv<"true" | "false">("META_EPUB_CONVERSIONS_ENABLED") === "true";
	const s3Client = new S3Client({});
	const schedulerClient = new SchedulerClient({});

	const auth = initDynamoDbAuth({
	observeSession: initAuthDiagnosticRecorder({ salt: requireEnv("ANALYTICS_SALT"), now: () => new Date(), logger: Logger.fromJSON<Record<string, unknown>>() }).observeSession, client, usersTableName: usersTable, sessionsTableName: sessionsTable });
	const engagementStarter = initDynamoDbEngagementStarter({
		client,
		onboardingTableName: onboardingTable,
		notificationsTableName: tables.readerReadyNotifications,
		userArticlesTableName: userArticlesTable,
	});
	const onboardingSignals = initOnboardingSignals({ client, onboardingTableName: onboardingTable, now: () => new Date() });
	const articleStore = initDynamoDbSavedArticleStore({ client, rateLimitsTableName: rateLimitsTable, tableName: articlesTable, userArticlesTableName: userArticlesTable, logger, now: () => new Date() });
	const highlights = initDynamoDbHighlights({ client, userArticlesTableName: userArticlesTable });
	const readingPlaces = initDynamoDbReadingPlaces({ client, userArticlesTableName: userArticlesTable });
	const queueDefinitions = initDynamoDbReadlistDefinitions({ client, userArticlesTableName: userArticlesTable });
	const readlistFitOverrides = initDynamoDbReadlistFitOverrides({ client, userArticlesTableName: userArticlesTable, now: () => new Date() });
	const canonicalAlias = initCanonicalAliasStore({ client, tableName: articlesTable });
	const resolveCanonicalIdentity = initResolveCanonicalIdentity({ findIdentityRow: canonicalAlias.findIdentityRow });
	const resolveWrapperTarget = initResolveWrapperTarget({
		fetchRedirectHop: initFetchRedirectHop({ fetch: globalThis.fetch, isBlocked: isBlockedIpAddress }),
		fetchTrackerHop: initFetchTrackerHop({ fetch: globalThis.fetch, isBlocked: isBlockedIpAddress, pageTarget: fallbackLinkTarget }),
		resolveChallengedTracker: neverResolveChallengedTracker,
		resolveAppleNewsStoryUrl: initResolveAppleNewsStoryUrl({ crawlFetch, logError }),
		headers: DEFAULT_CRAWL_HEADERS,
		...WRAPPER_RESOLVE_BUDGETS,
		logger,
	});
	const saveIdentityDeps = {
		validateUrl: validateSaveableUrl,
		findIdentityRow: canonicalAlias.findIdentityRow,
		claimAlias: canonicalAlias.claimAlias,
		now: () => new Date(),
	};
	const resolveSaveIdentity = initResolveSaveIdentity({ ...saveIdentityDeps, resolveWrapperTarget });
	const resolveStoredSaveIdentity = initReplaySaveIdentity(saveIdentityDeps);
	const { findItemOwner } = initDynamoDbFindItemOwner({ client, tableName: articlesTable });
	const readArticleContent = initReadArticleContent({
		storageProviderQueryOrder: [
			initS3ReadContent({ send: (cmd) => s3Client.send(cmd), readContentLocation: initReadContentLocation({ client, tableName: articlesTable, bucketName: contentBucketName }) }),
			articleStore.readContent, // Legacy fallback for articles saved before S3 migration
		],
		findItemOwner,
		logError,
	});
	const readArticleImage = initReadArticleImageByIdentity({
		shared: initS3ReadArticleImage({
			send: (cmd) => s3Client.send(cmd),
			bucketName: contentBucketName,
		}),
		private: initS3ReadMediaImage({
			send: (cmd) => s3Client.send(cmd),
			bucketName: requireEnv("MEDIA_BUCKET_NAME"),
		}),
	});
	const oauthClients = initDynamoDbOAuthClients({ client, tableName: oauthTable, now: () => new Date() });
	const oauthClientLookup = initOAuthClientLookup({ dynamic: oauthClients });
	const oauthModel = initDynamoDbOAuthModel({
		enrollmentEnabled: requireEnv("OAUTH_REFRESH_ENROLLMENT_ENABLED") === "true",
		client,
		tableName: oauthTable,
		findUserById: auth.findUserById,
		findClient: oauthClientLookup.findClient,
		markClientActive: oauthClientLookup.markClientActive,
		secret: requireEnv("ANALYTICS_SALT"),
	});
	const credentialHistory = defineDynamoTable({ client, tableName: oauthTable, schema: CredentialHistory });
	const outcomes = initDynamoRefreshOutcomes({ client, tableName: tables.oauthOutcomes });
	const verifyRecovery = initVerifyRefreshRecovery({
		secret: requireEnv("ANALYTICS_SALT"),
		findHistory: fingerprint => credentialHistory.get({ pk: `credential#${fingerprint}` }, { consistentRead: true }),
		recover: outcomes.recover,
		now: Date.now,
		logger,
	});
	const validateAccessToken = createValidateAccessToken({ ...oauthModel, getAccessToken: initRecoverAuthenticatedToken({ getAccessToken: oauthModel.getAccessToken, recover: verifyRecovery }) });
	const summaryStore = initDynamoDbGeneratedSummary({
		client,
		tableName: articlesTable,
		now: () => new Date(),
	});
	const relatedArticlesStore = initDynamoDbRelatedArticles({
		client,
		tableName: articlesTable,
		userArticlesTableName: userArticlesTable,
	});
	const relatedPassRequests = initDynamoDbRelatedPassRequests({
		client,
		userArticlesTableName: userArticlesTable,
		now: () => new Date(),
	});
	const pastReadsStore = initDynamoDbPastReads({
		client,
		tableName: articlesTable,
		userArticlesTableName: userArticlesTable,
	});
	const crawlStore = initDynamoDbArticleCrawl({
		client,
		tableName: articlesTable,
		now: () => new Date(),
	});
	const { publishEvent } = initEventBridgePublisher({
		client: new EventBridgeClient({}),
		eventBusName,
	});
	const publishLinkSaved: PublishLinkSaved = (params) => publishEvent(SaveLinkCommand, params);
	const publishLinkQueued: PublishLinkQueued = (params) => publishEvent(LinkQueuedEvent, params);
	const publishLinkDequeued: PublishLinkDequeued = (params) => publishEvent(LinkDequeuedEvent, params);
	const publishQueueEntryCreated: PublishQueueEntryCreated = (params) => publishEvent(QueueEntryCreatedEvent, params);
	const publishComputeRelatedPastReads: PublishComputeRelatedPastReads = (params) => publishEvent(ComputeRelatedPastReadsCommand, params);
	const publishComputeRelatedPasses: PublishComputeRelatedPasses = (params) => publishEvent(ComputeRelatedPassesCommand, params);
	const publishResolveArticleOnView: PublishResolveArticleOnView = (params) => publishEvent(ResolveArticleOnViewCommand, params);
	const requestResolutionOnView = initRequestResolutionOnView({
		claimResolutionOnView: initDynamoDbClaimResolutionOnView({ client, tableName: articlesTable, now: () => new Date() }),
		publishResolveArticleOnView,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		findGeneratedSummary: summaryStore.findGeneratedSummary,
		logger,
		now: () => new Date(),
	});
	const publishRecrawlLinkInitiated: PublishRecrawlLinkInitiated = (params) => publishEvent(RecrawlLinkInitiatedEvent, params);
	const publishRemoveMyContent: PublishRemoveMyContent = (params) => publishEvent(RemoveMyContentCommand, params);
	const publishSaveAnonymousLink: PublishSaveAnonymousLink = (params) => publishEvent(SaveAnonymousLinkCommand, params);
	const publishCheckUnreadSaves: PublishCheckUnreadSaves = (params) => publishEvent(CheckUnreadSavesCommand, params);
	const publishSubmitLink: PublishSubmitLink = (params) => publishEvent(SubmitLinkCommand, params);
	const publishStaleCheckRequested: PublishStaleCheckRequested = (params) => publishEvent(StaleCheckRequestedEvent, params);
	const publishSaveLinkRawHtmlCommand: PublishSaveLinkRawHtmlCommand = (params) => publishEvent(SaveLinkRawHtmlCommand, params);
	const publishSaveLinkRawPdfCommand: PublishSaveLinkRawPdfCommand = (params) => publishEvent(SaveLinkRawPdfCommand, params);
	const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = (params) => publishEvent(UpdateFetchTimestampCommand, params);
	const publishExportUserDataCommand: PublishExportUserDataCommand = (params) => publishEvent(ExportUserDataCommand, params);
	const publishDeleteAccountCommand: PublishDeleteAccountCommand = (params) => publishEvent(DeleteAccountCommand, params);
	const publishCancelSubscriptionCommand: PublishCancelSubscriptionCommand = (params) => publishEvent(CancelSubscriptionCommand, params);
	const { putPendingHtml } = initPutPendingHtml({ client: new S3Client({}), bucketName: pendingHtmlBucketName });
	const { putPendingPdf } = initPutPendingPdf({ client: new S3Client({}), bucketName: pendingPdfBucketName });
	const { createUploadSlot, statPendingUpload, readPendingUploadPrefix } = initS3PendingUpload({
		presignerClient: createPresignerClient(),
		client: new S3Client({}),
		pdfBucketName: pendingPdfBucketName,
		htmlBucketName: pendingHtmlBucketName,
		ttlSeconds: UPLOAD_SLOT_TTL_SECONDS,
		now: () => new Date(),
	});
	const extractLinksFromPageUrl = initExtractLinksFromPageUrl({ crawlFetch, validateUrl: validateSaveableUrl });
	const googleAuth = {
		exchangeGoogleCode: initExchangeGoogleCode({
			clientId: googleClientId,
			clientSecret: googleClientSecret,
			redirectUri: `${appOriginForRedirect}/auth/google/callback`,
			fetch: globalThis.fetch,
		}),
		clientId: googleClientId,
		clientSecret: googleClientSecret,
	};
	const appleAuth = {
		exchangeAppleCode: initExchangeAppleCode({
			clientId: appleClientId,
			createClientSecret: initCreateAppleClientSecret({
				teamId: appleTeamId,
				clientId: appleClientId,
				keyId: appleKeyId,
				privateKeyPem: applePrivateKeyPem,
				now: () => new Date(),
			}),
			redirectUri: `${appOriginForRedirect}/auth/apple/callback`,
			fetch: globalThis.fetch,
		}),
		clientId: appleClientId,
		stateSigningSecret: deriveStateSigningSecret(applePrivateKeyPem),
	};

	const stripe = initStripeCheckout({
		apiKey: stripeApiKey,
		fetch: globalThis.fetch,
	});
	const stripeSubscriptions = initStripeSubscriptions({
		apiKey: stripeApiKey,
		fetch: globalThis.fetch,
	});
	const stripePrices = initStripePrices({
		apiKey: stripeApiKey,
		fetch: globalThis.fetch,
	});
	const paymentMethods = initStripePaymentMethods({
		apiKey: stripeApiKey,
		fetch: globalThis.fetch,
		logger,
	});
	const pendingSignup = initDynamoDbPendingSignup({ client, tableName: pendingSignupsTable, logger: consoleLogger });
	const subscriptionProviders = {
		...initDynamoDbSubscriptionRead({ client, tableName: subscriptionProvidersTable }),
		...initDynamoDbSubscriptionWrites({
			client,
			tableName: subscriptionProvidersTable,
			now: () => new Date(),
		}),
	};
	const trialScheduler = initAwsTrialScheduler({
		client: schedulerClient,
		scheduleGroupName: trialSchedulerGroupName,
		schedulerRoleArn: trialSchedulerRoleArn,
		eventBusArn,
	});
	const { savePrivateItem } = initDynamoDbPrivateItem({
		client,
		tableName: articlesTable,
		userArticlesTableName: userArticlesTable,
	});
	const { markMediaUploadCommitted } = initDynamoDbMediaUploadSessions({ client, tableName: tables.mediaUploadSessions });
	const anonymousMediaUpload = initDynamoDbAnonymousMediaUpload({
		client,
		tableName: tables.mediaUploadSessions,
		now: () => new Date(),
	});
	const { mintMediaPendingPost, headMediaPendingOriginal, readMediaPendingPrefix } = initS3MediaPending({
		presignerClient: createPresignerClient(),
		client: new S3Client({}),
		bucketName: requireEnv("MEDIA_BUCKET_NAME"),
	});
	const { presignMediaImage } = initS3PresignMediaImage({ client: s3Client, bucketName: requireEnv("MEDIA_BUCKET_NAME") });
	const { presignEnclosure } = initS3PresignEnclosure({ client: s3Client, bucketName: requireEnv("MEDIA_BUCKET_NAME") });
	const publishMediaUploadCommitted: PublishMediaUploadCommitted = (params) => publishEvent(MediaUploadCommittedEvent, params);
	const transcriptAllowanceSeconds = transcriptAllowanceSecondsFromEnv();
	const transcriptLedgerDeps = {
		client,
		tableName: tables.media,
		now: () => new Date(),
		delay: (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
	};
	const { chargeTranscriptQuota } = initDynamoDbTranscriptCharge({
		...transcriptLedgerDeps,
		allowanceSeconds: transcriptAllowanceSeconds,
	});
	const { refundUnstartedCharge } = initDynamoDbTranscriptLedger(transcriptLedgerDeps);
	const { readTimedDuration } = initS3ReadTimedDuration({
		client: new S3Client({}),
		bucketName: requireEnv("MEDIA_BUCKET_NAME"),
		headMediaPendingOriginal,
		now: () => Date.now(),
	});
	const publishMediaUploadStaged: PublishMediaUploadStaged = (params) => publishEvent(MediaUploadStagedEvent, params);
	const importSessionStore = initDynamoDbImportSession({
		client,
		tableName: importSessionsTable,
		now: () => new Date(),
	});
	const inboxAddressStore = initDynamoDbInboxAddress({
		client,
		tableName: inboxAddressesTable,
		now: () => new Date(),
	});
	const inboxEmailStore = initDynamoDbInboxEmail({ client, tableName: tables.inboxEmails });
	const inboxEmailLinkStore = initDynamoDbInboxEmailLink({ client, tableName: inboxEmailLinksTable });
	const issueLinkRecrawlOnViewEnabled = requireEnv<"true" | "false">("ISSUE_LINK_RECRAWL_ON_VIEW_ENABLED") === "true";
	const hasIssueLinkPreviewAccess = initHasPreviewAccess(initGetEffectiveAccess({ findSubscriptionByUserId: subscriptionProviders.findByUserId, now: () => new Date() }));
	const requestIssueLinksOnView = issueLinkRecrawlOnViewEnabled
		? initRequestIssueLinksOnView({
				claimLinkSweep: inboxEmailStore.claimLinkSweep,
				releaseLinkSweep: inboxEmailStore.releaseLinkSweep,
				publishRecrawlEmailIssueLinks: (detail) => publishEvent(RecrawlEmailIssueLinksCommand, detail),
				hasPreviewAccess: hasIssueLinkPreviewAccess,
				newSweepId: () => LinkSweepIdSchema.parse(randomUUID()),
				logger,
				now: () => new Date(),
			})
		: skipIssueLinksOnView;
	const inboxSavedLinkStore = initDynamoDbInboxSavedLink({ client, tableName: inboxSavedLinksTable, now: () => new Date() });

	const gmailCredentialsStore = initDynamoDbGmailCredentials({
		client,
		tableName: tables.gmailCredentials,
		now: () => new Date(),
	});

	const gmailHistoryImportStore = initDynamoDbGmailHistoryImport({
		client,
		tableName: tables.gmailHistoryImports,
	});
	const newsletterCatalog = initS3NewsletterCatalog({
		client: s3Client,
		bucketName: requireEnv("NEWSLETTER_CATALOG_BUCKET_NAME"),
		logger,
	});

	const gmailIntegration = {
		exchangeGmailCode: initExchangeGmailCode({
			clientId: gmailClientId,
			clientSecret: gmailClientSecret,
			redirectUri: `${appOriginForRedirect}/integrations/gmail/callback`,
			fetch: globalThis.fetch,
		}),
		findGmailAccountEmail: initGmailAccountEmail({
			fetch: globalThis.fetch,
		}),
		clientId: gmailClientId,
		stateSecret: deriveGmailStateSigningSecret(gmailStateSeed),
		gmailCredentialsStore,
		gmailConnectionStore: initDynamoDbGmailConnection({
			client,
			tableName: tables.gmailConnections,
			now: () => new Date(),
		}),
		gmailSenderStore: initDynamoDbGmailSender({
			client,
			tableName: tables.gmailSenders,
			now: () => new Date(),
		}),
		gmailMappingStore: initDynamoDbGmailMapping({
			client,
			tableName: tables.gmailMappings,
			now: () => new Date(),
		}),
		gmailDiscoveryStore: initDynamoDbGmailDiscovery({
			client,
			tableName: tables.gmailDiscovery,
			now: () => new Date(),
		}),
		gmailMonitoringStore: initDynamoDbGmailMonitoring({
			client,
			tableName: tables.gmailMonitoring,
			now: () => new Date(),
		}),
		publishStartGmailSenderDiscovery: async (detail: { userId: UserId }) => {
			await publishEvent(StartGmailSenderDiscoveryCommand, detail);
		},
		mintGatewayAddress: async ({ userId }: { userId: UserId }) => {
			const entry = await inboxAddressStore.createAddress({
				userId,
				domain: inboxAddressDomain,
				name: GMAIL_FORWARDING_ALIAS,
				purpose: "gmail-forwarding",
			});
			return entry.address;
		},
		findInboxAddress: inboxAddressStore.findByAddress,
		publishRewriteGmailFilter: async (detail: {
			userId: UserId;
			reason: "forwarding-confirmed" | "sender-added" | "sender-removed" | "retry-requested" | "reconnected" | "readlist-deleted";
		}) => {
			await publishEvent(RewriteGmailFilterCommand, detail);
		},
		publishDisconnectGmail: async (detail: { userId: UserId }) => {
			await publishEvent(DisconnectGmailCommand, detail);
		},
		getOrCreateReadlistAddress: ({ userId, readlist }: { userId: UserId; readlist: ReadlistSlug }) =>
			inboxAddressStore.getOrCreateReadlistAddress({ userId, domain: inboxAddressDomain, readlist }),
		findReadlistAddress: inboxAddressStore.findReadlistAddress,
		retireReadlistAddress: inboxAddressStore.retireReadlistAddress,
		gmailHistoryImportStore,
		cancelGmailHistoryImports: initCancelGmailHistoryImports({ imports: gmailHistoryImportStore, now: () => new Date() }),
		publishStartGmailHistoryImport: async (detail: { userId: UserId; jobId: GmailHistoryImportJobId; generation: string }) => {
			await publishEvent(StartGmailHistoryImportCommand, detail);
		},
		publishGmailModifyPermissionGranted: async (detail: { userId: UserId; accountEmail: GmailAccountEmail }) => {
			await publishEvent(GmailModifyPermissionGrantedEvent, detail);
		},
		gmailMessageUpdateStore: initDynamoDbGmailMessageUpdate({ client, tableName: tables.gmailHistoryImports }),
		publishSubmitNewsletterSender: async (detail: { senderEmail: ForwardableSender }) => {
			await publishEvent(SubmitNewsletterSenderCommand, detail);
		},
		newGmailHistoryImportJobId: () => GmailHistoryImportJobIdSchema.parse(randomBytes(16).toString("hex")),
		newGmailHistoryImportGeneration: randomUUID,
		diagnosticsLogger: logger,
	};
	const { consumeRateLimit, consumeRateLimitOnce, claimRateLimitUnits } = initDynamoDbRateLimit({
		client,
		tableName: rateLimitsTable,
		now: () => new Date(),
		delay: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
	});
	// Strict (no defaults) so a deploy missing a limit fails at cold start
	// instead of silently running unthrottled. Values come from the Pulumi
	// stack config via the Lambda environment.
	const rateLimitRules = parseRateLimitRules(requireEnv("RATE_LIMITS"));
	const { requestStaleCheck } = initRequestStaleCheck({
		consumeRateLimit,
		rule: rateLimitRules.staleCheck,
		publishStaleCheckRequested,
		getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: subscriptionProviders.findByUserId, now: () => new Date() }),
		logger,
	});
	const { refreshArticleIfStale: refreshArticleIfStaleStored } = initSubmitFreshness({
		deferUntilSaved: true,
		findArticleByUrl: articleStore.findArticleByUrl,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		resolveSaveIdentity: resolveStoredSaveIdentity,
		requestStaleCheck,
	});

	const readBookLocation = initReadBookLocation({ client, tableName: articlesTable, minimumWords: BOOK_MINIMUM_WORDS });
	const readerBook = initS3ReaderBook({ get: (cmd) => s3Client.send(cmd), put: (cmd) => s3Client.send(cmd) });

	return {
		recordEngagementActivity: initRecordEngagementActivity({
			state: engagementStarter,
			logger: Logger.fromJSON<EngagementEvent>(),
		}),
		...auth,
		...articleStore,
		...initDynamoDbUnreadCheck({ client, userArticlesTableName: userArticlesTable }),
		...initRecoverPendingBookmarks({
			store: articleStore, client, tableName: userArticlesTable, publishEvent, logger, now: () => new Date(),
			claimBookmarkRecovery: initClaimSavedBookmarkRecovery({ client, userArticlesTableName: userArticlesTable }),
		}),
		deleteArticleHighlights: highlights.deleteArticleHighlights,
		listArticleHighlights: highlights.listArticleHighlights,
		listAllUserHighlights: highlights.listAllUserHighlights,
		readCanonicalSnapshot: initReadCanonicalSnapshot({ client, tableName: articlesTable }),
		createHighlight: highlights.createHighlight,
		deleteHighlight: highlights.deleteHighlight,
		updateHighlightNote: highlights.updateHighlightNote,
		saveReadingPlace: readingPlaces.saveReadingPlace,
		findReadingPlace: readingPlaces.findReadingPlace,
		deleteReadingPlace: readingPlaces.deleteReadingPlace,
		...queueDefinitions,
		...readlistFitOverrides,
		createReadlistDefinition: initReportReadlistCap({
			createReadlistDefinition: queueDefinitions.createReadlistDefinition,
			metricLog: Logger.fromJSON<ReadlistCapApproachedLine>().info,
		}),
		readArticleContent,
		readBookSection: initReadBookSection({ readLocation: readBookLocation, readSection: readerBook.readSection }),
		readBookHighlightSource: initReadBookHighlightSource({ readLocation: readBookLocation, readText: readerBook.readText }),
		findItemOwner,
		readArticleImage,
		importSessionStore,
		savePrivateItem,
		...initDynamoDbPendingViewHighlights({ client, tableName: tables.pendingViewHighlights, now: () => new Date() }),
		markMediaUploadCommitted,
		...anonymousMediaUpload,
		mintMediaPendingPost,
		headMediaPendingOriginal,
		readMediaPendingPrefix,
		presignMediaImage,
		presignEnclosure,
		publishMediaUploadCommitted,
		mediaKinds: MEDIA_KINDS,
		readDurationByMeter: new Map([["transcript-seconds" as const, readTimedDuration]]),
		transcriptAllowanceSeconds,
		chargeTranscriptQuota,
		refundUnstartedCharge,
		publishMediaUploadStaged,
		mintUploadId: () => mintUploadId(randomBytes),
		extractLinksFromPageUrl,
		provisionInboxAddress: async (userId: UserId) => {
			await inboxAddressStore.createAddress({
				userId,
				domain: inboxAddressDomain,
				name: DEFAULT_INBOX_ALIAS,
				purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
				deliveryMode: NEW_CUSTOM_EMAIL_DELIVERY_MODE,
			});
		},
		listInboxAddresses: inboxAddressStore.listAddressesByUserId,
		setInboxAddressReadlist: inboxAddressStore.setAddressReadlist,
		createRoutedInboxAddress: (input: Parameters<CreateRoutedInboxAddress>[0]) =>
			inboxAddressStore.createRoutedAddress({ ...input, domain: inboxAddressDomain, purpose: DEFAULT_INBOX_ADDRESS_PURPOSE, deliveryMode: NEW_CUSTOM_EMAIL_DELIVERY_MODE }),
		clearReadlistFromAddresses: inboxAddressStore.clearReadlistFromAddresses,
		listReceivedSenders: inboxEmailStore.listReceivedSenders,
		bulkArticles: {
			store: initDynamoBulkSelections(client, userArticlesTable),
			dispatch: (detail: import("zod").z.infer<typeof RunBulkArticlesCommand.detailSchema>) => publishEvent(RunBulkArticlesCommand, detail),
		},
		listIssueLinks: inboxEmailLinkStore.listLinksByEmail,
		findIssueLink: inboxEmailLinkStore.getLink,
		findIssueLinkSaveStates: inboxSavedLinkStore.findSavedLinks,
		subscriptionProviders,
		trialScheduler,
		createSubscriptionOnExistingCustomer: stripeSubscriptions.createSubscriptionOnExistingCustomer,
		findSubscriptionNextCharge: stripeSubscriptions.findSubscriptionNextCharge,
		findSubscriptionPaymentMethod: stripeSubscriptions.findSubscriptionPaymentMethod,
		listInvoices: stripeSubscriptions.listInvoices,
		reverseScheduledCancellation: stripeSubscriptions.reverseScheduledCancellation,
		paymentMethods,
		resolvePriceId: stripePrices.resolvePriceId,
		stripePublishableKey,

		...initSkipReservedDomain({
			...initResendEmail(resendApiKey),
			logger,
		}),
		...initDynamoDbEmailVerification({ client, tableName: verificationTokensTable }),
		...initDynamoDbPasswordReset({ client, tableName: passwordResetTokensTable }),
		...initDynamoDbBrowserHandoff({ client, tableName: tables.browserHandoffCodes, now: () => new Date() }),
		...stripe,
		...pendingSignup,
		googleAuth,
		gmailIntegration,
		readNewsletterCatalog: newsletterCatalog.readCatalog,
		writeNewsletterCatalog: newsletterCatalog.writeCatalog,
		findCanaryReport: initDynamoDbCanaryReports({ client, tableName: tables.canaryReports }).findCanaryReport,
		// A reader can revoke an earlier grant even while delivery is disabled.
		metaEpubEnrollment: initMetaEpubEnrollment({ client, tableName: rateLimitsTable, now: () => new Date() }),
		sendMetaConversion: initSendMetaConversion({
			enabled: metaEpubEnabled,
			appOrigin: input.appOrigin,
			getParameter: (command, signal) => ssmClient.send(command, { abortSignal: signal }),
			fetch: globalThis.fetch,
			logFailure: (failure) => logger.error("Meta conversion delivery failed", failure),
		}),
		readAdminTotpSecrets: initSsmAdminTotpSecrets({
			getParameter: (command) => ssmClient.send(command),
			parameterName: ADMIN_TOTP_SECRETS_PARAMETER_NAME,
			parseAdminTotpSecretsParameter,
		}),
		appleAuth,
		oauthModel,
		revokeAllUserOAuthTokens: oauthModel.revokeAllUserOAuthTokens,
		revokeOtherUserOAuthGrants: oauthModel.revokeOtherUserOAuthGrants,
		listUserOAuthClients: oauthModel.listUserOAuthClients,
		revokeUserOAuthClient: oauthModel.revokeUserOAuthClient,
		validateAccessToken,
		findOAuthClient: oauthClientLookup.findClient,
		validateOAuthRedirectUri: oauthClientLookup.validateRedirectUri,
		registerOAuthClient: oauthClients.registerClient,
		publishLinkSaved,
		publishLinkQueued,
		publishLinkDequeued,
		publishQueueEntryCreated,
		publishComputeRelatedPastReads,
		publishComputeRelatedPasses,
		requestResolutionOnView,
		requestIssueLinksOnView,
		findIssueLinkSweep: inboxEmailStore.findLinkSweep,
		readRelatedPassRequestState: relatedPassRequests.readRelatedPassRequestState,
		markRelatedPassesRequested: relatedPassRequests.markRelatedPassesRequested,
		publishRecrawlLinkInitiated,
		publishRemoveMyContent,
		publishSaveAnonymousLink,
		publishSubmitLink,
		requestStaleCheck,
		publishSaveLinkRawHtmlCommand,
		publishSaveLinkRawPdfCommand,
		publishUpdateFetchTimestamp,
		publishExportUserDataCommand,
		publishDeleteAccountCommand,
		publishCancelSubscriptionCommand,
		publishCheckUnreadSaves,
		putPendingHtml,
		putPendingPdf,
		createUploadSlot,
		statPendingUpload,
		readPendingUploadPrefix,
		findRelatedArticles: relatedArticlesStore.findRelatedArticles,
		findPastReads: pastReadsStore.findPastReads,
		findGeneratedSummary: summaryStore.findGeneratedSummary,
		findGeneratedSummaries: summaryStore.findGeneratedSummaries,
		markSummaryPending: summaryStore.markSummaryPending,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		findArticleCrawlStatuses: crawlStore.findArticleCrawlStatuses,
		findArticleFreshness: articleStore.findArticleFreshness,
		findArticleCrawlVersions: articleStore.findArticleCrawlVersions,
		markCrawlPending: crawlStore.markCrawlPending,
		startOperatorRecrawl: crawlStore.startOperatorRecrawl,
		findOperatorRecrawl: crawlStore.findOperatorRecrawl,
		failOperatorRecrawlDispatch: crawlStore.failOperatorRecrawlDispatch,
		refreshArticleIfStale: refreshArticleIfStaleStored,
		refreshArticleIfStaleStored,
		resolveCanonicalIdentity,
		findIdentityRow: canonicalAlias.findIdentityRow,
		resolveFirstVisitIdentity: resolveSaveIdentity,
		resolveWrapperTarget,
		pinContentSource: canonicalAlias.pinContentSource,
		findContentSourceUrl: canonicalAlias.findContentSourceUrl,
		getOnboardingSignals: onboardingSignals.getOnboardingSignals,
		recordNativeAppAnyActivity: onboardingSignals.recordNativeAppAnyActivity,
		recordNativeAppSavedArticle: onboardingSignals.recordNativeAppSavedArticle,
		recordSmartReadlistMinimumReached: onboardingSignals.recordSmartReadlistMinimumReached,
		recordNextReadMinimumReached: onboardingSignals.recordNextReadMinimumReached,
		recordEmailStepMarkedDone: onboardingSignals.recordEmailStepMarkedDone,
		recordGmailStepDismissed: onboardingSignals.recordGmailStepDismissed,
		recordOnboardingOutstandingVersion: onboardingSignals.recordOnboardingOutstandingVersion,
		recordMarkReadAcrossQueuesAcknowledged:
			onboardingSignals.recordMarkReadAcrossQueuesAcknowledged,
		recordDeleteArticleAcknowledged: onboardingSignals.recordDeleteArticleAcknowledged,
		consumeRateLimit,
		consumeRateLimitOnce,
		claimRateLimitUnits,
		readOcrPagesLeft: initDynamoDbOcrPagesLeft({ client, tableName: rateLimitsTable, now: () => new Date() }).readOcrPagesLeft,
		rateLimitRules,
	};
}
/* c8 ignore stop */
