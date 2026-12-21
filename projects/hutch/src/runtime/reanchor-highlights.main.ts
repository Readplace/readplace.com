import { BOOK_MINIMUM_WORDS, initPrepareBook } from "./providers/reader-book/reader-book";
import { initS3ReaderBook } from "./providers/reader-book/s3-reader-book";
import { S3Client } from "@aws-sdk/client-s3";
import {
	initDynamoDbFindItemOwner,
	initDynamoDbHighlightAnchors,
	initReadArticleContentOrThrow,
	initReadCanonicalSnapshot,
	initReadContentLocation,
	initReadBookLocation,
	initS3ReadContent,
} from "@packages/article-store";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { Logger, consoleLogger } from "@packages/logger";
import { readEnv } from "@packages/require-env";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initReanchorHighlightsHandler } from "./highlights/reanchor-highlights-handler";
import type { HighlightsReanchoredLine } from "./observability/events";
import { initS3ReadCandidateBody } from "./providers/candidate-body/s3-read-candidate-body";
import { REANCHOR_HIGHLIGHTS_ENV } from "./reanchor-highlights.env";

const env = readEnv(REANCHOR_HIGHLIGHTS_ENV);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;

const dynamoClient = createDynamoDocumentClient();
const s3 = new S3Client({});

const { listHighlightsOfArticle, writeHighlightAnchor } = initDynamoDbHighlightAnchors({
	client: dynamoClient,
	userArticlesTableName: env.DYNAMODB_USER_ARTICLES_TABLE,
});

const { findItemOwner } = initDynamoDbFindItemOwner({ client: dynamoClient, tableName: articlesTable });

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
	],
	findItemOwner,
});

const { publishEvent } = initEventBridgePublisher({
	client: new EventBridgeClient({}),
	eventBusName: env.EVENT_BUS_NAME,
});

const { writeBook } = initS3ReaderBook({ get: (cmd) => s3.send(cmd), put: (cmd) => s3.send(cmd) });
const readCanonicalSnapshot = initReadCanonicalSnapshot({ client: dynamoClient, tableName: articlesTable });

export const handler = initReanchorHighlightsHandler({
	prepareBook: initPrepareBook({
		readLocation: initReadBookLocation({ client: dynamoClient, tableName: articlesTable, minimumWords: BOOK_MINIMUM_WORDS }),
		get: (cmd) => s3.send(cmd),
		writeBook,
		readCanonicalSnapshot,
		appOrigin: env.APP_ORIGIN,
	}),
	listHighlightsOfArticle,
	readCanonicalSnapshot,
	readArticleContent,
	readCandidateBody: initS3ReadCandidateBody({
		send: (command) => s3.send(command),
		bucketName: contentBucketName,
	}),
	writeHighlightAnchor,
	publishEvent,
	appOrigin: env.APP_ORIGIN,
	metricLog: Logger.fromJSON<HighlightsReanchoredLine>(),
	logger: Logger.from(consoleLogger),
});
