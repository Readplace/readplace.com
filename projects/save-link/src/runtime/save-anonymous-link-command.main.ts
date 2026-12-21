import { setTimeout as sleep } from "node:timers/promises";
import { initStagePdfToS3 } from "./domain/article-parser/init-stage-pdf-to-s3";
import { neverResolveChallengedTracker } from "@packages/save-article";
import { initSourceIdentityDepBundle } from "./dep-bundles/source-identity";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import { consoleLogger } from "@packages/logger";
import { EventBridgeClient } from "@packages/infra-components/runtime";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { readEnv } from "@packages/require-env";
import { parseCoverageRuleModes } from "@packages/domain/article";
import { SAVE_ANONYMOUS_LINK_COMMAND_ENV } from "./save-anonymous-link-command.env";
import { initCanonicalAliasStore } from "@packages/article-store";
import { initSaveAnonymousLinkCommandHandler } from "./domain/save-link/save-anonymous-link-command-handler";
import { initObservabilityDepBundle } from "./dep-bundles/observability";
import { initParserDepBundle } from "./dep-bundles/parser";
import { initArticleStoreDepBundle } from "./dep-bundles/article-store";
import { initMediaDepBundle } from "./dep-bundles/media";
import { initCrawlAndFinalizeDepBundle } from "./dep-bundles/crawl-and-finalize";
import { initEmitSimpleCrawlUnsupported, initEventsDepBundle } from "./dep-bundles/events";
import { initArticleAggregateDepBundle } from "./dep-bundles/article-aggregate";
import { initArticleCrawlDepBundle } from "./dep-bundles/article-crawl";
import { initAdoptCanonicalIdentity } from "./domain/save-link/adopt-canonical-identity";

const env = readEnv(SAVE_ANONYMOUS_LINK_COMMAND_ENV);
const coverageRuleModes = parseCoverageRuleModes(env.COVERAGE_RULE_MODES);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const eventBusName = env.EVENT_BUS_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const generateSummaryQueueUrl = env.GENERATE_SUMMARY_QUEUE_URL;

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
const emitSimpleCrawlUnsupported = initEmitSimpleCrawlUnsupported({
	publishEvent: events.publishEvent,
});
const { stagePdf } = initStagePdfToS3({ client: s3Client, bucketName: contentBucketName, logger: consoleLogger });
const adoptCanonicalIdentity = initAdoptCanonicalIdentity({
	adoptDestination: canonicalAliasStore.adoptDestination,
	reconcileStubMetadata: canonicalAliasStore.reconcileStubMetadata,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
	logger: consoleLogger,
});

export const handler = initSaveAnonymousLinkCommandHandler({
	...articleStore,
	...sourceIdentity,
	...events,
	...articleAggregate,
	...articleCrawl,
	...observability,
	crawlAndFinalizeArticle: crawlAndFinalize.crawlAndFinalizeArticle,
	delay: (milliseconds: number) => sleep(milliseconds),
	emitSimpleCrawlUnsupported,
	stagePdf,
	adoptCanonicalIdentity,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
});
