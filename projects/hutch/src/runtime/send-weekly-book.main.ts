/* c8 ignore start -- composition root, no logic to test */
import { S3Client } from "@aws-sdk/client-s3";
import {
	initDynamoDbArticleCrawl,
	initDynamoDbClaimResolutionOnView,
	initDynamoDbFindItemOwner,
	initDynamoDbGeneratedSummary,
	initDynamoDbSavedArticleStore,
	initReadArticleContentOrThrow,
	initReadContentLocation,
	initS3ReadArticleImage,
	initS3ReadContent,
} from "@packages/article-store";
import { ResolveArticleOnViewCommand } from "@packages/infra-components";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { consoleLogger, Logger } from "@packages/logger";
import { readEnv } from "@packages/require-env";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initRequestResolutionOnView } from "./domain/resolve-on-view/request-resolution-on-view";
import { initDynamoDbWeeklyBook } from "./providers/auth/dynamodb-auth";
import { initResendEmail } from "./providers/email/resend-email";
import { initSkipReservedDomain } from "./providers/email/skip-reserved-domain";
import { initS3ReadMediaImage } from "./providers/media-image/s3-read-media-image";
import { initReadArticleImageByIdentity } from "./providers/read-article-image-by-identity";
import { initDynamoDbSubscriptionProviders } from "./providers/subscription-providers/dynamodb-subscription-providers";
import { SEND_WEEKLY_BOOK_ENV } from "./send-weekly-book.env";
import { initPickWeeklyBookArticles } from "./send-weekly-book/pick-weekly-book-articles";
import { initSendWeeklyBookHandler } from "./send-weekly-book/send-weekly-book-handler";
import { initBuildQueueDigestBook } from "./web/queue-digest-book";
import { initBuildBookEpub } from "./web/shared/epub/book-epub";

const MAX_WEEKLY_BOOK_IMAGE_BYTES = 10_000_000;

const logger = Logger.from(consoleLogger);
const env = readEnv(SEND_WEEKLY_BOOK_ENV);
const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const now = () => new Date();

const dynamoClient = createDynamoDocumentClient();
const s3 = new S3Client({});

const articleStore = initDynamoDbSavedArticleStore({
	client: dynamoClient,
	tableName: articlesTable,
	userArticlesTableName: env.DYNAMODB_USER_ARTICLES_TABLE,
	logger,
	now,
});

const weeklyBook = initDynamoDbWeeklyBook({ client: dynamoClient, usersTableName: env.DYNAMODB_USERS_TABLE });

const subscriptions = initDynamoDbSubscriptionProviders({
	client: dynamoClient,
	tableName: env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE,
	now,
});

const summaryStore = initDynamoDbGeneratedSummary({ client: dynamoClient, tableName: articlesTable, now });

const crawlStore = initDynamoDbArticleCrawl({ client: dynamoClient, tableName: articlesTable, now });

const { sendEmail } = initSkipReservedDomain({ ...initResendEmail(env.RESEND_API_KEY), logger });

const { publishEvent } = initEventBridgePublisher({
	client: new EventBridgeClient({}),
	eventBusName: env.EVENT_BUS_NAME,
});

const readArticleContent = initReadArticleContentOrThrow({
	storageProviderQueryOrder: [
		initS3ReadContent({
			send: (command) => s3.send(command),
			readContentLocation: initReadContentLocation({
				client: dynamoClient,
				tableName: articlesTable,
				bucketName: contentBucketName,
			}),
		}),
		articleStore.readContent,
	],
	findItemOwner: initDynamoDbFindItemOwner({ client: dynamoClient, tableName: articlesTable }).findItemOwner,
});

export const handler = initSendWeeklyBookHandler({
	findWeeklyBookReader: weeklyBook.findWeeklyBookReader,
	findSubscriptionByUserId: subscriptions.findByUserId,
	postponeWeeklyBook: weeklyBook.postponeWeeklyBook,
	claimWeeklyBook: weeklyBook.claimWeeklyBook,
	finishWeeklyBook: weeklyBook.finishWeeklyBook,
	pickWeeklyBookArticles: initPickWeeklyBookArticles({
		findUnreadSavesForDigest: articleStore.findUnreadSavesForDigest,
		readArticleContent,
		findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
		requestResolutionOnView: initRequestResolutionOnView({
			claimResolutionOnView: initDynamoDbClaimResolutionOnView({ client: dynamoClient, tableName: articlesTable, now }),
			publishResolveArticleOnView: (params) => publishEvent(ResolveArticleOnViewCommand, params),
			findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
			findGeneratedSummary: summaryStore.findGeneratedSummary,
			logger,
			now,
		}),
	}),
	findArticleByUrl: articleStore.findArticleByUrl,
	readArticleContent,
	buildQueueDigestBook: initBuildQueueDigestBook({
		buildBookEpub: initBuildBookEpub({
			readArticleImage: initReadArticleImageByIdentity({
				shared: initS3ReadArticleImage({ send: (command) => s3.send(command), bucketName: contentBucketName }),
				private: initS3ReadMediaImage({ send: (command) => s3.send(command), bucketName: env.MEDIA_BUCKET_NAME }),
			}),
			logError: (message, error) => logger.error(message, { error }),
		}),
		maxImageBytes: MAX_WEEKLY_BOOK_IMAGE_BYTES,
	}),
	sendEmail,
	markSavesInWeeklyBook: articleStore.markSavesInWeeklyBook,
	publishEvent,
	appOrigin: env.APP_ORIGIN,
	now,
	logger,
});
/* c8 ignore stop */
