import assert from "node:assert/strict";
import {
	ConditionalCheckFailedException,
	TransactionCanceledException,
} from "./index";
import { isTransactionConflict, transactIfConditions, transactWithConflictRetry, writeIfCondition } from "./conditional-write";
import type { DynamoDBDocumentClient } from "./define-table";

describe("writeIfCondition", () => {
	it("returns the write's result when the write succeeds", async () => {
		const outcome = await writeIfCondition(async () => ({ Attributes: { count: 3 } }));

		assert.deepEqual(outcome, { kind: "written", result: { Attributes: { count: 3 } } });
	});

	it("returns condition-failed with the old item when the condition fails", async () => {
		const error = new ConditionalCheckFailedException({
			message: "The conditional request failed",
			$metadata: {},
			Item: { purgedAt: { S: "2026-11-01T00:00:00.000Z" } },
		});

		const outcome = await writeIfCondition(async () => {
			throw error;
		});

		assert.ok(outcome.kind === "condition-failed");
		assert.deepEqual(outcome.oldItem, { purgedAt: { S: "2026-11-01T00:00:00.000Z" } });
		expect(outcome.error).toBe(error);
	});

	it("returns condition-failed with no old item when the exception carries none", async () => {
		const outcome = await writeIfCondition(async () => {
			throw new ConditionalCheckFailedException({
				message: "The conditional request failed",
				$metadata: {},
			});
		});

		assert.ok(outcome.kind === "condition-failed");
		assert.equal(outcome.oldItem, undefined);
	});

	it("rethrows any other error unchanged", async () => {
		const error = new TransactionCanceledException({
			message: "Transaction cancelled",
			$metadata: {},
			CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
		});

		await expect(
			writeIfCondition(async () => {
				throw error;
			}),
		).rejects.toBe(error);
	});
});

describe("transactIfConditions", () => {
	it("returns written when the transaction succeeds", async () => {
		const outcome = await transactIfConditions(async () => ({}));

		assert.deepEqual(outcome, { kind: "written" });
	});

	it("returns condition-failed when a cancellation reason is a failed condition", async () => {
		const outcome = await transactIfConditions(async () => {
			throw new TransactionCanceledException({
				message: "Transaction cancelled",
				$metadata: {},
				CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
			});
		});

		assert.deepEqual(outcome, { kind: "condition-failed" });
	});

	it("rethrows a cancellation whose reasons hold no failed condition", async () => {
		const error = new TransactionCanceledException({
			message: "Transaction cancelled",
			$metadata: {},
			CancellationReasons: [{ Code: "TransactionConflict" }],
		});

		await expect(
			transactIfConditions(async () => {
				throw error;
			}),
		).rejects.toBe(error);
	});

	it("rethrows a cancellation that carries no reasons", async () => {
		const error = new TransactionCanceledException({
			message: "Transaction cancelled",
			$metadata: {},
		});

		await expect(
			transactIfConditions(async () => {
				throw error;
			}),
		).rejects.toBe(error);
	});

	it("rethrows a plain conditional-check exception, which a transaction never throws", async () => {
		const error = new ConditionalCheckFailedException({
			message: "The conditional request failed",
			$metadata: {},
		});

		await expect(
			transactIfConditions(async () => {
				throw error;
			}),
		).rejects.toBe(error);
	});

	it("rethrows any other error", async () => {
		const error = new Error("throttled");

		await expect(
			transactIfConditions(async () => {
				throw error;
			}),
		).rejects.toBe(error);
	});
});

type SendFn = DynamoDBDocumentClient["send"];

function clientAnswering(answers: readonly (Error | undefined)[]): {
	client: Pick<DynamoDBDocumentClient, "send">;
	sent: { name: string; input: unknown }[];
} {
	const sent: { name: string; input: unknown }[] = [];
	const send: SendFn = (async (command: { constructor: { name: string }; input: unknown }) => {
		const answer = answers[sent.length];
		sent.push({ name: command.constructor.name, input: command.input });
		if (answer) throw answer;
		return {};
	}) as SendFn;
	return { client: { send }, sent };
}

function cancelled(codes: readonly string[] | undefined): TransactionCanceledException {
	return new TransactionCanceledException({
		message: "Transaction cancelled",
		$metadata: {},
		...(codes ? { CancellationReasons: codes.map((Code) => ({ Code })) } : {}),
	});
}

describe("isTransactionConflict", () => {
	it("recognizes a transaction cancelled solely by competing writes", () => {
		assert.equal(isTransactionConflict(cancelled(["None", "TransactionConflict"])), true);
		assert.equal(isTransactionConflict(cancelled(["TransactionConflict", "ValidationError"])), false);
		assert.equal(isTransactionConflict(cancelled(["ConditionalCheckFailed"])), false);
		assert.equal(isTransactionConflict(cancelled(undefined)), false);
		assert.equal(isTransactionConflict(new Error("unrelated")), false);
	});
});

const INPUT = { TransactItems: [{ ConditionCheck: { TableName: "t", Key: { pk: "a" }, ConditionExpression: "attribute_exists(pk)" } }] };

describe("transactWithConflictRetry", () => {
	const notHandled = async () => ({ handled: false as const });

	it("sends the transaction once and returns written when it succeeds", async () => {
		const { client, sent } = clientAnswering([undefined]);
		const delays: number[] = [];

		const outcome = await transactWithConflictRetry({
			client,
			delay: async (ms) => {
				delays.push(ms);
			},
			maxAttempts: 3,
			input: INPUT,
			onCancelled: notHandled,
		});

		assert.deepEqual(outcome, { kind: "written" });
		assert.deepEqual(sent, [{ name: "TransactWriteCommand", input: INPUT }]);
		assert.deepEqual(delays, []);
	});

	it("returns the decision when the caller handles the cancellation, passing it the full reasons", async () => {
		const error = new TransactionCanceledException({
			message: "Transaction cancelled",
			$metadata: {},
			CancellationReasons: [{ Code: "ConditionalCheckFailed", Item: { state: { S: "started" } } }, { Code: "None" }],
		});
		const { client, sent } = clientAnswering([error]);
		const seen: unknown[] = [];

		const outcome = await transactWithConflictRetry({
			client,
			delay: async () => {},
			maxAttempts: 3,
			input: INPUT,
			onCancelled: async (reasons) => {
				seen.push(reasons);
				return { handled: true, value: "closed" };
			},
		});

		assert.deepEqual(outcome, { kind: "decided", value: "closed" });
		assert.deepEqual(seen, [[{ Code: "ConditionalCheckFailed", Item: { state: { S: "started" } } }, { Code: "None" }]]);
		assert.equal(sent.length, 1);
	});

	it("retries a transaction conflict with jittered backoff until it succeeds", async () => {
		const { client, sent } = clientAnswering([cancelled(["TransactionConflict"]), cancelled(["None", "TransactionConflict"]), undefined]);
		const delays: number[] = [];

		const outcome = await transactWithConflictRetry({
			client,
			delay: async (ms) => {
				delays.push(ms);
			},
			maxAttempts: 3,
			input: INPUT,
			onCancelled: notHandled,
		});

		assert.deepEqual(outcome, { kind: "written" });
		assert.equal(sent.length, 3);
		assert.equal(delays.length, 2);
		assert.ok(delays[0] !== undefined && delays[0] >= 0 && delays[0] < 50);
		assert.ok(delays[1] !== undefined && delays[1] >= 0 && delays[1] < 100);
	});

	it("rethrows the last conflict once the attempts run out", async () => {
		const last = cancelled(["TransactionConflict"]);
		const { client, sent } = clientAnswering([cancelled(["TransactionConflict"]), cancelled(["TransactionConflict"]), last]);

		await expect(
			transactWithConflictRetry({ client, delay: async () => {}, maxAttempts: 3, input: INPUT, onCancelled: notHandled }),
		).rejects.toBe(last);
		assert.equal(sent.length, 3);
	});

	it("rethrows a cancellation that is neither handled nor a conflict", async () => {
		const error = cancelled(["ThrottlingError"]);
		const { client, sent } = clientAnswering([error]);

		await expect(
			transactWithConflictRetry({ client, delay: async () => {}, maxAttempts: 3, input: INPUT, onCancelled: notHandled }),
		).rejects.toBe(error);
		assert.equal(sent.length, 1);
	});

	it("rethrows an error that is not a cancellation without asking the caller", async () => {
		const error = new Error("network down");
		const { client } = clientAnswering([error]);
		let asked = false;

		await expect(
			transactWithConflictRetry({
				client,
				delay: async () => {},
				maxAttempts: 3,
				input: INPUT,
				onCancelled: async () => {
					asked = true;
					return { handled: false };
				},
			}),
		).rejects.toBe(error);
		assert.equal(asked, false);
	});

	it("treats a cancellation without reasons as an empty list and rethrows it", async () => {
		const error = cancelled(undefined);
		const { client } = clientAnswering([error]);
		const seen: unknown[] = [];

		await expect(
			transactWithConflictRetry({
				client,
				delay: async () => {},
				maxAttempts: 3,
				input: INPUT,
				onCancelled: async (reasons) => {
					seen.push(reasons);
					return { handled: false };
				},
			}),
		).rejects.toBe(error);
		assert.deepEqual(seen, [[]]);
	});
});
