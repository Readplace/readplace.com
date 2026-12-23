import { defineDynamoTable, type DynamoDBDocumentClient, transactIfConditions, TransactWriteCommand, writeIfCondition } from "@packages/storage-client";
import { z } from "zod";
import { META_EPUB_ENROLLMENT_SECONDS } from "@packages/web-analytics";
import type { MetaConversion } from "./meta-conversions";

type Claim = { id: string; now: number } & (
	| { eventName: MetaConversion["eventName"]; viewId?: never; expiresAt?: never }
	| { eventName: "PageView"; viewId: string; expiresAt: number }
);

export type MetaEpubEnrollment = {
	active(id: string): Promise<boolean | undefined>;
	enroll(input: { id: string; expiresAt: number }): Promise<boolean>;
	claim(input: Claim): Promise<boolean>;
	revoke(id: string): Promise<void>;
};

function landingKey(id: string) {
	return { pk: `meta-epub#${z.uuid().parse(id)}` };
}

export function initMetaEpubEnrollment(deps: {
	client: Pick<DynamoDBDocumentClient, "send">;
	tableName: string;
	now: () => Date;
}): MetaEpubEnrollment {
	const table = defineDynamoTable({
		client: deps.client,
		tableName: deps.tableName,
		schema: z.object({ pk: z.string(), expiresAt: z.number(), enrolled: z.boolean() }),
	});
	const nowSeconds = () => Math.floor(deps.now().getTime() / 1000);
	return {
		async active(id) {
			const row = await table.get(landingKey(id), { consistentRead: true });
			if (!row) return undefined;
			return row.enrolled && row.expiresAt > nowSeconds();
		},
		async enroll({ id, expiresAt }) {
			const now = nowSeconds();
			if (expiresAt <= now || expiresAt > now + META_EPUB_ENROLLMENT_SECONDS) return false;
			const outcome = await writeIfCondition(() => table.put({
				Item: { ...landingKey(id), expiresAt, enrolled: true, PageView: true },
				ConditionExpression: "attribute_not_exists(pk)",
			}));
			return outcome.kind === "written";
		},
		async claim(input) {
			const { id, eventName, now } = input;
			if (input.viewId !== undefined) {
				// Keep one TTL row per render so repeat visits cannot grow the
				// landing row. Revocation and a new claim must be mutually exclusive.
				const viewId = z.uuid().parse(input.viewId);
				const { expiresAt } = input;
				const outcome = await transactIfConditions(() => deps.client.send(new TransactWriteCommand({
					TransactItems: [
						{ ConditionCheck: {
							TableName: deps.tableName,
							Key: landingKey(id),
							ConditionExpression: "enrolled = :yes AND #first = :yes AND expiresAt > :now AND expiresAt = :expiry",
							ExpressionAttributeNames: { "#first": "PageView" },
							ExpressionAttributeValues: { ":yes": true, ":now": now, ":expiry": expiresAt },
						} },
						{ Put: {
							TableName: deps.tableName,
							Item: { pk: `meta-epub-view#${id}#${viewId}`, expiresAt },
							ConditionExpression: "attribute_not_exists(pk)",
						} },
					],
				})));
				return outcome.kind === "written";
			}
			const outcome = await writeIfCondition(() => table.update({
				Key: landingKey(id),
				UpdateExpression: "SET #event = :yes",
				ConditionExpression: "enrolled = :yes AND expiresAt > :now AND attribute_not_exists(#event)",
				ExpressionAttributeNames: { "#event": eventName },
				ExpressionAttributeValues: { ":yes": true, ":now": now },
			}));
			return outcome.kind === "written";
		},
		async revoke(id) {
			await table.update({
				Key: landingKey(id),
				UpdateExpression: "SET enrolled = :no, expiresAt = if_not_exists(expiresAt, :expiry)",
				ExpressionAttributeValues: { ":no": false, ":expiry": nowSeconds() + META_EPUB_ENROLLMENT_SECONDS },
			});
		},
	};
}
