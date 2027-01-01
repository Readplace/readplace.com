import { isDeepStrictEqual } from "node:util";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { toEventInstant } from "@packages/domain/event-envelope";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type {
	AcceptedSmartFiling,
	CompleteSmartReadlistFiling,
	FileSmartReadlistMatch,
	SmartReadlistFilingRefusal,
} from "@packages/provider-contracts/article-store";
import {
	type DynamoDBDocumentClient,
	defineDynamoTable,
	TransactionCanceledException,
	TransactWriteCommand,
} from "@packages/storage-client";
import { z } from "zod";
import { readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { readlistRowWrite } from "./readlist-row-write";
import { StoredSmartFilingSchema, smartFilingAttribute, storedSmartFiling } from "./smart-match-revision-marker";
import { canonicalRemovalKey, readlistDefinitionKey, readlistPartitionValue } from "./user-readlist-partition";

function liveRuleCheck(params: { tableName: string; userId: UserId; readlist: ReadlistSlug; revision: number }) {
	return {
		ConditionCheck: {
			TableName: params.tableName,
			Key: { userId: params.userId, url: readlistDefinitionKey(params.readlist) },
			ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(deletingAt) AND filingMode = :smart AND filingRuleRevision = :revision",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":smart": "smart", ":revision": params.revision },
		},
	};
}

const LIVE_SAVE_CONDITION = "attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAt)";

function acceptedFilingIsSameMembership(
	accepted: AcceptedSmartFiling | undefined,
	filing: AcceptedSmartFiling,
): accepted is AcceptedSmartFiling {
	return isDeepStrictEqual({ ...accepted, sharedSavedAt: undefined }, { ...filing, sharedSavedAt: undefined });
}

function acceptedFilingOn(params: {
	allRow: Record<string, unknown>;
	readlist: ReadlistSlug;
}): AcceptedSmartFiling | undefined {
	const stored = StoredSmartFilingSchema.safeParse(params.allRow[smartFilingAttribute(params.readlist)]);
	if (!stored.success) return undefined;
	return {
		revision: stored.data.revision,
		requestedAt: new Date(stored.data.requestedAt),
		rowSavedAt: new Date(stored.data.rowSavedAt),
		sharedSavedAt: new Date(stored.data.sharedSavedAt),
	};
}

function cancellationCodes(error: unknown): (string | undefined)[] {
	if (!(error instanceof TransactionCanceledException)) throw error;
	const codes = (error.CancellationReasons ?? []).map((reason) => reason.Code);
	if (!codes.includes("ConditionalCheckFailed")) throw error;
	if (codes.some((code) => code !== "None" && code !== "ConditionalCheckFailed")) throw error;
	return codes;
}

export function initFileSmartReadlistMatch(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): FileSmartReadlistMatch {
	const allRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: z.looseObject({ savedAt: z.string().optional() }),
	});
	return async (params) => {
		const { userId, readlist, filing } = params;
		const key = ArticleResourceUniqueId.parse(params.url).value;
		const partition = readlistPartitionValue({ userId, readlist });
		try {
			await deps.client.send(
				new TransactWriteCommand({
					TransactItems: [
						liveRuleCheck({ tableName: deps.userArticlesTableName, userId, readlist, revision: filing.revision }),
						{
							Update: {
								TableName: deps.userArticlesTableName,
								Key: { userId, url: key },
								UpdateExpression: "SET #filing = :filing",
								ConditionExpression: LIVE_SAVE_CONDITION,
								ExpressionAttributeNames: {
									"#filing": smartFilingAttribute(readlist),
									"#removedAt": readlistRemovedAtAttribute(readlist),
								},
								ExpressionAttributeValues: {
									":filing": storedSmartFiling(filing),
									":requestedAt": toEventInstant(filing.requestedAt),
								},
							},
						},
						{
							Update: {
								TableName: deps.userArticlesTableName,
								Key: { userId: partition, url: key },
								ExpressionAttributeNames: { "#status": "status" },
								...readlistRowWrite({ ...params, savedAt: filing.rowSavedAt }),
							},
						},
						{
							ConditionCheck: {
								TableName: deps.userArticlesTableName,
								Key: canonicalRemovalKey(partition, key),
								ConditionExpression: "attribute_not_exists(removedAt) OR removedAt <= :requestedAt",
								ExpressionAttributeValues: { ":requestedAt": filing.requestedAt.toISOString() },
							},
						},
					],
				}),
			);
		} catch (error) {
			const decisive = cancellationCodes(error).indexOf("ConditionalCheckFailed");
			if (decisive === 0) return { outcome: "smart-rule-changed" };
			const allRow = await allRows.get({ userId, url: key }, { consistentRead: true });
			if (allRow?.savedAt === undefined) return { outcome: "not-in-all" };
			if (decisive === 1 || decisive === 3) return { outcome: "removed-after-request" };
			const accepted = acceptedFilingOn({ allRow, readlist });
			return acceptedFilingIsSameMembership(accepted, filing)
				? { outcome: "filed", filing: accepted }
				: { outcome: "newer-row-won" };
		}
		return { outcome: "filed", filing };
	};
}

export function initCompleteSmartReadlistFiling(deps: {
	client: DynamoDBDocumentClient;
	articlesTableName: string;
	userArticlesTableName: string;
}): CompleteSmartReadlistFiling {
	const allRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: z.looseObject({ savedAt: z.string().optional() }),
	});
	const articleRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.articlesTableName,
		schema: z.looseObject({ url: z.string() }),
	});

	const allRowRefusal = async (params: {
		userId: UserId;
		readlist: ReadlistSlug;
		key: string;
		filing: AcceptedSmartFiling;
	}): Promise<SmartReadlistFilingRefusal> => {
		const allRow = await allRows.get({ userId: params.userId, url: params.key }, { consistentRead: true });
		if (allRow?.savedAt === undefined) return "not-in-all";
		const current = acceptedFilingOn({ allRow, readlist: params.readlist });
		return isDeepStrictEqual(current, params.filing) ? "removed-after-request" : "newer-row-won";
	};

	return async ({ userId, readlist, url, filing }) => {
		const key = ArticleResourceUniqueId.parse(url).value;
		const stored = storedSmartFiling(filing);
		try {
			await deps.client.send(
				new TransactWriteCommand({
					TransactItems: [
						liveRuleCheck({ tableName: deps.userArticlesTableName, userId, readlist, revision: filing.revision }),
						{
							ConditionCheck: {
								TableName: deps.userArticlesTableName,
								Key: { userId, url: key },
								ConditionExpression: `${LIVE_SAVE_CONDITION} AND #filing.#revision = :revision AND #filing.#filingRequestedAt = :filingRequestedAt AND #filing.#rowSavedAt = :rowSavedAt AND #filing.#sharedSavedAt = :sharedSavedAt`,
								ExpressionAttributeNames: {
									"#removedAt": readlistRemovedAtAttribute(readlist),
									"#filing": smartFilingAttribute(readlist),
									"#revision": "revision",
									"#filingRequestedAt": "requestedAt",
									"#rowSavedAt": "rowSavedAt",
									"#sharedSavedAt": "sharedSavedAt",
								},
								ExpressionAttributeValues: {
									":requestedAt": toEventInstant(filing.requestedAt),
									":revision": stored.revision,
									":filingRequestedAt": stored.requestedAt,
									":rowSavedAt": stored.rowSavedAt,
									":sharedSavedAt": stored.sharedSavedAt,
								},
							},
						},
						{
							ConditionCheck: {
								TableName: deps.userArticlesTableName,
								Key: { userId: readlistPartitionValue({ userId, readlist }), url: key },
								ConditionExpression: "savedAt = :rowSavedAt",
								ExpressionAttributeValues: { ":rowSavedAt": stored.rowSavedAt },
							},
						},
						{
							Update: {
								TableName: deps.articlesTableName,
								Key: { url: key },
								UpdateExpression: "SET savedAt = :sharedSavedAt",
								ConditionExpression:
									"attribute_exists(#url) AND (attribute_not_exists(savedAt) OR savedAt < :sharedSavedAt)",
								ExpressionAttributeNames: { "#url": "url" },
								ExpressionAttributeValues: { ":sharedSavedAt": stored.sharedSavedAt },
							},
						},
					],
				}),
			);
		} catch (error) {
			const decisive = cancellationCodes(error).indexOf("ConditionalCheckFailed");
			if (decisive === 0) return { outcome: "smart-rule-changed" };
			if (decisive === 1) return { outcome: await allRowRefusal({ userId, readlist, key, filing }) };
			if (decisive === 2) return { outcome: "newer-row-won" };
			const article = await articleRows.get({ url: key }, { consistentRead: true });
			return { outcome: "filed", shared: article === undefined ? "article-missing" : "already-later" };
		}
		return { outcome: "filed", shared: "updated" };
	};
}
