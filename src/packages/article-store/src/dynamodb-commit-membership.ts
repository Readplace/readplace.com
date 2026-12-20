import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import type { UserId } from "@packages/domain/user";
import { type DailySaveCharge, DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { type DynamoDBDocumentClient, TransactionCanceledException, TransactWriteCommand } from "@packages/storage-client";

type Writes = NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]>;

export function initCommitMembership(deps: {
	client: Pick<DynamoDBDocumentClient, "send">;
	rateLimitsTableName?: string;
}) {
	return async (writes: Writes, userId: UserId, charge?: DailySaveCharge) => {
		if (!charge) {
			await deps.client.send(new TransactWriteCommand({ TransactItems: writes }));
			return;
		}
		assert(deps.rateLimitsTableName, "a metered save requires the rate limit table");
		const { rule, windowStartSeconds } = charge;
		const counter = { Update: {
			TableName: deps.rateLimitsTableName,
			Key: { pk: `daily-saves#${userId}#${windowStartSeconds}` },
			ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
			UpdateExpression: "ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expiresAt)",
			ExpressionAttributeNames: { "#count": "count" },
			ExpressionAttributeValues: { ":one": 1, ":limit": rule.limit, ":expiresAt": windowStartSeconds + 2 * rule.windowSeconds },
		} };
		for (let attempt = 0; ; attempt++) {
			try {
				await deps.client.send(new TransactWriteCommand({ TransactItems: [...writes, counter] }));
				return;
			} catch (error) {
				if (!(error instanceof TransactionCanceledException)) throw error;
				const reasons = error.CancellationReasons;
				const code = reasons?.[writes.length]?.Code;
				if (code === "TransactionConflict" && attempt < 6) {
					await delay(5 * 2 ** attempt);
					continue;
				}
				if (code === "ConditionalCheckFailed" && reasons?.slice(0, writes.length).every(reason => reason.Code === "None")) {
					throw new DailySaveLimitExceeded(charge.retryAfterSeconds);
				}
				throw error;
			}
		}
	};
}
