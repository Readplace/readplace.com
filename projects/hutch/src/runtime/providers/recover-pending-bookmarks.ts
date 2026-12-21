import assert from "node:assert";
import { nextBookmarkRecovery, type BookmarkRecovery, type SavedArticle, type SavedBookmark, type SaveTrigger } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { UserIdSchema, type UserId } from "@packages/domain/user";
import { SubmitLinkCommand } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type {
	FindArticleById,
	FindArticlesAcrossReadlists,
	FindArticlesByUser,
	FindArticlesResult,
	FindReadlistArticleById,
	FindReadlistArticles,
} from "@packages/provider-contracts/article-store";
import { batchGetFromTable, defineDynamoTable, type DynamoDBDocumentClient, writeIfCondition } from "@packages/storage-client";
import { z } from "zod";

const SUBMIT_RETRY_WINDOW_MS = 3 * 480 * 1000;
const MAX_REPLAYS_PER_READ = 3;

const OutboxRow = z.object({
	userId: UserIdSchema,
	url: z.string(),
	submission: z.string(),
	attemptedAt: z.iso.datetime(),
});

interface QueueReads {
	findArticleById: FindArticleById;
	findReadlistArticleById: FindReadlistArticleById;
	findArticlesByUser: FindArticlesByUser;
	findReadlistArticles: FindReadlistArticles;
	findArticlesAcrossReadlists: FindArticlesAcrossReadlists;
}

export function initRecoverPendingBookmarks(deps: {
	store: QueueReads;
	client: Pick<DynamoDBDocumentClient, "send">;
	tableName: string;
	publishEvent: PublishEvent;
	claimBookmarkRecovery: (input: { userId: UserId; bookmark: SavedBookmark; next: BookmarkRecovery }) => Promise<SaveTrigger | undefined>;
	logger: Logger;
	now: () => Date;
}): QueueReads {
	const { store, client, tableName, publishEvent, logger } = deps;
	const outbox = defineDynamoTable({ client, tableName, schema: OutboxRow });
	const recoverExhausted = async (userId: UserId, articles: SavedArticle[]) => {
		const now = deps.now();
		for (const { bookmark, provenance, savedAt, userId: owner } of articles) {
			if (owner !== userId || !bookmark || !provenance) continue;
			const next = nextBookmarkRecovery({ bookmark, savedAt, now });
			if (!next) continue;
			try {
				const saveTrigger = await deps.claimBookmarkRecovery({ userId, bookmark, next });
				if (saveTrigger) {
					await publishEvent(SubmitLinkCommand, {
						url: bookmark.submittedUrl, userId, saveAttemptId: bookmark.attemptId, provenance, readlist: DEFAULT_READLIST_SLUG,
						saveTrigger, requestedAt: savedAt.toISOString(), bookmarkCommitted: true, recovery: true,
					});
					logger.info("Recovering exhausted bookmark", { attemptId: bookmark.attemptId, lookup: next.count });
				}
			} catch {
				logger.error("Failed to recover exhausted bookmark", { attemptId: bookmark.attemptId });
			}
			return;
		}
	};
	const recover = async (userId: UserId, articles: SavedArticle[]) => {
		await Promise.all([replayPending(userId, articles), recoverExhausted(userId, articles)]);
	};
	const replayPending = async (userId: UserId, articles: SavedArticle[]) => {
		const now = deps.now();
		const cutoff = new Date(now.getTime() - SUBMIT_RETRY_WINDOW_MS);
		const pending = new Map<string, string>();
		for (const { bookmark, savedAt, userId: owner } of articles) {
			if (owner === userId && bookmark?.status === "pending" && savedAt <= cutoff) {
				pending.set(`readplace:submission/${bookmark.attemptId}`, bookmark.submittedUrl);
			}
		}
		if (!pending.size) return;
		const before = cutoff.toISOString();
		try {
			const rows = await batchGetFromTable({
				client, tableName, schema: OutboxRow, consistentRead: true,
				keys: Array.from(pending.keys(), url => ({ userId, url })),
			});
			const due = rows.filter(row => row.attemptedAt <= before).slice(0, MAX_REPLAYS_PER_READ);
			await Promise.all(due.map(async row => {
				try {
					const command = SubmitLinkCommand.detailSchema.parse(JSON.parse(row.submission));
					assert("userId" in command && command.bookmarkCommitted && command.userId === userId && row.userId === userId &&
						row.url === `readplace:submission/${command.saveAttemptId}` && pending.get(row.url) === command.url);
					const claim = await writeIfCondition(() => outbox.update({
						Key: { userId, url: row.url },
						ConditionExpression: "submission = :submission AND attemptedAt <= :before",
						UpdateExpression: "SET attemptedAt = :now",
						ExpressionAttributeValues: { ":submission": row.submission, ":before": before, ":now": now.toISOString() },
					}));
					if (claim.kind === "written") await publishEvent(SubmitLinkCommand, command);
				} catch {
					logger.error("Failed to recover pending bookmark", { key: row.url });
				}
			}));
		} catch {
			logger.error("Failed to read pending bookmark submissions");
		}
	};

	const one = async (userId: UserId, result: Promise<SavedArticle | null>) => {
		const article = await result;
		if (article) await recover(userId, [article]);
		return article;
	};
	const page = async (userId: UserId, result: Promise<FindArticlesResult>) => {
		const found = await result;
		await recover(userId, found.articles);
		return found;
	};
	return {
		findArticleById: (id, userId) => one(userId, store.findArticleById(id, userId)),
		findReadlistArticleById: query => one(query.userId, store.findReadlistArticleById(query)),
		findArticlesByUser: query => page(query.userId, store.findArticlesByUser(query)),
		findReadlistArticles: query => page(query.userId, store.findReadlistArticles(query)),
		findArticlesAcrossReadlists: query => page(query.userId, store.findArticlesAcrossReadlists(query)),
	};
}
