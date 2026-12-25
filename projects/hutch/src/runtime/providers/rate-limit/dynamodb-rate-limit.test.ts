import assert from "node:assert/strict";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
	TransactWriteCommand,
	TransactionCanceledException,
} from "@packages/storage-client";
import { initDynamoDbRateLimit } from "./dynamodb-rate-limit";

function createFakeClient(
	impl: (command: unknown) => Record<string, unknown>,
): Pick<DynamoDBDocumentClient, "send"> {
	return {
		send: async (command) => impl(command),
	};
}

interface CapturedUpdate {
	input: {
		TableName?: string;
		Key?: Record<string, unknown>;
		UpdateExpression?: string;
		ReturnValues?: string;
		ConditionExpression?: string;
		ExpressionAttributeValues?: Record<string, unknown>;
	};
}

const TABLE = "test-rate-limits";
const HOUR_RULE = { limit: 30, windowSeconds: 3600 };
// 02:00:00 UTC + 600s → window start 7200, window end 10800.
const midWindowNow = () => new Date(7_800_000);

describe("initDynamoDbRateLimit", () => {
	it("increments the (bucket, key, window) counter with a below-limit condition and TTL", async () => {
		let received: unknown;
		const { consumeRateLimit } = initDynamoDbRateLimit({
			client: createFakeClient((command) => {
				received = command;
				return {};
			}),
			tableName: TABLE,
			now: midWindowNow,
			delay: async () => {},
		});

		const decision = await consumeRateLimit({
			bucket: "view-crawl",
			key: "203.0.113.9",
			rule: HOUR_RULE,
		});

		assert.deepEqual(decision, { allowed: true });
		const command = received as CapturedUpdate;
		assert.equal(command.input.TableName, TABLE);
		assert.deepEqual(command.input.Key, { pk: "view-crawl#203.0.113.9#7200" });
		expect(command.input.UpdateExpression).toContain("ADD #count :one");
		expect(command.input.ConditionExpression).toContain("#count < :limit");
		expect(command.input.ConditionExpression).toContain(
			"attribute_not_exists(#count)",
		);
		expect(command.input.ExpressionAttributeValues?.[":limit"]).toBe(30);
		expect(command.input.ExpressionAttributeValues?.[":expiresAt"]).toBe(
			7200 + 2 * 3600,
		);
	});

	it("denies with seconds until the window resets when the condition fails", async () => {
		const { consumeRateLimit } = initDynamoDbRateLimit({
			client: createFakeClient(() => {
				throw new ConditionalCheckFailedException({
					$metadata: {},
					message: "condition failed",
				});
			}),
			tableName: TABLE,
			now: midWindowNow,
			delay: async () => {},
		});

		const decision = await consumeRateLimit({
			bucket: "login",
			key: "203.0.113.9",
			rule: HOUR_RULE,
		});

		assert.deepEqual(decision, { allowed: false, retryAfterSeconds: 3000 });
	});

	it("rethrows non-conditional errors", async () => {
		const { consumeRateLimit } = initDynamoDbRateLimit({
			client: createFakeClient(() => {
				throw new Error("throttled");
			}),
			tableName: TABLE,
			now: midWindowNow,
			delay: async () => {},
		});

		await expect(
			consumeRateLimit({ bucket: "login", key: "203.0.113.9", rule: HOUR_RULE }),
		).rejects.toThrow("throttled");
	});
});

describe("initDynamoDbRateLimit claimRateLimitUnits", () => {
	const DAY_RULE = { limit: 28, windowSeconds: 86_400 };
	// 00:10:00 UTC on day 1 → window start 86400, 85800s to the window end.
	const dayNow = () => new Date(87_000_000);

	function conditionFailed(): never {
		throw new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" });
	}

	function initWithStoredCount(stored: { count: number }) {
		const sent: { name: string; input: CapturedUpdate["input"] & { ConsistentRead?: boolean } }[] = [];
		const { claimRateLimitUnits } = initDynamoDbRateLimit({
			client: createFakeClient((command) => {
				const { constructor: commandClass, input } = command as { constructor: { name: string }; input: CapturedUpdate["input"] & { ConsistentRead?: boolean } };
				sent.push({ name: commandClass.name, input });
				if (commandClass.name === "GetCommand") {
					return { Item: { ...input.Key, count: stored.count } };
				}
				const values = input.ExpressionAttributeValues ?? {};
				const units = Number(values[":units"]);
				if (stored.count > Number(values[":ceiling"])) conditionFailed();
				stored.count += units;
				return input.ReturnValues === "ALL_NEW" ? { Attributes: { ...input.Key, count: stored.count } } : {};
			}),
			tableName: TABLE,
			now: dayNow,
			delay: async () => {},
		});
		return { claimRateLimitUnits, sent };
	}

	it("previews the remaining capacity without reserving any saves", async () => {
		const stored = { count: 27 };
		const { claimRateLimitUnits, sent } = initWithStoredCount(stored);
		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 5, rule: DAY_RULE, preview: true });
		expect(claim).toEqual({
			granted: 1, retryAfterSeconds: 85_800,
			charge: { rule: DAY_RULE, windowStartSeconds: 86_400, retryAfterSeconds: 85_800 },
			notice: { remaining: 0, resetsAt: "1970-01-03T00:00:00.000Z" },
		});
		expect(sent).toMatchObject([{ name: "GetCommand", input: { Key: { pk: "daily-saves#user-1#86400" }, ConsistentRead: true } }]);
	});

	it("does not issue a low allowance notice for a zero-unit preview", async () => {
		const { claimRateLimitUnits } = initWithStoredCount({ count: 28 });
		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 0, rule: DAY_RULE, preview: true });
		expect(claim.notice).toBeUndefined();
	});

	it("previews an empty day without writing a counter", async () => {
		const { claimRateLimitUnits } = initDynamoDbRateLimit({ client: createFakeClient(() => ({})), tableName: TABLE, now: dayNow, delay: async () => {} });
		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 1, rule: DAY_RULE, preview: true });
		expect(claim.granted).toBe(1);
		expect(claim.retryAfterSeconds).toBeUndefined();
	});

	it("adds every requested unit in one conditional write when they fit", async () => {
		const { claimRateLimitUnits, sent } = initWithStoredCount({ count: 0 });

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 5, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 5, retryAfterSeconds: undefined });
		assert.equal(sent.length, 1);
		const [update] = sent;
		assert.equal(update.input.TableName, TABLE);
		assert.deepEqual(update.input.Key, { pk: "daily-saves#user-1#86400" });
		expect(update.input.UpdateExpression).toContain("ADD #count :units");
		expect(update.input.ConditionExpression).toContain("attribute_not_exists(#count)");
		expect(update.input.ConditionExpression).toContain("#count <= :ceiling");
		expect(update.input.ExpressionAttributeValues?.[":ceiling"]).toBe(23);
		expect(update.input.ExpressionAttributeValues?.[":expiresAt"]).toBe(86_400 + 2 * 86_400);
	});

	it("grants the remainder after reading the count when the full request does not fit", async () => {
		const stored = { count: 25 };
		const { claimRateLimitUnits, sent } = initWithStoredCount(stored);

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 5, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 3, retryAfterSeconds: 85_800, notice: { remaining: 0, resetsAt: "1970-01-03T00:00:00.000Z" } });
		assert.equal(stored.count, 28);
		const read = sent.find((command) => command.name === "GetCommand");
		assert.equal(read?.input.ConsistentRead, true);
		assert.deepEqual(read?.input.Key, { pk: "daily-saves#user-1#86400" });
	});

	it("reports an exhausted MCP window from a single failed write without reading the counter again", async () => {
		const { claimRateLimitUnits, sent } = initWithStoredCount({ count: 269 });
		const claim = await claimRateLimitUnits({
			bucket: "mcp-call", key: "user-1", requested: 1, rule: { ...DAY_RULE, limit: 269 },
		});

		assert.deepEqual(claim, { granted: 0, retryAfterSeconds: 85_800, notice: { remaining: 0, resetsAt: "1970-01-03T00:00:00.000Z" } });
		assert.deepEqual(sent.map(command => command.name), ["UpdateCommand"]);
		assert.deepEqual(sent[0].input.Key, { pk: "mcp-call#user-1#86400" });
	});

	it("grants nothing and writes nothing more from a spent window", async () => {
		const stored = { count: 28 };
		const { claimRateLimitUnits, sent } = initWithStoredCount(stored);

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 2, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 0, retryAfterSeconds: 85_800, notice: { remaining: 0, resetsAt: "1970-01-03T00:00:00.000Z" } });
		assert.equal(stored.count, 28);
		assert.equal(sent.filter((command) => command.name === "UpdateCommand").length, 1);
	});

	it("asks for no more than the limit when the request exceeds it", async () => {
		const stored = { count: 0 };
		const { claimRateLimitUnits } = initWithStoredCount(stored);

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 30, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 28, retryAfterSeconds: 85_800, notice: { remaining: 0, resetsAt: "1970-01-03T00:00:00.000Z" } });
		assert.equal(stored.count, 28);
	});

	it("sends nothing when no units are requested", async () => {
		const { claimRateLimitUnits, sent } = initWithStoredCount({ count: 0 });

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 0, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 0, retryAfterSeconds: undefined });
		assert.equal(sent.length, 0);
	});
});

describe("initDynamoDbRateLimit consumeRateLimitOnce", () => {
	const DAY = { limit: 9, windowSeconds: 86_400 };
	const book = { bucket: "book-upload", key: "reader-1", rule: DAY, claimId: "upload-1" } as const;
	const CLAIM_KEY = "book-upload-claim#reader-1#upload-1";
	const noon = new Date("2026-11-13T12:00:00.000Z");
	const noonSeconds = noon.getTime() / 1000;
	const midnightSeconds = noonSeconds - 12 * 3600;

	function cancelledBecause(codes: string[]): TransactionCanceledException {
		return new TransactionCanceledException({
			message: "Transaction cancelled",
			$metadata: {},
			CancellationReasons: codes.map((Code) => ({ Code })),
		});
	}

	function limiterOver(params: { claimExists?: true; answers: (TransactionCanceledException | Error | "written")[]; now?: () => Date }) {
		const reads: unknown[] = [];
		const transactions: TransactWriteCommand["input"][] = [];
		const delays: number[] = [];
		const answers = [...params.answers];
		const { consumeRateLimitOnce } = initDynamoDbRateLimit({
			client: createFakeClient((command) => {
				if (!(command instanceof TransactWriteCommand)) {
					reads.push((command as CapturedUpdate).input);
					return params.claimExists ? { Item: { pk: CLAIM_KEY } } : {};
				}
				transactions.push(command.input);
				const answer = answers.shift();
				assert(answer, "the test must answer every transaction");
				if (answer !== "written") throw answer;
				return {};
			}),
			tableName: TABLE,
			now: params.now ?? (() => noon),
			delay: async (milliseconds) => {
				delays.push(milliseconds);
			},
		});
		return { consumeRateLimitOnce, reads, transactions, delays };
	}

	it("counts and claims in one transaction", async () => {
		const { consumeRateLimitOnce, reads, transactions } = limiterOver({ answers: ["written"] });

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });

		assert.deepEqual(reads, [{ TableName: TABLE, Key: { pk: CLAIM_KEY }, ConsistentRead: true }]);
		assert.deepEqual(transactions, [
			{
				TransactItems: [
					{
						Put: {
							TableName: TABLE,
							Item: { pk: CLAIM_KEY, expiresAt: noonSeconds + 48 * 3600 },
							ConditionExpression: "attribute_not_exists(pk)",
						},
					},
					{
						Update: {
							TableName: TABLE,
							Key: { pk: `book-upload#reader-1#${midnightSeconds}` },
							UpdateExpression: "ADD #count :one SET expiresAt = if_not_exists(expiresAt, :expiresAt)",
							ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
							ExpressionAttributeNames: { "#count": "count" },
							ExpressionAttributeValues: { ":one": 1, ":limit": 9, ":expiresAt": midnightSeconds + 2 * 86_400 },
						},
					},
				],
			},
		]);
	});

	it("writes no claim when the limit refuses", async () => {
		const { consumeRateLimitOnce, transactions } = limiterOver({
			answers: [cancelledBecause(["None", "ConditionalCheckFailed"])],
		});

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: false, retryAfterSeconds: 12 * 3600 });

		assert.equal(transactions.length, 1);
	});

	it("allows a claim that exists without counting it", async () => {
		const { consumeRateLimitOnce, transactions } = limiterOver({ claimExists: true, answers: [] });

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });

		assert.deepEqual(transactions, []);
	});

	it("allows a claim another confirm wrote after the read, even when the limit is now reached", async () => {
		const { consumeRateLimitOnce } = limiterOver({
			answers: [cancelledBecause(["ConditionalCheckFailed", "ConditionalCheckFailed"])],
		});

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });
	});

	it("allows a claim another confirm wrote after the read, when the limit still has room", async () => {
		const { consumeRateLimitOnce, transactions } = limiterOver({
			answers: [cancelledBecause(["ConditionalCheckFailed", "None"])],
		});

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });

		assert.equal(transactions.length, 1);
	});

	it("still knows the claim in the next window", async () => {
		const nextDay = new Date(noon.getTime() + 86_400_000);
		const { consumeRateLimitOnce, reads, transactions } = limiterOver({ claimExists: true, answers: [], now: () => nextDay });

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });

		assert.deepEqual(reads, [{ TableName: TABLE, Key: { pk: CLAIM_KEY }, ConsistentRead: true }]);
		assert.deepEqual(transactions, []);
	});

	it("tries again when two transactions conflict", async () => {
		const { consumeRateLimitOnce, transactions, delays } = limiterOver({
			answers: [
				cancelledBecause(["TransactionConflict", "None"]),
				cancelledBecause(["None", "TransactionConflict"]),
				cancelledBecause(["TransactionConflict", "ConditionalCheckFailed"]),
				"written",
			],
		});

		assert.deepEqual(await consumeRateLimitOnce(book), { allowed: true });

		assert.equal(transactions.length, 4);
		assert.equal(delays.length, 3);
		assert(delays.every((milliseconds, index) => milliseconds >= 0 && milliseconds <= 50 * 2 ** index));
	});

	it("gives up after six conflicts", async () => {
		const conflict = cancelledBecause(["None", "TransactionConflict"]);
		const { consumeRateLimitOnce, transactions } = limiterOver({ answers: Array.from({ length: 6 }, () => conflict) });

		await assert.rejects(consumeRateLimitOnce(book), conflict);

		assert.equal(transactions.length, 6);
	});

	it.each([
		{ shape: "a cancellation for another reason", error: cancelledBecause(["None", "ThrottlingError"]) },
		{ shape: "a cancellation that gives no reasons", error: new TransactionCanceledException({ message: "cancelled", $metadata: {} }) },
		{ shape: "any other failure", error: new Error("socket reset") },
	])("passes on $shape", async ({ error }) => {
		const { consumeRateLimitOnce } = limiterOver({ answers: [error] });

		await assert.rejects(consumeRateLimitOnce(book), (raised) => raised === error);
	});
});
