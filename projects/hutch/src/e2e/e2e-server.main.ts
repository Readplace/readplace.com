import assert from 'node:assert'
import { AsyncLocalStorage } from 'node:async_hooks'
import express from 'express'
import { z } from 'zod'
import { Logger, consoleLogger, noopLogger } from '@packages/logger'
import {
	ALL_COVERAGE_RULES_OFF,
	calculateReadTime,
	CRAWL_STAGES,
	ItemMediaSchema,
	MAX_UPLOAD_REQUEST_BYTES,
	ReaderArticleHashId,
	SaveProvenanceSchema,
	validateSaveableUrl,
	type ValidateSaveableUrl,
} from '@packages/domain/article'
import { EnclosureSchema } from '@packages/media-contracts'
import { type UserId, UserIdSchema, VERIFICATION_WINDOW_MS } from '@packages/domain/user'
import { MediaFailureReasonSchema, MediaInspectionFactsSchema, PrivateItemUrlSchema, UploadIdSchema } from '@packages/media-contracts'
import {
	ForwardableSenderSchema,
	GMAIL_HISTORY_IMPORT_OUTCOME_COUNT,
	GMAIL_HISTORY_IMPORT_WINDOW_DAYS,
	GmailAccountEmailSchema,
	GmailHistoryImportCancelReasonSchema,
	GmailHistoryImportCountsSchema,
	GmailHistoryImportFailureReasonSchema,
	type GmailHistoryImportJobId,
	GmailHistoryImportMessageOutcomeSchema,
	GmailMessageIdSchema,
	gmailHistoryImportRawKey,
	settledCount,
} from '@packages/domain/gmail'
import {
	AliasNameSchema,
	EmailLinkOrdinalSchema,
	type InboxAddress,
	InboxAddressSchema,
	LinkSweepIdSchema,
	MessageIdSchema,
	PREVIEW_ATTEMPT_LEASE_MS,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	emailIssueArticleUrl,
	emailIssueReceivedAt,
	formatEmailLinkOrdinal,
} from '@packages/domain/inbox'
import { NewsletterCatalogDocumentSchema, NewsletterCatalogRecordSchema } from '@packages/domain/newsletter-catalog'
import {
	DEFAULT_READLIST_SLUG,
	type ReadlistSlug,
	ReadlistSlugSchema,
	UnreadCheckRunIdSchema,
	UnreadCheckStateSchema,
	generateReadlistSlug,
	readlistFitOverrideHost,
	unreadCheckDay,
} from '@packages/domain/readlist'
import {
	GMAIL_METADATA_SCOPE,
	GMAIL_MODIFY_SCOPE,
	GMAIL_READONLY_SCOPE,
	GMAIL_SCOPES,
	GMAIL_SETTINGS_SCOPE,
} from '@packages/provider-contracts/gmail-oauth'
import type { MarkSessionAdminMfaVerified } from '@packages/provider-contracts/auth'
import type { ReadNewsletterCatalog, WriteNewsletterCatalog } from '@packages/provider-contracts/newsletter-catalog'
import { type SavedCard, PaymentMethodIdSchema } from '@packages/provider-contracts/payment-methods'
import { type InvoiceSummary, InvoiceIdSchema } from '@packages/provider-contracts/subscription-billing'
import { BILLING_PLANS } from '@packages/provider-contracts/subscription-providers'
import { initInMemoryGmailIntegration } from '@packages/test-fixtures/providers/gmail-integration'
import {
	type InMemoryNewsletterCatalog,
	initInMemoryNewsletterCatalog,
} from '@packages/test-fixtures/providers/newsletter-catalog'
import { initUpsertReadlist } from '@packages/save-article'
import { readNewsletterCatalogSeed } from '../runtime/domain/newsletter-catalog/newsletter-catalog-seed'
import { createTestApp } from '../runtime/test-app'
import { initLocalBulkOperations } from '../runtime/bulk-articles/local-operations'
import type { BulkArticleOperations } from '../runtime/web/pages/readlist/bulk-articles.page'
import { initRequestStaleCheck } from '../runtime/domain/stale-check/request-stale-check'
import { initGetEffectiveAccess } from '@packages/subscription-access'
import { initMultipartUpload } from '../runtime/web/pages/import/multipart-upload'
import { GMAIL_SENDERS_PATH } from '../runtime/web/pages/integrations/gmail.url'
import { initInMemoryArticleImages } from '../runtime/providers/in-memory-article-images'
import { initInMemoryReaderBook } from '../runtime/providers/reader-book/in-memory-reader-book'
import {
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createFakeOperatorRecrawlWorker,
	createFakePublishSaveAnonymousLink,
	createFakeSummaryProvider,
	initCrawlThenParse,
} from '@packages/test-fixtures'
import { getEnv, requireEnv } from "@packages/require-env"
import { READY_NONCE_ENV, readyProbePath } from "@packages/e2e-harness/ready-probe"
import { initFinalizeArticle, initRefreshArticleIfStale } from '@packages/finalize-article'
import { initResolveSaveIdentity, initSubmitFreshness, neverResolveWrapperTarget } from '@packages/save-article'
import type { ChargeOcrPages, CrawlArticle, ExtractPdf, IsBlockedAddress, ThumbnailNotDeliveredEvent } from '@packages/crawl-article'
import { CRAWL_PERSONAS, initCrawlArticle, rejectDocumentLandingPage, initCrawlFetch, initFetchThumbnailImage } from '@packages/crawl-article'
import { initExtractLinksFromPageUrl } from '@packages/extract-links-from-page'
import { activateCoverageRules, initArticleCoverageRules, initArticleSiteRules, initReadabilityParser, readabilityAdditions } from '@packages/article-parser'
import { initInMemoryRefreshArticleContent } from '@packages/test-fixtures/providers/events'
import { initInMemoryUpdateFetchTimestamp } from '@packages/test-fixtures/providers/events'
import { initInMemoryLinkSaved } from '@packages/test-fixtures/providers/events'
import { initInMemoryHostedCheckout } from '@packages/test-fixtures/providers/hosted-checkout'
import { CheckoutSessionIdSchema } from '@packages/test-fixtures/providers/hosted-checkout'
import { E2E_ADMIN_EMAIL, E2E_ADMIN_TOTP_SECRET } from './admin-extend-trial/admin-e2e-user'
import { renderChangelogBannerShell } from '@packages/web-shell'
import { DEFAULT_LOCALE } from '@packages/translations/locale'
import { E2E_CHANGELOG_BANNER, E2E_CHANGELOG_BANNER_HEADER } from './changelog-banner-fixture'

const PORT = Number(requireEnv('E2E_PORT'))
// Use 127.0.0.1 (not localhost) so the appOrigin passed into the test fixture
// matches the URL the extensions actually call — extension popups dial
// http://127.0.0.1:${PORT} (built with HUTCH_SERVER_URL=127.0.0.1:port), and a
// "localhost" appOrigin would cause CORS rejections on the OAuth/Siren routes.
const origin = `http://127.0.0.1:${PORT}`
const logger = Logger.from(consoleLogger)

const logError = (message: string, error?: Error) => logger.error(message, { error })
const logInfo = (message: string) => logger.info(message)
/** The e2e harness crawls its own fixtures, all served from the loopback server
 * below, so block nothing — otherwise the SSRF guard refuses every loopback
 * address, matching the relaxed string-level private-network check applied
 * during URL validation; the guard's lookup returns every resolved address, so
 * undici still reaches the 127.0.0.1 listener when localhost yields ::1 first. */
const e2eIsBlocked: IsBlockedAddress = () => false
const crawlFetch = initCrawlFetch({
	fetch: globalThis.fetch,
	personas: CRAWL_PERSONAS,
	isBlocked: e2eIsBlocked,
	logInfo,
	egress: { kind: "direct" },
	fetchH2: async (url) => {
		throw new Error(`[e2e] h2 fallback disabled — primary fetch failed for ${url}`)
	},
	fetchCurl: async (url) => {
		throw new Error(`[e2e] curl fallback disabled — primary fetch failed for ${url}`)
	},
})
/** Deterministic PDF extractor for the e2e harness: emits the same synthetic
 * HTML the prod vision pipeline would produce for the bundled /e2e/fixtures/sample.pdf
 * fixture, so the pdf-save-flow e2e test can pin the extension's Siren contract
 * for "save a URL that returns application/pdf" without depending on DeepInfra
 * or the pdftoppm rasterizer. The marker title is what the test polls for to
 * detect that the crawler took the PDF-extraction branch and the selector
 * promoted the article to `ready`.
 *
 * The body needs to be long enough that Mozilla Readability classifies it as a
 * real article (the parser falls back to title = "Article from <hostname>" if
 * Readability returns null, which would leave the marker out of the title and
 * the e2e poll would never converge). Repeating the body paragraph clears the
 * character-threshold heuristic without making the synthetic HTML noisy. */
const E2E_PDF_TITLE = "READPLACE_E2E_PDF_FIXTURE"
const E2E_PDF_BODY = "Readplace e2e pdf fixture body — this string is asserted on by the pdf-save-flow scenario."
const E2E_PDF_BODY_PARAGRAPHS = Array.from({ length: 12 }, () => `<p>${E2E_PDF_BODY}</p>`).join("")
const extractPdf: ExtractPdf = async () => ({
	kind: "fetched",
	title: E2E_PDF_TITLE,
	html: `<!DOCTYPE html><html><head><title>${E2E_PDF_TITLE}</title></head><body><article><h1>${E2E_PDF_TITLE}</h1>${E2E_PDF_BODY_PARAGRAPHS}</article></body></html>`,
})
const { siteRules } = initArticleSiteRules({ logInfo: logger.info, crawlFetch, logError })
const logThumbnailNotDelivered = Logger.fromJSON<ThumbnailNotDeliveredEvent>().warn
const crawlWithoutSaver = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch, siteRules, extractPdf, logWarn: logger.warn, logError, logInfo, logThumbnailNotDelivered })
const chargeSaverOcrPages: ChargeOcrPages = async () => ({ allowed: true })
const crawlArticle: CrawlArticle = (params) => crawlWithoutSaver({ ...params, chargeOcrPages: chargeSaverOcrPages })
const { parseHtml } = initReadabilityParser({
	logWarn: logger.warn,
	siteRules,
	readabilityAdditions,
	logError,
	coverageRules: activateCoverageRules({ rules: initArticleCoverageRules(), modes: ALL_COVERAGE_RULES_OFF }),
})
const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml })
const images = initInMemoryArticleImages()
const finalizeArticle = initFinalizeArticle({
	parseHtml,
	downloadMedia: async () => [],
	processContent: async ({ html }) => html,
	fetchThumbnailImage: initFetchThumbnailImage({ crawlFetch, logError, logInfo, logThumbnailNotDelivered }),
	putImageObject: images.putImageObject,
	imagesCdnBaseUrl: origin,
})

/** E2E tests use localhost URLs because the test server IS localhost.
 * Skip private-network rejection so test articles can be saved and viewed. */
const E2eSaveableUrlBrand = z.string().brand<"SaveableUrl">()
const e2eValidateSaveableUrl: ValidateSaveableUrl = (value) => {
	const result = validateSaveableUrl(value)
	if (result.status === "SUCCESS") return result
	if (result.error.code !== "private_network") return result
	const trimmed = typeof value === "string" ? value.trim() : ""
	try {
		const parsed = new URL(trimmed)
		return { status: "SUCCESS", url: E2eSaveableUrlBrand.parse(parsed.toString()) }
	} catch {
		return result
	}
}

// E2E exercises the HTMX polling UI end-to-end, so opt the summary fake into
// transitioning pending → ready after a few reads. Unit/route tests use the
// default (stays pending) for deterministic HTML assertions.
const summary = createFakeSummaryProvider({ findItemOwner: (url) => fixture.articleStore.findItemOwner(url), readyAfterReads: 3 })

const handPickedPilot = new Set<UserId>()
const fixture = createDefaultTestAppFixture(origin, {
	handPickedRevision: (userId) => handPickedPilot.has(userId) ? 'via-v1' : undefined,
})

let lastGmailInstant = 0
const gmailNow = () => {
	lastGmailInstant = Math.max(Date.now(), lastGmailInstant + 1)
	return new Date(lastGmailInstant)
}

const SEEDED_GMAIL_ACCOUNT_EMAIL = GmailAccountEmailSchema.parse('reader@gmail.com')

const gmailIntegration = initInMemoryGmailIntegration({
	addresses: fixture.inboxAddress.inboxAddressStore,
	now: gmailNow,
	accountEmail: { ok: true, value: SEEDED_GMAIL_ACCOUNT_EMAIL },
	grant: {
		ok: true,
		grant: {
			refreshToken: 'e2e-refresh',
			accessToken: 'e2e-access',
			grantedScope: GMAIL_SCOPES,
		},
	},
})
const completeGmailDiscoveryOnStart = new Set<UserId>()
const completeGmailDiscoveryOnPoll = new Set<UserId>()
const gmailDiscoveriesAwaitingPoll = new Set<UserId>()
const recordGmailDiscoveryStart = gmailIntegration.bundle.publishStartGmailSenderDiscovery
gmailIntegration.bundle.publishStartGmailSenderDiscovery = async (detail) => {
	await recordGmailDiscoveryStart(detail)
	if (completeGmailDiscoveryOnPoll.delete(detail.userId)) gmailDiscoveriesAwaitingPoll.add(detail.userId)
	if (completeGmailDiscoveryOnStart.delete(detail.userId)) await completeGmailDiscovery(detail.userId)
}
async function completeGmailDiscovery(userId: UserId) {
	const found = await gmailIntegration.bundle.gmailDiscoveryStore.findDiscoveryByUserId(userId)
	assert(found)
	if (found.state !== 'running') {
		await gmailIntegration.bundle.gmailDiscoveryStore.startDiscovery({
			userId,
			accountEmail: found.accountEmail,
			gatewayAddress: found.gatewayAddress,
			generation: found.generation,
			mode: found.mode,
			historyId: found.historyId,
			checkedMessageCount: found.checkedMessageCount,
			resume: found,
		})
	}
	const discovery = await gmailIntegration.bundle.gmailDiscoveryStore.findDiscoveryByUserId(userId)
	assert(discovery)
	assert(
		await gmailIntegration.bundle.gmailDiscoveryStore.claimPage({
			userId,
			generation: discovery.generation,
			page: discovery.page,
		}),
	)
	assert(
		await gmailIntegration.bundle.gmailDiscoveryStore.savePage({
			previous: discovery,
			senders: [],
			mode: discovery.mode,
			pageToken: undefined,
			historyId: discovery.historyId,
			state: 'complete',
			scannedMessages: 0,
			estimatedTotalMessages: discovery.estimatedTotalMessages,
			oldestScannedAt: discovery.oldestScannedAt,
		}),
	)
}
const GmailImportOutcomeCountsSchema = GmailHistoryImportCountsSchema.omit({ listed: true }).partial()
const completeGmailImportOnStart = new Map<UserId, z.infer<typeof GmailImportOutcomeCountsSchema>>()
const recordGmailImportStart = gmailIntegration.bundle.publishStartGmailHistoryImport
gmailIntegration.bundle.publishStartGmailHistoryImport = async (detail) => {
	await recordGmailImportStart(detail)
	const outcomeCounts = completeGmailImportOnStart.get(detail.userId)
	if (outcomeCounts === undefined) return
	await completeGmailImport({ ...detail, outcomeCounts })
}

async function completeGmailImport(input: {
	userId: UserId
	jobId: GmailHistoryImportJobId
	generation: string
	outcomeCounts: z.infer<typeof GmailImportOutcomeCountsSchema>
}): Promise<void> {
	const imports = gmailIntegration.bundle.gmailHistoryImportStore
	const { userId, jobId, generation } = input
	const now = gmailNow()
	assert(await imports.claimPage({ userId, jobId, generation, page: 0, now }))
	const outcomes = GmailHistoryImportMessageOutcomeSchema.options.flatMap((outcome) =>
		Array.from({ length: input.outcomeCounts[GMAIL_HISTORY_IMPORT_OUTCOME_COUNT[outcome]] ?? 0 }, () => outcome),
	)
	const messages = outcomes.map((outcome, index) => ({ outcome, gmailMessageId: GmailMessageIdSchema.parse(`e2e${index}`) }))
	const fetched: typeof messages = []
	for (const message of messages) {
		const rawS3Key = gmailHistoryImportRawKey({ userId, jobId, gmailMessageId: message.gmailMessageId })
		const recorded = await imports.recordFetched({ userId, jobId, generation, gmailMessageId: message.gmailMessageId, rawS3Key, now })
		assert.notEqual(recorded, 'stale')
		if (recorded === 'recorded') fetched.push(message)
	}
	const claimed = await imports.findJob({ userId, jobId })
	assert(claimed)
	assert(await imports.savePage({ previous: claimed, pageToken: undefined, now }))
	for (const { gmailMessageId, outcome } of fetched) {
		assert.equal(await imports.recordOutcome({ userId, jobId, generation, gmailMessageId, outcome, now }), 'recorded')
	}
	assert(await imports.completeIfSettled({ userId, jobId, now }))
}

const CATALOG_NAMESPACE_COOKIE = 'e2e_catalog_ns'
const SHARED_CATALOG_NAMESPACE = 'shared'
const CatalogNamespaceSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const newsletterCatalogs = new Map<string, InMemoryNewsletterCatalog>()
const newsletterCatalogNamespace = new AsyncLocalStorage<string>()
const activeNewsletterCatalog = (): InMemoryNewsletterCatalog => {
	const namespace = newsletterCatalogNamespace.getStore()
	assert(namespace, 'every request runs inside the newsletter catalog namespace middleware')
	const existing = newsletterCatalogs.get(namespace)
	if (existing) return existing
	const created = initInMemoryNewsletterCatalog(undefined)
	newsletterCatalogs.set(namespace, created)
	return created
}
const readE2eNewsletterCatalog: ReadNewsletterCatalog = () => activeNewsletterCatalog().readCatalog()
const writeE2eNewsletterCatalog: WriteNewsletterCatalog = (input) => activeNewsletterCatalog().writeCatalog(input)

function catalogNamespaceOf(cookieHeader: string | undefined): string {
	const cookie = (cookieHeader ?? '')
		.split(';')
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${CATALOG_NAMESPACE_COOKIE}=`))
	if (cookie === undefined) return SHARED_CATALOG_NAMESPACE
	return cookie.slice(CATALOG_NAMESPACE_COOKIE.length + 1)
}

let seededReadlistAt = 0
const upsertE2eReadlist = initUpsertReadlist({
	listReadlistDefinitions: fixture.articleStore.listReadlistDefinitions,
	createReadlistDefinition: fixture.articleStore.createReadlistDefinition,
	generateReadlistSlug,
	now: () => {
		seededReadlistAt = Math.max(Date.now(), seededReadlistAt + 1)
		return new Date(seededReadlistAt)
	},
})

async function seedReadlistSlug(input: { userId: UserId; label: string }): Promise<ReadlistSlug> {
	const outcome = await upsertE2eReadlist({ userId: input.userId, name: input.label })
	assert(
		outcome.status === 'ok' || outcome.status === 'reserved-name',
		`seeded readlist "${input.label}" could not be created: ${outcome.status}`,
	)
	return outcome.readlist.slug
}

// Wire real refresh stack with in-memory publishers so e2e exercises the
// event-driven refresh/update-timestamp paths (publishRefreshArticleContent
// and publishUpdateFetchTimestamp) end-to-end. In CI, swap to noopLogger so
// per-request "in-memory no-op" lines don't flood the build log; locally keep
// the consoleLogger so the lines are visible for debugging.
const eventLogger = getEnv('CI') === 'true' ? noopLogger : logger
const { publishRefreshArticleContent } = initInMemoryRefreshArticleContent({ logger: eventLogger })
const { publishUpdateFetchTimestamp } = initInMemoryUpdateFetchTimestamp({ logger: eventLogger })
const resolveSaveIdentity = initResolveSaveIdentity({
	validateUrl: e2eValidateSaveableUrl,
	findIdentityRow: fixture.articleStore.findIdentityRow,
	claimAlias: fixture.articleStore.claimAlias,
	resolveWrapperTarget: neverResolveWrapperTarget,
	now: () => new Date(),
})

const applyParseResult = createFakeApplyParseResult({
	articleStore: fixture.articleStore,
	articleCrawl: fixture.articleCrawl,
	parseArticle,
})

/** `inline` crawls and parses the article inside the save request so a
 * functional flow can assert on real crawled content; `submit` is the
 * production accept path, which only reads state and publishes, so a latency
 * measurement times the save rather than the crawler. */
const SAVE_PIPELINES = {
	inline: () => ({
		refreshArticleIfStale: initRefreshArticleIfStale({
			findArticleFreshness: fixture.articleStore.findArticleFreshness,
			findArticleCrawlStatus: fixture.articleCrawl.findArticleCrawlStatus,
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
			staleTtlMs: 0,
		}).refreshArticleIfStale,
		publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
	}),
	submit: () => ({
		refreshArticleIfStale: initSubmitFreshness({
			findArticleByUrl: fixture.articleStore.findArticleByUrl,
			findArticleCrawlStatus: fixture.articleCrawl.findArticleCrawlStatus,
			resolveSaveIdentity,
			requestStaleCheck: initRequestStaleCheck({
				consumeRateLimit: fixture.rateLimit.consumeRateLimit,
				rule: fixture.rateLimit.rules.staleCheck,
				publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
				getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: fixture.subscriptionProviders.findByUserId, now: () => new Date() }),
				logger: noopLogger,
			}).requestStaleCheck,
		}).refreshArticleIfStale,
		publishLinkSaved: initInMemoryLinkSaved({ logger: eventLogger }).publishLinkSaved,
	}),
}

const { refreshArticleIfStale, publishLinkSaved } =
	SAVE_PIPELINES[z.enum(["inline", "submit"]).parse(requireEnv("E2E_SAVE_PIPELINE"))]()

// E2E-specific Stripe checkout: generates local URLs so the browser can follow
// the redirect chain (POST /signup → local checkout → /auth/checkout/success)
// instead of hitting the unreachable https://checkout.stripe.test domain.
const e2eStripe = initInMemoryHostedCheckout({ checkoutBaseUrl: `${origin}/e2e/stripe-checkout`, now: () => new Date() })
const failNextCheckoutFor = new Set<string>()
const e2eHostedCheckout: typeof e2eStripe = {
	...e2eStripe,
	createCheckoutSession: async (params) => {
		if (failNextCheckoutFor.delete(params.customerEmail)) {
			throw new Error('e2e: checkout session creation failed on request')
		}
		return e2eStripe.createCheckoutSession(params)
	},
}

const localBulkArticles = initLocalBulkOperations({ articles: fixture.articleStore, findArticleById: fixture.articleStore.findArticleById,
	findUserById: fixture.auth.findUserById,
	publishLinkQueued: fixture.events.publishLinkQueued, publishLinkDequeued: fixture.events.publishLinkDequeued, now: fixture.shared.now })
const holdNextBulkRunFor = new Set<UserId>()
const heldBulkRuns = new Map<UserId, () => Promise<void>>()
const bulkArticles: BulkArticleOperations = {
	...localBulkArticles,
	dispatch: async (detail) => {
		if (detail.intent !== 'confirm' || !holdNextBulkRunFor.delete(detail.userId)) return localBulkArticles.dispatch(detail)
		heldBulkRuns.set(detail.userId, () => localBulkArticles.dispatch({ userId: detail.userId, id: detail.id, generation: detail.generation + 1 }))
	},
}

let e2eAdminTotpStep = 0
const markEveryE2eAdminChallengeOnAFreshStep: MarkSessionAdminMfaVerified = (input) => {
	e2eAdminTotpStep += 1
	return fixture.auth.markSessionAdminMfaVerified({ ...input, totpStep: e2eAdminTotpStep })
}

const { app: readplaceApp, auth, email } = createTestApp({
	...fixture,
	auth: { ...fixture.auth, markSessionAdminMfaVerified: markEveryE2eAdminChallengeOnAFreshStep },
	// The default fixture allowlist is empty (fail-closed); the admin
	// extend-trial flow signs in as this address to pass the /admin gate.
	admin: {
		adminEmails: [E2E_ADMIN_EMAIL],
		recrawlServiceToken: fixture.admin.recrawlServiceToken,
		totpSecrets: new Map([[E2E_ADMIN_EMAIL.toLowerCase(), E2E_ADMIN_TOTP_SECRET]]),
		secondFactorAttemptRule: fixture.admin.secondFactorAttemptRule,
	},
	hostedCheckout: e2eHostedCheckout,
	gmailIntegration: gmailIntegration.bundle,
	newsletterCatalog: {
		readNewsletterCatalog: readE2eNewsletterCatalog,
		writeNewsletterCatalog: writeE2eNewsletterCatalog,
		newsletterCatalogSeed: readNewsletterCatalogSeed(),
	},
	parser: { parseArticle, crawlArticle },
	events: {
		publishLinkSaved,
		publishLinkQueued: fixture.events.publishLinkQueued,
		publishLinkDequeued: fixture.events.publishLinkDequeued,
		publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
		publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
		publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
		publishRecrawlLinkInitiated: createFakeOperatorRecrawlWorker({ applyParseResult, settleOperatorRecrawl: fixture.articleCrawl.settleOperatorRecrawl }),
		publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
		publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
		publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
		publishRemoveMyContent: fixture.events.publishRemoveMyContent,
		publishUpdateFetchTimestamp,
		publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
		publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
		publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
	},
	freshness: { refreshArticleIfStale },
	summary,
	importSession: {
		importSessionStore: fixture.importSession.importSessionStore,
		extractLinksFromPageUrl: initExtractLinksFromPageUrl({ crawlFetch, validateUrl: e2eValidateSaveableUrl }),
	},
	shared: {
		/** Raw on purpose: createTestApp decorates shared.validateSaveableUrl with
		 * withUnwrapPreprocessing itself — wrapping here too would unwrap twice and
		 * diverge the e2e server from the production composition. */
		validateSaveableUrl: e2eValidateSaveableUrl,
		appOrigin: fixture.shared.appOrigin,
		staticBaseUrl: fixture.shared.staticBaseUrl,
		logError,
		/** 1. The Gmail stores' clock runs ahead of Date.now() when it is called
		 * twice in one millisecond. On the wall clock, a new import job's createdAt
		 * could sort before its mapping's mappedAt, so the gmail-newsletters-a11y
		 * import-state test rendered "none" instead of "awaiting-permission".
		 * One clock for app and stores keeps that order. Verified 2026-11-08:
		 * with the Gmail clock 5 ms ahead the test failed every run before this
		 * line; after it the spec passed 240/240 under the lead and 960/960
		 * (20x repeat) without it. */
		now: gmailNow, /* 1 */
	},
}, {
	keepOfferEndsAt: new Date('2099-01-01T00:00:00.000Z'),
	bulkArticles,
	...initInMemoryReaderBook({ readContent: fixture.articleStore.readContent, readCanonicalSnapshot: fixture.articleStore.readCanonicalSnapshot, appOrigin: fixture.shared.appOrigin }),
})

const server = express().use(images.router)

// JSON body parser for /e2e/* fixture POSTs. Mounted on the outer router only;
// hutch's app keeps urlencoded for its own forms.
// The prepared-book fixture must cross the 1 MB reader threshold.
server.use('/e2e/seed-crawled-article', express.json({ limit: '2mb' }))
server.use('/e2e', express.json())

server.get(readyProbePath(requireEnv(READY_NONCE_ENV)), (_req, res) => {
	res.status(200).end()
})

server.use((req, res, next) => {
	const namespace = CatalogNamespaceSchema.safeParse(catalogNamespaceOf(req.headers.cookie))
	if (!namespace.success) {
		res.status(400).json({ error: `the ${CATALOG_NAMESPACE_COOKIE} cookie is not a valid namespace` })
		return
	}
	newsletterCatalogNamespace.run(namespace.data, next)
})

const CreateUserBody = z.object({
	email: z.email(),
	password: z.string().min(8),
	verified: z.boolean().default(false),
	handPickedPilotEnabled: z.boolean().optional(),
})

// Test fixture: create a user out-of-band so extension e2e tests can spawn this
// server as a subprocess and seed login credentials over HTTP instead of
// reaching for `auth.createUser` in-process. The single legitimate way the
// extension can ask for a new test capability is by adding an endpoint here.
server.post('/e2e/users', async (req, res) => {
	const parsed = CreateUserBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { verified, handPickedPilotEnabled, ...credentials } = parsed.data
	const created = await auth.createUser(credentials)
	if (verified && created.ok) await auth.markEmailVerified(credentials.email)
	if (handPickedPilotEnabled && created.ok) handPickedPilot.add(created.userId)
	res.status(201).json(created)
})

const LockAccountBody = z.object({ userId: UserIdSchema })

server.post('/e2e/lock-account', async (req, res) => {
	const { userId } = LockAccountBody.parse(req.body)
	const pastWindow = new Date(Date.now() - VERIFICATION_WINDOW_MS - 24 * 60 * 60 * 1000)
	await fixture.auth.backdateRegistration({ userId, registeredAt: pastWindow.toISOString() })
	res.status(204).end()
})

const BulkRunBody = z.object({ email: z.email() })

server.post('/e2e/hold-next-bulk-run', async (req, res) => {
	const user = await fixture.auth.findUserByEmail(BulkRunBody.parse(req.body).email)
	assert(user, 'a held bulk run belongs to a registered reader')
	holdNextBulkRunFor.add(user.userId)
	res.status(204).end()
})

server.post('/e2e/release-bulk-run', async (req, res) => {
	const user = await fixture.auth.findUserByEmail(BulkRunBody.parse(req.body).email)
	const run = user && heldBulkRuns.get(user.userId)
	assert(user && run, 'only a held bulk run can be released')
	heldBulkRuns.delete(user.userId)
	await run()
	res.status(204).end()
})

const SeedUnreadCheckBody = z.object({
	userId: UserIdSchema,
	slug: ReadlistSlugSchema,
	state: UnreadCheckStateSchema,
	total: z.number().int().nonnegative().optional(),
	leftOut: z.number().int().nonnegative(),
	checked: z.number().int().nonnegative(),
	added: z.number().int().nonnegative(),
	unchecked: z.number().int().nonnegative(),
	checksUsed: z.number().int().nonnegative(),
})

server.post('/e2e/seed-unread-check', async (req, res) => {
	const { userId, slug, ...step } = SeedUnreadCheckBody.parse(req.body)
	const definitions = await fixture.articleStore.listReadlistDefinitions(userId)
	const filing = definitions.find((definition) => definition.slug === slug)?.filing
	assert(filing?.mode === 'smart', 'an unread check belongs to a Smart Readlist')
	const runId = UnreadCheckRunIdSchema.parse(crypto.randomUUID())
	const now = new Date()
	const started = await fixture.articleStore.startUnreadCheck({
		userId,
		runId,
		readlist: slug,
		revision: filing.revision,
		pressedAt: now,
	})
	assert.equal(started.outcome, 'started', 'a seeded unread check needs no other check running')
	const recorded = await fixture.articleStore.recordUnreadCheckStep({
		userId,
		runId,
		generation: 0,
		at: now,
		step: { ...step, checksDay: unreadCheckDay(now) },
	})
	assert.equal(recorded.outcome, 'recorded', 'a seeded unread check must hold the numbers it was given')
	res.status(201).json({ ok: true })
})

const ExpireAccessTokensBody = z.object({
	email: z.email(),
	forget: z.boolean().default(false),
})
server.post('/e2e/expire-access-tokens', async (req, res) => {
	const { email: userEmail, forget } = ExpireAccessTokensBody.parse(req.body)
	const user = await fixture.auth.findUserByEmail(userEmail)
	assert(user, `no user registered as ${userEmail}`)
	const expired = await fixture.oauth.expireUserAccessTokens({ userId: user.userId, forget })
	res.status(200).json({ expired })
})

// Expose sent emails for E2E tests (password reset flow needs the reset token from email)
server.get('/e2e/sent-emails', (_req, res) => {
	res.json(email.getSentEmails())
})

// Seed a fully-crawled article with a fixed contentFetchedAt (and optional
// dated crawlVersions). Because the row already exists, /view
// short-circuits its first-visit crawl cascade (see handleViewArticle) and
// never overwrites the timestamp with wall-clock time — keeping the screenshot
// deterministic across runs.
const SeedCrawledArticleBody = z.object({
	url: z.string(),
	title: z.string(),
	content: z.string(),
	contentFetchedAt: z.string(),
	crawlVersions: z
		.array(z.object({ crawledAtMinute: z.string(), authorUserId: UserIdSchema.optional() }))
		.default([]),
	savedByUserId: UserIdSchema.optional(),
	wordCount: z.number().int().positive().default(500),
	siteName: z.string().optional(),
	publishedOn: z.iso.date().optional(),
	savedAt: z.string().optional(),
	provenance: SaveProvenanceSchema.default({ kind: 'web' }),
	excerpt: z.string().default('Seeded for the crawl-bookmark visual test.'),
	generatedSummary: z.object({ summary: z.string(), excerpt: z.string() }).optional(),
	summaryState: z
		.discriminatedUnion('status', [
			z.object({ status: z.literal('pending') }),
			z.object({ status: z.literal('failed'), reason: z.string() }),
			z.object({ status: z.literal('skipped'), reason: z.string() }),
		])
		.optional(),
	media: ItemMediaSchema.pick({ kind: true, fileName: true, transcript: true }).optional(),
	enclosure: EnclosureSchema.optional(),
})
server.post('/e2e/seed-crawled-article', async (req, res) => {
	const parsed = SeedCrawledArticleBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const {
		url,
		title,
		content,
		contentFetchedAt,
		crawlVersions,
		savedByUserId,
		wordCount,
		siteName,
		publishedOn,
		savedAt,
		provenance,
		excerpt,
		generatedSummary,
		summaryState,
		media,
		enclosure,
	} = parsed.data
	const seedSummary = (seededUrl: string) => {
		if (generatedSummary) summary.markSummaryReady({ url: seededUrl, ...generatedSummary })
		if (summaryState?.status === 'pending') summary.forceMarkSummaryPending(seededUrl)
		if (summaryState?.status === 'failed') summary.markSummaryFailed({ url: seededUrl, reason: summaryState.reason })
		if (summaryState?.status === 'skipped') summary.markSummarySkipped({ url: seededUrl, reason: summaryState.reason })
	}
	if (media) {
		assert(savedByUserId, 'a seeded private upload needs the uploader as savedByUserId')
		const privateUrl = PrivateItemUrlSchema.parse(url)
		await fixture.articleStore.savePrivateItem({
			url: privateUrl,
			ownerUserId: savedByUserId,
			media: { kind: media.kind, fileName: media.fileName },
			savedAt: new Date(savedAt ?? contentFetchedAt),
		})
		if (enclosure) await fixture.articleStore.setArticleEnclosure({ url: privateUrl, enclosure })
		await fixture.articleStore.writeContent({ url: privateUrl, content })
		await fixture.articleCrawl.markCrawlReady({ url: privateUrl })
		if (media.transcript) {
			await fixture.articleStore.recordTranscriptOutcome({ url: privateUrl, transcript: media.transcript })
		}
		seedSummary(privateUrl)
		await fixture.articleStore.setContentFetchedAt({ url: privateUrl, at: contentFetchedAt })
		res.status(201).json({ ok: true, articleId: ReaderArticleHashId.from(privateUrl).value })
		return
	}
	const hostname = new URL(url).hostname
	const metadata = {
		title,
		siteName: siteName ?? hostname,
		excerpt,
		wordCount,
		publishedOn,
	}
	const estimatedReadTime = calculateReadTime(wordCount)
	await fixture.articleStore.saveArticleGlobally({
		url,
		metadata,
		estimatedReadTime,
		savedAt: new Date(savedAt ?? contentFetchedAt),
	})
	const saved = savedByUserId
		? (
				await fixture.articleStore.saveArticle({
					userId: savedByUserId,
					url,
					metadata,
					estimatedReadTime,
					provenance,
					savedAt: await fixture.articleStore.allocateSavedAt({ userId: savedByUserId }),
					saveTrigger: "manual",
				})
			).saved
		: undefined
	await fixture.articleStore.writeContent({ url, content })
	await fixture.articleCrawl.markCrawlReady({ url })
	seedSummary(url)
	await fixture.articleStore.setContentFetchedAt({ url, at: contentFetchedAt })
	await fixture.articleStore.setCrawlVersions({
		url,
		versions: crawlVersions,
	})
	res.status(201).json({ ok: true, articleId: saved?.id.value })
})

const SeedCrawlStatusBody = z.discriminatedUnion('status', [
	z.object({ url: z.string(), status: z.literal('pending'), stage: z.enum(CRAWL_STAGES).optional() }),
	z.object({ url: z.string(), status: z.literal('failed'), reason: z.string() }),
	z.object({ url: z.string(), status: z.literal('unsupported'), reason: z.string() }),
	z.object({ url: z.string(), status: z.literal('ready') }),
])
server.post('/e2e/seed-crawl-status', async (req, res) => {
	const parsed = SeedCrawlStatusBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	switch (parsed.data.status) {
		case 'pending':
			await fixture.articleCrawl.forceMarkCrawlPending({ url: parsed.data.url })
			if (parsed.data.stage) {
				await fixture.articleCrawl.markCrawlStage({ url: parsed.data.url, stage: parsed.data.stage })
			}
			break
		case 'failed':
			await fixture.articleCrawl.markCrawlFailed({ url: parsed.data.url, reason: parsed.data.reason })
			break
		case 'unsupported':
			await fixture.articleCrawl.markCrawlUnsupported({ url: parsed.data.url, reason: parsed.data.reason })
			break
		case 'ready':
			await fixture.articleCrawl.markCrawlReady({ url: parsed.data.url })
			break
	}
	res.status(201).json({ ok: true })
})

const SeedRelatedArticlesBody = z.object({
	userId: UserIdSchema,
	sourceUrl: z.string(),
	related: z.array(z.object({ url: z.string(), reason: z.string() })).min(1),
	computedAt: z.string(),
})
server.post('/e2e/seed-related-articles', async (req, res) => {
	const parsed = SeedRelatedArticlesBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { userId, sourceUrl, related, computedAt } = parsed.data
	const outcome = await fixture.relatedArticles.markRelatedArticlesReady({
		userId,
		url: sourceUrl,
		relatedArticles: related,
		inputTokens: 0,
		outputTokens: 0,
		at: new Date(computedAt),
	})
	if (outcome === 'superseded') {
		res.status(409).json({ error: 'relations already settled for this article' })
		return
	}
	res.status(201).json({ ok: true })
})

const SeedPastReadsBody = z.object({
	userId: UserIdSchema,
	sourceUrl: z.string(),
	pastReads: z.array(z.object({ url: z.string(), reason: z.string() })).min(1),
	computedAt: z.string(),
})
server.post('/e2e/seed-past-reads', async (req, res) => {
	const parsed = SeedPastReadsBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { userId, sourceUrl, pastReads, computedAt } = parsed.data
	await fixture.pastReads.markPastReadsReady({
		userId,
		url: sourceUrl,
		pastReads,
		fingerprint: 'e2e-seeded',
		inputTokens: 0,
		outputTokens: 0,
		at: new Date(computedAt),
	})
	res.status(201).json({ ok: true })
})

const SeedInboxArticleQueuedBody = z.object({ userId: UserIdSchema })
server.post('/e2e/seed-inbox-article-queued', async (req, res) => {
	const parsed = SeedInboxArticleQueuedBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	await fixture.onboardingSignals.recordInboxArticleQueued({ userId: parsed.data.userId })
	res.status(201).json({ ok: true })
})

const SeedEmailIssueBody = z.object({
	userId: UserIdSchema,
	receivedAtMessageId: z.string(),
	senderEmail: z.email(),
	subject: z.string(),
	content: z.string(),
	links: z
		.array(
			z.object({
				url: z.url(),
				anchorText: z.string(),
				status: z.enum(['crawled', 'failed']),
				failureReason: z.string().optional(),
			}),
		)
		.min(1),
})
server.post('/e2e/seed-email-issue', async (req, res) => {
	const { userId, receivedAtMessageId, senderEmail, subject, content, links } = SeedEmailIssueBody.parse(req.body)
	const receivedAt = emailIssueReceivedAt(receivedAtMessageId)
	const url = emailIssueArticleUrl({ userId, receivedAtMessageId })
	await fixture.inboxEmail.inboxEmailStore.putEmail({
		userId,
		senderEmail,
		receivedAt,
		messageId: MessageIdSchema.parse(receivedAtMessageId.slice(receivedAt.length + 1)),
		receivedAtMessageId,
		recipientAddress: InboxAddressSchema.parse('in-e2e000@read.place'),
		subject,
		status: 'received',
		rawEmailS3Key: 'raw',
		bodyS3Key: 'body',
		linkCounts: undefined,
	})
	const now = new Date().toISOString()
	const sweepId = LinkSweepIdSchema.parse(crypto.randomUUID())
	await fixture.inboxEmail.inboxEmailStore.claimLinkSweep({ userId, receivedAtMessageId, sweepId, now, leaseUntil: now, cooldownCutoff: now })
	await fixture.inboxEmail.inboxEmailStore.completeLinkSweep({ userId, receivedAtMessageId, sweepId, completedAt: now })
	const { saved } = await fixture.articleStore.saveArticle({
		userId,
		url,
		metadata: { title: subject, siteName: senderEmail, excerpt: subject, wordCount: 480 },
		estimatedReadTime: calculateReadTime(480),
		provenance: { kind: 'email', senderEmail },
		savedAt: await fixture.articleStore.allocateSavedAt({ userId }),
		saveTrigger: 'manual',
	})
	await fixture.articleStore.writeContent({ url, content })
	await fixture.articleCrawl.markCrawlReady({ url })
	for (const [index, link] of links.entries()) {
		const ordinal = formatEmailLinkOrdinal(index)
		await fixture.inboxEmail.inboxEmailLinkStore.putLink({
			userId,
			receivedAtMessageId,
			ordinal,
			url: link.url,
			resolvedUrl: undefined,
			status: link.status,
			title: undefined,
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: link.failureReason,
			skipReason: undefined,
			anchorText: link.anchorText,
		})
		await fixture.inboxEmail.inboxEmailLinkStore.claimLinkPreviewAttempt({
			userId,
			receivedAtMessageId,
			ordinal,
			expectedGeneration: PreviewAttemptGenerationSchema.parse(0),
			expectedStatus: link.status,
			sweepId,
			attemptId: PreviewAttemptIdSchema.parse(crypto.randomUUID()),
			claimedAt: now,
			leaseUntil: new Date(Date.now() + PREVIEW_ATTEMPT_LEASE_MS).toISOString(),
			cooldownCutoff: now,
		})
	}
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({ userId, receivedAtMessageId, meta: { truncated: false, extractionFailed: false } })
	res.status(201).json({ ok: true, articleId: saved.id.value })
})

const SettleEmailLinkPreviewBody = z.object({
	userId: UserIdSchema,
	receivedAtMessageId: z.string(),
	ordinal: EmailLinkOrdinalSchema,
	result: z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('resolved'),
			destination: z.url(),
			metadata: z.object({ title: z.string(), excerpt: z.string(), siteName: z.string() }),
		}),
		z.object({ kind: z.literal('unavailable'), outcome: z.literal('blocked') }),
	]),
})
server.post('/e2e/settle-email-link-preview', async (req, res) => {
	const { userId, receivedAtMessageId, ordinal, result } = SettleEmailLinkPreviewBody.parse(req.body)
	const links = fixture.inboxEmail.inboxEmailLinkStore
	const held = (await links.getLink({ userId, receivedAtMessageId, ordinal }))?.previewAttempt
	assert(held?.state === 'in-flight', 'the e2e demand worker settles the attempt the seed left in flight')
	const settled = await links.settleLinkPreviewAttempt({
		attempt: { userId, receivedAtMessageId, ordinal, generation: held.generation, attemptId: held.attemptId },
		settledAt: new Date().toISOString(),
		result: result.kind === 'resolved' ? { ...result, metadata: { ...result.metadata, imageUrl: undefined } } : result,
	})
	res.status(200).json({ settled })
})

server.post('/e2e/seed-smart-readlist-milestone', async (req, res) => {
	const { userId } = z.object({ userId: UserIdSchema }).parse(req.body)
	await fixture.onboardingSignals.recordSmartReadlistMinimumReached({ userId })
	res.status(201).json({ ok: true })
})

const SeedInboxAddressesBody = z.object({
	userId: UserIdSchema,
	inboxes: z.array(z.object({ name: AliasNameSchema, readlist: ReadlistSlugSchema.optional() })).min(1),
})
server.post('/e2e/seed-inbox-addresses', async (req, res) => {
	const parsed = SeedInboxAddressesBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { userId, inboxes } = parsed.data
	const { inboxAddressStore, inboxAddressDomain } = fixture.inboxAddress
	const addresses: string[] = []
	for (const inbox of inboxes) {
		const entry = await inboxAddressStore.createAddress({
			userId,
			domain: inboxAddressDomain,
			name: inbox.name,
			purpose: 'user-alias',
		})
		if (inbox.readlist !== undefined) {
			await inboxAddressStore.setAddressReadlist({ userId, address: entry.address, readlist: inbox.readlist })
		}
		addresses.push(entry.address)
	}
	res.status(201).json({ ok: true, addresses })
})

const SeedReadlistFitOverridesBody = z.object({
	userId: UserIdSchema,
	readlist: ReadlistSlugSchema,
	choices: z
		.array(
			z.object({
				url: z.string().url(),
				anchorText: z.string(),
				readerVerdict: z.enum(['keep', 'drop']),
				createdAt: z.coerce.date(),
			}),
		)
		.min(1),
})
server.post('/e2e/seed-readlist-fit-overrides', async (req, res) => {
	const parsed = SeedReadlistFitOverridesBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { userId, readlist, choices } = parsed.data
	for (const [index, choice] of choices.entries()) {
		await fixture.articleStore.recordReadlistFitOverride({
			userId,
			readlist,
			override: {
				...choice,
				host: readlistFitOverrideHost(choice.url),
				receivedAtMessageId: `${choice.createdAt.toISOString()}#e2e-seed`,
				ordinal: formatEmailLinkOrdinal(index + 1),
			},
		})
	}
	res.status(201).json({ ok: true })
})

const MISSING_MAPPING_DESTINATION = InboxAddressSchema.parse('gmail-000000@missing.invalid')
const DAY_MS = 24 * 60 * 60 * 1000

const GMAIL_SCOPE_GRANTS = {
	settings: GMAIL_SETTINGS_SCOPE,
	metadata: GMAIL_METADATA_SCOPE,
	readonly: GMAIL_READONLY_SCOPE,
	modify: GMAIL_MODIFY_SCOPE,
} as const

const SeedGmailConnectionSchema = z.enum([
	'setup',
	'awaiting-confirmation',
	'confirm-failed',
	'confirm-exhausted',
	'connected',
	'revoked',
	'disconnecting',
])
type SeedGmailConnection = z.infer<typeof SeedGmailConnectionSchema>

const SEED_GMAIL_CONNECTION: Record<
	SeedGmailConnection,
	{ beforeSenders: (userId: UserId) => Promise<void>; afterSenders: (userId: UserId) => Promise<void> }
> = {
	setup: { beforeSenders: async () => {}, afterSenders: async () => {} },
	'awaiting-confirmation': { beforeSenders: async () => {}, afterSenders: async () => {} },
	'confirm-exhausted': { beforeSenders: async () => {}, afterSenders: async () => {} },
	'confirm-failed': {
		beforeSenders: (userId) =>
			gmailIntegration.bundle.gmailConnectionStore.recordConfirmError({
				userId,
				error: { reason: 'token-rejected', at: gmailNow().toISOString() },
			}),
		afterSenders: async () => {},
	},
	connected: {
		beforeSenders: (userId) => gmailIntegration.bundle.gmailConnectionStore.markForwardingConfirmed({ userId }),
		afterSenders: async () => {},
	},
	revoked: {
		beforeSenders: (userId) => gmailIntegration.bundle.gmailConnectionStore.markForwardingConfirmed({ userId }),
		afterSenders: (userId) => gmailIntegration.bundle.gmailConnectionStore.markRevoked({ userId, reason: 'invalid-grant' }),
	},
	disconnecting: {
		beforeSenders: (userId) => gmailIntegration.bundle.gmailConnectionStore.markForwardingConfirmed({ userId }),
		afterSenders: (userId) => gmailIntegration.bundle.gmailConnectionStore.markDisconnectRequested({ userId }),
	},
}

const SeedGmailFilterSchema = z.enum(['none', 'live', 'updating', 'failed-too-long', 'failed-rejected'])
type SeedGmailFilter = z.infer<typeof SeedGmailFilterSchema>

const SEED_GMAIL_FILTER_ERROR: Record<
	SeedGmailFilter,
	((input: { userId: UserId; forwardTo: InboxAddress; senderCount: number }) => Promise<void>) | undefined
> = {
	none: undefined,
	live: undefined,
	updating: undefined,
	'failed-too-long': ({ userId, forwardTo, senderCount }) =>
		gmailIntegration.bundle.gmailConnectionStore.recordFilterError({
			userId,
			error: {
				code: 'query-too-long',
				forwardTo,
				senderCount: senderCount + 1,
				senderCapacity: senderCount,
				at: gmailNow().toISOString(),
			},
		}),
	'failed-rejected': ({ userId }) =>
		gmailIntegration.bundle.gmailConnectionStore.recordFilterError({
			userId,
			error: { code: 'rejected', message: 'Filter rejected by Gmail', at: gmailNow().toISOString() },
		}),
}

const SeedGmailMappingBody = z.discriminatedUnion('destination', [
	z.object({
		destination: z.literal('readlist'),
		email: ForwardableSenderSchema,
		readlist: z.string().min(1),
		additionalReadlists: z.array(z.string().min(1)).default([]),
		pending: z.boolean().default(false),
		mark: z.boolean().default(false),
	}),
	z.object({
		destination: z.literal('legacy-inbox'),
		email: ForwardableSenderSchema,
		readlist: z.string().min(1),
		inboxName: AliasNameSchema,
		pending: z.boolean().default(false),
	}),
	z.object({
		destination: z.literal('disabled'),
		email: ForwardableSenderSchema,
		readlist: z.string().min(1),
		pending: z.boolean().default(false),
	}),
	z.object({
		destination: z.literal('missing'),
		email: ForwardableSenderSchema,
		pending: z.boolean().default(false),
	}),
])
type SeedGmailMapping = z.infer<typeof SeedGmailMappingBody>

async function seedMappingDestination(input: { userId: UserId; mapping: SeedGmailMapping }): Promise<InboxAddress> {
	const { userId, mapping } = input
	if (mapping.destination === 'missing') return MISSING_MAPPING_DESTINATION
	const readlist = await seedReadlistSlug({ userId, label: mapping.readlist })
	if (mapping.destination === 'legacy-inbox') {
		const { inboxAddressStore, inboxAddressDomain } = fixture.inboxAddress
		const inbox = await inboxAddressStore.createAddress({
			userId,
			domain: inboxAddressDomain,
			name: mapping.inboxName,
			purpose: 'gmail-mapped',
		})
		await inboxAddressStore.setAddressReadlist({
			userId,
			address: inbox.address,
			readlist: readlist === DEFAULT_READLIST_SLUG ? undefined : readlist,
		})
		return inbox.address
	}
	const entry = await gmailIntegration.bundle.getOrCreateReadlistAddress({ userId, readlist })
	if (mapping.destination === 'disabled') {
		await fixture.inboxAddress.inboxAddressStore.disableAddress({ userId, address: entry.address })
	}
	return entry.address
}

const SeedGmailImportCommon = {
	sender: ForwardableSenderSchema,
	counts: GmailHistoryImportCountsSchema.partial().default({}),
	listingCompletedAt: z.iso.datetime().optional(),
}
const SeedGmailImportBody = z.union([
	z.object({ ...SeedGmailImportCommon, state: z.enum(['awaiting-permission', 'queued', 'running', 'complete']) }),
	z.object({ ...SeedGmailImportCommon, state: z.literal('failed'), failureReason: GmailHistoryImportFailureReasonSchema }),
	z.object({ ...SeedGmailImportCommon, state: z.literal('cancelled'), cancelReason: GmailHistoryImportCancelReasonSchema }),
])

const SeedGmailStateBody = z
	.object({
		userId: UserIdSchema,
		connection: SeedGmailConnectionSchema.default('connected'),
		grantedScopes: z
			.array(z.enum(['settings', 'metadata', 'readonly', 'modify']))
			.default(['settings', 'metadata']),
		discoveredSenders: z.array(z.object({ email: ForwardableSenderSchema, name: z.string().optional() })).default([]),
		discoveryState: z.enum(['idle', 'running', 'complete', 'failed']).default('complete'),
		discoveryRequiresReconnect: z.boolean().default(false),
		discoveryMode: z.enum(['profile', 'full', 'history']).default('full'),
		discoveryScannedMessages: z.number().int().nonnegative().optional(),
		discoveryCheckedMessages: z.number().int().nonnegative().optional(),
		discoveryEstimatedTotalMessages: z.number().int().nonnegative().optional(),
		completeDiscoveryOnStart: z.boolean().default(false),
		completeDiscoveryOnPoll: z.boolean().default(false),
		filter: SeedGmailFilterSchema.default('live'),
		readlists: z.array(z.string().min(1)).default([]),
		senders: z
			.array(
				z.object({
					email: z.string(),
					place: z.enum(['filter', 'unsorted', 'mapped']),
					subject: z.string().optional(),
					name: AliasNameSchema.optional(),
				}),
			)
			.default([]),
		mappings: z.array(SeedGmailMappingBody).default([]),
		imports: z.array(SeedGmailImportBody).default([]),
		completeImportsOnStart: GmailImportOutcomeCountsSchema.optional(),
	})
	.superRefine((body, context) => {
		if (body.discoveryRequiresReconnect && body.discoveryState !== 'failed') {
			context.addIssue({ code: 'custom', path: ['discoveryRequiresReconnect'], message: 'only a failed discovery can require a reconnect' })
		}
		if (body.discoveryCheckedMessages === undefined) return
		if (body.discoveryState === 'idle') {
			context.addIssue({ code: 'custom', path: ['discoveryCheckedMessages'], message: 'an idle discovery has checked no messages' })
		}
		const scanned = body.discoveryScannedMessages ?? body.discoveredSenders.length
		if (body.discoveryCheckedMessages < scanned) {
			context.addIssue({
				code: 'custom',
				path: ['discoveryCheckedMessages'],
				message: 'the cumulative checked count includes the messages scanned by the seeded page',
			})
		}
	})
type SeedGmailState = z.infer<typeof SeedGmailStateBody>

async function seedGmailDiscovery(input: {
	body: SeedGmailState
	gatewayAddress: InboxAddress
}): Promise<void> {
	const { body, gatewayAddress } = input
	const { userId, discoveryState, discoveryMode, discoveredSenders } = body
	if (discoveryState === 'idle') return
	const { gmailDiscoveryStore } = gmailIntegration.bundle
	const scannedMessages = body.discoveryScannedMessages ?? discoveredSenders.length
	await gmailDiscoveryStore.startDiscovery({
		checkedMessageCount: (body.discoveryCheckedMessages ?? scannedMessages) - scannedMessages,
		userId,
		accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL,
		gatewayAddress,
		generation: 'e2e',
		mode: discoveryMode,
		historyId: '100',
	})
	await gmailDiscoveryStore.claimPage({ userId, generation: 'e2e', page: 0 })
	const previous = await gmailDiscoveryStore.findDiscoveryByUserId(userId)
	assert(previous)
	const pageState = discoveryState === 'complete' ? 'complete' : 'running'
	await gmailDiscoveryStore.savePage({
		previous,
		senders: discoveredSenders.map((entry) => ({ email: entry.email, name: entry.name })),
		mode: discoveryMode,
		pageToken: pageState === 'running' ? 'e2e-next' : undefined,
		historyId: '100',
		state: pageState,
		scannedMessages,
		estimatedTotalMessages: body.discoveryEstimatedTotalMessages ?? discoveredSenders.length,
		oldestScannedAt: undefined,
	})
	if (discoveryState !== 'failed') return
	await gmailDiscoveryStore.failDiscovery({
		userId,
		generation: 'e2e',
		error: 'e2e seeded discovery failure',
		requiresReconnect: body.discoveryRequiresReconnect,
	})
}

async function seedLegacyGmailSenders(input: { userId: UserId; senders: SeedGmailState['senders'] }): Promise<number> {
	const { userId, senders } = input
	const { gmailSenderStore, gmailMappingStore } = gmailIntegration.bundle
	const { inboxAddressStore, inboxAddressDomain } = fixture.inboxAddress
	for (const entry of senders) {
		const senderEmail = ForwardableSenderSchema.parse(entry.email)
		if (entry.place === 'unsorted') {
			await gmailSenderStore.recordSenderSeen({
				userId,
				senderEmail,
				subject: entry.subject ?? 'Newsletter',
			})
			continue
		}
		if (entry.subject !== undefined) {
			await gmailSenderStore.recordSenderSeen({ userId, senderEmail, subject: entry.subject })
		}
		if (entry.place === 'mapped') {
			assert(entry.name, 'a mapped sender must carry the inbox name to route it to')
			const inbox = await inboxAddressStore.createAddress({
				userId,
				domain: inboxAddressDomain,
				name: entry.name,
				purpose: 'gmail-mapped',
			})
			await gmailMappingStore.mapSenderToAddress({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail, mappedAddresses: [inbox.address], deliveryMode: 'links' })
		}
		await gmailMappingStore.addSenderToFilter({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail })
	}
	return senders.filter((entry) => entry.place !== 'unsorted').length
}

async function seedGmailMappings(input: {
	userId: UserId
	mappings: readonly SeedGmailMapping[]
}): Promise<InboxAddress[]> {
	const { userId, mappings } = input
	const { gmailMappingStore } = gmailIntegration.bundle
	const destinations: InboxAddress[] = []
	for (const mapping of mappings) {
		const mappedAddress = await seedMappingDestination({ userId, mapping })
		const additional = mapping.destination === 'readlist'
			? await Promise.all(mapping.additionalReadlists.map((label) => seedMappingDestination({ userId, mapping: { ...mapping, readlist: label } })))
			: []
		await gmailMappingStore.mapSenderToAddress({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail: mapping.email, mappedAddresses: [mappedAddress, ...additional], deliveryMode: 'links' })
		await gmailMappingStore.addSenderToFilter({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail: mapping.email })
		if (mapping.destination === 'readlist' && mapping.mark) {
			await gmailMappingStore.setMarkImported({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail: mapping.email })
		}
		destinations.push(mappedAddress)
		destinations.push(...additional)
	}
	return destinations
}

async function seedGmailImports(input: {
	userId: UserId
	gatewayAddress: InboxAddress
	imports: SeedGmailState['imports']
}): Promise<void> {
	const { userId, gatewayAddress } = input
	const { gmailMappingStore, gmailHistoryImportStore, newGmailHistoryImportJobId } = gmailIntegration.bundle
	for (const entry of input.imports) {
		const sender = await gmailMappingStore.findMapping({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL, senderEmail: entry.sender })
		assert(sender?.mappedAddresses, `a seeded import for ${entry.sender} needs that sender mapped in the same seed`)
		const now = gmailNow()
		const counts = {
			imported: 0,
			alreadyImported: 0,
			skippedNoMessageId: 0,
			skippedSenderMismatch: 0,
			failed: 0,
			cancelled: 0,
			...entry.counts,
		}
		await gmailHistoryImportStore.createJob({
			userId,
			jobId: newGmailHistoryImportJobId(),
			senderEmail: entry.sender,
			destinationAddresses: sender.mappedAddresses,
			connection: { gatewayAddress, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL },
			window:
				entry.state === 'awaiting-permission'
					? undefined
					: {
							start: new Date(now.getTime() - GMAIL_HISTORY_IMPORT_WINDOW_DAYS * DAY_MS).toISOString(),
							end: now.toISOString(),
						},
			generation: 'e2e-import',
			page: 0,
			pageToken: undefined,
			listingCompletedAt: entry.listingCompletedAt,
			state: entry.state,
			counts: { ...counts, listed: entry.counts.listed ?? settledCount({ ...counts, listed: 0 }) },
			failureReason: entry.state === 'failed' ? entry.failureReason : undefined,
			cancelReason: entry.state === 'cancelled' ? entry.cancelReason : undefined,
			createdAt: now.toISOString(),
			updatedAt: now.toISOString(),
			completedAt: entry.state === 'complete' ? now.toISOString() : undefined,
		})
	}
}

server.post('/e2e/seed-gmail-state', async (req, res) => {
	const parsed = SeedGmailStateBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const body = parsed.data
	const { userId, filter, mappings } = body
	const { gmailConnectionStore, gmailCredentialsStore, mintGatewayAddress } = gmailIntegration.bundle
	const connection = SEED_GMAIL_CONNECTION[body.connection]
	const gatewayAddress = await mintGatewayAddress({ userId })
	await gmailConnectionStore.createConnection({ userId, gatewayAddress })
	await gmailConnectionStore.recordAccountEmail({ userId, accountEmail: SEEDED_GMAIL_ACCOUNT_EMAIL })
	await gmailCredentialsStore.saveCredentials({
		userId,
		refreshToken: 'e2e-refresh',
		grantedScope: [...new Set(body.grantedScopes)].map((grant) => GMAIL_SCOPE_GRANTS[grant]).join(' '),
	})
	await seedGmailDiscovery({ body, gatewayAddress })
	if (body.completeDiscoveryOnStart) completeGmailDiscoveryOnStart.add(userId)
	completeGmailDiscoveryOnPoll.delete(userId)
	gmailDiscoveriesAwaitingPoll.delete(userId)
	if (body.completeDiscoveryOnPoll) completeGmailDiscoveryOnPoll.add(userId)
	completeGmailImportOnStart.delete(userId)
	if (body.completeImportsOnStart !== undefined) completeGmailImportOnStart.set(userId, body.completeImportsOnStart)
	await connection.beforeSenders(userId)
	for (const label of body.readlists) await seedReadlistSlug({ userId, label })
	const filtered = filter === 'updating' ? [] : mappings.filter((mapping) => !mapping.pending)
	const afterFilter = filter === 'updating' ? mappings : mappings.filter((mapping) => mapping.pending)
	const legacySenderCount = await seedLegacyGmailSenders({ userId, senders: body.senders })
	const filteredDestinations = await seedGmailMappings({ userId, mappings: filtered })
	const filterSenderCount = legacySenderCount + filtered.length
	if (filter !== 'none') await gmailConnectionStore.recordFilter({ userId, filterCount: 1, filterSenderCount })
	await seedGmailMappings({ userId, mappings: afterFilter })
	await SEED_GMAIL_FILTER_ERROR[filter]?.({
		userId,
		forwardTo: filteredDestinations[0] ?? gatewayAddress,
		senderCount: filterSenderCount,
	})
	await seedGmailImports({ userId, gatewayAddress, imports: body.imports })
	await connection.afterSenders(userId)
	res.status(201).json({ ok: true, gatewayAddress })
})

const SeedNewsletterCatalogBody = z.object({
	namespace: CatalogNamespaceSchema,
	records: z.array(NewsletterCatalogRecordSchema).default([]),
	mode: z.enum(['available', 'unavailable', 'conflict-next-write', 'fail-next-write']).default('available'),
})

const SEED_NEWSLETTER_CATALOG_MODE: Record<
	z.infer<typeof SeedNewsletterCatalogBody>['mode'],
	(catalog: InMemoryNewsletterCatalog) => void
> = {
	available: () => {},
	unavailable: (catalog) => catalog.failReads(true),
	'conflict-next-write': (catalog) => catalog.conflictNextWrite(),
	'fail-next-write': (catalog) => catalog.failNextWrite(),
}

server.post('/e2e/seed-newsletter-catalog', (req, res) => {
	const parsed = SeedNewsletterCatalogBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { namespace, records, mode } = parsed.data
	const document = NewsletterCatalogDocumentSchema.safeParse({ version: 1, records })
	if (!document.success) {
		res.status(400).json({ error: document.error.flatten() })
		return
	}
	const catalog = initInMemoryNewsletterCatalog(document.data)
	SEED_NEWSLETTER_CATALOG_MODE[mode](catalog)
	newsletterCatalogs.set(namespace, catalog)
	res.status(201).json({ ok: true, namespace })
})

const SUBSCRIPTION_TRIAL_DEFAULT_OFFSET_MS = ((9 * 24 + 23) * 60 + 18) * 60 * 1000
const SUBSCRIPTION_CANCELLATION_DEFAULT_OFFSET_MS = 30 * 24 * 60 * 60 * 1000

const E2E_PRIMARY_CARD: SavedCard = {
	id: PaymentMethodIdSchema.parse('pm_e2e_visa'),
	brand: 'visa',
	last4: '4242',
	expMonth: 12,
	expYear: 2034,
	isPrimary: true,
}
const E2E_BACKUP_CARD: SavedCard = {
	id: PaymentMethodIdSchema.parse('pm_e2e_mastercard'),
	brand: 'mastercard',
	last4: '5555',
	expMonth: 8,
	expYear: 2029,
	isPrimary: false,
}
const E2E_SEED_CARDS = {
	primary: [E2E_PRIMARY_CARD],
	'primary-and-backup': [E2E_PRIMARY_CARD, E2E_BACKUP_CARD],
}
const E2E_CHARGE = { amountMinor: 1000, currency: 'usd' }

function e2eInvoices(count: number): InvoiceSummary[] {
	return Array.from({ length: count }, (_, index) => ({
		id: InvoiceIdSchema.parse(`in_e2e${String(index + 1).padStart(3, '0')}`),
		number: `E2E-${String(index + 1).padStart(4, '0')}`,
		issuedAt: new Date(Date.UTC(2026, 8 - index, 18)).toISOString(),
		amountPaidMinor: E2E_CHARGE.amountMinor,
		currency: E2E_CHARGE.currency,
		hostedInvoiceUrl: 'https://invoice.stripe.com/i/acct_e2e/invoice',
	}))
}

const SubscriptionStateSeed = z.object({
	state: z.enum(['trialing', 'active', 'cancellation-scheduled', 'free']),
	at: z.string().optional(),
	plan: z.enum(BILLING_PLANS).optional(),
	cards: z.enum(['primary', 'primary-and-backup']).optional(),
	nextChargeAt: z.string().optional(),
	invoices: z.number().int().nonnegative().optional(),
	checkout: z.enum(['opens', 'fails-next']).optional(),
})
const SeedSubscriptionStateBody = z.union([
	SubscriptionStateSeed.extend({ userId: UserIdSchema }),
	SubscriptionStateSeed.extend({ email: z.email() }),
])
server.post('/e2e/seed-subscription-state', async (req, res) => {
	const parsed = SeedSubscriptionStateBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const { state, at, plan, cards, nextChargeAt, invoices, checkout } = parsed.data
	const userId = 'userId' in parsed.data ? parsed.data.userId : (await fixture.auth.findUserByEmail(parsed.data.email))?.userId
	assert(userId, 'a subscription state is seeded for an existing user')
	const subscriptionId = `e2e-sub-${userId}`
	const customerId = `e2e-cus-${userId}`
	if (state === 'trialing') {
		const trialEndsAt = at ?? new Date(fixture.shared.now().getTime() + SUBSCRIPTION_TRIAL_DEFAULT_OFFSET_MS).toISOString()
		await fixture.subscriptionProviders.upsertTrialing({ userId, trialEndsAt })
	}
	if (state === 'active') {
		await fixture.subscriptionProviders.upsertActive({ userId, subscriptionId, customerId, plan: plan ?? 'monthly' })
	}
	if (state === 'cancellation-scheduled' || state === 'free') {
		await fixture.subscriptionProviders.upsertActive({
			userId,
			subscriptionId,
			customerId,
			plan: plan ?? 'yearly',
		})
	}
	if (state === 'cancellation-scheduled') {
		const cancellationEffectiveAt = at ?? new Date(fixture.shared.now().getTime() + SUBSCRIPTION_CANCELLATION_DEFAULT_OFFSET_MS).toISOString()
		await fixture.subscriptionProviders.markPendingCancellation({ userId, cancellationEffectiveAt })
	}
	if (state === 'free') {
		await fixture.subscriptionProviders.markCancelledByUserId({ userId })
	}
	if (cards !== undefined) {
		fixture.paymentMethods.seedCards({ customerId, cards: E2E_SEED_CARDS[cards] })
	}
	if (nextChargeAt !== undefined) {
		fixture.subscriptionBilling.seedNextCharge({ subscriptionId, nextCharge: { at: nextChargeAt, ...E2E_CHARGE } })
	}
	if (invoices !== undefined) {
		fixture.subscriptionBilling.seedInvoices({ customerId, invoices: e2eInvoices(invoices) })
	}
	if (checkout === 'fails-next') {
		const email = await fixture.auth.findEmailByUserId(userId)
		assert(email, 'a checkout failure is seeded for an existing user')
		failNextCheckoutFor.add(email)
	}
	res.status(201).json({ ok: true })
})

const SeedKeepOfferBody = z.object({
	userId: UserIdSchema,
	saves: z.number().int().positive(),
})
server.post('/e2e/seed-keep-offer', async (req, res) => {
	const { userId, saves } = SeedKeepOfferBody.parse(req.body)
	const at = fixture.shared.now()
	for (let save = 0; save < saves; save += 1) {
		await auth.countEarlyIntentionalSave({ userId, at })
	}
	await auth.markActivationThresholdReached({ userId, at })
	res.status(201).json({ ok: true })
})

// Simulated Stripe Checkout: marks the session as paid and redirects to the
// success URL (replacing {CHECKOUT_SESSION_ID} the same way real Stripe does).
server.get('/e2e/stripe-checkout/:id', (req, res) => {
	const sessionId = CheckoutSessionIdSchema.parse(req.params.id)
	e2eStripe.markPaid(sessionId)
	const next = req.query.next
	assert(typeof next === 'string', 'next query param required')
	const successUrl = next.replace('{CHECKOUT_SESSION_ID}', sessionId)
	res.redirect(303, successUrl)
})

/** Minimal valid PDF (single empty page, ~300 bytes). The extractor stub above
 * never parses these bytes — it short-circuits to deterministic HTML. The
 * fixture's only job is to make the upstream HTTP response Content-Type and
 * magic bytes match `application/pdf` so the crawler dispatches to the PDF
 * extraction branch. */
const E2E_SAMPLE_PDF = Buffer.from(
	'%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000099 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n149\n%%EOF\n',
	'utf-8',
)
server.get('/e2e/fixtures/sample.pdf', (_req, res) => {
	res.type('application/pdf').send(E2E_SAMPLE_PDF)
})

const E2E_LARGE_PDF = Buffer.concat([E2E_SAMPLE_PDF, Buffer.alloc(4 * 1024 * 1024, 0x20)])
server.get('/e2e/fixtures/large.pdf', (_req, res) => {
	res.type('application/pdf').send(E2E_LARGE_PDF)
})

const E2E_ONE_PIXEL_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQtgoFAAFOALvvDzCqAAAAAElFTkSuQmCC',
	'base64',
)
server.get('/e2e/fixtures/image/:name.png', (_req, res) => {
	res.set('Access-Control-Allow-Origin', origin).type('image/png').send(E2E_ONE_PIXEL_PNG)
})

server.put(
	'/e2e/s3/:key',
	express.raw({ type: () => true, limit: 512 * 1024 * 1024 }),
	(req, res) => {
		fixture.pendingUpload.receiveUpload(req.params.key, req.body)
		res.status(200).end()
	},
)

server.get('/blog/changelog-banner', (req, res) => {
	if (!req.get(E2E_CHANGELOG_BANNER_HEADER)) {
		res.status(204).end()
		return
	}
	res.type('html').send(renderChangelogBannerShell({ locale: DEFAULT_LOCALE, banner: E2E_CHANGELOG_BANNER }))
})

type ReceivedSaveContent = { url: string | undefined; mediaType: string | undefined; contentBytes: number | undefined; contentBase64: string | undefined; status: number }
const receivedSaveContent: ReceivedSaveContent[] = []
const saveContentParts = initMultipartUpload({ maxBytes: MAX_UPLOAD_REQUEST_BYTES })
server.post('/queue/save-content', (req, res, next) => {
	res.on('finish', () => {
		const parsed = saveContentParts.parseAllParts(req)
		const parts = parsed.ok ? parsed.parts : []
		const textPart = (name: string) => parts.find((part) => part.name === name && !part.isFile)?.content.toString('utf8')
		const content = parts.find((part) => part.name === 'content' && part.isFile)?.content
		receivedSaveContent.push({
			url: textPart('url'),
			mediaType: textPart('mediaType'),
			contentBytes: content?.length,
			contentBase64: content?.toString('base64'),
			status: res.statusCode,
		})
	})
	next()
})
server.get('/e2e/received-save-content', (req, res) => {
	const url = z.string().parse(req.query.url)
	res.json(receivedSaveContent.filter((received) => received.url === url))
})

type ReceivedSaveArticles = { manifest: unknown; status: number }
const receivedSaveArticles: ReceivedSaveArticles[] = []
server.post('/queue/save-articles', (req, res, next) => {
	res.on('finish', () => {
		const parsed = saveContentParts.parseAllParts(req)
		const manifest = parsed.ok ? parsed.parts.find((part) => part.name === 'manifest' && !part.isFile)?.content.toString('utf8') : undefined
		receivedSaveArticles.push({ manifest: manifest === undefined ? null : JSON.parse(manifest), status: res.statusCode })
	})
	next()
})
server.get('/e2e/received-save-articles', (_req, res) => {
	res.json(receivedSaveArticles)
})

server.get('/e2e/saved-urls', async (req, res) => {
	const user = await fixture.auth.findUserByEmail(z.email().parse(req.query.email))
	assert(user, 'saved urls belong to a registered reader')
	const { articles } = await fixture.articleStore.findArticlesByUser({ userId: user.userId })
	res.json(articles.map((article) => article.url))
})

const mediaUploadParts = initMultipartUpload({ maxBytes: MAX_UPLOAD_REQUEST_BYTES })
const StagedMediaKey = z.string().regex(/^pending\/[^/]+\/original$/).transform((key) => UploadIdSchema.parse(key.split('/')[1]))
server.post('/e2e/s3-media', mediaUploadParts.rawBodyParser, (req, res) => {
	const parsed = mediaUploadParts.parseAllParts(req)
	assert(parsed.ok, 'the staged media form must arrive as multipart')
	const textPart = (name: string) => parsed.parts.find((part) => part.name === name && !part.isFile)?.content.toString('utf8')
	const file = parsed.parts.find((part) => part.name === 'file' && part.isFile)
	assert(file, 'the staged media form must carry a file')
	fixture.mediaUpload.receivePendingOriginal({ uploadId: StagedMediaKey.parse(textPart('key')), bytes: file.content })
	const successStatus = textPart('success_action_status')
	if (successStatus !== undefined) {
		res.status(Number(successStatus)).end()
		return
	}
	res.redirect(303, z.string().parse(textPart('success_action_redirect')))
})

const MediaInspectionBody = z.object({
	uploadId: UploadIdSchema,
	inspection: z.discriminatedUnion('verdict', [
		z.object({ verdict: z.literal('inspected'), facts: MediaInspectionFactsSchema }),
		z.object({ verdict: z.literal('rejected'), reason: MediaFailureReasonSchema, notice: z.string().min(1) }),
	]),
})
server.post('/e2e/media-inspection', async (req, res) => {
	const parsed = MediaInspectionBody.safeParse(req.body)
	if (!parsed.success) {
		res.status(400).json({ error: parsed.error.flatten() })
		return
	}
	const recorded = await fixture.mediaUpload.recordMediaInspection(parsed.data)
	res.status(200).json({ recorded })
})

server.get(GMAIL_SENDERS_PATH, (_req, _res, next) => {
	const awaiting = [...gmailDiscoveriesAwaitingPoll]
	gmailDiscoveriesAwaitingPoll.clear()
	Promise.all(awaiting.map(completeGmailDiscovery)).then(() => next(), next)
})

server.use(readplaceApp)

// Graceful shutdown so V8 writes coverage data to NODE_V8_COVERAGE directory
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))

// Bind explicitly to 127.0.0.1 so the listening socket matches what the
// extension popup connects to (Firefox treats 127.0.0.1 and IPv6 ::1 as
// distinct origins; binding to 0.0.0.0 + IPv6 ::1 has surfaced flakes).
const listening = server.listen(PORT, '127.0.0.1')
listening.keepAliveTimeout = 0
listening.on('listening', () => {
	logger.info(`E2E server running on http://127.0.0.1:${PORT}`)
})
