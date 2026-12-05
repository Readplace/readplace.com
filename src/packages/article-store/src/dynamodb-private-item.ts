import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { ReaderArticleHashId, personalReadlistOrder, personalReadlistPartition } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { MEDIA_KINDS } from "@packages/media-contracts";
import {
	type DynamoDBDocumentClient,
	TransactWriteCommand,
	defineDynamoTable,
	dynamoField,
	transactIfConditions,
	writeIfCondition,
} from "@packages/storage-client";
import type {
	RecordPrivateItemFailure,
	RecordPrivateItemSections,
	SavePrivateItem,
} from "@packages/provider-contracts/article-store";
import { z } from "zod";
import { canonicalRemovalKey } from "./user-readlist-partition";

const ItemOwnerRow = z.object({ ownerUserId: dynamoField(UserIdSchema) });

export function initDynamoDbPrivateItem(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
	userArticlesTableName: string;
}): {
	savePrivateItem: SavePrivateItem;
	recordPrivateItemFailure: RecordPrivateItemFailure;
	recordPrivateItemSections: RecordPrivateItemSections;
} {
	const articles = defineDynamoTable({ client: deps.client, tableName: deps.tableName, schema: ItemOwnerRow });

	const savePrivateItem: SavePrivateItem = async (params) => {
		const key = ArticleResourceUniqueId.parse(params.url).value;
		const routeId = ReaderArticleHashId.from(params.url).value;
		const manifest = MEDIA_KINDS.get(params.media.kind);
		assert(manifest, `no media kind manifest for ${params.media.kind}`);
		const savedAt = params.savedAt.toISOString();
		const outcome = await transactIfConditions(() =>
			deps.client.send(
				new TransactWriteCommand({
					TransactItems: [
						{
							Put: {
								TableName: deps.tableName,
								Item: {
									url: key,
									routeId,
									originalUrl: params.url,
									title: params.media.fileName,
									siteName: manifest.label,
									excerpt: "",
									wordCount: 0,
									estimatedReadTime: 0,
									savedAt,
									imageUrl: null,
									publishedOn: null,
									contentSelectionRevision: 1,
									ownerUserId: params.ownerUserId,
									media: { kind: params.media.kind, fileName: params.media.fileName, routeId },
									crawlStatus: "pending",
									crawlPendingSince: savedAt,
								},
								ConditionExpression: "attribute_not_exists(#url)",
								ExpressionAttributeNames: { "#url": "url" },
							},
						},
						{
							Put: {
								TableName: deps.userArticlesTableName,
								Item: {
									userId: params.ownerUserId,
									url: key,
									savedAt,
									status: "unread",
									provenance: { kind: "upload" },
									handPickedAt: savedAt,
									personalPickedAt: savedAt,
									personalDecision: `${savedAt}#${routeId}`,
									personalScope: personalReadlistPartition(params.ownerUserId, "picked", "unread"),
									personalOrder: personalReadlistOrder(savedAt, ReaderArticleHashId.fromHash(routeId)),
								},
							},
						},
						{ Update: { TableName: deps.userArticlesTableName, Key: canonicalRemovalKey(params.ownerUserId, key),
							UpdateExpression: "SET personalDecision = :decision, personalDecisionPicked = :picked",
							ConditionExpression: "attribute_not_exists(privateReleaseClaim) AND attribute_not_exists(removedAt) AND attribute_not_exists(personalDecision)",
							ExpressionAttributeValues: { ":decision": `${savedAt}#${routeId}`, ":picked": true } } },
					],
				}),
			),
		);
		if (outcome.kind === "written") return "saved";
		const existing = await articles.get({ url: key }, { projection: ["ownerUserId"], consistentRead: true });
		assert(existing?.ownerUserId === params.ownerUserId, "a private item identity is saved by its uploader only");
		return "already-saved";
	};

	const updateOwnedRow = async (update: {
		url: string;
		updateExpression: string;
		condition: string;
		values: Record<string, unknown>;
	}): Promise<"recorded" | "not-found"> => {
		const outcome = await writeIfCondition(() =>
			articles.update({
				Key: { url: ArticleResourceUniqueId.parse(update.url).value },
				UpdateExpression: update.updateExpression,
				ConditionExpression: update.condition,
				ExpressionAttributeValues: update.values,
			}),
		);
		return outcome.kind === "written" ? "recorded" : "not-found";
	};

	const recordPrivateItemFailure: RecordPrivateItemFailure = (params) =>
		updateOwnedRow({
			url: params.url,
			updateExpression: "SET crawlStatus = :failed, crawlFailureReason = :reason, processingNotice = :notice",
			condition: "attribute_exists(ownerUserId)",
			values: {
				":failed": "failed",
				":reason": JSON.stringify({ kind: "processing-failed", notice: params.notice }),
				":notice": params.notice,
			},
		});

	const recordPrivateItemSections: RecordPrivateItemSections = (params) =>
		updateOwnedRow({
			url: params.url,
			updateExpression: "SET media.sectionCount = :sectionCount",
			condition: "attribute_exists(ownerUserId) AND attribute_not_exists(purgedAt)",
			values: { ":sectionCount": params.sectionCount },
		});

	return { savePrivateItem, recordPrivateItemFailure, recordPrivateItemSections };
}
