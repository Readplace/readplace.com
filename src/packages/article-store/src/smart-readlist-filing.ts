import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { toEventInstant } from "@packages/domain/event-envelope";
import type {
	CompleteSmartFiling,
	FileIntoSmartReadlist,
	ReadlistFilingLandsAs,
	SmartFilingIntent,
	SmartFilingRefusal,
} from "@packages/provider-contracts/article-store";
import {
	type DynamoDBDocumentClient,
	defineDynamoTable,
	TransactionCanceledException,
	TransactWriteCommand,
} from "@packages/storage-client";
import { z } from "zod";
import { readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { SmartFilingMarker, smartFilingAttribute, smartFilingMarker } from "./smart-match-revision-marker";
import { readlistDefinitionKey, readlistPartitionValue } from "./user-readlist-partition";

type CancellationCodes = (string | undefined)[];

function cancellationCodes(error: unknown): CancellationCodes {
	if (!(error instanceof TransactionCanceledException)) throw error;
	const codes = (error.CancellationReasons ?? []).map((reason) => reason.Code);
	const decided = codes.includes("ConditionalCheckFailed") && codes.every((code) => code === "None" || code === "ConditionalCheckFailed");
	if (!decided) throw error;
	return codes;
}

function definitionCheck(params: { userArticlesTableName: string; userId: string; intent: SmartFilingIntent }) {
	return {
		ConditionCheck: {
			TableName: params.userArticlesTableName,
			Key: { userId: params.userId, url: readlistDefinitionKey(params.intent.readlist) },
			ConditionExpression: "attribute_exists(#url) AND filingMode = :smart AND filingRuleRevision = :revision",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":smart": "smart", ":revision": params.intent.revision },
		},
	};
}

function membershipWrite(params: { landsAs: ReadlistFilingLandsAs; intent: SmartFilingIntent; provenance: unknown }) {
	const shared = { ":savedAt": params.intent.membershipSavedAt.toISOString(), ":provenance": params.provenance };
	if (params.landsAs.status === "read") {
		return {
			UpdateExpression: "SET savedAt = :savedAt, provenance = :provenance, #status = :read, readAt = :readAt",
			ConditionExpression: "attribute_not_exists(savedAt)",
			ExpressionAttributeValues: { ...shared, ":read": "read", ":readAt": params.landsAs.readAt.toISOString() },
		};
	}
	return {
		UpdateExpression: "SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread)",
		ConditionExpression: "attribute_not_exists(savedAt) OR savedAt < :savedAt",
		ExpressionAttributeValues: { ...shared, ":unread": "unread" },
	};
}

const sameFiling = (stored: z.infer<typeof SmartFilingMarker>, intent: SmartFilingIntent) =>
	stored.requestedAt === intent.requestedAt.toISOString();

export function initSmartReadlistFiling(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
	userArticlesTableName: string;
}): { fileIntoSmartReadlist: FileIntoSmartReadlist; completeSmartFiling: CompleteSmartFiling } {
	const { client, tableName, userArticlesTableName } = deps;
	const allRows = defineDynamoTable({
		client,
		tableName: userArticlesTableName,
		schema: z.looseObject({ savedAt: z.string() }),
	});

	const readAllRow = async (params: { userId: string; key: string; intent: SmartFilingIntent }) => {
		const filing = smartFilingAttribute(params.intent);
		const removedAt = readlistRemovedAtAttribute(params.intent.readlist);
		const row = await allRows.get({ userId: params.userId, url: params.key }, { consistentRead: true });
		if (row === undefined) return { kind: "not-in-all" as const };
		const removal = z.string().optional().parse(row[removedAt]);
		const removedAfterRequest = removal !== undefined && removal > toEventInstant(params.intent.requestedAt);
		const marker = SmartFilingMarker.optional().parse(row[filing]);
		return { kind: "in-all" as const, marker, removedAfterRequest };
	};

	const allRowGuard = (intent: SmartFilingIntent) => ({
		condition: "attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAtInstant)",
		names: { "#removedAt": readlistRemovedAtAttribute(intent.readlist), "#filing": smartFilingAttribute(intent) },
		values: { ":requestedAtInstant": toEventInstant(intent.requestedAt) },
	});

	const fileIntoSmartReadlist: FileIntoSmartReadlist = async ({ userId, url, provenance, landsAs, intent }) => {
		const key = ArticleResourceUniqueId.parse(url).value;
		const guard = allRowGuard(intent);
		try {
			await client.send(
				new TransactWriteCommand({
					TransactItems: [
						definitionCheck({ userArticlesTableName, userId, intent }),
						{
							Update: {
								TableName: userArticlesTableName,
								Key: { userId, url: key },
								UpdateExpression: "SET #filing = :filing",
								ConditionExpression: `${guard.condition} AND (attribute_not_exists(#filing) OR #filing.requestedAt <> :requestedAt)`,
								ExpressionAttributeNames: guard.names,
								ExpressionAttributeValues: {
									...guard.values,
									":filing": smartFilingMarker(intent),
									":requestedAt": intent.requestedAt.toISOString(),
								},
							},
						},
						{
							Update: {
								TableName: userArticlesTableName,
								Key: { userId: readlistPartitionValue({ userId, readlist: intent.readlist }), url: key },
								ExpressionAttributeNames: { "#status": "status" },
								...membershipWrite({ landsAs, intent, provenance }),
							},
						},
					],
				}),
			);
			return { outcome: "filed", intent };
		} catch (error) {
			const codes = cancellationCodes(error);
			if (codes[0] === "ConditionalCheckFailed") return { outcome: "smart-rule-changed" };
			if (codes[1] !== "ConditionalCheckFailed") return { outcome: "newer-row-won" };
			const allRow = await readAllRow({ userId, key, intent });
			if (allRow.kind === "not-in-all") return { outcome: "not-in-all" };
			if (allRow.removedAfterRequest) return { outcome: "removed-after-request" };
			const marker = allRow.marker;
			if (marker === undefined || !sameFiling(marker, intent)) return { outcome: "newer-row-won" };
			return {
				outcome: "filed",
				intent: {
					...intent,
					membershipSavedAt: new Date(marker.membershipSavedAt),
					sharedSavedAt: new Date(marker.sharedSavedAt),
				},
			};
		}
	};

	const completeSmartFiling: CompleteSmartFiling = async ({ userId, url, intent }) => {
		const key = ArticleResourceUniqueId.parse(url).value;
		const guard = allRowGuard(intent);
		const sharedSavedAt = intent.sharedSavedAt.toISOString();
		try {
			await client.send(
				new TransactWriteCommand({
					TransactItems: [
						definitionCheck({ userArticlesTableName, userId, intent }),
						{
							ConditionCheck: {
								TableName: userArticlesTableName,
								Key: { userId, url: key },
								ConditionExpression: `${guard.condition} AND #filing.requestedAt = :requestedAt AND #filing.sharedSavedAt = :sharedSavedAt`,
								ExpressionAttributeNames: guard.names,
								ExpressionAttributeValues: {
									...guard.values,
									":requestedAt": intent.requestedAt.toISOString(),
									":sharedSavedAt": sharedSavedAt,
								},
							},
						},
						{
							ConditionCheck: {
								TableName: userArticlesTableName,
								Key: { userId: readlistPartitionValue({ userId, readlist: intent.readlist }), url: key },
								ConditionExpression: "savedAt = :membershipSavedAt",
								ExpressionAttributeValues: { ":membershipSavedAt": intent.membershipSavedAt.toISOString() },
							},
						},
						{
							Update: {
								TableName: tableName,
								Key: { url: key },
								UpdateExpression: "SET savedAt = :sharedSavedAt",
								ConditionExpression: "attribute_exists(#url) AND (attribute_not_exists(savedAt) OR savedAt < :sharedSavedAt)",
								ExpressionAttributeNames: { "#url": "url" },
								ExpressionAttributeValues: { ":sharedSavedAt": sharedSavedAt },
							},
						},
					],
				}),
			);
			return { outcome: "filed" };
		} catch (error) {
			const codes = cancellationCodes(error);
			if (codes[0] === "ConditionalCheckFailed") return { outcome: "smart-rule-changed" };
			if (codes[1] === "ConditionalCheckFailed") return refusalFromAllRow(await readAllRow({ userId, key, intent }));
			if (codes[2] === "ConditionalCheckFailed") return { outcome: "newer-row-won" };
			return { outcome: "filed" };
		}
	};

	return { fileIntoSmartReadlist, completeSmartFiling };
}

function refusalFromAllRow(
	allRow: { kind: "not-in-all" } | { kind: "in-all"; marker: unknown; removedAfterRequest: boolean },
): { outcome: "filed" | SmartFilingRefusal } {
	if (allRow.kind === "not-in-all") return { outcome: "not-in-all" };
	if (allRow.removedAfterRequest) return { outcome: "removed-after-request" };
	if (allRow.marker === undefined) return { outcome: "filed" };
	return { outcome: "newer-row-won" };
}
