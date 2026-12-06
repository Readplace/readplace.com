/* c8 ignore start -- composition root, no logic to test */
import type { CrawlAttemptOutcome } from "@packages/domain/article-aggregate";
import { initLocalBulkOperations } from "../bulk-articles/local-operations";
import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { FindGeneratedSummaries } from "@packages/provider-contracts/article-summary";
import { randomBytes, randomUUID } from "node:crypto";
import type { BillingPlan } from "@packages/provider-contracts/subscription-providers";
import { blockedCauseForStatus } from "@packages/article-state-types";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { initInMemoryGmailCredentials } from "@packages/test-fixtures/providers/gmail-credentials";
import { initGmailAccessToken } from "./gmail-api/gmail-access-token";
import { initGmailAccountEmail } from "./gmail-api/gmail-account";
import { initGmailFilters } from "./gmail-api/gmail-filters";
import { initGmailMailbox } from "./gmail-api/gmail-mailbox";
import { initRevokeGmailGrant } from "./gmail-api/gmail-revoke";
import { initConfirmOnConnectGmailConnection } from "../domain/gmail/confirm-on-connect-gmail-connection";
import { initDisconnectGmail } from "../domain/gmail/disconnect-gmail";
import { initDiscoverGmailSenders } from "../domain/gmail/discover-gmail-senders";
import { initLocalGmailCommands } from "../domain/gmail/local-gmail-commands";
import { initRewriteGmailFilter } from "../domain/gmail/rewrite-gmail-filter";
import { initRunGmailDiscoveryLocally } from "../domain/gmail/run-gmail-discovery-locally";
import type { GmailIntegrationProviders } from "../web/pages/integrations/gmail-integration.types";
import { initCancelGmailHistoryImports } from "../domain/gmail/cancel-gmail-history-imports";
import { initUpdateNewsletterCatalog } from "../domain/newsletter-catalog/update-newsletter-catalog";
import {
	initInMemoryGmailHistoryImport,
	initInMemoryGmailMessageUpdate,
} from "@packages/test-fixtures/providers/gmail-history-import";
import { initInMemoryNewsletterCatalog } from "@packages/test-fixtures/providers/newsletter-catalog";
import { initInMemoryCanaryReports } from "@packages/test-fixtures/providers/canary-report";
import { GmailHistoryImportJobIdSchema } from "@packages/domain/gmail";
import { mergeSubmittedSender } from "@packages/domain/newsletter-catalog";
import { initInMemoryGmailDiscovery } from "@packages/test-fixtures/providers/gmail-discovery";
import { initInMemoryGmailMonitoring } from "@packages/test-fixtures/providers/gmail-monitoring";
import { initExchangeGmailCode } from "./gmail-oauth/gmail-token";
import { deriveGmailStateSigningSecret } from "./gmail-oauth/gmail-state-secret";
import { hashPassword, verifyPassword } from "@packages/domain/user";
import {
	initInMemoryEngagementStarter,
	initInMemoryOnboardingSignals,
} from "@packages/test-fixtures/providers/onboarding-signals";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryHighlights } from "@packages/test-fixtures/providers/highlights";
import type { ExtractPdf } from "@packages/crawl-article";
import {
	CRAWL_PERSONAS,
	DEFAULT_CRAWL_HEADERS,
	initCrawlArticle,
	rejectDocumentLandingPage,
	initFetchPinnedCrawl,
	initCrawlFetch,
	fallbackLinkTarget,
	initFetchRedirectHop,
	initFetchTrackerHop,
	initFetchThumbnailImage,
	initResolveAppleNewsStoryUrl,
	type ThumbnailNotDeliveredEvent,
} from "@packages/crawl-article";
import { initExtractLinksFromPageUrl } from "@packages/extract-links-from-page";
import { initCrawlAndFinalizeArticle, initFinalizeArticle, type PutImageObject } from "@packages/finalize-article";
import type { PublishStaleCheckRequested } from "@packages/provider-contracts/events";
import { activateCoverageRules, initArticleCoverageRules, initArticleSiteRules, initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { initRefreshArticleIfStale } from "@packages/finalize-article";
import {
	createListUserOAuthClients,
	createOAuthModel,
	createRevokeAllUserOAuthTokens,
	createRevokeOtherUserOAuthGrants,
	createRevokeUserOAuthClient,
	initInMemoryOAuthClients,
	initInMemoryOAuthModel,
} from "@packages/test-fixtures/providers/oauth";
import { initOAuthClientLookup } from "@packages/domain/oauth";
import { createValidateAccessToken } from "@packages/web-session";
import { initLogEmail } from "./email/log-email";
import { initInMemoryEmailVerification } from "@packages/test-fixtures/providers/email-verification";
import { initInMemoryPasswordReset } from "@packages/test-fixtures/providers/password-reset";
import { initInMemoryBrowserHandoff } from "@packages/test-fixtures/providers/browser-handoff";
import { initInMemoryOcrPagesLeft, initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { OCR_PAGE_QUOTA_RULE } from "@packages/domain/ocr-page-allowance";
import { parseRateLimitRules } from "./rate-limit-rules";
import { devSummariseInline } from "./article-summary/dev-summarise-inline";
import { initInMemoryArticleCrawl, initInMemoryClaimResolutionOnView } from "@packages/test-fixtures/providers/article-crawl";
import { initRequestResolutionOnView } from "../domain/resolve-on-view/request-resolution-on-view";
import { initHasPreviewAccess, initRequestIssueLinksOnView } from "../domain/resolve-on-view/request-issue-links-on-view";
import { initRequestStaleCheck } from "../domain/stale-check/request-stale-check";
import { initGetEffectiveAccess } from "@packages/subscription-access";
import { initInMemoryGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { batchFromSingular } from "../batch-from-singular";
import { initReadArticleContent } from "@packages/article-store";
import { initInMemoryPaymentMethods } from "@packages/test-fixtures/providers/payment-methods";
import { initInMemorySubscriptionBilling } from "@packages/test-fixtures/providers/subscription-billing";
import { initInMemoryTrialScheduler } from "@packages/test-fixtures/providers/trial-scheduler";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import {
	initInMemoryCancelSubscriptionCommand,
	initInMemoryDeleteAccountCommand,
	initInMemoryExportUserDataCommand,
} from "@packages/test-fixtures/providers/events";
import {
	initInMemoryComputeRelatedPastReads,
	initInMemoryComputeRelatedPasses,
	initInMemoryRecrawlEmailIssueLinks,
	initInMemoryResolveArticleOnView,
	initInMemoryQueueEntryCreated,
	initInMemoryLinkDequeued,
	initInMemoryLinkQueued,
	initInMemoryLinkSaved,
} from "@packages/test-fixtures/providers/events";
import {
	initInMemoryPastReads,
	initInMemoryRelatedArticles,
	initInMemoryRelatedPassRequests,
} from "@packages/test-fixtures/providers/related-articles";
import { initInMemoryRecrawlLinkInitiated } from "@packages/test-fixtures/providers/events";
import { initInMemorySaveAnonymousLink, initInMemorySubmitLink } from "@packages/test-fixtures/providers/events";
import { initInMemoryStaleCheckRequested } from "@packages/test-fixtures/providers/events";
import { initInMemorySaveLinkRawHtmlCommand } from "@packages/test-fixtures/providers/events";
import { initInMemorySaveLinkRawPdfCommand } from "@packages/test-fixtures/providers/events";
import { initInMemoryRefreshArticleContent } from "@packages/test-fixtures/providers/events";
import { initInMemoryRemoveMyContent } from "@packages/test-fixtures/providers/events";
import { initInMemoryUpdateFetchTimestamp } from "@packages/test-fixtures/providers/events";
import { initInMemoryPendingHtml } from "@packages/test-fixtures/providers/pending-html";
import { initInMemoryPendingPdf } from "@packages/test-fixtures/providers/pending-pdf";
import { initInMemoryPendingUpload } from "@packages/test-fixtures/providers/pending-upload";
import { UPLOAD_SLOT_TTL_SECONDS } from "../web/pages/readlist/upload-slot-ttl";
import { initInMemoryImportSession } from "@packages/test-fixtures/providers/import-session";
import {
	initInMemoryMediaPending,
	initInMemoryMediaUploadCommitted,
	initInMemoryMediaUploadStaged,
	initInMemoryMediaUploadSessions,
	initInMemoryPresignEnclosure,
	initInMemoryPresignMediaImage,
} from "@packages/test-fixtures/providers/media-upload-session";
import { MEDIA_KINDS, mintUploadId } from "@packages/media-contracts";
import { parseBuffer } from "music-metadata";
import { initReadPendingTimedDuration } from "./media-duration/read-pending-timed-duration";
import {
	initInMemoryTranscriptCharge,
	initInMemoryTranscriptLedger,
	initInMemoryTranscriptQuotaRows,
} from "@packages/test-fixtures/providers/transcript-quota";
import { transcriptAllowanceSecondsFromEnv } from "./transcript-allowance-env";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { initInMemoryInboxEmail, initInMemoryInboxEmailLink, initInMemoryInboxSavedLink } from "@packages/test-fixtures/providers/inbox-email";
import { initInMemoryGmailConnection } from "@packages/test-fixtures/providers/gmail-connection";
import { initInMemoryGmailSender } from "@packages/test-fixtures/providers/gmail-sender";
import { initInMemoryGmailMapping } from "@packages/test-fixtures/providers/gmail-mapping";
import { initExchangeGoogleCode } from "./google-auth/google-token";
import { initExchangeAppleCode } from "./apple-auth/apple-token";
import { initCreateAppleClientSecret } from "./apple-auth/apple-client-secret";
import { deriveStateSigningSecret } from "./apple-auth/apple-state-secret";
import { initInMemoryHostedCheckout } from "@packages/test-fixtures/providers/hosted-checkout";
import { initInMemoryPendingSignup } from "@packages/test-fixtures/providers/pending-signup";
import { Logger, consoleLogger, formatErrorLogLine } from "@packages/logger";
import {
	WRAPPER_RESOLVE_BUDGETS,
	neverResolveChallengedTracker,
	initResolveCanonicalIdentity,
	initRefreshWithSaveIdentity,
	initResolveSaveIdentity,
	initSubmitFreshness,
	initResolveWrapperTarget,
	neverResolveWrapperTarget,
} from "@packages/save-article";
import { ALL_COVERAGE_RULES_OFF, ARTICLE_REFRESH_DEADLINE_MS, isBlockedIpAddress, validateSaveableUrl } from "@packages/domain/article";
import { getEnv, requireEnv } from "@packages/require-env";
import { parseAdminTotpSecrets } from "../web/pages/admin/admin-totp-secrets";
import { DEFAULT_INBOX_ADDRESS_PURPOSE, DEFAULT_INBOX_ALIAS, GMAIL_FORWARDING_ALIAS, LinkSweepIdSchema } from "@packages/domain/inbox";
import type { CreateRoutedInboxAddress } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import { initInMemoryPendingViewHighlights } from "./pending-view-highlights/in-memory-pending-view-highlights";

/**
 * Hutch SSR does not run PDF extraction in-process — the
 * `comprehensive-crawl-command` Lambda owns OCR. When crawlArticle hits a PDF
 * response during a freshness check, this stub fires a StaleCheckRequested
 * event and returns `failed` so refreshArticleIfStale skips inline; the
 * stale-check chain then routes the URL through `SimpleCrawlUnsupportedEvent`
 * → policy → `ComprehensiveCrawlCommand`, letting the
 * comprehensive Lambda re-fetch + OCR and emit `RefreshContentExtractedEvent`
 * without ever pulling mupdf into the hutch or stale-check process.
 */
function createPdfDeferralStub(publishStaleCheckRequested: PublishStaleCheckRequested): ExtractPdf {
	return async ({ url }) => {
		await publishStaleCheckRequested({ url });
		return { kind: "failed", reason: "PDF extraction deferred to stale-check Lambda for vision OCR" };
	};
}

export function initDevProviders(input: { appOrigin: string; putImageObject: PutImageObject }) {
	const logger = Logger.from(consoleLogger);
	const logError = (message: string, error?: Error) => logger.error(formatErrorLogLine({ message, error, now: () => new Date() }));
	const logInfo = (message: string) => logger.info(message.startsWith('{"level":"INFO",') ? message : JSON.stringify({ level: "INFO", timestamp: new Date().toISOString(), message }));

	const crawlFetch = initCrawlFetch({ fetch: globalThis.fetch, personas: CRAWL_PERSONAS, isBlocked: isBlockedIpAddress, logInfo, egress: { kind: "direct" } });
	const staleTtlMs = ARTICLE_REFRESH_DEADLINE_MS;

	const auth = initInMemoryAuth({ hashPassword, verifyPassword, now: () => new Date() });
	const articleStore = initInMemoryArticleStore();
	const highlights = initInMemoryHighlights();
	const engagementStarter = initInMemoryEngagementStarter({ library: articleStore });
	const onboardingSignals = initInMemoryOnboardingSignals({ now: () => new Date() });
	const oauthClients = initInMemoryOAuthClients({ now: () => new Date() });
	const oauthClientLookup = initOAuthClientLookup({ dynamic: oauthClients });
	const oauthModelDeps = initInMemoryOAuthModel();
	const oauthModel = createOAuthModel(oauthModelDeps, {
		findUserById: auth.findUserById,
		findClient: oauthClientLookup.findClient,
		markClientActive: oauthClientLookup.markClientActive,
	});
	const revokeAllUserOAuthTokens = createRevokeAllUserOAuthTokens(oauthModelDeps);
	const revokeOtherUserOAuthGrants = createRevokeOtherUserOAuthGrants(oauthModelDeps);
	const listUserOAuthClients = createListUserOAuthClients(oauthModelDeps);
	const revokeUserOAuthClient = createRevokeUserOAuthClient(oauthModelDeps);
	const devStripe = initInMemoryHostedCheckout({ checkoutBaseUrl: "https://checkout.stripe.test", now: () => new Date() });
	const devStripeSubscriptions = initInMemorySubscriptionBilling();
	const devPendingSignup = initInMemoryPendingSignup();
	const devSubscriptionProviders = initInMemorySubscriptionProviders({ now: () => new Date() });
	const devPaymentMethods = initInMemoryPaymentMethods();
	const devTrialScheduler = initInMemoryTrialScheduler();
	const devGoogleClientId = getEnv("GOOGLE_LOGIN_CLIENT_ID");
	const devGoogleClientSecret = getEnv("GOOGLE_LOGIN_CLIENT_SECRET");
	assert(
		(devGoogleClientId && devGoogleClientSecret) || (!devGoogleClientId && !devGoogleClientSecret),
		"GOOGLE_LOGIN_CLIENT_ID and GOOGLE_LOGIN_CLIENT_SECRET must both be set or both unset",
	);
	const googleAuth = devGoogleClientId && devGoogleClientSecret
		? {
			exchangeGoogleCode: initExchangeGoogleCode({
				clientId: devGoogleClientId,
				clientSecret: devGoogleClientSecret,
				redirectUri: `http://localhost:${getEnv("PORT") || "3000"}/auth/google/callback`,
				fetch: globalThis.fetch,
			}),
			clientId: devGoogleClientId,
			clientSecret: devGoogleClientSecret,
		}
		: undefined;
	const inboxAddressStore = initInMemoryInboxAddress({ now: () => new Date() });
	const inboxEmailStore = initInMemoryInboxEmail();
	const inboxEmailLinkStore = initInMemoryInboxEmailLink();
	const inboxSavedLinkStore = initInMemoryInboxSavedLink();
	const inboxAddressDomain = requireEnv("INBOX_ADDRESS_DOMAIN");
	const gmailClientId = getEnv("GMAIL_INTEGRATION_CLIENT_ID");
	const gmailClientSecret = getEnv("GMAIL_INTEGRATION_CLIENT_SECRET");
	const gmailStateSeed = getEnv("GMAIL_INTEGRATION_STATE_SECRET");
	assert(
		(gmailClientId && gmailClientSecret && gmailStateSeed) ||
			(!gmailClientId && !gmailClientSecret && !gmailStateSeed),
		"GMAIL_INTEGRATION_CLIENT_ID, GMAIL_INTEGRATION_CLIENT_SECRET and GMAIL_INTEGRATION_STATE_SECRET must all be set or all unset",
	);
	const gmailCredentialsStore = initInMemoryGmailCredentials({ now: () => new Date() });
	const gmailConnectionStore = initInMemoryGmailConnection({ now: () => new Date() });
	const gmailDiscoveryStore = initInMemoryGmailDiscovery({ now: () => new Date() });
	const gmailMonitoringStore = initInMemoryGmailMonitoring({ now: () => new Date() });
	const gmailHistoryImportStore = initInMemoryGmailHistoryImport();
	const gmailMessageUpdateStore = initInMemoryGmailMessageUpdate();
	const cancelGmailHistoryImports = initCancelGmailHistoryImports({ imports: gmailHistoryImportStore, now: () => new Date() });
	const newsletterCatalog = initInMemoryNewsletterCatalog(undefined);
	const updateNewsletterCatalog = initUpdateNewsletterCatalog({
		readCatalog: newsletterCatalog.readCatalog,
		writeCatalog: newsletterCatalog.writeCatalog,
		maxAttempts: 3,
	});

	const buildGmailIntegration = (settings: {
		clientId: string;
		clientSecret: string;
		stateSeed: string;
	}): GmailIntegrationProviders => {
		const { clientId, clientSecret, stateSeed } = settings;
		const gmailSenderStore = initInMemoryGmailSender({ now: () => new Date() });
		const gmailMappingStore = initInMemoryGmailMapping({ now: () => new Date() });
		const gmailAccessToken = initGmailAccessToken({ clientId, clientSecret, credentials: gmailCredentialsStore, fetch: globalThis.fetch, now: () => new Date(), logger });
		const gmailFilterDeps = {
			filters: initGmailFilters({ accessToken: gmailAccessToken, fetch: globalThis.fetch }),
			connections: gmailConnectionStore,
			addresses: inboxAddressStore,
			now: () => new Date(),
			logger,
		};
		const rewriteGmailFilter = initRewriteGmailFilter({ ...gmailFilterDeps, mappings: gmailMappingStore });
		const disconnectGmail = initDisconnectGmail({
			connections: gmailConnectionStore,
			credentials: gmailCredentialsStore,
			senders: gmailSenderStore,
			discovery: gmailDiscoveryStore,
			monitoring: gmailMonitoringStore,
			addresses: inboxAddressStore,
			removeGmailFilter: initRewriteGmailFilter({ ...gmailFilterDeps, mappings: { listMappings: async () => [] } }),
			revokeGmailGrant: initRevokeGmailGrant({ fetch: globalThis.fetch }),
			cancelGmailHistoryImports,
			historyImports: gmailHistoryImportStore,
			logger,
		});
		const { publishRewriteGmailFilter, publishDisconnectGmail } = initLocalGmailCommands({ rewriteGmailFilter, disconnectGmail, logger });
		const runGmailDiscoveryLocally = initRunGmailDiscoveryLocally({
			discover: initDiscoverGmailSenders({
				connections: gmailConnectionStore,
				discovery: gmailDiscoveryStore,
				newGeneration: randomUUID,
				mailbox: initGmailMailbox({ accessToken: gmailAccessToken, fetch: globalThis.fetch }),
			}),
			discovery: gmailDiscoveryStore,
			waitForNextPage: () => new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
			logger,
		});
		return {
			exchangeGmailCode: initExchangeGmailCode({
				clientId,
				clientSecret,
				redirectUri: `http://localhost:${getEnv("PORT") || "3000"}/integrations/gmail/callback`,
				fetch: globalThis.fetch,
			}),
			findGmailAccountEmail: initGmailAccountEmail({ fetch: globalThis.fetch }),
			clientId,
			stateSecret: deriveGmailStateSigningSecret(stateSeed),
			gmailCredentialsStore,
			gmailConnectionStore: initConfirmOnConnectGmailConnection({ connections: gmailConnectionStore }),
			gmailDiscoveryStore,
			gmailMonitoringStore,
			publishStartGmailSenderDiscovery: async ({ userId }: { userId: UserId }) => {
				void runGmailDiscoveryLocally({ userId });
			},
			gmailSenderStore,
			gmailMappingStore,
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
			publishRewriteGmailFilter,
			publishDisconnectGmail,
			getOrCreateReadlistAddress: ({ userId, readlist }) =>
				inboxAddressStore.getOrCreateReadlistAddress({ userId, domain: inboxAddressDomain, readlist }),
			findReadlistAddress: inboxAddressStore.findReadlistAddress,
			retireReadlistAddress: inboxAddressStore.retireReadlistAddress,
			gmailHistoryImportStore,
			cancelGmailHistoryImports,
			publishStartGmailHistoryImport: async (detail) => {
				logger.info("[gmail-history-import] start requested; the job stays queued without a local runner", detail);
			},
			publishGmailModifyPermissionGranted: async (detail) => {
				logger.info("[gmail-message-update] permission granted; pending Gmail updates wait without a local runner", detail);
			},
			gmailMessageUpdateStore,
			publishSubmitNewsletterSender: async ({ senderEmail }) => {
				await updateNewsletterCatalog((document) => mergeSubmittedSender(document, { from: senderEmail, now: new Date() }));
			},
			newGmailHistoryImportJobId: () => GmailHistoryImportJobIdSchema.parse(randomBytes(16).toString("hex")),
			newGmailHistoryImportGeneration: randomUUID,
			diagnosticsLogger: logger,
		};
	};
	const gmailIntegration =
		gmailClientId && gmailClientSecret && gmailStateSeed
			? buildGmailIntegration({ clientId: gmailClientId, clientSecret: gmailClientSecret, stateSeed: gmailStateSeed })
			: undefined;
	const devAppleClientId = getEnv("APPLE_LOGIN_CLIENT_ID");
	const devAppleTeamId = getEnv("APPLE_LOGIN_TEAM_ID");
	const devAppleKeyId = getEnv("APPLE_LOGIN_KEY_ID");
	const devApplePrivateKeyBase64 = getEnv("APPLE_LOGIN_PRIVATE_KEY_BASE64");
	assert(
		(devAppleClientId && devAppleTeamId && devAppleKeyId && devApplePrivateKeyBase64) ||
			(!devAppleClientId && !devAppleTeamId && !devAppleKeyId && !devApplePrivateKeyBase64),
		"APPLE_LOGIN_CLIENT_ID, APPLE_LOGIN_TEAM_ID, APPLE_LOGIN_KEY_ID and APPLE_LOGIN_PRIVATE_KEY_BASE64 must all be set or all unset",
	);
	const devApplePrivateKeyPem = devApplePrivateKeyBase64
		? Buffer.from(devApplePrivateKeyBase64, "base64").toString("utf8")
		: undefined;
	const appleAuth =
		devAppleClientId && devAppleTeamId && devAppleKeyId && devApplePrivateKeyPem
			? {
				exchangeAppleCode: initExchangeAppleCode({
					clientId: devAppleClientId,
					createClientSecret: initCreateAppleClientSecret({
						teamId: devAppleTeamId,
						clientId: devAppleClientId,
						keyId: devAppleKeyId,
						privateKeyPem: devApplePrivateKeyPem,
						now: () => new Date(),
					}),
					redirectUri: `http://localhost:${getEnv("PORT") || "3000"}/auth/apple/callback`,
					fetch: globalThis.fetch,
				}),
				clientId: devAppleClientId,
				stateSigningSecret: deriveStateSigningSecret(devApplePrivateKeyPem),
			}
			: {
				// appleAuth is mandatory (the /auth/apple route always mounts), but local
				// dev has no Apple key and can't complete Apple's handshake from localhost,
				// so the exchange is stubbed; the button still redirects to Apple.
				exchangeAppleCode: async () => {
					throw new Error("Apple sign-in is not configured for local development");
				},
				clientId: "dev.readplace.apple-login",
				stateSigningSecret: "dev-apple-state-signing-secret",
			};
	const crawlStore = initInMemoryArticleCrawl({ now: () => new Date() });
	const summaryStore = initInMemoryGeneratedSummary({ findItemOwner: articleStore.findItemOwner });
	const { publishStaleCheckRequested } = initInMemoryStaleCheckRequested({ logger: consoleLogger });
	const extractPdf = createPdfDeferralStub(publishStaleCheckRequested);
	const { siteRules } = initArticleSiteRules({ logInfo: logger.info, crawlFetch, logError });
	const logThumbnailNotDelivered = Logger.fromJSON<ThumbnailNotDeliveredEvent>().warn;
	const crawlArticle = initFetchPinnedCrawl({
		crawlArticle: initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch, siteRules, extractPdf, logWarn: logger.warn, logError, logInfo, logThumbnailNotDelivered }),
		findAdoptedFetchUrl: articleStore.findAdoptedFetchUrl,
	});
	const extractLinksFromPageUrl = initExtractLinksFromPageUrl({ crawlFetch, validateUrl: validateSaveableUrl });
	const { parseHtml } = initReadabilityParser({
		logWarn: logger.warn,
		siteRules,
		readabilityAdditions,
		logError,		coverageRules: activateCoverageRules({ rules: initArticleCoverageRules(), modes: ALL_COVERAGE_RULES_OFF }),
	});
	const fetchThumbnailImage = initFetchThumbnailImage({ crawlFetch, logError, logInfo, logThumbnailNotDelivered });
	const finalizeArticle = initFinalizeArticle({
		parseHtml,
		downloadMedia: async () => [],
		processContent: async ({ html }) => html,
		fetchThumbnailImage,
		putImageObject: input.putImageObject,
		imagesCdnBaseUrl: input.appOrigin,
	});
	const crawlAndFinalizeArticle = initCrawlAndFinalizeArticle({
		crawlArticle, // dev: crawlArticle is built with extractPdf, so PDFs extract inline
		finalizeArticle,
	});
	const finaliseSummaryFromContent = async (params: { url: string; html: string }) => {
		await summaryStore.markSummaryPending({ url: params.url });
		const summary = devSummariseInline({ html: params.html });
		if (summary.kind === "ready") {
			await summaryStore.markSummaryReady({ url: params.url, summary: summary.summary, excerpt: summary.excerpt });
			return;
		}
		await summaryStore.markSummarySkipped({ url: params.url, reason: summary.reason });
	};
	const runCrawlAndSummariseInline = async (url: string): Promise<CrawlAttemptOutcome> => {
		const result = await crawlAndFinalizeArticle({ url });
		if (result.status === "unsupported") {
			await crawlStore.markCrawlUnsupported({ url, reason: result.reason });
			return { kind: "failed", reason: { kind: "parse-error", detail: `unsupported: ${result.reason}` } };
		}
		if (result.status === "failed") {
			await crawlStore.markCrawlFailed({ url, reason: result.reason });
			return { kind: "failed", reason: { kind: "parse-error", detail: result.reason } };
		}
		if (result.status === "not-found") {
			await crawlStore.markCrawlFailed({ url, reason: `not-found: HTTP ${result.httpStatus}` });
			return { kind: "failed", reason: { kind: "not-found", httpStatus: result.httpStatus } };
		}
		if (result.status === "blocked") {
			const reason = { kind: "blocked", cause: blockedCauseForStatus(result.httpStatus) } as const;
			await crawlStore.markCrawlFailed({ url, reason: JSON.stringify(reason) });
			return { kind: "failed", reason };
		}
		if (result.status === "not-modified") return { kind: "kept", comparison: "compared" };
		await articleStore.writeContent({ url, content: result.article.html });
		// Prod records the crawl instant via the RefreshArticleContent Lambda; dev's
		// inline crawl must stamp it too, otherwise contentFetchedAt stays unset.
		await articleStore.setContentFetchedAt({ url, at: new Date().toISOString() });
		await crawlStore.markCrawlReady({ url });
		await finaliseSummaryFromContent({ url, html: result.article.html });
		return { kind: "replaced" };
	};
	const { publishLinkQueued } = initInMemoryLinkQueued({ logger: consoleLogger });
	const { publishLinkDequeued } = initInMemoryLinkDequeued({ logger: consoleLogger });
	const { publishQueueEntryCreated } = initInMemoryQueueEntryCreated({ logger: consoleLogger });
	const { publishComputeRelatedPastReads } = initInMemoryComputeRelatedPastReads({
		logger: consoleLogger,
	});
	const { publishComputeRelatedPasses } = initInMemoryComputeRelatedPasses({
		logger: consoleLogger,
	});
	const { publishResolveArticleOnView: logOnlyPublishResolveArticleOnView } = initInMemoryResolveArticleOnView({ logger: consoleLogger });
	const publishResolveArticleOnView: typeof logOnlyPublishResolveArticleOnView = async (params) => {
		await logOnlyPublishResolveArticleOnView(params);
		if (params.axes === "crawl-and-summary") {
			await runCrawlAndSummariseInline(params.url);
			return;
		}
		const html = await articleStore.readContent(ArticleResourceUniqueId.parse(params.url));
		if (html === undefined) return;
		await finaliseSummaryFromContent({ url: params.url, html });
	};
	const requestResolutionOnView = initRequestResolutionOnView({
		claimResolutionOnView: initInMemoryClaimResolutionOnView({ crawl: crawlStore, summary: summaryStore, findItemOwner: articleStore.findItemOwner, now: () => new Date() }),
		publishResolveArticleOnView,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		findGeneratedSummary: summaryStore.findGeneratedSummary,
		logger,
		now: () => new Date(),
	});
	const { findRelatedArticles, readSettledNextRead, forgetRow: forgetNextReadRow } = initInMemoryRelatedArticles({
		findArticleByUrl: articleStore.findArticleByUrl,
		findArticleById: articleStore.findArticleById,
		findItemOwner: articleStore.findItemOwner,
	});
	const { findPastReads, readPastReadsState, forgetRow: forgetPastReadsRow } = initInMemoryPastReads({
		findArticleByUrl: articleStore.findArticleByUrl,
		findArticleById: articleStore.findArticleById,
		findItemOwner: articleStore.findItemOwner,
	});
	articleStore.onDefaultRowDeleted(forgetNextReadRow);
	articleStore.onDefaultRowDeleted(forgetPastReadsRow);
	const { readRelatedPassRequestState, markRelatedPassesRequested } = initInMemoryRelatedPassRequests({
		readSavedRowRelatedRequest: articleStore.readSavedRowRelatedRequest,
		stampRelatedPassesRequested: articleStore.stampRelatedPassesRequested,
		readSettledNextRead,
		readPastReadsState,
		now: () => new Date(),
	});
	const { publishLinkSaved: logOnlyPublishLinkSaved } = initInMemoryLinkSaved({ logger: consoleLogger });
	const publishLinkSaved: typeof logOnlyPublishLinkSaved = async (params) => {
		await logOnlyPublishLinkSaved(params);
		await runCrawlAndSummariseInline(params.url);
	};
	const { publishSaveAnonymousLink: logOnlyPublishSaveAnonymousLink } = initInMemorySaveAnonymousLink({ logger: consoleLogger });
	const publishSaveAnonymousLink: typeof logOnlyPublishSaveAnonymousLink = async (params) => {
		await logOnlyPublishSaveAnonymousLink(params);
		await runCrawlAndSummariseInline(params.url);
	};
	const { publishRecrawlLinkInitiated: logOnlyPublishRecrawlLinkInitiated } = initInMemoryRecrawlLinkInitiated({ logger: consoleLogger });
	const publishRecrawlLinkInitiated: typeof logOnlyPublishRecrawlLinkInitiated = async (params) => {
		await logOnlyPublishRecrawlLinkInitiated(params);
		const outcome = await runCrawlAndSummariseInline(params.url);
		crawlStore.settleOperatorRecrawl({ url: params.url, attemptId: params.saveAttemptId, outcome });
	};
	const { publishRefreshArticleContent } = initInMemoryRefreshArticleContent({ logger: consoleLogger });
	const { publishRemoveMyContent } = initInMemoryRemoveMyContent({ logger: consoleLogger });
	const { publishUpdateFetchTimestamp } = initInMemoryUpdateFetchTimestamp({ logger: consoleLogger });
	const { publishSaveLinkRawHtmlCommand } = initInMemorySaveLinkRawHtmlCommand({ logger: consoleLogger });
	const { publishSaveLinkRawPdfCommand } = initInMemorySaveLinkRawPdfCommand({ logger: consoleLogger });
	const { publishExportUserDataCommand } = initInMemoryExportUserDataCommand({ logger: consoleLogger });
	const { publishDeleteAccountCommand } = initInMemoryDeleteAccountCommand({ logger: consoleLogger });
	const { publishCancelSubscriptionCommand } = initInMemoryCancelSubscriptionCommand({ logger: consoleLogger });
	const { publishSubmitLink } = initInMemorySubmitLink();
	const { putPendingHtml } = initInMemoryPendingHtml();
	const { putPendingPdf } = initInMemoryPendingPdf();
	const resolveCanonicalIdentity = initResolveCanonicalIdentity({ findIdentityRow: articleStore.findIdentityRow });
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
		findIdentityRow: articleStore.findIdentityRow,
		claimAlias: articleStore.claimAlias,
		now: () => new Date(),
	};
	const resolveSaveIdentity = initResolveSaveIdentity({ ...saveIdentityDeps, resolveWrapperTarget });
	const resolveStoredSaveIdentity = initResolveSaveIdentity({ ...saveIdentityDeps, resolveWrapperTarget: neverResolveWrapperTarget });
	const { createUploadSlot, statPendingUpload, readPendingUploadPrefix } = initInMemoryPendingUpload({
		uploadBaseUrl: `${input.appOrigin}/e2e/s3`,
		now: () => new Date(),
		ttlSeconds: UPLOAD_SLOT_TTL_SECONDS,
	});
	const { refreshArticleIfStale: refreshResolvedArticleIfStale } = initRefreshArticleIfStale({
		findArticleFreshness: articleStore.findArticleFreshness,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		crawlArticle,
		finalizeArticle,
		publishRefreshArticleContent,
		publishUpdateFetchTimestamp,
		resolveCanonicalIdentity: async (url) => {
			const identity = await resolveSaveIdentity(url);
			assert(identity.status === "resolved", "The wrapper original could not be resolved");
			return { url: identity.url, originalUrl: identity.originalUrl };
		},
		now: () => new Date(),
		staleTtlMs,
	});
	const { refreshArticleIfStale } = initRefreshWithSaveIdentity({
		resolveSaveIdentity,
		refreshArticleIfStale: refreshResolvedArticleIfStale,
	});

	const importSessionStore = initInMemoryImportSession({ now: () => new Date() });

	// In-process counters are valid here because dev runs a single long-lived
	// server. Defaults are liberal — every local/e2e request shares 127.0.0.1,
	// so prod-strength per-IP limits would throttle a full e2e run.
	const { consumeRateLimit, claimRateLimitUnits } = initInMemoryRateLimit({ now: () => new Date() });
	const rateLimitRules = parseRateLimitRules(requireEnv("RATE_LIMITS"));
	const { requestStaleCheck } = initRequestStaleCheck({
		consumeRateLimit,
		rule: rateLimitRules.staleCheck,
		publishStaleCheckRequested,
		getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: devSubscriptionProviders.findByUserId, now: () => new Date() }),
		logger,
	});
	const { refreshArticleIfStale: refreshArticleIfStaleStored } = initSubmitFreshness({
		findArticleByUrl: articleStore.findArticleByUrl,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		resolveSaveIdentity: resolveStoredSaveIdentity,
		requestStaleCheck,
	});
	const transcriptAllowanceSeconds = transcriptAllowanceSecondsFromEnv();
	const transcriptQuotaRows = initInMemoryTranscriptQuotaRows();
	const mediaPending = initInMemoryMediaPending({ uploadBaseUrl: `${input.appOrigin}/e2e/s3-media` });

	return {
		...auth,
		...articleStore,
		deleteArticleHighlights: highlights.deleteArticleHighlights,
		listArticleHighlights: highlights.listArticleHighlights,
		createHighlight: highlights.createHighlight,
		deleteHighlight: highlights.deleteHighlight,
		updateHighlightNote: highlights.updateHighlightNote,
		readArticleContent: initReadArticleContent({
			storageProviderQueryOrder: [articleStore.readContent],
			findItemOwner: articleStore.findItemOwner,
			logError,
		}),
		importSessionStore,
		...initInMemoryPendingViewHighlights({ now: () => new Date() }),
		...initInMemoryMediaUploadSessions(),
		...mediaPending,
		presignMediaImage: initInMemoryPresignMediaImage().presignMediaImage,
		presignEnclosure: initInMemoryPresignEnclosure().presignEnclosure,
		publishMediaUploadCommitted: initInMemoryMediaUploadCommitted().publishMediaUploadCommitted,
		mediaKinds: MEDIA_KINDS,
		readDurationByMeter: new Map([["transcript-seconds" as const, initReadPendingTimedDuration({
			...mediaPending,
			parseTimedMetadata: (bytes) => parseBuffer(bytes, undefined, { duration: true, skipCovers: true }),
		})]]),
		transcriptAllowanceSeconds,
		...initInMemoryTranscriptCharge({ rows: transcriptQuotaRows, allowanceSeconds: transcriptAllowanceSeconds, now: () => new Date() }),
		refundUnstartedCharge: initInMemoryTranscriptLedger({ rows: transcriptQuotaRows }).refundUnstartedCharge,
		publishMediaUploadStaged: initInMemoryMediaUploadStaged().publishMediaUploadStaged,
		mintUploadId: () => mintUploadId(randomBytes),
		extractLinksFromPageUrl,
		provisionInboxAddress: async (userId: UserId) => {
			await inboxAddressStore.createAddress({
				userId,
				domain: inboxAddressDomain,
				name: DEFAULT_INBOX_ALIAS,
				purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
			});
		},
		listInboxAddresses: inboxAddressStore.listAddressesByUserId,
		setInboxAddressReadlist: inboxAddressStore.setAddressReadlist,
		createRoutedInboxAddress: (input: Parameters<CreateRoutedInboxAddress>[0]) =>
			inboxAddressStore.createRoutedAddress({ ...input, domain: inboxAddressDomain, purpose: DEFAULT_INBOX_ADDRESS_PURPOSE }),
		clearReadlistFromAddresses: inboxAddressStore.clearReadlistFromAddresses,
		listReceivedSenders: inboxEmailStore.listReceivedSenders,
		bulkArticles: initLocalBulkOperations({ articles: articleStore, findArticleById: articleStore.findArticleById, findUserById: auth.findUserById,
			listSenderIssues: inboxEmailStore.listEmailsByUserId, listIssueLinks: inboxEmailLinkStore.listLinksByEmail, resolveCanonicalIdentity,
			publishLinkQueued, publishLinkDequeued, now: () => new Date() }),
		listSenderIssues: inboxEmailStore.listEmailsByUserId,
		listIssueLinks: inboxEmailLinkStore.listLinksByEmail,
		findIssueLink: inboxEmailLinkStore.getLink,
		findIssueLinkSaveStates: inboxSavedLinkStore.findSavedLinks,
		subscriptionProviders: devSubscriptionProviders,
		trialScheduler: devTrialScheduler,
		createSubscriptionOnExistingCustomer: devStripeSubscriptions.createSubscriptionOnExistingCustomer,
		findSubscriptionNextCharge: devStripeSubscriptions.findSubscriptionNextCharge,
		findSubscriptionPaymentMethod: devStripeSubscriptions.findSubscriptionPaymentMethod,
		listInvoices: devStripeSubscriptions.listInvoices,
		reverseScheduledCancellation: devStripeSubscriptions.reverseScheduledCancellation,
		paymentMethods: devPaymentMethods,
		resolvePriceId: async (plan: BillingPlan) => `price_dev_${plan}`,
		stripePublishableKey: getEnv("STRIPE_PUBLISHABLE_KEY"),

		...initLogEmail({ logger: Logger.from(consoleLogger) }),
		...initInMemoryEmailVerification(),
		...initInMemoryPasswordReset(),
		...initInMemoryBrowserHandoff({ now: () => new Date() }),
		createCheckoutSession: devStripe.createCheckoutSession,
		retrieveCheckoutSession: devStripe.retrieveCheckoutSession,
		storePendingSignup: devPendingSignup.storePendingSignup,
		findPendingSignup: devPendingSignup.findPendingSignup,
		claimPendingSignup: devPendingSignup.claimPendingSignup,
		googleAuth,
		gmailIntegration,
		readNewsletterCatalog: newsletterCatalog.readCatalog,
		writeNewsletterCatalog: newsletterCatalog.writeCatalog,
		findCanaryReport: initInMemoryCanaryReports().findCanaryReport,
		readAdminTotpSecrets: async () => parseAdminTotpSecrets(requireEnv("ADMIN_TOTP_SECRETS")),
		appleAuth,
		oauthModel,
		revokeAllUserOAuthTokens,
		revokeOtherUserOAuthGrants,
		listUserOAuthClients,
		revokeUserOAuthClient,
		validateAccessToken: createValidateAccessToken(oauthModel),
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
		requestIssueLinksOnView: initRequestIssueLinksOnView({
			claimLinkSweep: inboxEmailStore.claimLinkSweep,
			releaseLinkSweep: inboxEmailStore.releaseLinkSweep,
			publishRecrawlEmailIssueLinks: initInMemoryRecrawlEmailIssueLinks({ logger: consoleLogger }).publishRecrawlEmailIssueLinks,
			hasPreviewAccess: initHasPreviewAccess(initGetEffectiveAccess({ findSubscriptionByUserId: devSubscriptionProviders.findByUserId, now: () => new Date() })),
			newSweepId: () => LinkSweepIdSchema.parse(randomUUID()),
			logger,
			now: () => new Date(),
		}),
		findIssueLinkSweep: inboxEmailStore.findLinkSweep,
		canRecrawlIssueLinks: initHasPreviewAccess(initGetEffectiveAccess({ findSubscriptionByUserId: devSubscriptionProviders.findByUserId, now: () => new Date() })),
		readRelatedPassRequestState,
		markRelatedPassesRequested,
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
		putPendingHtml,
		putPendingPdf,
		createUploadSlot,
		statPendingUpload,
		readPendingUploadPrefix,
		findRelatedArticles,
		findPastReads,
		findGeneratedSummary: summaryStore.findGeneratedSummary,
		findGeneratedSummaries: ({ urls, viewer, generatedContent }: Parameters<FindGeneratedSummaries>[0]) =>
			batchFromSingular((url: string) => summaryStore.findGeneratedSummary({ url, viewer, generatedContent }))(urls),
		markSummaryPending: summaryStore.markSummaryPending,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		findArticleCrawlStatuses: batchFromSingular(crawlStore.findArticleCrawlStatus),
		markCrawlPending: crawlStore.markCrawlPending,
		startOperatorRecrawl: crawlStore.startOperatorRecrawl,
		findOperatorRecrawl: crawlStore.findOperatorRecrawl,
		failOperatorRecrawlDispatch: crawlStore.failOperatorRecrawlDispatch,
		refreshArticleIfStale,
		refreshArticleIfStaleStored,
		resolveCanonicalIdentity,
		resolveFirstVisitIdentity: resolveSaveIdentity,
		resolveWrapperTarget,
		recordEngagementActivity: engagementStarter.recordEngagementActivity,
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
		claimRateLimitUnits,
		readOcrPagesLeft: initInMemoryOcrPagesLeft({ pagesLeft: OCR_PAGE_QUOTA_RULE.limit }).readOcrPagesLeft,
		rateLimitRules,
	};
}
/* c8 ignore stop */
