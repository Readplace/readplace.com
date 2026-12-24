import assert from "node:assert";
import {
	type DynamoDBDocumentClient,
	defineDynamoTable,
	transactWithConflictRetry,
	writeIfCondition,
} from "@packages/storage-client";
import { z } from "zod";
import {
	allowanceNotice,
	fixedWindowRetryAfterSeconds,
	fixedWindowStartSeconds,
} from "@packages/domain/rate-limit";
import type { RateLimitDecision, RateLimitRule } from "@packages/domain/rate-limit";
import type {
	ClaimRateLimitUnits,
	ConsumeRateLimit,
	ConsumeRateLimitOnce,
} from "@packages/provider-contracts/rate-limit";

const RateLimitRow = z.object({
	pk: z.string(),
	count: z.number().int(),
});

const ClaimRow = z.object({ pk: z.string() });

const MAX_CLAIM_ATTEMPTS = 6;
const CLAIM_LIFETIME_SECONDS = 48 * 3600;

/**
 * Distributed fixed-window counter. One conditional `ADD` per request against
 * a row keyed by `(bucket, key, windowStart)`; the condition fails once the
 * counter reaches the limit, so exactly `rule.limit` requests succeed per
 * window regardless of how many Lambda instances serve them concurrently.
 */
export function initDynamoDbRateLimit(deps: {
	client: Pick<DynamoDBDocumentClient, "send">;
	tableName: string;
	now: () => Date;
	delay: (milliseconds: number) => Promise<void>;
}): {
	consumeRateLimit: ConsumeRateLimit;
	consumeRateLimitOnce: ConsumeRateLimitOnce;
	claimRateLimitUnits: ClaimRateLimitUnits;
} {
	const table = defineDynamoTable({
		client: deps.client,
		tableName: deps.tableName,
		schema: RateLimitRow,
	});
	const claims = defineDynamoTable({
		client: deps.client,
		tableName: deps.tableName,
		schema: ClaimRow,
	});

	const countOne = (params: { bucket: string; key: string; rule: RateLimitRule; nowMs: number }) => {
		const { bucket, key, rule, nowMs } = params;
		const windowStartSeconds = fixedWindowStartSeconds({
			nowMs,
			windowSeconds: rule.windowSeconds,
		});
		return {
			Key: { pk: `${bucket}#${key}#${windowStartSeconds}` },
			UpdateExpression:
				"ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expiresAt)",
			ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
			ExpressionAttributeNames: { "#count": "count" },
			ExpressionAttributeValues: {
				":one": 1,
				":limit": rule.limit,
				// TTL one extra window past the row's own window end: DynamoDB TTL
				// deletion lags by design, and an early delete would reset a live
				// counter mid-window.
				":expiresAt": windowStartSeconds + 2 * rule.windowSeconds,
			},
		};
	};

	const refusedUntilNextWindow = (params: { rule: RateLimitRule; nowMs: number }): RateLimitDecision => ({
		allowed: false,
		retryAfterSeconds: fixedWindowRetryAfterSeconds({
			nowMs: params.nowMs,
			windowSeconds: params.rule.windowSeconds,
		}),
	});

	const consumeRateLimit: ConsumeRateLimit = async ({ bucket, key, rule }) => {
		const nowMs = deps.now().getTime();
		const outcome = await writeIfCondition(() => table.update(countOne({ bucket, key, rule, nowMs })));
		if (outcome.kind === "condition-failed") return refusedUntilNextWindow({ rule, nowMs });
		return { allowed: true };
	};

	const consumeRateLimitOnce: ConsumeRateLimitOnce = async ({ bucket, key, rule, claimId }) => {
		const claimKey = { pk: `${bucket}-claim#${key}#${claimId}` };
		if (await claims.get(claimKey, { consistentRead: true })) return { allowed: true };

		const nowMs = deps.now().getTime();
		const outcome = await transactWithConflictRetry<RateLimitDecision>({
			client: deps.client,
			delay: deps.delay,
			maxAttempts: MAX_CLAIM_ATTEMPTS,
			input: {
				TransactItems: [
					{
						Put: {
							TableName: deps.tableName,
							Item: { ...claimKey, expiresAt: Math.floor(nowMs / 1000) + CLAIM_LIFETIME_SECONDS },
							ConditionExpression: "attribute_not_exists(pk)",
						},
					},
					{ Update: { TableName: deps.tableName, ...countOne({ bucket, key, rule, nowMs }) } },
				],
			},
			onCancelled: async (reasons) => {
				const [claim, counter] = reasons.map((reason) => reason.Code);
				if (claim === "ConditionalCheckFailed") return { handled: true, value: { allowed: true } };
				if (claim !== "TransactionConflict" && counter === "ConditionalCheckFailed") {
					return { handled: true, value: refusedUntilNextWindow({ rule, nowMs }) };
				}
				return { handled: false };
			},
		});
		return outcome.kind === "written" ? { allowed: true } : outcome.value;
	};

	const claimRateLimitUnits: ClaimRateLimitUnits = async (input) => {
		const { bucket, key, requested, rule } = input;
		const nowMs = deps.now().getTime();
		const windowStartSeconds = fixedWindowStartSeconds({
			nowMs,
			windowSeconds: rule.windowSeconds,
		});
		const rowKey = { pk: `${bucket}#${key}#${windowStartSeconds}` };
		if (input.preview) {
			const row = await table.get(rowKey, { consistentRead: true });
			const used = row?.count ?? 0;
			const granted = Math.max(0, Math.min(requested, rule.limit - used));
			const retryAfterSeconds = fixedWindowRetryAfterSeconds({ nowMs, windowSeconds: rule.windowSeconds });
			return {
				granted,
				...(requested > 0 ? allowanceNotice({ rule, count: used + granted, windowStartSeconds }) : {}),
				charge: { rule, windowStartSeconds, retryAfterSeconds },
				retryAfterSeconds: granted < requested ? retryAfterSeconds : undefined,
			};
		}
		let count = rule.limit;
		let granted = 0;
		let asked = Math.min(requested, rule.limit);
		while (asked > 0) {
			const units = asked;
			const outcome = await writeIfCondition(() =>
				table.update({
					Key: rowKey,
					ReturnValues: "ALL_NEW",
					UpdateExpression:
						"ADD #count :units SET expiresAt = if_not_exists(expiresAt, :expiresAt)",
					ConditionExpression: "attribute_not_exists(#count) OR #count <= :ceiling",
					ExpressionAttributeNames: { "#count": "count" },
					ExpressionAttributeValues: {
						":units": units,
						":ceiling": rule.limit - units,
						":expiresAt": windowStartSeconds + 2 * rule.windowSeconds,
					},
				}),
			);
			if (outcome.kind === "written") {
				assert(outcome.result.Attributes, "ALL_NEW returns the counter from this claim");
				count = outcome.result.Attributes.count;
				granted = units;
				break;
			}
			// A rejected single unit leaves no smaller grant to look up.
			if (units === 1) break;
			const row = await table.get(rowKey, { consistentRead: true });
			assert(row, "a refused claim leaves a counter row in the window");
			asked = Math.min(units, rule.limit - row.count);
		}
		return {
			...(requested > 0 ? allowanceNotice({ rule, count, windowStartSeconds }) : {}),
			granted,
			retryAfterSeconds:
				granted < requested
					? fixedWindowRetryAfterSeconds({ nowMs, windowSeconds: rule.windowSeconds })
					: undefined,
		};
	};

	return { consumeRateLimit, consumeRateLimitOnce, claimRateLimitUnits };
}
