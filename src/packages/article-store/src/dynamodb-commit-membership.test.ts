import { UserIdSchema } from "@packages/domain/user";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { TransactionCanceledException } from "@packages/storage-client";
import { initCommitMembership } from "./dynamodb-commit-membership";

const userId = UserIdSchema.parse("reader");
const charge = { rule: { limit: 28, windowSeconds: 86_400 }, windowStartSeconds: 86_400, retryAfterSeconds: 3600 };
const write = { Put: { TableName: "saves", Item: { userId, url: "example.org" } } };
const cancelled = (...codes: string[]) => new TransactionCanceledException({
	$metadata: {}, message: "cancelled", CancellationReasons: codes.map(Code => ({ Code })),
});

describe("daily limits at membership commit", () => {
	it("adds the charge to the same transaction for a new membership", async () => {
		const send = jest.fn().mockResolvedValue({});
		const commit = initCommitMembership({ client: { send }, rateLimitsTableName: "limits" });
		await commit([write], userId, charge);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(expect.objectContaining({ input: { TransactItems: [write, {
			Update: {
				TableName: "limits", Key: { pk: "daily-saves#reader#86400" },
				ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
				UpdateExpression: "ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expiresAt)",
				ExpressionAttributeNames: { "#count": "count" },
				ExpressionAttributeValues: { ":one": 1, ":limit": 28, ":expiresAt": 259200 },
			},
		}] } }));
	});

	it("checks the membership again if another request saved the same URL and took the last slot", async () => {
		const race = cancelled("ConditionalCheckFailed", "ConditionalCheckFailed");
		const send = jest.fn().mockRejectedValue(race);
		const commit = initCommitMembership({ client: { send }, rateLimitsTableName: "limits" });
		await expect(commit([write], userId, charge)).rejects.toBe(race);
	});

	it("retries counter contention and reports a lost last slot to the caller", async () => {
		const send = jest.fn().mockRejectedValueOnce(cancelled("None", "TransactionConflict"))
			.mockRejectedValueOnce(cancelled("None", "ConditionalCheckFailed"));
		const commit = initCommitMembership({ client: { send }, rateLimitsTableName: "limits" });
		await expect(commit([write], userId, charge)).rejects.toEqual(new DailySaveLimitExceeded(3600));
		expect(send).toHaveBeenCalledTimes(2);
	});

	it.each([new Error("offline"), new TransactionCanceledException({ $metadata: {}, message: "unknown" }), cancelled("None", "ValidationError")])("preserves storage errors", async error => {
		const send = jest.fn().mockRejectedValue(error);
		const commit = initCommitMembership({ client: { send }, rateLimitsTableName: "limits" });
		await expect(commit([write], userId, charge)).rejects.toBe(error);
	});

	it("bounds retries under persistent contention", async () => {
		const conflict = cancelled("None", "TransactionConflict");
		const send = jest.fn().mockRejectedValue(conflict);
		const commit = initCommitMembership({ client: { send }, rateLimitsTableName: "limits" });
		await expect(commit([write], userId, charge)).rejects.toBe(conflict);
		expect(send).toHaveBeenCalledTimes(7);
	});

	it("requires a configured counter for a metered write", async () => {
		const commit = initCommitMembership({ client: { send: jest.fn() } });
		await expect(commit([write], userId, charge)).rejects.toThrow("rate limit table");
	});
});
