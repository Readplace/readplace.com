import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { defineDynamoTable } from "@packages/storage-client";
import { z } from "zod";

export const handPickedRolloutKey = { userId: "readplace:hand-picked-rollout", url: "readplace:rollout/current" };

export async function activeHandPickedRevision(client: Pick<DynamoDBDocumentClient, "send">, tableName: string, userId: string) {
	const controls = defineDynamoTable({ client, tableName, schema: z.object({ audience: z.string(), revision: z.string().min(1) }) });
	const control = await controls.get(handPickedRolloutKey, { consistentRead: true });
	return control && (control.audience === "all" || control.audience === userId) ? control.revision : undefined;
}

export function handPickedRolloutCheck(tableName: string, userId: string, revision: string) {
	return { ConditionCheck: {
		TableName: tableName,
		Key: handPickedRolloutKey,
		ConditionExpression: "#revision = :revision AND #audience IN (:all, :owner)",
		ExpressionAttributeNames: { "#revision": "revision", "#audience": "audience" },
		ExpressionAttributeValues: { ":revision": revision, ":all": "all", ":owner": userId },
	} };
}
