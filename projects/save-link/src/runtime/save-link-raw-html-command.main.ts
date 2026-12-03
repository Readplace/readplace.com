import { neverResolveChallengedTracker } from "@packages/save-article";
import { initSourceIdentityDepBundle } from "./dep-bundles/source-identity";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import { consoleLogger } from "@packages/logger";
import { EventBridgeClient } from "@packages/infra-components/runtime";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { readEnv } from "@packages/require-env";
import { parseCoverageRuleModes } from "@packages/domain/article";
import { SAVE_LINK_RAW_HTML_COMMAND_ENV } from "./save-link-raw-html-command.env";
import { initReadPendingHtml } from "./providers/article-store/read-pending-html";
import { initSaveLinkRawHtmlCommandHandler } from "./domain/save-link-raw-html/save-link-raw-html-command-handler";
import { initObservabilityDepBundle } from "./dep-bundles/observability";
import { initCanonicalAliasStore } from "@packages/article-store";
import { initParserDepBundle } from "./dep-bundles/parser";
import { initArticleStoreDepBundle } from "./dep-bundles/article-store";
import { initMediaDepBundle } from "./dep-bundles/media";
import { initCrawlAndFinalizeDepBundle } from "./dep-bundles/crawl-and-finalize";
import { initEventsDepBundle } from "./dep-bundles/events";
import { initArticleAggregateDepBundle } from "./dep-bundles/article-aggregate";

const env = readEnv(SAVE_LINK_RAW_HTML_COMMAND_ENV);
const coverageRuleModes = parseCoverageRuleModes(env.COVERAGE_RULE_MODES);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const pendingHtmlBucketName = env.PENDING_HTML_BUCKET_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const eventBusName = env.EVENT_BUS_NAME;
const generateSummaryQueueUrl = env.GENERATE_SUMMARY_QUEUE_URL;

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
const dynamoClient = createDynamoDocumentClient();
const eventBridgeClient = new EventBridgeClient({});
const now = () => new Date();

// This Lambda consumes already-fetched HTML from S3 (pendingHtml bucket) and
// never re-crawls a URL through crawlArticle. It still goes through the
// unified `finalizeArticle` pipeline so the og:image is fetched + uploaded to
// the CDN with the same algorithm every other path uses — no per-trigger
// drift on what lands in the metadata.
const observability = initObservabilityDepBundle({ logger: consoleLogger, source: "save-link-raw-html", now });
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

const { readPendingHtml } = initReadPendingHtml({ client: s3Client, bucketName: pendingHtmlBucketName });

export const handler = initSaveLinkRawHtmlCommandHandler({
	...sourceIdentity,
	...articleStore,
	...events,
	...articleAggregate,
	...observability,
	finalizeArticle: crawlAndFinalize.finalizeArticle,
	readPendingHtml,
	now,
});
