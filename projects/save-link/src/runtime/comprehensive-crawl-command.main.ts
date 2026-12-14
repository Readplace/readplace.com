import { neverResolveChallengedTracker } from "@packages/save-article";
import { setTimeout as sleep } from "node:timers/promises";
import { initSourceIdentityDepBundle } from "./dep-bundles/source-identity";
import { Agent } from "node:https";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { consoleLogger, Logger } from "@packages/logger";
import { initDynamoDbSavedArticleStore } from "@packages/article-store";
import { initDynamoDbSubscriptionRead, initGetEffectiveAccess } from "@packages/subscription-access";
import { initDynamoDbOcrPageQuota } from "./providers/ocr-page-quota/dynamodb-ocr-page-quota";
import { initChargeOcrPagesForAccount } from "./providers/ocr-page-quota/select-ocr-charger";

import { EventBridgeClient, initHandleByDetailType } from "@packages/infra-components/runtime";
import { ComprehensiveCrawlCommand, EmailLinkPreviewDeferredToComprehensiveEvent } from "@packages/infra-components";
import { initDynamoDbInboxEmailLink } from "@packages/inbox-store";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { extractPdfMetadata } from "@packages/crawl-article";
import { parseRateLimitRule } from "@packages/domain/rate-limit";
import { readEnv } from "@packages/require-env";
import { parseCoverageRuleModes } from "@packages/domain/article";
import { COMPREHENSIVE_CRAWL_COMMAND_ENV } from "./comprehensive-crawl-command.env";
import { initCanonicalAliasStore, initDynamoDbMeteredLegLedger } from "@packages/article-store";
import { initRunMeteredLeg } from "./domain/metered-leg/run-metered-leg";
import { type CrawlArticleWithPermit, initComprehensiveCrawlHandler } from "./domain/comprehensive-crawl/comprehensive-crawl-handler";
import { initComprehensiveEmailLinkPreviewHandler } from "./domain/comprehensive-crawl/comprehensive-email-link-preview-handler";
import { initLoadPreviewAttempt } from "./domain/email-link-preview/load-preview-attempt";
import { initSettlePreviewAttempt } from "./domain/email-link-preview/settle-preview-attempt";
import { initAdoptCanonicalIdentity } from "./domain/save-link/adopt-canonical-identity";
import { initDynamoDbPaidCrawlBudget } from "./providers/paid-crawl-budget/dynamodb-paid-crawl-budget";
import { popplerPages } from "./providers/pdf-page-ocr/poppler-pages";
import { initSaveLinkPdfExtract } from "./domain/article-parser/init-save-link-pdf-extract";
import { initStagePdfToS3 } from "./domain/article-parser/init-stage-pdf-to-s3";
import { initDownloadStagedPdf } from "./providers/pdf-page-ocr/init-download-staged-pdf";
import type { FindParsedPdf, KeepParsedPdf } from "./domain/article-parser/parsed-pdf.types";
import { initInvokePdfPageOcr } from "./domain/article-parser/init-invoke-pdf-page-ocr";
import { initInvokePdfPageLlmCleanup } from "./domain/article-parser/init-invoke-pdf-page-llm-cleanup";
import { initInvokePdfDocumentDiffReview } from "./domain/article-parser/init-invoke-pdf-document-diff-review";
import { initInvokePdfPageHtmlConvert } from "./domain/article-parser/init-invoke-pdf-page-html-convert";
import { initObservabilityDepBundle } from "./dep-bundles/observability";
import { initComprehensiveParserDepBundle } from "./dep-bundles/parser";
import { initArticleStoreDepBundle } from "./dep-bundles/article-store";
import { initMediaDepBundle } from "./dep-bundles/media";
import { initSavePdfImageFor } from "./domain/save-link/save-pdf-image";
import { initCrawlAndFinalizeDepBundle } from "./dep-bundles/crawl-and-finalize";
import { initEventsDepBundle } from "./dep-bundles/events";
import { initArticleAggregateDepBundle } from "./dep-bundles/article-aggregate";
import { initArticleCrawlDepBundle } from "./dep-bundles/article-crawl";

const env = readEnv(COMPREHENSIVE_CRAWL_COMMAND_ENV);
const coverageRuleModes = parseCoverageRuleModes(env.COVERAGE_RULE_MODES);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const eventBusName = env.EVENT_BUS_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const generateSummaryQueueUrl = env.GENERATE_SUMMARY_QUEUE_URL;
const pdfPageOcrFunctionName = env.PDF_PAGE_OCR_FUNCTION_NAME;
const pdfPageLlmCleanupFunctionName = env.PDF_PAGE_LLM_CLEANUP_FUNCTION_NAME;
const pdfDocumentDiffReviewFunctionName = env.PDF_DOCUMENT_DIFF_REVIEW_FUNCTION_NAME;
const pdfPageHtmlConvertFunctionName = env.PDF_PAGE_HTML_CONVERT_FUNCTION_NAME;
const rateLimitsTable = env.DYNAMODB_RATE_LIMITS_TABLE;
const paidCrawlBudget = parseRateLimitRule(env.PAID_CRAWL_BUDGET);

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
// The default HTTPS agent caps in-flight requests per host at 50; the
// orchestrator fans out up to `DEFAULT_CONCURRENCY` (= MAX_PDF_PAGES = 300)
// simultaneous `InvokeCommand` calls to the page Lambda plus the
// `DEFAULT_CLEANUP_CONCURRENCY` (= 32) cleanup invocations that run after
// Tesseract returns, so the agent's `maxSockets` must exceed the larger of
// the two or the SDK silently queues. 400 covers the 300-page Tesseract
// fan-out with headroom for transient retries and the smaller cleanup
// fan-out that follows.
const lambdaClient = new LambdaClient({
	requestHandler: new NodeHttpHandler({
		httpsAgent: new Agent({ maxSockets: 400 }),
	}),
});
const dynamoClient = createDynamoDocumentClient();
const eventBridgeClient = new EventBridgeClient({});
const now = () => new Date();

const { stagePdf } = initStagePdfToS3({ client: s3Client, bucketName: contentBucketName, logger: consoleLogger });
const { invokePageOcr } = initInvokePdfPageOcr({ client: lambdaClient, functionName: pdfPageOcrFunctionName, logger: consoleLogger });
const { invokePageLlmCleanup } = initInvokePdfPageLlmCleanup({ client: lambdaClient, functionName: pdfPageLlmCleanupFunctionName, logger: consoleLogger });
const { invokeDocumentDiffReview } = initInvokePdfDocumentDiffReview({ client: lambdaClient, functionName: pdfDocumentDiffReviewFunctionName, logger: consoleLogger });
const { invokePageHtmlConvert } = initInvokePdfPageHtmlConvert({ client: lambdaClient, functionName: pdfPageHtmlConvertFunctionName, logger: consoleLogger });

const findNoParsedPdf: FindParsedPdf = async () => undefined;
const keepNoParsedPdf: KeepParsedPdf = async () => {};

const extractPdf = initSaveLinkPdfExtract({
	renderPageImages: popplerPages.renderPageImages,
	extractPdfMetadata,
	stagePdf,
	invokePageOcr,
	invokePageLlmCleanup,
	invokeDocumentDiffReview,
	invokePageHtmlConvert,
	findParsedPdf: findNoParsedPdf,
	keepParsedPdf: keepNoParsedPdf,
	logger: consoleLogger,
});

const observability = initObservabilityDepBundle({ logger: consoleLogger, source: "save-link", now });
const canonicalAliasStore = initCanonicalAliasStore({ client: dynamoClient, tableName: articlesTable });
const parser = initComprehensiveParserDepBundle({
	egress: { kind: "direct-then-proxy", proxyUrl: env.CRAWL_EGRESS_PROXY_URL },
	logWarn: observability.logWarn,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
	extractPdf,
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
const { consumePaidCrawlBudget, refundPaidCrawlBudget } = initDynamoDbPaidCrawlBudget({
	client: dynamoClient,
	tableName: rateLimitsTable,
	scope: "paid-crawl",
	rule: paidCrawlBudget,
	now,
	delay: (milliseconds) => sleep(milliseconds),
});
const ocrPageQuota = initDynamoDbOcrPageQuota({
	client: dynamoClient,
	tableName: rateLimitsTable,
	now,
	delay: (milliseconds) => sleep(milliseconds),
});
const subscriptionRead = initDynamoDbSubscriptionRead({ client: dynamoClient, tableName: env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE });
const chargeOcrPagesFor = initChargeOcrPagesForAccount({
	getEffectiveAccess: initGetEffectiveAccess({ findSubscriptionByUserId: subscriptionRead.findByUserId, now }),
	quota: ocrPageQuota.chargeOcrPagesFor,
});
const { markOcrPagesHeld } = initDynamoDbSavedArticleStore({
	client: dynamoClient,
	tableName: env.DYNAMODB_ARTICLES_TABLE,
	userArticlesTableName: env.DYNAMODB_USER_ARTICLES_TABLE,
	logger: Logger.from(consoleLogger),
	now,
});
const runMeteredLeg = initRunMeteredLeg({
	...initDynamoDbMeteredLegLedger({ client: dynamoClient, tableName: articlesTable, now }),
	logger: consoleLogger,
	now,
});
const adoptCanonicalIdentity = initAdoptCanonicalIdentity({
	adoptDestination: canonicalAliasStore.adoptDestination,
	reconcileStubMetadata: canonicalAliasStore.reconcileStubMetadata,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
	logger: consoleLogger,
});

const crawlArticleWithPermit: CrawlArticleWithPermit = ({ permit: _permit, ...params }) => parser.crawlArticle(params);

const comprehensiveCrawlHandler = initComprehensiveCrawlHandler({
	...sourceIdentity,
	crawlArticleWithPermit,
	savePdfImageFor: initSavePdfImageFor({ putImageObject: articleStore.putImageObject, imagesCdnBaseUrl }),
	downloadStagedPdf: initDownloadStagedPdf({ client: s3Client, bucketName: contentBucketName }).downloadStagedPdf,
	chargeOcrPagesFor,
	markOcrPagesHeld,
	runMeteredLeg,
	finalizeArticle: crawlAndFinalize.finalizeArticle,
	...articleStore,
	...events,
	...articleAggregate,
	...articleCrawl,
	...observability,
	consumePaidCrawlBudget,
	refundPaidCrawlBudget,
	adoptCanonicalIdentity,
	now,
});

const inboxEmailLinks = initDynamoDbInboxEmailLink({ client: dynamoClient, tableName: env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE });
const comprehensiveEmailLinkPreviewHandler = initComprehensiveEmailLinkPreviewHandler({
	loadPreviewAttempt: initLoadPreviewAttempt({ getLink: inboxEmailLinks.getLink }),
	settlePreviewAttempt: initSettlePreviewAttempt({
		settleLinkPreviewAttempt: inboxEmailLinks.settleLinkPreviewAttempt,
		publishEvent: events.publishEvent,
		now,
		logger: observability.logger,
	}),
	runMeteredLeg,
	consumePaidCrawlBudget,
	refundPaidCrawlBudget,
	crawlArticleWithPermit,
	finalizeArticle: crawlAndFinalize.finalizeArticle,
	logger: observability.logger,
});

export const handler = initHandleByDetailType({
	routes: {
		[ComprehensiveCrawlCommand.detailType]: [comprehensiveCrawlHandler],
		[EmailLinkPreviewDeferredToComprehensiveEvent.detailType]: [comprehensiveEmailLinkPreviewHandler],
	},
	logger: observability.logger,
});
