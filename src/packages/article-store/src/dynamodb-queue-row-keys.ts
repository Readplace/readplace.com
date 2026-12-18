import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { bookmarkKey, isWrapperUrl, type SavedBookmark, SavedBookmarkSchema } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import { type DynamoDBDocumentClient, batchGetFromTable, defineDynamoTable } from "@packages/storage-client";
import type { FindQueueRowKeys, QueueRowKey } from "@packages/provider-contracts/article-store";
import { z } from "zod";
import { listOwnedReadlistSlugs } from "./readlist-definition-rows";
import { fitsUserArticleSortKey, readlistPartitionValue } from "./user-readlist-partition";

const Membership = z.object({
	userId: z.string(),
	url: z.string(),
	bookmarkTarget: z.string().optional(),
	personalPickedAt: z.string().optional(),
	personalDecision: z.string().optional(),
});

type Storage = {
	client: Pick<DynamoDBDocumentClient, "send">;
	userArticlesTableName: string;
};

function candidateKeys(userId: UserId, url: string): string[] {
	const key = ArticleResourceUniqueId.parse(url).value;
	if (!fitsUserArticleSortKey(key)) return [bookmarkKey(userId, url)];
	return isWrapperUrl(url) ? [bookmarkKey(userId, url), key] : [key];
}

export function initMembershipForUrl(deps: Storage) {
	const bookmarks = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: z.object({ bookmarkTarget: z.string().optional(), bookmark: SavedBookmarkSchema.optional() }),
	});
	return async (userId: UserId, url: string, partition: string = userId): Promise<{ key: string; bookmark?: SavedBookmark; missingLegacyKey?: string }> => {
		const legacy = ArticleResourceUniqueId.parse(url).value;
		if (!isWrapperUrl(url) && fitsUserArticleSortKey(legacy)) return { key: legacy };
		const key = bookmarkKey(userId, url);
		const row = await bookmarks.get({ userId: partition, url: key }, { consistentRead: true });
		if (row?.bookmarkTarget) return { key: row.bookmarkTarget };
		if (row?.bookmark) return { key, bookmark: row.bookmark };
		return fitsUserArticleSortKey(legacy) ? { key: legacy } : { key, missingLegacyKey: legacy };
	};
}

function identity({ userId, url }: QueueRowKey): string {
	return JSON.stringify([userId, url]);
}

export async function findSavedMemberships(
	deps: Storage,
	{ userId, urls, partitions }: { userId: UserId; urls: readonly string[]; partitions: string[] },
) {
	const candidates = new Map(urls.map(url => [url, candidateKeys(userId, url)]));
	const keys = [...new Set([...candidates.values()].flat())].flatMap(url => partitions.map(partition => ({ userId: partition, url })));
	const read = (keys: QueueRowKey[]) => batchGetFromTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: Membership,
		keys,
		projection: Membership.keyof().options,
		consistentRead: true,
	});
	const rows = await read(keys);
	const byKey = new Map(rows.map(row => [identity(row), row]));
	const targets = new Map<string, QueueRowKey>();
	for (const row of rows) {
		if (!row.bookmarkTarget) continue;
		const target = { userId: row.userId, url: row.bookmarkTarget };
		targets.set(identity(target), target);
	}
	for (const row of await read([...targets.values()])) byKey.set(identity(row), row);
	const memberships = new Map<string, z.infer<typeof Membership>[]>();
	for (const [url, keys] of candidates) {
		const found: z.infer<typeof Membership>[] = [];
		for (const partition of partitions) {
			for (const key of keys) {
				const row = byKey.get(identity({ userId: partition, url: key }));
				const active = row?.bookmarkTarget ? byKey.get(identity({ userId: partition, url: row.bookmarkTarget })) : row;
				if (active) {
					found.push(active);
					break;
				}
			}
		}
		memberships.set(url, found);
	}
	return memberships;
}

export function initDynamoDbFindQueueRowKeys(deps: Storage): FindQueueRowKeys {
	return async ({ userId, urls }) => {
		if (urls.length === 0) return [];
		const readlists = await listOwnedReadlistSlugs({ client: deps.client, tableName: deps.userArticlesTableName, userId });
		const partitions = [userId, ...readlists.map((readlist) => readlistPartitionValue({ userId, readlist }))];
		const memberships = await findSavedMemberships(deps, { userId, urls, partitions });
		const unique = new Map<string, QueueRowKey>();
		for (const rows of memberships.values()) {
			for (const row of rows) unique.set(identity(row), { userId: row.userId, url: row.url });
		}
		return [...unique.values()];
	};
}
