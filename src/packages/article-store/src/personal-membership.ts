import { activeHandPickedRevision, handPickedRolloutCheck } from "./hand-picked-rollout";
import { SaveProvenanceSchema, ReaderArticleHashId, personalReadlistOrder, personalReadlistPartition, qualifiesForHandPicked, type ArticleStatus, type SaveProvenance } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import { defineDynamoTable, dynamoField, type DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";
import { canonicalRemovalKey } from "./user-readlist-partition";

const DecisionMarker = z.object({
	personalDecision: dynamoField(z.string()),
	personalDecisionPicked: dynamoField(z.boolean()),
});

export async function readDecisionMarker(client: Pick<DynamoDBDocumentClient, "send">, tableName: string, userId: UserId, key: string) {
	return defineDynamoTable({ client, tableName, schema: DecisionMarker }).get(canonicalRemovalKey(userId, key), { consistentRead: true });
}

export function decisionFence(decision: string | undefined) {
	return {
		ConditionExpression: decision === undefined ? "(attribute_not_exists(personalDecision) OR attribute_type(personalDecision, :missingChoice))" : "personalDecision = :priorChoice",
		ExpressionAttributeValues: decision !== undefined ? { ":priorChoice": decision } : { ":missingChoice": "NULL" },
	};
}

export function pickedFields(input: { userId: UserId; url: string; savedAt: string; status: ArticleStatus; readAt?: string;
	admittedAt: string; unreadOrderAt: string }) {
	const order = input.status === "read" ? input.readAt ?? input.savedAt : input.unreadOrderAt;
	return {
		personalPickedAt: input.admittedAt,
		personalUnreadOrderAt: input.unreadOrderAt,
		personalScope: personalReadlistPartition(input.userId, "picked", input.status),
		personalOrder: personalReadlistOrder(order, ReaderArticleHashId.fromResourceUniqueId(input.url)),
	};
}

function recreatedMembership(input: {
	userId: UserId; url: string; savedAt: string; status: ArticleStatus; readAt?: string; provenance?: SaveProvenance;
	personalDecision?: string; personalPickedAt?: string; personalUnreadOrderAt?: string; personalInferenceRevision?: string;
}, marker: z.infer<typeof DecisionMarker> | undefined, revision: string | undefined, admittedAt: string) {
	const decision = marker?.personalDecision ?? input.personalDecision;
	const explicitlyPicked = marker?.personalDecision ? marker.personalDecisionPicked : Boolean(input.personalPickedAt && !input.personalInferenceRevision);
	const inferred = !explicitlyPicked && !decision && revision !== undefined && (input.personalInferenceRevision === revision ||
		(!input.personalInferenceRevision && qualifiesForHandPicked(input.provenance)));
	return {
		...(decision ? { personalDecision: decision } : {}),
		...(explicitlyPicked || inferred ? pickedFields({ ...input, admittedAt,
			unreadOrderAt: input.personalUnreadOrderAt ?? (explicitlyPicked && input.personalPickedAt ? input.personalPickedAt : input.savedAt) }) : {}),
		...(inferred ? { personalInferenceRevision: revision } : {}),
	};
}

const StoredMembership = z.object({
	url: z.string(), savedAt: z.string(), status: z.enum(["read", "unread"]), readAt: dynamoField(z.string()),
	provenance: dynamoField(SaveProvenanceSchema), personalDecision: dynamoField(z.string()),
	personalPickedAt: dynamoField(z.string()), personalUnreadOrderAt: dynamoField(z.string()), personalInferenceRevision: dynamoField(z.string()),
});

export async function prepareCanonicalRestore(input: {
	client: Pick<DynamoDBDocumentClient, "send">; tableName: string; userId: UserId; item: Record<string, unknown>; at: string;
}) {
	const { client, tableName, userId, item, at } = input;
	const row = StoredMembership.parse(item);
	const [marker, revision] = await Promise.all([
		readDecisionMarker(client, tableName, userId, row.url),
		activeHandPickedRevision(client, tableName, userId),
	]);
	const membership = recreatedMembership({ ...row, userId }, marker, revision, at);
	const { personalPickedAt, personalUnreadOrderAt, personalOrder, personalScope, personalDecision,
		personalInferenceRevision, personalPreviouslyUncertain, ...rest } = item;
	const uncertain = !membership.personalDecision && !membership.personalPickedAt && (personalPreviouslyUncertain || (!personalPickedAt && personalScope));
	const order = row.status === "read" ? row.readAt ?? row.savedAt : row.savedAt;
	return {
		item: { ...rest, ...membership, ...(uncertain ? { personalScope: personalReadlistPartition(userId, "uncertain", row.status),
			personalOrder: !personalPickedAt && personalOrder ? personalOrder : personalReadlistOrder(order, ReaderArticleHashId.fromResourceUniqueId(row.url)) } : {}),
			...(membership.personalInferenceRevision && (personalPreviouslyUncertain || (!personalPickedAt && personalScope)) ? { personalPreviouslyUncertain: true } : {}) },
		markerFence: decisionFence(marker?.personalDecision),
		rolloutChecks: membership.personalInferenceRevision ? [handPickedRolloutCheck(tableName, userId, membership.personalInferenceRevision)] : [],
	};
}
