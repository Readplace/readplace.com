import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import {
	activateCoverageRules,
	initArticleCoverageRules,
	initArticleSiteRules,
	initReadabilityParser,
	readabilityAdditions,
} from "@packages/article-parser";
import {
	assertCurlImpersonateAvailable,
	CRAWL_PERSONAS,
	defaultCurlImpersonateProbe,
	initCrawlArticle,
	rejectDocumentLandingPage,
	initCrawlFetch,
	initFetchThumbnailImage,
	type ThumbnailNotDeliveredEvent,
} from "@packages/crawl-article";
import { ALL_COVERAGE_RULES_OFF, isBlockedIpAddress } from "@packages/domain/article";
import { initCrawlAndFinalizeArticle, initFinalizeArticle } from "@packages/finalize-article";
import { initSqsChangeVisibility } from "@packages/infra-components/runtime";
import { Logger, consoleLogger, formatErrorLogLine } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { getEnv, readEnv } from "@packages/require-env";
import { CRAWL_EMAIL_LINK_PREVIEW_ENV } from "./crawl-email-link-preview.env";
import { initCrawlEmailLinkPreviewHandler } from "./domain/inbox/crawl-email-link-preview-handler";
import { initS3PutImageObject } from "./providers/article-image/s3-put-image-object";
import { initDynamoDbInboxEmailLink } from "@packages/inbox-store";

const env = readEnv(CRAWL_EMAIL_LINK_PREVIEW_ENV);

const inboxEmailLinksTable = env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const crawlEmailLinkPreviewQueueUrl = env.CRAWL_EMAIL_LINK_PREVIEW_QUEUE_URL;

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
const dynamoClient = createDynamoDocumentClient();
const logger = Logger.from(consoleLogger);
const logError = (message: string, error?: Error) =>
	logger.error(formatErrorLogLine({ message, error, now: () => new Date() }));
const logInfo = (message: string) =>
	logger.info(
		message.startsWith('{"level":"INFO",') ? message : JSON.stringify({
			level: "INFO",
			timestamp: new Date().toISOString(),
			message,
		}),
	);

// The same SSRF-guarded crawlFetch the save pipeline uses: every connect and
// redirect hop runs isBlockedIpAddress, so a link that DNS-rebinds to a private
// or metadata address is refused at connect time.
const crawlFetch = initCrawlFetch({
	fetch: globalThis.fetch,
	personas: CRAWL_PERSONAS,
	isBlocked: isBlockedIpAddress,
	logInfo,
	egress: { kind: "direct" },
});
// Fail this Lambda's cold start loudly if the curl-impersonate binary is missing,
// rather than let each crawl that reaches the curl leg die on a per-URL ENOENT
// that reads like a network error. Only in the deployed Lambda — dev/tests have
// no layer and never reach the curl leg against a real origin.
if (getEnv("AWS_LAMBDA_FUNCTION_NAME")) {
	assertCurlImpersonateAvailable({ probe: defaultCurlImpersonateProbe });
}
const { siteRules } = initArticleSiteRules({ logInfo: logger.info, crawlFetch, logError });
const logThumbnailNotDelivered = Logger.fromJSON<ThumbnailNotDeliveredEvent>().warn;
const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch, siteRules, logWarn: logger.warn, logError, logInfo, logThumbnailNotDelivered });
const { parseHtml } = initReadabilityParser({
	logWarn: logger.warn,
	siteRules,
	readabilityAdditions,
	logError,
	coverageRules: activateCoverageRules({ rules: initArticleCoverageRules(), modes: ALL_COVERAGE_RULES_OFF }),
});
const fetchThumbnailImage = initFetchThumbnailImage({ crawlFetch, logError, logInfo, logThumbnailNotDelivered });
const { putImageObject } = initS3PutImageObject({ client: s3Client, bucketName: contentBucketName });
// A preview keeps only the article metadata and discards the body, so media
// rewriting is a no-op here; the lead-image upload to the content-bucket CDN is
// the only media side effect a preview needs.
const finalizeArticle = initFinalizeArticle({
	parseHtml,
	downloadMedia: async () => [],
	processContent: async ({ html }) => html,
	fetchThumbnailImage,
	putImageObject,
	imagesCdnBaseUrl,
});
const crawlAndFinalize = initCrawlAndFinalizeArticle({ crawlArticle, finalizeArticle });

const inboxEmailLinkStore = initDynamoDbInboxEmailLink({
	client: dynamoClient,
	tableName: inboxEmailLinksTable,
});

export const handler = initCrawlEmailLinkPreviewHandler({
	crawlAndFinalize,
	setLinkOutcome: inboxEmailLinkStore.setLinkOutcome,
	getLink: inboxEmailLinkStore.getLink,
	changeVisibility: initSqsChangeVisibility({ client: sqsClient, queueUrl: crawlEmailLinkPreviewQueueUrl }),
	random: Math.random,
	logger,
});
