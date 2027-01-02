import { createHash, randomBytes } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type CrawlArticle, resolveDocumentUrl } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";
import { noopLogger } from "@packages/logger";
import { ALL_COVERAGE_RULES_OFF, calculateReadTime, shownSummary, storedArticleBody, validateSaveableUrl } from "@packages/domain/article";
import type {
	BotDefenseEvent,
	ConversionEvent,
} from "@packages/provider-contracts/auth";
import type { ParseArticleResult, ParseHtml } from "@packages/article-parser";
import type { InMemorySettleOperatorRecrawl } from "@packages/provider-contracts/article-crawl";
import type { ParseArticle } from "@packages/web-test-harness";
import { activateCoverageRules, initArticleCoverageRules, initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { initInMemoryArticleCrawl } from "./providers/article-crawl/in-memory-article-crawl";
import { initInMemoryArticleStore } from "./providers/article-store/in-memory-article-store";
import { initInMemoryAuth } from "./providers/auth/in-memory-auth";
import { initInMemoryEmail } from "./providers/email/in-memory-email";
import { initInMemoryEmailVerification } from "./providers/email-verification/in-memory-email-verification";
import { initInMemoryPasswordReset } from "./providers/password-reset/in-memory-password-reset";
import { initInMemoryBrowserHandoff } from "./providers/browser-handoff/in-memory-browser-handoff";
import { initInMemoryRateLimit } from "./providers/rate-limit/in-memory-rate-limit";
import { initInMemoryOcrPagesLeft } from "./providers/rate-limit/in-memory-ocr-pages-left";
import { OCR_PAGE_QUOTA_RULE } from "@packages/domain/ocr-page-allowance";
import { initInMemoryWrapperTarget } from "./providers/wrapper-target/in-memory-wrapper-target";
import { initInMemoryEngagementStarter } from "./providers/onboarding-signals/in-memory-engagement-starter";
import { initInMemoryOnboardingSignals } from "./providers/onboarding-signals/in-memory-onboarding-signals";
import { initInMemoryPendingHtml } from "./providers/pending-html/in-memory-pending-html";
import { initInMemoryPendingPdf } from "./providers/pending-pdf/in-memory-pending-pdf";
import { initInMemoryPendingUpload } from "./providers/pending-upload/in-memory-pending-upload";
import {
	initInMemoryMediaPending,
	initInMemoryMediaUploadCommitted,
	initInMemoryMediaUploadStaged,
	initInMemoryMediaUploadSessions,
	initInMemoryPresignEnclosure,
	initInMemoryPresignMediaImage,
} from "./providers/media-upload-session/in-memory-media-upload-session";
import { mintUploadId } from "@packages/media-contracts";
import { initInMemoryPendingSignup } from "./providers/pending-signup/in-memory-pending-signup";
import { initInMemoryHostedCheckout } from "./providers/hosted-checkout/in-memory-hosted-checkout";
import { initInMemorySubscriptionBilling } from "./providers/subscription-billing/in-memory-subscription-billing";
import { initInMemorySubscriptionProviders } from "./providers/subscription-providers/in-memory-subscription-providers";
import { initInMemoryPaymentMethods } from "./providers/payment-methods/in-memory-payment-methods";
import { initInMemoryTrialScheduler } from "./providers/trial-scheduler/in-memory-trial-scheduler";
import { initInMemoryImportSession } from "./providers/import-session/in-memory-import-session";
import { initInMemoryInboxAddress } from "./providers/inbox-address/in-memory-inbox-address";
import { initInMemoryNewsletterCatalog } from "./providers/newsletter-catalog/in-memory-newsletter-catalog";
import { initInMemoryCanaryReports } from "./providers/canary-report/in-memory-canary-report";
import { initInMemoryInboxEmail } from "./providers/inbox-email/in-memory-inbox-email";
import { initInMemoryInboxEmailLink } from "./providers/inbox-email/in-memory-inbox-email-link";
import { initInMemoryInboxSavedLink } from "./providers/inbox-email/in-memory-inbox-saved-link";
import type { ExtractLinksFromPageUrl } from "@packages/extract-links-from-page";
import { initInMemorySaveLinkRawHtmlCommand } from "./providers/events/in-memory-save-link-raw-html-command";
import { initInMemorySaveLinkRawPdfCommand } from "./providers/events/in-memory-save-link-raw-pdf-command";
import { initInMemoryExportUserDataCommand } from "./providers/events/in-memory-export-user-data-command";
import { initInMemoryDeleteAccountCommand } from "./providers/events/in-memory-delete-account-command";
import { initInMemoryCancelSubscriptionCommand } from "./providers/events/in-memory-cancel-subscription-command";
import {
	createListUserOAuthClients,
	createOAuthModel,
	createExpireUserAccessTokens,
	createRevokeAllUserOAuthTokens,
	createRevokeOtherUserOAuthGrants,
	createRevokeUserOAuthClient,
	initInMemoryOAuthModel,
} from "./providers/oauth/oauth-model";
import { initInMemoryOAuthClients } from "./providers/oauth/in-memory-oauth-clients";
import { AppleIdSchema } from "./providers/apple-auth/apple-auth.schema";
import { initOAuthClientLookup } from "@packages/domain/oauth";
import { createValidateAccessToken } from "@packages/web-session";
import type {
	FindGeneratedSummary,
	GeneratedSummary,
	MarkSummaryPending,
} from "@packages/provider-contracts/article-summary";
import type { FindItemOwner } from "@packages/provider-contracts/article-store";
import { initInMemoryLinkDequeued } from "./providers/events/in-memory-link-dequeued";
import { initInMemoryQueueEntryCreated } from "./providers/events/in-memory-queue-entry-created";
import { initInMemoryLinkQueued } from "./providers/events/in-memory-link-queued";
import { initInMemoryRelatedArticles } from "./providers/related-articles/in-memory-related-articles";
import { initInMemoryHighlights } from "./providers/highlights/in-memory-highlights";
import { initInMemoryReadingPlaces } from "./providers/reading-places/in-memory-reading-places";
import { initInMemoryPastReads } from "./providers/related-articles/in-memory-past-reads";
import { initInMemoryRelatedPassRequests } from "./providers/related-articles/in-memory-related-pass-requests";
import { initInMemoryComputeRelatedPastReads } from "./providers/events/in-memory-compute-related-past-reads";
import { initInMemoryComputeRelatedPasses } from "./providers/events/in-memory-compute-related-passes";
import { initInMemoryCheckUnreadSaves } from "./providers/events/in-memory-check-unread-saves";
import { initInMemoryResolveArticleOnView } from "./providers/events/in-memory-resolve-article-on-view";
import { initInMemoryRecrawlEmailIssueLinks } from "./providers/events/in-memory-recrawl-email-issue-links";
import { initInMemoryClaimResolutionOnView } from "./providers/article-crawl/in-memory-resolution-on-view";
import { initInMemoryLinkSaved } from "./providers/events/in-memory-link-saved";
import { initInMemoryRecrawlLinkInitiated } from "./providers/events/in-memory-recrawl-link-initiated";
import { initInMemorySaveAnonymousLink } from "./providers/events/in-memory-save-anonymous-link";
import { initInMemorySubmitLink } from "./providers/events/in-memory-submit-link";
import { initInMemoryStaleCheckRequested } from "./providers/events/in-memory-stale-check-requested";
import { initInMemoryRemoveMyContent } from "./providers/events/in-memory-remove-my-content";
import { initInMemoryUpdateFetchTimestamp } from "./providers/events/in-memory-update-fetch-timestamp";
import type {
	PublishLinkSaved,
	PublishRecrawlLinkInitiated,
	PublishSaveAnonymousLink,
} from "@packages/provider-contracts/events";
import type {
	RefreshArticleIfStale,
	TestAppFixture,
} from "./bundle.types";


/* c8 ignore next -- V8 block-coverage phantom: the const initializer for the first
	`export const arrowFn` in this module is reported as an uncovered function even
	though every test exercises it. See https://github.com/bcoe/c8/issues/319 and
	https://v8.dev/blog/javascript-code-coverage. */
export const stubCrawlArticle: CrawlArticle = async ({ url }) => {
	const hostname = new URL(url).hostname;
	const html = `<html><head><title>Article from ${hostname}</title></head><body><article><p>Content saved from ${hostname}.</p></article></body></html>`;
	return {
		status: "fetched",
		html,
		bodyHash: createHash("sha256").update(html).digest("hex"),
	};
};

export const createNoopRefreshArticleIfStale = (): RefreshArticleIfStale =>
	async () => ({ action: "new" });

export const createInMemoryPublishUpdateFetchTimestamp = () =>
	initInMemoryUpdateFetchTimestamp({ logger: noopLogger }).publishUpdateFetchTimestamp;

export const createNoopLogError = (): ((msg: string, err?: Error) => void) =>
	() => {};

export function createFakeSummaryProvider(deps: { findItemOwner: FindItemOwner; readyAfterReads?: number }): {
	findGeneratedSummary: FindGeneratedSummary;
	markSummaryPending: MarkSummaryPending;
	markSummaryReady: (params: { url: string; summary: string; excerpt: string }) => void;
	markSummaryFailed: (params: { url: string; reason: string }) => void;
	markSummarySkipped: (params: { url: string; reason: string }) => void;
	summaryStateOf: (url: string) => GeneratedSummary | undefined;
	forceMarkSummaryPending: (url: string) => void;
} {
	// Test-only fake for the Deepseek-backed summary generation. Local E2E
	// doesn't call a real LLM, so we simulate the pending → ready transition
	// by counting reads of a pending row and flipping it once the count hits
	// readyAfterReads. Default = stays pending forever, so unit/route
	// tests get deterministic HTML. E2E opts in (e.g. readyAfterReads: 3) to
	// exercise the polling UI end-to-end without depending on wall-clock time.
	const state = new Map<string, GeneratedSummary>();
	const reads = new Map<string, number>();
	const findGeneratedSummary: FindGeneratedSummary = async ({ url, viewer, generatedContent }) => {
		const id = ArticleResourceUniqueId.parse(url).value;
		const current = state.get(id);
		if (deps.readyAfterReads !== undefined && current?.status === "pending") {
			const count = (reads.get(id) ?? 0) + 1;
			reads.set(id, count);
			if (count >= deps.readyAfterReads) {
				state.set(id, { status: "ready", summary: `Fake summary for ${url}.` });
			}
		}
		return shownSummary({ url, summary: state.get(id), viewer, ownerUserId: await deps.findItemOwner(url), generatedContent });
	};
	const markSummaryPending: MarkSummaryPending = async ({ url }) => {
		const id = ArticleResourceUniqueId.parse(url).value;
		if (state.get(id)?.status === "ready") return;
		state.set(id, { status: "pending" });
		reads.set(id, 0);
	};
	const markSummaryReady = ({ url, summary, excerpt }: { url: string; summary: string; excerpt: string }) => {
		const id = ArticleResourceUniqueId.parse(url).value;
		state.set(id, { status: "ready", summary, excerpt });
		reads.set(id, 0);
	};
	const markSummaryFailed = ({ url, reason }: { url: string; reason: string }) => {
		state.set(ArticleResourceUniqueId.parse(url).value, { status: "failed", reason });
	};
	const markSummarySkipped = ({ url, reason }: { url: string; reason: string }) => {
		state.set(ArticleResourceUniqueId.parse(url).value, { status: "skipped", reason });
	};
	const summaryStateOf = (url: string) => state.get(ArticleResourceUniqueId.parse(url).value);
	const forceMarkSummaryPending = (url: string) => {
		const id = ArticleResourceUniqueId.parse(url).value;
		state.set(id, { status: "pending" });
		reads.set(id, 0);
	};
	return { findGeneratedSummary, markSummaryPending, markSummaryReady, markSummaryFailed, markSummarySkipped, summaryStateOf, forceMarkSummaryPending };
}

export function initCrawlThenParse(deps: { crawlArticle: CrawlArticle; parseHtml: ParseHtml }): ParseArticle {
	return async (url) => {
		try {
			new URL(url);
		} catch {
			return { ok: false, reason: "Invalid URL" };
		}

		const result = await deps.crawlArticle({ url, chargeOcrPages: undefined });
		if (result.status !== "fetched") {
			return { ok: false, reason: "Could not fetch article" };
		}

		return deps.parseHtml({
			url,
			documentUrl: resolveDocumentUrl({ requestedUrl: url, finalUrl: result.finalUrl }),
			fetchedDocument: result.finalUrl === undefined ? undefined : true,
			html: result.html,
			thumbnailUrl: result.thumbnailUrl ?? null,
		});
	};
}

export function createFakeApplyParseResult(deps: {
	articleStore: Omit<ReturnType<typeof initInMemoryArticleStore>, "onDefaultRowDeleted">;
	articleCrawl: Pick<ReturnType<typeof initInMemoryArticleCrawl>, "markCrawlFailed" | "markCrawlReady">;
	parseArticle: ParseArticle;
}): (url: string) => Promise<ParseArticleResult> {
	// Test-only fixture for the async crawl worker: parses (using the injected
	// parseArticle so test cases can simulate parse failures or specific
	// metadata), writes parsed metadata + content, then flips crawlStatus
	// before the awaited publish returns. This makes the route test render
	// the post-worker state in a single synchronous request.
	return async (url) => {
		const result = await deps.parseArticle(url);
		if (!result.ok) {
			await deps.articleCrawl.markCrawlFailed({ url, reason: result.reason });
			return result;
		}
		const estimatedReadTime = calculateReadTime(result.article.wordCount);
		await deps.articleStore.writeMetadata({
			url,
			metadata: {
				title: result.article.title,
				siteName: result.article.siteName,
				excerpt: result.article.excerpt,
				wordCount: result.article.wordCount,
				...(result.article.imageUrl ? { imageUrl: result.article.imageUrl } : {}),
				...(result.article.publishedOn ? { publishedOn: result.article.publishedOn } : {}),
			},
			estimatedReadTime,
		});
		await deps.articleStore.writeContent({ url, content: result.article.content });
		await deps.articleCrawl.markCrawlReady({ url });
		return result;
	};
}

export function createFakePublishLinkSaved(
	applyParseResult: (url: string) => Promise<unknown>,
): PublishLinkSaved {
	const { publishLinkSaved: log } = initInMemoryLinkSaved({ logger: noopLogger });
	return async (params) => {
		await log(params);
		await applyParseResult(params.url);
	};
}

export function createFakePublishSaveAnonymousLink(
	applyParseResult: (url: string) => Promise<unknown>,
): PublishSaveAnonymousLink {
	const { publishSaveAnonymousLink: log } = initInMemorySaveAnonymousLink({ logger: noopLogger });
	return async (params) => {
		await log(params);
		await applyParseResult(params.url);
	};
}

export function createFakePublishRecrawlLinkInitiated(
	applyParseResult: (url: string) => Promise<unknown>,
): PublishRecrawlLinkInitiated {
	const { publishRecrawlLinkInitiated: log } = initInMemoryRecrawlLinkInitiated({ logger: noopLogger });
	return async (params) => {
		await log(params);
		await applyParseResult(params.url);
	};
}

export function createFakeOperatorRecrawlWorker(deps: {
	applyParseResult: (url: string) => Promise<ParseArticleResult>;
	settleOperatorRecrawl: InMemorySettleOperatorRecrawl;
}): PublishRecrawlLinkInitiated {
	const { publishRecrawlLinkInitiated: log } = initInMemoryRecrawlLinkInitiated({ logger: noopLogger });
	return async (params) => {
		await log(params);
		const result = await deps.applyParseResult(params.url);
		deps.settleOperatorRecrawl({
			url: params.url,
			attemptId: params.saveAttemptId,
			outcome: result.ok ? { kind: "replaced" } : { kind: "failed", reason: { kind: "parse-error", detail: result.reason } },
		});
	};
}

export const stubExtractLinksFromPageUrl: ExtractLinksFromPageUrl = async () => ({
	status: "OK",
	links: {
		urls: ["https://example.com/a", "https://example.com/b"],
		truncated: false,
		totalFound: 2,
	},
});

export const TEST_APP_ORIGIN = "http://localhost:3000";

export function createDefaultTestAppFixture(appOrigin: string, articleStoreOptions?: Parameters<typeof initInMemoryArticleStore>[0]): TestAppFixture {

	const fastHashPassword = async (p: string) => `plain:${p}`;
	const fastVerifyPassword = async (p: string, stored: string | undefined) => stored === `plain:${p}`;
	const auth = initInMemoryAuth({ hashPassword: fastHashPassword, verifyPassword: fastVerifyPassword, now: () => new Date() });
	const { consumeRateLimit, consumeRateLimitOnce, claimRateLimitUnits, commitDailySave } = initInMemoryRateLimit({ now: () => new Date() });
	const highlights = initInMemoryHighlights();
	const articleStoreMemory = initInMemoryArticleStore({ ...articleStoreOptions, commitDailySave, highlights });
	const articleCrawl = initInMemoryArticleCrawl({ now: () => new Date() });
	const queueEntryCreated = initInMemoryQueueEntryCreated({ logger: noopLogger });
	const computeRelatedPastReads = initInMemoryComputeRelatedPastReads({ logger: noopLogger });
	const computeRelatedPasses = initInMemoryComputeRelatedPasses({ logger: noopLogger });
	const relatedArticlesMemory = initInMemoryRelatedArticles({
		findArticleByUrl: articleStoreMemory.findArticleByUrl,
		findArticleById: articleStoreMemory.findArticleById,
		findItemOwner: articleStoreMemory.findItemOwner,
	});
	const pastReadsMemory = initInMemoryPastReads({
		findArticleByUrl: articleStoreMemory.findArticleByUrl,
		findArticleById: articleStoreMemory.findArticleById,
		findItemOwner: articleStoreMemory.findItemOwner,
	});
	articleStoreMemory.onDefaultRowDeleted(relatedArticlesMemory.forgetRow);
	articleStoreMemory.onDefaultRowDeleted(pastReadsMemory.forgetRow);
	const crawlArticle = stubCrawlArticle;
	const { parseHtml } = initReadabilityParser({
		logWarn: noopLogger.warn,
		siteRules: [],
		readabilityAdditions,
		coverageRules: activateCoverageRules({ rules: initArticleCoverageRules(), modes: ALL_COVERAGE_RULES_OFF }),
		logError: createNoopLogError(),
	});
	const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml });
	const applyParseResult = createFakeApplyParseResult({
		articleStore: articleStoreMemory,
		articleCrawl,
		parseArticle,
	});
	const summary = createFakeSummaryProvider({ findItemOwner: articleStoreMemory.findItemOwner });
	const claimResolutionOnView = initInMemoryClaimResolutionOnView({ crawl: articleCrawl, summary, findItemOwner: articleStoreMemory.findItemOwner, now: () => new Date() });
	const resolveArticleOnView = initInMemoryResolveArticleOnView({ logger: noopLogger });
	const checkUnreadSaves = initInMemoryCheckUnreadSaves({ logger: noopLogger });
	const recrawlEmailIssueLinks = initInMemoryRecrawlEmailIssueLinks({ logger: noopLogger });
	const newsletterCatalog = initInMemoryNewsletterCatalog(undefined);
	const email = initInMemoryEmail();
	const emailVerification = initInMemoryEmailVerification();
	const passwordReset = initInMemoryPasswordReset();
	/* Generous enough that no unrelated suite ever trips a limiter; tests that
	* exercise 429 behaviour override the bundle with tight rules. */
	const unlimitedRule = { limit: 10_000, windowSeconds: 3600 };
	const rateLimit = {
		consumeRateLimit,
		consumeRateLimitOnce,
		claimRateLimitUnits,
		readOcrPagesLeft: initInMemoryOcrPagesLeft({ pagesLeft: OCR_PAGE_QUOTA_RULE.limit }).readOcrPagesLeft,
		rules: {
			viewCrawl: unlimitedRule,
			viewCrawlSignedIn: unlimitedRule,
			login: unlimitedRule,
			loginAccount: unlimitedRule,
			signup: unlimitedRule,
			forgotPassword: unlimitedRule,
			forgotPasswordAccount: unlimitedRule,
			oauthRegister: unlimitedRule,
			oauthToken: unlimitedRule,
			browserHandoff: unlimitedRule,
			import: unlimitedRule,
			importFromUrl: unlimitedRule,
			uploadStage: unlimitedRule,
			dailySaves: unlimitedRule,
			mcpCall: unlimitedRule,
			bookUpload: unlimitedRule,
			staleCheck: unlimitedRule,
			export: unlimitedRule,
			signupCreated: unlimitedRule,
		},
	};
	const pendingHtml = initInMemoryPendingHtml();
	const pendingPdf = initInMemoryPendingPdf();
	const pendingUpload = initInMemoryPendingUpload({
		uploadBaseUrl: `${appOrigin}/e2e/s3`,
		now: () => new Date(),
		ttlSeconds: 15 * 60,
	});
	const { publishSaveLinkRawHtmlCommand } = initInMemorySaveLinkRawHtmlCommand({
		logger: noopLogger,
	});
	const { publishSaveLinkRawPdfCommand } = initInMemorySaveLinkRawPdfCommand({
		logger: noopLogger,
	});
	const { publishExportUserDataCommand } = initInMemoryExportUserDataCommand({
		logger: noopLogger,
	});
	const { publishDeleteAccountCommand } = initInMemoryDeleteAccountCommand({
		logger: noopLogger,
	});
	const { publishCancelSubscriptionCommand } = initInMemoryCancelSubscriptionCommand({
		logger: noopLogger,
	});
	const oauthClients = initInMemoryOAuthClients({ now: () => new Date() });
	const oauthClientLookup = initOAuthClientLookup({ dynamic: oauthClients });
	const oauthModelDeps = initInMemoryOAuthModel();
	const oauthModel = createOAuthModel(oauthModelDeps, {
		appOrigin,
		findUserById: auth.findUserById,
		findClient: oauthClientLookup.findClient,
		markClientActive: oauthClientLookup.markClientActive,
	});
	const revokeAllUserOAuthTokens = createRevokeAllUserOAuthTokens(oauthModelDeps);
	const revokeOtherUserOAuthGrants = createRevokeOtherUserOAuthGrants(oauthModelDeps);
	const listUserOAuthClients = createListUserOAuthClients(oauthModelDeps);
	const revokeUserOAuthClient = createRevokeUserOAuthClient(oauthModelDeps);
	const hostedCheckout = initInMemoryHostedCheckout({ checkoutBaseUrl: "https://checkout.stripe.test", now: () => new Date() });
	const pendingSignup = initInMemoryPendingSignup();
	const subscriptionProviders = initInMemorySubscriptionProviders({ now: () => new Date() });
	const trialScheduler = initInMemoryTrialScheduler();
	const subscriptionBilling = initInMemorySubscriptionBilling();
	const paymentMethods = initInMemoryPaymentMethods();

	const botDefenseEvents: BotDefenseEvent[] = [];
	/** Shared capture handler for every level — production code only ever calls
	* .info(), so the other levels collapse onto the same function. Avoids per-
	* level no-op closures that V8 reports as uncovered functions. */
	const capture = (data: BotDefenseEvent) => { botDefenseEvents.push(data); };
	const botDefenseLogger: Logger.Typed<BotDefenseEvent> = {
		info: capture,
		error: capture,
		warn: capture,
		debug: capture,
	};

	const conversionEvents: ConversionEvent[] = [];
	const captureConversion = (data: ConversionEvent) => { conversionEvents.push(data); };
	const conversionLogger: Logger.Typed<ConversionEvent> = {
		info: captureConversion,
		error: captureConversion,
		warn: captureConversion,
		debug: captureConversion,
	};

	return {
		auth: { ...auth, hashPassword: fastHashPassword },
		articleStore: {
			findPersonalLibrary: articleStoreMemory.findPersonalLibrary,
			saveStarterPack: articleStoreMemory.saveStarterPack,
			allocateSavedAt: articleStoreMemory.allocateSavedAt,
			allocateSavedAtSequence: articleStoreMemory.allocateSavedAtSequence,
			findSavedUrls: articleStoreMemory.findSavedUrls,
			saveArticleKeepingPosition: articleStoreMemory.saveArticleKeepingPosition,
			readPersonalDecision: articleStoreMemory.readPersonalDecision,
			changePersonalPick: articleStoreMemory.changePersonalPick,
			holdBulkArticle: articleStoreMemory.holdBulkArticle,
			markReadEverywhereForBulk: articleStoreMemory.markReadEverywhereForBulk,
			seedUncertainSave: articleStoreMemory.seedUncertainSave,
			readHandPickedAt: articleStoreMemory.readHandPickedAt,
			readNewsletterLinkRows: articleStoreMemory.readNewsletterLinkRows,
			moveNewsletterLinkToHold: articleStoreMemory.moveNewsletterLinkToHold,
			findOriginalUrls: articleStoreMemory.findOriginalUrls,
			findHeldLinkIdentities: articleStoreMemory.findHeldLinkIdentities,
			findUnrestorableArticles: articleStoreMemory.findUnrestorableArticles,
			findKeysInAll: articleStoreMemory.findKeysInAll,
			restoreHeldLink: articleStoreMemory.restoreHeldLink,
			forEachHeldLinkPage: articleStoreMemory.forEachHeldLinkPage,
			hasHeldLinks: articleStoreMemory.hasHeldLinks,
			findHeldLink: articleStoreMemory.findHeldLink,
			requestSavedLinksJob: articleStoreMemory.requestSavedLinksJob,
			recordSavedLinksJobProgress: articleStoreMemory.recordSavedLinksJobProgress,
			recordCountedNewsletterLinks: articleStoreMemory.recordCountedNewsletterLinks,
			finishSavedLinksJob: articleStoreMemory.finishSavedLinksJob,
			findSavedLinksJob: articleStoreMemory.findSavedLinksJob,
			withdrawSavedLinksJob: articleStoreMemory.withdrawSavedLinksJob,
			saveArticleAsRequested: articleStoreMemory.saveArticleAsRequested,
			saveReadlistArticleAsRequested: articleStoreMemory.saveReadlistArticleAsRequested,
			deleteAllUserArticles: articleStoreMemory.deleteAllUserArticles,
			listUserArticleUrls: articleStoreMemory.listUserArticleUrls,
			findArticleById: articleStoreMemory.findArticleById,
			findArticleByUrl: articleStoreMemory.findArticleByUrl,
			findArticleUrlById: articleStoreMemory.findArticleUrlById,
			findArticleFreshness: articleStoreMemory.findArticleFreshness,
			findArticleCrawlVersions: articleStoreMemory.findArticleCrawlVersions,
			findArticlesByUser: articleStoreMemory.findArticlesByUser,
			findArticlesAcrossReadlists: articleStoreMemory.findArticlesAcrossReadlists,
			countArticlesByUser: articleStoreMemory.countArticlesByUser,
			saveArticle: articleStoreMemory.saveArticle,
			saveArticleGlobally: articleStoreMemory.saveArticleGlobally,
			deleteArticle: articleStoreMemory.deleteArticle,
			findQueueRowKeys: articleStoreMemory.findQueueRowKeys,
			hasQueueRow: articleStoreMemory.hasQueueRow,
			readSavedRowRelatedRequest: articleStoreMemory.readSavedRowRelatedRequest,
			stampRelatedPassesRequested: articleStoreMemory.stampRelatedPassesRequested,
			updateArticleStatus: articleStoreMemory.updateArticleStatus,
			markArticleViewed: articleStoreMemory.markArticleViewed,
			markSummaryToggled: articleStoreMemory.markSummaryToggled,
			markRelatedDismissed: articleStoreMemory.markRelatedDismissed,
			markOcrPagesHeld: articleStoreMemory.markOcrPagesHeld,
			markReaderReadyEmailSent: articleStoreMemory.markReaderReadyEmailSent,
			markSavesInWeeklyBook: articleStoreMemory.markSavesInWeeklyBook,
			findUnreadSavesForDigest: articleStoreMemory.findUnreadSavesForDigest,
			saveReadlistArticle: articleStoreMemory.saveReadlistArticle,
			findReadlistArticles: articleStoreMemory.findReadlistArticles,
			countReadlistArticles: articleStoreMemory.countReadlistArticles,
			findReadlistArticleById: articleStoreMemory.findReadlistArticleById,
			updateArticleStatusAcrossReadlists: articleStoreMemory.updateArticleStatusAcrossReadlists,
			deleteReadlistArticle: articleStoreMemory.deleteReadlistArticle,
			purgeReadlistArticle: articleStoreMemory.purgeReadlistArticle,
			fileIntoLiveReadlist: articleStoreMemory.fileIntoLiveReadlist,
			recordEmailSender: articleStoreMemory.recordEmailSender,
			fileSmartReadlistMatch: articleStoreMemory.fileSmartReadlistMatch,
			completeSmartReadlistFiling: articleStoreMemory.completeSmartReadlistFiling,
			deleteArticleRow: articleStoreMemory.deleteArticleRow,
			findReadlistFiling: articleStoreMemory.findReadlistFiling,
			findReadlistRemoval: articleStoreMemory.findReadlistRemoval,
			markReadlistArticleViewed: articleStoreMemory.markReadlistArticleViewed,
			listUserSavesForUrl: articleStoreMemory.listUserSavesForUrl,
			countSmartReadlistArticles: articleStoreMemory.countSmartReadlistArticles,
			listUserSavesForUrls: articleStoreMemory.listUserSavesForUrls,
			assignSavedArticleToReadlist: articleStoreMemory.assignSavedArticleToReadlist,
			moveReadlistArticles: articleStoreMemory.moveReadlistArticles,
			createReadlistDefinition: articleStoreMemory.createReadlistDefinition,
			deleteReadlistDefinition: articleStoreMemory.deleteReadlistDefinition,
			recordReadlistFitOverride: articleStoreMemory.recordReadlistFitOverride,
			listReadlistFitOverrides: articleStoreMemory.listReadlistFitOverrides,
			deleteReadlistFitOverride: articleStoreMemory.deleteReadlistFitOverride,
			purgeReadlistFitOverrides: articleStoreMemory.purgeReadlistFitOverrides,
			deleteReadlistArticleByUrl: articleStoreMemory.deleteReadlistArticleByUrl,
			listReadlistDefinitions: articleStoreMemory.listReadlistDefinitions,
			renameReadlistDefinition: articleStoreMemory.renameReadlistDefinition,
			closeReadlistDefinition: articleStoreMemory.closeReadlistDefinition,
			pinReadlistDefinition: articleStoreMemory.pinReadlistDefinition,
			unpinReadlistDefinition: articleStoreMemory.unpinReadlistDefinition,
			setSmartReadlistRule: articleStoreMemory.setSmartReadlistRule,
			turnOffSmartReadlistMatching: articleStoreMemory.turnOffSmartReadlistMatching,
			startUnreadCheck: articleStoreMemory.startUnreadCheck,
			recordUnreadCheckStep: articleStoreMemory.recordUnreadCheckStep,
			stopUnreadCheck: articleStoreMemory.stopUnreadCheck,
			findUnreadCheck: articleStoreMemory.findUnreadCheck,
			findUnreadSaves: articleStoreMemory.findUnreadSaves,
			findReadlistStandings: articleStoreMemory.findReadlistStandings,
			findSmartMatchRevisions: articleStoreMemory.findSmartMatchRevisions,
			recordSmartMatchRevision: articleStoreMemory.recordSmartMatchRevision,
			getSummaryToggleState: articleStoreMemory.getSummaryToggleState,
			readArticleContent: async ({ url, viewer }) =>
				storedArticleBody({
					url,
					html: await articleStoreMemory.readContent(ArticleResourceUniqueId.parse(url)),
					viewer,
					ownerUserId: await articleStoreMemory.findItemOwner(url),
				}),
			findItemOwner: articleStoreMemory.findItemOwner,
			recordItemOwner: articleStoreMemory.recordItemOwner,
			savePrivateItem: async (params) => {
				const outcome = await articleStoreMemory.savePrivateItem(params);
				if (outcome === "saved") await articleCrawl.forceMarkCrawlPending({ url: params.url });
				return outcome;
			},
			recordPrivateItemFailure: async (params) => {
				const outcome = await articleStoreMemory.recordPrivateItemFailure(params);
				if (outcome === "recorded") {
					await articleCrawl.markCrawlFailed({ url: params.url, reason: JSON.stringify({ kind: "processing-failed", notice: params.notice }) });
				}
				return outcome;
			},
			recordPrivateItemSections: articleStoreMemory.recordPrivateItemSections,
			recordTranscriptOutcome: articleStoreMemory.recordTranscriptOutcome,
			setArticleEnclosure: articleStoreMemory.setArticleEnclosure,
			findSearchableText: articleStoreMemory.findSearchableText,
			readSummariesFrom: articleStoreMemory.readSummariesFrom,
			readContent: articleStoreMemory.readContent,
			writeContent: articleStoreMemory.writeContent,
			readArticleImage: articleStoreMemory.readArticleImage,
			writeImage: articleStoreMemory.writeImage,
			writeMetadata: articleStoreMemory.writeMetadata,
			setContentSourceTier: articleStoreMemory.setContentSourceTier,
			setContentFetchedAt: articleStoreMemory.setContentFetchedAt,
			setCanonicalContentHash: articleStoreMemory.setCanonicalContentHash,
			readCanonicalSnapshot: articleStoreMemory.readCanonicalSnapshot,
			replaceCanonicalContent: articleStoreMemory.replaceCanonicalContent,
			setDisplayUrl: articleStoreMemory.setDisplayUrl,
			claimAlias: articleStoreMemory.claimAlias,
			resolveAlias: articleStoreMemory.resolveAlias,
			findIdentityRow: articleStoreMemory.findIdentityRow,
			pinContentSource: articleStoreMemory.pinContentSource,
			findAdoptedFetchUrl: articleStoreMemory.findAdoptedFetchUrl,
			findContentSourceUrl: articleStoreMemory.findContentSourceUrl,
			setCrawlVersions: articleStoreMemory.setCrawlVersions,
			setPurgedAt: articleStoreMemory.setPurgedAt,
			setReaderAvailableAt: articleStoreMemory.setReaderAvailableAt,
			setReadlistArticleStatus: articleStoreMemory.setReadlistArticleStatus,
		},
		articleCrawl: {
			findArticleCrawlStatus: articleCrawl.findArticleCrawlStatus,
			markCrawlPending: articleCrawl.markCrawlPending,
			forceMarkCrawlPending: articleCrawl.forceMarkCrawlPending,
			startOperatorRecrawl: articleCrawl.startOperatorRecrawl,
			findOperatorRecrawl: articleCrawl.findOperatorRecrawl,
			failOperatorRecrawlDispatch: articleCrawl.failOperatorRecrawlDispatch,
			settleOperatorRecrawl: articleCrawl.settleOperatorRecrawl,
			markCrawlReady: articleCrawl.markCrawlReady,
			markCrawlFailed: articleCrawl.markCrawlFailed,
			markCrawlUnsupported: articleCrawl.markCrawlUnsupported,
			markCrawlStage: articleCrawl.markCrawlStage,
		},
		parser: { parseArticle, crawlArticle },
		publishedQueueEntryCreated: queueEntryCreated.publishedQueueEntryCreated,
		publishedComputeRelatedPasses: computeRelatedPasses.publishedComputeRelatedPasses,
		resolutionOnView: { claimResolutionOnView, ...resolveArticleOnView },
		recrawlEmailIssueLinks,
		checkUnreadSaves,
		publishedComputeRelatedPastReads: computeRelatedPastReads.publishedComputeRelatedPastReads,
		events: {
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			publishLinkQueued: initInMemoryLinkQueued({ logger: noopLogger }).publishLinkQueued,
			publishLinkDequeued: initInMemoryLinkDequeued({ logger: noopLogger }).publishLinkDequeued,
			publishQueueEntryCreated: queueEntryCreated.publishQueueEntryCreated,
			publishComputeRelatedPastReads: computeRelatedPastReads.publishComputeRelatedPastReads,
			publishComputeRelatedPasses: computeRelatedPasses.publishComputeRelatedPasses,
			publishRecrawlLinkInitiated: createFakeOperatorRecrawlWorker({ applyParseResult, settleOperatorRecrawl: articleCrawl.settleOperatorRecrawl }),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
			publishSaveLinkRawHtmlCommand,
			publishSaveLinkRawPdfCommand,
			publishStaleCheckRequested: initInMemoryStaleCheckRequested({ logger: noopLogger }).publishStaleCheckRequested,
			publishRemoveMyContent: initInMemoryRemoveMyContent({ logger: noopLogger }).publishRemoveMyContent,
			publishUpdateFetchTimestamp: createInMemoryPublishUpdateFetchTimestamp(),
			publishExportUserDataCommand,
			publishDeleteAccountCommand,
			publishCancelSubscriptionCommand,
		},
		pendingHtml: {
			putPendingHtml: pendingHtml.putPendingHtml,
			readPendingHtml: pendingHtml.readPendingHtml,
		},
		pendingPdf: {
			putPendingPdf: pendingPdf.putPendingPdf,
			readPendingPdfSync: pendingPdf.readPendingPdfSync,
		},
		pendingUpload,
		summary,
		relatedArticles: {
			...relatedArticlesMemory,
			...initInMemoryRelatedPassRequests({
				readSavedRowRelatedRequest: articleStoreMemory.readSavedRowRelatedRequest,
				stampRelatedPassesRequested: articleStoreMemory.stampRelatedPassesRequested,
				readSettledNextRead: relatedArticlesMemory.readSettledNextRead,
				readPastReadsState: pastReadsMemory.readPastReadsState,
				now: () => new Date(),
			}),
		},
		pastReads: pastReadsMemory,
		highlights,
		readingPlaces: initInMemoryReadingPlaces(),
		freshness: { refreshArticleIfStale: createNoopRefreshArticleIfStale() },
		oauth: {
			oauthModel,
			revokeAllUserOAuthTokens,
			revokeOtherUserOAuthGrants,
			listUserOAuthClients,
			revokeUserOAuthClient,
			expireUserAccessTokens: createExpireUserAccessTokens(oauthModelDeps),
			validateAccessToken: createValidateAccessToken(oauthModel),
			findClient: oauthClientLookup.findClient,
			validateRedirectUri: oauthClientLookup.validateRedirectUri,
			registerClient: oauthClients.registerClient,
		},
		email,
		emailVerification,
		passwordReset,
		browserHandoff: initInMemoryBrowserHandoff({ now: () => new Date() }),
		rateLimit,
		wrapperTarget: initInMemoryWrapperTarget(),
		submitLink: initInMemorySubmitLink(),
		engagementStarter: initInMemoryEngagementStarter({ library: articleStoreMemory }),
		onboardingSignals: initInMemoryOnboardingSignals({ now: () => new Date() }),
		google: undefined,
		gmailIntegration: undefined,
		newsletterCatalog: {
			readNewsletterCatalog: newsletterCatalog.readCatalog,
			writeNewsletterCatalog: newsletterCatalog.writeCatalog,
			newsletterCatalogSeed: { version: 1, entries: [] },
		},
		/* Apple sign-in is a mandatory dependency — the /auth/apple route is always
		* mounted so the button always resolves — so the default fixture wires a
		* stub exchange. Apple-flow tests override `apple` with their own bundle. */
		apple: {
			exchangeAppleCode: async () => ({
				appleId: AppleIdSchema.parse("apple-sub-default"),
				email: "apple-default@example.com",
				emailVerified: true,
				appleRefreshToken: "apple-refresh-default",
			}),
			clientId: "com.readplace.web",
			stateSigningSecret: "test-apple-state-secret",
		},
		admin: {
			adminEmails: [],
			recrawlServiceToken: "test-service-token-abcdefghij",
			totpSecrets: new Map(),
			secondFactorAttemptRule: { limit: 1000, windowSeconds: 900 },
		},
		canaryReports: initInMemoryCanaryReports(),
		mediaUpload: {
			...initInMemoryMediaUploadSessions(),
			...initInMemoryMediaPending({ uploadBaseUrl: `${appOrigin}/e2e/s3-media` }),
			...initInMemoryPresignMediaImage(),
			...initInMemoryPresignEnclosure(),
			...initInMemoryMediaUploadCommitted(),
			...initInMemoryMediaUploadStaged(),
			mintUploadId: () => mintUploadId(randomBytes),
		},
		importSession: {
			importSessionStore: initInMemoryImportSession({ now: () => new Date() }),
			extractLinksFromPageUrl: stubExtractLinksFromPageUrl,
		},
		inboxAddress: {
			inboxAddressStore: initInMemoryInboxAddress({ now: () => new Date() }),
			inboxAddressDomain: "read.place",
		},
		inboxEmail: {
			inboxEmailStore: initInMemoryInboxEmail(),
			inboxEmailLinkStore: initInMemoryInboxEmailLink(),
			inboxSavedLinkStore: initInMemoryInboxSavedLink(),
			readEmailContent: async () => undefined,
		},
		shared: {
			validateSaveableUrl,
			appOrigin,
			staticBaseUrl: "https://static.test",
			logError: createNoopLogError(),
			now: () => new Date(),
		},
		hostedCheckout,
		pendingSignup,
		subscriptionProviders,
		trialScheduler,
		subscriptionBilling,
		paymentMethods,
		resolvePriceId: async (plan) => `price_test_${plan}`,
		stripePublishableKey: "pk_test_default",
		botDefense: { logger: botDefenseLogger, events: botDefenseEvents },
		conversions: { logger: conversionLogger, events: conversionEvents },
	};
}
