import { type DynamoDBDocumentClient, defineDynamoTable, forEachQueryPage } from "@packages/storage-client";
import { z } from "zod";
import { CANONICAL_REMOVAL_PREFIX } from "./user-readlist-partition";

export type DeleteRemovalMarkers = (partition: string) => Promise<void>;

export function initDeleteRemovalMarkers(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): DeleteRemovalMarkers {
	const markers = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: z.object({ userId: z.string(), url: z.string() }),
	});
	return (partition) =>
		forEachQueryPage(
			markers,
			{
				KeyConditionExpression: "userId = :user AND begins_with(#url, :prefix)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":user": partition, ":prefix": CANONICAL_REMOVAL_PREFIX },
				ConsistentRead: true,
			},
			async (rows) => {
				await Promise.all(rows.map((key) => markers.delete({ Key: key })));
			},
		);
}
