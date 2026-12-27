import { S3Client } from "@aws-sdk/client-s3";
import {
	initDynamoDbFindItemOwner,
	initReadArticleContentOrThrow,
	initReadContentLocation,
	initReadSearchWordsState,
	initS3ReadContent,
	initWriteSearchWords,
} from "@packages/article-store";
import { consoleLogger, Logger } from "@packages/logger";
import { readEnv } from "@packages/require-env";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { INDEX_ARTICLE_WORDS_ENV } from "./index-article-words.env";
import { initIndexArticleWordsHandler } from "./search-words/index-article-words-handler";

const env = readEnv(INDEX_ARTICLE_WORDS_ENV);

const articles = { client: createDynamoDocumentClient(), tableName: env.DYNAMODB_ARTICLES_TABLE };
const s3 = new S3Client({});

const { findItemOwner } = initDynamoDbFindItemOwner(articles);

export const handler = initIndexArticleWordsHandler({
	readSearchWordsState: initReadSearchWordsState(articles),
	readArticleContent: initReadArticleContentOrThrow({
		storageProviderQueryOrder: [
			initS3ReadContent({
				send: (command) => s3.send(command),
				readContentLocation: initReadContentLocation({ ...articles, bucketName: env.CONTENT_BUCKET_NAME }),
			}),
		],
		findItemOwner,
	}),
	writeSearchWords: initWriteSearchWords(articles),
	logger: Logger.from(consoleLogger),
});
