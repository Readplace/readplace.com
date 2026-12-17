import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	type DynamoDBDocumentClient,
	batchGetFromTable,
} from "@packages/storage-client";
import type { FindQueueRowKeys } from "@packages/provider-contracts/article-store";
import { z } from "zod";
import { listOwnedReadlistSlugs } from "./readlist-definition-rows";
import { fitsUserArticleSortKey, readlistPartitionValue } from "./user-readlist-partition";

const QueueRowKeyRow = z.object({ userId: z.string(), url: z.string() });

export function initDynamoDbFindQueueRowKeys(deps: {
	client: Pick<DynamoDBDocumentClient, "send">;
	userArticlesTableName: string;
}): FindQueueRowKeys {
	return async ({ userId, urls }) => {
		const keys = [...new Set(urls.map((url) => ArticleResourceUniqueId.parse(url).value))].filter(fitsUserArticleSortKey);
		if (keys.length === 0) return [];
		const readlists = await listOwnedReadlistSlugs({ client: deps.client, tableName: deps.userArticlesTableName, userId });
		const partitions = [userId, ...readlists.map((readlist) => readlistPartitionValue({ userId, readlist }))];
		return batchGetFromTable({
			client: deps.client,
			tableName: deps.userArticlesTableName,
			schema: QueueRowKeyRow,
			keys: partitions.flatMap((partition) => keys.map((url) => ({ userId: partition, url }))),
			projection: ["userId", "url"],
			consistentRead: true,
		});
	};
}
