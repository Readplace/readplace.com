import { SaveProvenanceSchema } from "@packages/domain/article";
import type { UnreadSavesCursor } from "@packages/domain/readlist";
import type { FindReadlistStandings, FindUnreadSaves } from "@packages/provider-contracts/article-store";
import {
	batchGetFromTable,
	type DynamoDBDocumentClient,
	defineDynamoTable,
	dynamoField,
} from "@packages/storage-client";
import { z } from "zod";
import { readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { smartMatchMarkersOf } from "./smart-match-revision-marker";
import { canonicalRemovalKey, readlistPartitionValue } from "./user-readlist-partition";

const SavedAtIndexKey = z.object({ url: z.string(), savedAt: z.string() });

const UnreadSaveRow = SavedAtIndexKey.loose().extend({ provenance: dynamoField(SaveProvenanceSchema) });

const RemovedAt = dynamoField(z.string().transform((value) => new Date(value)));

const StandingRow = z.object({ url: z.string(), savedAt: dynamoField(z.string()), removedAt: RemovedAt });

export function initFindUnreadSaves(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): FindUnreadSaves {
	const allRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: UnreadSaveRow,
	});
	return async ({ userId, readlist, savedAtOrBefore, limit, cursor }) => {
		const removedAtAttribute = readlistRemovedAtAttribute(readlist);
		const { items, lastEvaluatedKey } = await allRows.query({
			IndexName: "userId-savedAt-index",
			KeyConditionExpression: "userId = :userId AND savedAt <= :cutoff",
			FilterExpression: "#status = :unread",
			ExpressionAttributeNames: { "#status": "status" },
			ExpressionAttributeValues: {
				":userId": userId,
				":cutoff": savedAtOrBefore.toISOString(),
				":unread": "unread",
			},
			ScanIndexForward: false,
			Limit: limit,
			ExclusiveStartKey: cursor === undefined ? undefined : { userId, url: cursor.url, savedAt: cursor.savedAt },
		});
		const nextCursor: UnreadSavesCursor | undefined =
			lastEvaluatedKey === undefined ? undefined : SavedAtIndexKey.parse(lastEvaluatedKey);
		return {
			saves: items.map((row) => ({
				storedKey: row.url,
				savedAt: new Date(row.savedAt),
				provenance: row.provenance,
				...smartMatchMarkersOf(row),
				removedAt: RemovedAt.parse(row[removedAtAttribute]),
				cursor: { savedAt: row.savedAt, url: row.url },
			})),
			nextCursor,
		};
	};
}

export function initFindReadlistStandings(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): FindReadlistStandings {
	return async ({ userId, readlist, storedKeys }) => {
		const partition = readlistPartitionValue({ userId, readlist });
		const keysOf = (storedKey: string) => ({
			copy: { userId: partition, url: storedKey },
			removal: canonicalRemovalKey(partition, storedKey),
		});
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.userArticlesTableName,
			schema: StandingRow,
			keys: storedKeys.flatMap((storedKey) => Object.values(keysOf(storedKey))),
			projection: ["url", "savedAt", "removedAt"],
			consistentRead: true,
		});
		const byKey = new Map(rows.map((row) => [row.url, row]));
		return new Map(
			storedKeys.map((storedKey) => {
				const { copy, removal } = keysOf(storedKey);
				return [
					storedKey,
					{
						held: byKey.get(copy.url)?.savedAt !== undefined,
						removedAt: byKey.get(removal.url)?.removedAt,
					},
				];
			}),
		);
	};
}
