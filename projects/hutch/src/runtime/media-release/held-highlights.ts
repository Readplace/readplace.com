import { readlistPartitionValue } from "@packages/article-store";
import { isPrivateItemUrl, SavedBookmarkSchema } from "@packages/domain/article";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import type { ListUserSavesForUrl } from "@packages/provider-contracts/article-store";
import type { DeleteArticleHighlights } from "@packages/provider-contracts/highlights";
import { initDeleteArticleHighlightsUnlessSavedElsewhere } from "@packages/save-article";
import { defineDynamoTable, forEachQueryPage, transactIfConditions, TransactWriteCommand, type DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";

const HoldingMarker = z.object({
	userId: UserIdSchema,
	highlightsHeldUntil: z.number().optional(),
	highlightsHeldUrl: z.string().optional(),
	removedAt: z.string().optional(),
});

const LinkCopy = z.object({ savedAt: z.string().optional() });
const UnresolvedSave = LinkCopy.extend({ url: z.string(), bookmark: SavedBookmarkSchema });
type UnresolvedSave = z.infer<typeof UnresolvedSave>;
const StoredSubmission = z.object({ submission: z.string() });
const Submission = z.object({ requestedAt: z.string().optional() });

export function initHeldHighlights(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
	listUserSavesForUrl: ListUserSavesForUrl;
	deleteArticleHighlights: DeleteArticleHighlights;
	now: () => Date;
}) {
	const { client, tableName, listUserSavesForUrl } = deps;
	const markers = defineDynamoTable({ client, tableName, schema: HoldingMarker });
	const unresolvedSaves = defineDynamoTable({ client, tableName, schema: UnresolvedSave });
	const linkCopies = defineDynamoTable({ client, tableName, schema: LinkCopy });
	const submissions = defineDynamoTable({ client, tableName, schema: StoredSubmission });

	async function possibleRequestTimes(userId: UserId, { url, savedAt, bookmark }: UnresolvedSave) {
		const saves = await listUserSavesForUrl({ userId, url: bookmark.submittedUrl });
		const copies = await Promise.all(saves.flatMap(({ readlist }) => readlist
			? [linkCopies.get({ userId: readlistPartitionValue({ userId, readlist }), url }, { consistentRead: true })]
			: []));
		const times = [savedAt, ...copies.map((copy) => copy?.savedAt)];
		if (bookmark.status === "exhausted") return times;
		const stored = await submissions.get({ userId, url: `readplace:submission/${bookmark.attemptId}` }, { consistentRead: true });
		return [...times, stored && Submission.parse(JSON.parse(stored.submission)).requestedAt];
	}

	async function mayBringArticleBack(userId: UserId, save: UnresolvedSave, removedAt: string | undefined) {
		if (removedAt === undefined) return true;
		const times = await possibleRequestTimes(userId, save);
		return times.some((time) => time === undefined || Date.parse(time) > Date.parse(removedAt));
	}

	async function hasLinkThatMayBringArticleBack(userId: UserId, removedAt: string | undefined) {
		let found = false;
		await forEachQueryPage(unresolvedSaves, {
			KeyConditionExpression: "userId = :userId AND begins_with(#url, :bookmarks)",
			FilterExpression: "attribute_exists(bookmark)",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":userId": userId, ":bookmarks": "readplace:bookmark/" },
			ConsistentRead: true,
		}, async (page) => {
			for (const save of page) found ||= await mayBringArticleBack(userId, save, removedAt);
		});
		return found;
	}

	async function releaseIfDue(key: { userId: UserId; url: string }, article: Parameters<ListUserSavesForUrl>[0]) {
		const due = async () => {
			const marker = await markers.get(key, { consistentRead: true });
			const deadline = marker?.highlightsHeldUntil;
			return deadline !== undefined && deadline <= Math.floor(deps.now().getTime() / 1000) ? { deadline, removedAt: marker?.removedAt } : undefined;
		};
		const hold = await due();
		if (hold === undefined) return;
		const { deadline, removedAt } = hold;
		if (!isPrivateItemUrl(article.url) && (await hasLinkThatMayBringArticleBack(key.userId, removedAt))) return;
		const deleteUnlessSaved = initDeleteArticleHighlightsUnlessSavedElsewhere({
			listUserSavesForUrl,
			deleteArticleHighlights: async (highlights) => {
				if ((await due())?.deadline === deadline) await deps.deleteArticleHighlights(highlights);
			},
		});
		await deleteUnlessSaved(article);
		await transactIfConditions(() => client.send(new TransactWriteCommand({ TransactItems: [{ Update: {
			TableName: tableName,
			Key: key,
			UpdateExpression: "REMOVE highlightsHeldUntil, highlightsHeldUrl",
			ConditionExpression: "highlightsHeldUntil = :deadline",
			ExpressionAttributeValues: { ":deadline": deadline },
		} }] })));
	}

	return {
		async releaseExpired(marker: string): Promise<void> {
			await forEachQueryPage(markers, {
				IndexName: "url-index",
				KeyConditionExpression: "#url = :marker",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":marker": marker },
			}, async (page) => {
				for (const { userId, highlightsHeldUrl } of page) {
					if (highlightsHeldUrl) await releaseIfDue({ userId, url: marker }, { userId, url: highlightsHeldUrl });
				}
			});
		},
	};
}
