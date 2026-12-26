import { randomBytes, randomUUID } from "node:crypto";
import { neverResolveChallengedTracker } from "@packages/save-article";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import chromium from "@sparticuz/chromium";
import { consoleLogger } from "@packages/logger";
import { EventBridgeClient, initHandleByDetailType } from "@packages/infra-components/runtime";
import { EmailLinkPreviewDeferredToRenderEvent, RenderCrawlCommand } from "@packages/infra-components";
import { initDynamoDbInboxEmailLink } from "@packages/inbox-store";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { CRAWL_PERSONAS, defaultResolveAll, initCrawlArticle, rejectDocumentLandingPage, initCrawlFetch } from "@packages/crawl-article";
import { isBlockedIpAddress, parseCoverageRuleModes } from "@packages/domain/article";
import { parseRateLimitRule } from "@packages/domain/rate-limit";
import { readEnv } from "@packages/require-env";
import { z } from "zod";
import { initCanonicalAliasStore, initDynamoDbMeteredLegLedger } from "@packages/article-store";
import { initRenderCrawlHandler } from "./domain/render-crawl/render-crawl-handler";
import { initStagePdfToS3 } from "./domain/article-parser/init-stage-pdf-to-s3";
import { initRenderEmailLinkPreviewHandler } from "./domain/render-crawl/render-email-link-preview-handler";
import { initLoadPreviewAttempt } from "./domain/email-link-preview/load-preview-attempt";
import { initSettlePreviewAttempt } from "./domain/email-link-preview/settle-preview-attempt";
import { initAdoptCanonicalIdentity } from "./domain/save-link/adopt-canonical-identity";
import { initDynamoDbPaidCrawlBudget } from "./providers/paid-crawl-budget/dynamodb-paid-crawl-budget";
import { isBotCheck } from "./providers/render-page/bot-check";
import { initStartDirectRoute } from "./providers/render-page/direct-route";
import { initPuppeteerRenderPage, startVirtualDisplay } from "./providers/render-page/puppeteer-render-page";
import { initRejectRenderRequest, initRenderRequestFilter } from "./providers/render-page/render-request-filter";
import { initReportProxiedRenderAttempt, type RenderRequestDiagnostics } from "./domain/render-crawl/report-proxied-render-attempt";
import { classifyChromeDocument } from "./providers/render-page/classify-chrome-document";
import { classifyRenderedDocument } from "./providers/render-page/classify-rendered-document";
import { parseRenderProxy } from "./providers/render-page/parse-render-proxy";
import { initResidentialEgress } from "./providers/render-page/residential-egress";
import { withholdRuntimeEnable } from "./providers/render-page/withhold-runtime-enable";
import { RENDER_CRAWL_TIMEOUTS } from "./domain/render-crawl/timeouts";
import { initSourceIdentityDepBundle } from "./dep-bundles/source-identity";
import { initObservabilityDepBundle } from "./dep-bundles/observability";
import { initParserDepBundle } from "./dep-bundles/parser";
import { initArticleStoreDepBundle } from "./dep-bundles/article-store";
import { initMediaDepBundle } from "./dep-bundles/media";
import { initCrawlAndFinalizeDepBundle } from "./dep-bundles/crawl-and-finalize";
import { initEventsDepBundle } from "./dep-bundles/events";
import { initArticleAggregateDepBundle } from "./dep-bundles/article-aggregate";
import { initArticleCrawlDepBundle } from "./dep-bundles/article-crawl";
import { RENDER_CRAWL_COMMAND_ROOT_ENV } from "./render-crawl-command.env";

const env = readEnv(RENDER_CRAWL_COMMAND_ROOT_ENV);
const coverageRuleModes = parseCoverageRuleModes(env.COVERAGE_RULE_MODES);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const eventBusName = env.EVENT_BUS_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const generateSummaryQueueUrl = env.GENERATE_SUMMARY_QUEUE_URL;
const rateLimitsTable = env.DYNAMODB_RATE_LIMITS_TABLE;
const inboxEmailLinksTable = env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE;
const renderCrawlBudget = parseRateLimitRule(env.RENDER_CRAWL_BUDGET);
const crawlEgressProxyUrl = env.CRAWL_EGRESS_PROXY_URL;
const crawlResidentialProxyUrl = env.CRAWL_RESIDENTIAL_PROXY_URL;
const renderRequestDiagnostics: RenderRequestDiagnostics = z.enum(["off", "hosts"]).parse(env.RENDER_REQUEST_DIAGNOSTICS);

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
const dynamoClient = createDynamoDocumentClient();
const eventBridgeClient = new EventBridgeClient({});
const now = () => new Date();

const observability = initObservabilityDepBundle({ logger: consoleLogger, source: "save-link", now });
const canonicalAliasStore = initCanonicalAliasStore({ client: dynamoClient, tableName: articlesTable });
const parser = initParserDepBundle({
	logWarn: observability.logWarn,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
	findAdoptedFetchUrl: canonicalAliasStore.findAdoptedFetchUrl,
	coverageRuleModes,
});
const sourceIdentity = initSourceIdentityDepBundle({ findIdentityRow: canonicalAliasStore.findIdentityRow, repairWrapperIdentity: canonicalAliasStore.repairWrapperIdentity, crawlFetch: parser.crawlFetch, resolveChallengedTracker: neverResolveChallengedTracker, logger: consoleLogger });
const articleStore = initArticleStoreDepBundle({ s3Client, dynamoClient, contentBucketName, articlesTable });
const media = initMediaDepBundle({
	parser,
	articleStore,
	logError: observability.logError,
	logImageLeftAtOrigin: observability.logImageLeftAtOrigin,
	imagesCdnBaseUrl,
});
const crawlAndFinalize = initCrawlAndFinalizeDepBundle({
	parser,
	media,
	articleStore,
	imagesCdnBaseUrl,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
});
const events = initEventsDepBundle({ eventBridgeClient, eventBusName, sqsClient, generateSummaryQueueUrl });
const articleAggregate = initArticleAggregateDepBundle({
	dynamoClient,
	articlesTable,
	events,
	logCrawlSettled: observability.logCrawlSettled,
	now,
});
const articleCrawl = initArticleCrawlDepBundle({ dynamoClient, articlesTable });
const { consumePaidCrawlBudget: consumeRenderCrawlBudget } = initDynamoDbPaidCrawlBudget({
	client: dynamoClient,
	tableName: rateLimitsTable,
	scope: "render-crawl",
	rule: renderCrawlBudget,
	now,
	delay: (milliseconds) => sleep(milliseconds),
});
const meteredLegLedger = initDynamoDbMeteredLegLedger({ client: dynamoClient, tableName: articlesTable, now });
const adoptCanonicalIdentity = initAdoptCanonicalIdentity({
	adoptDestination: canonicalAliasStore.adoptDestination,
	reconcileStubMetadata: canonicalAliasStore.reconcileStubMetadata,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
	logger: consoleLogger,
});
const RELAXED_ORIGIN_ARGS = new Set(["--disable-web-security"]);

const MAX_RESOURCE_HOST_BUCKETS = 100;
const UNREAD_FILES = ["image", "media", "font"];
const renderRequestsWithout = (unreadContent: readonly string[]) =>
	initRenderRequestFilter({
		rejectRenderRequest: initRejectRenderRequest({ resolve: defaultResolveAll, isBlocked: isBlockedIpAddress, unreadContent: new Set(unreadContent) }),
		maxResourceHostBuckets: MAX_RESOURCE_HOST_BUCKETS,
	});

const CHROME_ARGS = ["--no-sandbox", "--no-zygote", "--test-type", "--window-size=1366,820", "--window-position=20,20", "--lang=en-US", "--disable-blink-features=AutomationControlled", "--disable-features=HttpsFirstBalancedModeAutoEnable"];

const startDirectRoute = initStartDirectRoute({ resolve: defaultResolveAll, isBlocked: isBlockedIpAddress, logger: consoleLogger });

const renderInChrome = initPuppeteerRenderPage({
	startDirectRoute,
	adaptTransport: withholdRuntimeEnable,
	isBotCheck,
	createRenderRequestFilter: renderRequestsWithout([...UNREAD_FILES, "embedded-document"]),
	classifyRenderedDocument: classifyChromeDocument,
	prepareLaunch: async () => {
		const display = await startVirtualDisplay();
		return {
			options: {
				executablePath: "/opt/google/chrome/chrome",
				headless: false,
				env: { DISPLAY: display.name, HOME: tmpdir() },
				ignoreDefaultArgs: ["--enable-automation"],
				defaultViewport: null,
			},
			args: CHROME_ARGS,
			release: display.stop,
		};
	},
});

const renderPage = initPuppeteerRenderPage({
	startDirectRoute,
	adaptTransport: (transport) => transport,
	isBotCheck: () => false,
	createRenderRequestFilter: renderRequestsWithout(UNREAD_FILES),
	classifyRenderedDocument,
	prepareLaunch: async () => ({
		options: { executablePath: await chromium.executablePath(join(__dirname, "chromium-bin")), headless: "shell" },
		args: chromium.args.filter((arg) => !RELAXED_ORIGIN_ARGS.has(arg)),
		release: () => {},
	}),
});

const proxiedCrawlArticle = initCrawlArticle({
	now: Date.now,
	rejectDocumentLandingPage,
	crawlFetch: initCrawlFetch({
		fetch: globalThis.fetch,
		personas: CRAWL_PERSONAS,
		isBlocked: isBlockedIpAddress,
		logInfo: observability.logInfo,
		egress: { kind: "proxy-only", proxyUrl: crawlEgressProxyUrl },
	}),
	siteRules: [],
	logWarn: observability.logWarn,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
	fetchTimeouts: RENDER_CRAWL_TIMEOUTS.webUnlockerFetch,
});

const residentialEgress = initResidentialEgress({
	proxy: parseRenderProxy(crawlResidentialProxyUrl),
	newSessionToken: () => randomBytes(8).toString("hex"),
});
const webUnlockerEgress = { kind: "web-unlocker", proxy: parseRenderProxy(crawlEgressProxyUrl) } as const;

const renderCrawlHandler = initRenderCrawlHandler({
	...sourceIdentity,
	findAdoptedFetchUrl: canonicalAliasStore.findAdoptedFetchUrl,
	crawlArticle: parser.crawlArticle,
	proxiedCrawlArticle,
	finalizeArticle: crawlAndFinalize.finalizeArticle,
	...articleStore,
	...events,
	...articleAggregate,
	...articleCrawl,
	...observability,
	consumeRenderCrawlBudget,
	...meteredLegLedger,
	adoptCanonicalIdentity,
	stagePdf: initStagePdfToS3({ client: s3Client, bucketName: contentBucketName, logger: consoleLogger }).stagePdf,
	renderPage,
	renderInChrome,
	residentialEgress,
	webUnlockerEgress,
	reportProxiedRenderAttempt: initReportProxiedRenderAttempt({
		logger: consoleLogger,
		diagnostics: renderRequestDiagnostics,
		newRenderAttemptId: randomUUID,
	}),
	now,
});

const inboxEmailLinks = initDynamoDbInboxEmailLink({ client: dynamoClient, tableName: inboxEmailLinksTable });
const renderEmailLinkPreviewHandler = initRenderEmailLinkPreviewHandler({
	loadPreviewAttempt: initLoadPreviewAttempt({ getLink: inboxEmailLinks.getLink }),
	settlePreviewAttempt: initSettlePreviewAttempt({
		settleLinkPreviewAttempt: inboxEmailLinks.settleLinkPreviewAttempt,
		publishEvent: events.publishEvent,
		now,
		logger: observability.logger,
	}),
	proxiedCrawlArticle,
	finalizeArticle: crawlAndFinalize.finalizeArticle,
	renderPage,
	residentialEgress,
	webUnlockerEgress,
	consumeRenderCrawlBudget,
	...meteredLegLedger,
	publishEvent: events.publishEvent,
	now,
	logger: observability.logger,
});

export const handler = initHandleByDetailType({
	routes: {
		[RenderCrawlCommand.detailType]: [renderCrawlHandler],
		[EmailLinkPreviewDeferredToRenderEvent.detailType]: [renderEmailLinkPreviewHandler],
	},
	logger: observability.logger,
});
