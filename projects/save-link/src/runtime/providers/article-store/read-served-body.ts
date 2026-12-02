import type { S3Client } from "@aws-sdk/client-s3";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { initReadContentLocation, initS3ReadContent } from "@packages/article-store";
import type { DynamoDBDocumentClient } from "@packages/storage-client";

export type ReadServedBody = (url: string) => Promise<string | undefined>;

export function initReadServedBody(deps: {
	dynamoClient: Pick<DynamoDBDocumentClient, "send">;
	s3Client: Pick<S3Client, "send">;
	tableName: string;
	bucketName: string;
}): ReadServedBody {
	const readServedContent = initS3ReadContent({
		send: (command) => deps.s3Client.send(command),
		readContentLocation: initReadContentLocation({ client: deps.dynamoClient, tableName: deps.tableName, bucketName: deps.bucketName }),
	});
	return (url) => readServedContent(ArticleResourceUniqueId.parse(url));
}
