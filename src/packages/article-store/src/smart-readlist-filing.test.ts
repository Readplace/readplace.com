import assert from "node:assert/strict";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { AcceptedSmartFiling } from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { z } from "zod";
import { initCompleteSmartReadlistFiling, initFileSmartReadlistMatch } from "./smart-readlist-filing";
import { canonicalRemovalKey } from "./user-readlist-partition";

type Captured = { name: string; input: Record<string, unknown> };
type Responses = { TransactWriteCommand?: () => unknown; GetCommand?: (input: Record<string, unknown>) => unknown };

function fakeClient(responses: Responses, commands: Captured[]): DynamoDBDocumentClient {
	const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
		commands.push({ name: command.constructor.name, input: command.input });
		if (command.constructor.name === "GetCommand") return responses.GetCommand?.(command.input) ?? {};
		return responses.TransactWriteCommand?.() ?? {};
	};
	return { send } as unknown as DynamoDBDocumentClient;
}

const USER = UserIdSchema.parse("user-a");
const WORK = ReadlistSlugSchema.parse("work");
const URL = "https://example.com/post";
const KEY = "example.com/post";
const FILING: AcceptedSmartFiling = {
	revision: 4,
	requestedAt: new Date("2026-11-27T19:08:58.900Z"),
	rowSavedAt: new Date("2026-11-27T19:08:58.123Z"),
	sharedSavedAt: new Date("2026-11-27T19:08:59.500Z"),
};
const STORED_FILING = {
	revision: 4,
	requestedAt: "2026-11-27T19:08:58.900Z",
	rowSavedAt: "2026-11-27T19:08:58.123Z",
	sharedSavedAt: "2026-11-27T19:08:59.500Z",
};

const cancelled = (codes: string[] | undefined) => () => {
	throw new TransactionCanceledException({
		message: "cancelled",
		$metadata: {},
		CancellationReasons: codes?.map((Code) => ({ Code })),
	});
};

const TransactItems = z.array(z.record(z.string(), z.record(z.string(), z.unknown())));
function itemsOf(commands: Captured[]) {
	const transaction = commands.find((command) => command.name === "TransactWriteCommand");
	assert(transaction, "the store must have sent a TransactWriteCommand");
	return TransactItems.parse(transaction.input.TransactItems);
}

function fileMatch(responses: Responses, commands: Captured[] = []) {
	return initFileSmartReadlistMatch({ client: fakeClient(responses, commands), userArticlesTableName: "user-articles" })({
		userId: USER,
		readlist: WORK,
		url: URL,
		provenance: { kind: "web" },
		landsAs: { status: "unread" },
		filing: FILING,
	});
}

function complete(responses: Responses, commands: Captured[] = [], filing: AcceptedSmartFiling = FILING) {
	return initCompleteSmartReadlistFiling({
		client: fakeClient(responses, commands),
		articlesTableName: "articles",
		userArticlesTableName: "user-articles",
	})({ userId: USER, readlist: WORK, url: URL, filing });
}

const allRow = (extra: Record<string, unknown> = {}) => ({
	Item: { userId: USER, url: KEY, savedAt: "2026-11-27T19:08:58.123Z", ...extra },
});

describe("initFileSmartReadlistMatch", () => {
	it("checks the live rule, records the accepted filing on the All row under the removal check, and writes the readlist row in one transaction", async () => {
		const commands: Captured[] = [];

		assert.deepEqual(await fileMatch({}, commands), { outcome: "filed", filing: FILING });

		const [rule, all, readlistRow, removal, ...others] = itemsOf(commands);
		assert.deepEqual(rule?.ConditionCheck, {
			TableName: "user-articles",
			Key: { userId: USER, url: "readplace:queue-def/work" },
			ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(deletingAt) AND filingMode = :smart AND filingRuleRevision = :revision",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":smart": "smart", ":revision": 4 },
		});
		assert.deepEqual(all?.Update, {
			TableName: "user-articles",
			Key: { userId: USER, url: KEY },
			UpdateExpression: "SET #filing = :filing",
			ConditionExpression: "attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAt)",
			ExpressionAttributeNames: { "#filing": "smartFiling#work", "#removedAt": "readlistRemovedAt#work" },
			ExpressionAttributeValues: { ":filing": STORED_FILING, ":requestedAt": "2026-11-27T19:08:58Z" },
		});
		assert.deepEqual(readlistRow?.Update?.Key, { userId: `${USER}#queue/work`, url: KEY });
		assert.equal(readlistRow?.Update?.ConditionExpression, "attribute_not_exists(savedAt) OR savedAt < :savedAt");
		assert.deepEqual(readlistRow?.Update?.ExpressionAttributeValues, {
			":savedAt": "2026-11-27T19:08:58.123Z",
			":provenance": { kind: "web" },
			":unread": "unread",
		});
		assert.deepEqual(removal?.ConditionCheck, {
			TableName: "user-articles",
			Key: canonicalRemovalKey(`${USER}#queue/work`, KEY),
			ConditionExpression: "attribute_not_exists(removedAt) OR removedAt <= :requestedAt",
			ExpressionAttributeValues: { ":requestedAt": "2026-11-27T19:08:58.900Z" },
		});
		assert.deepEqual(others, []);
		assert.deepEqual(
			commands.map(({ name }) => name),
			["TransactWriteCommand"],
		);
	});

	it("answers smart-rule-changed when the definition check fails", async () => {
		assert.deepEqual(await fileMatch({ TransactWriteCommand: cancelled(["ConditionalCheckFailed", "None", "None"]) }), {
			outcome: "smart-rule-changed",
		});
	});

	it("tells a save gone from All from one the reader removed after the request", async () => {
		const failed = { TransactWriteCommand: cancelled(["None", "ConditionalCheckFailed", "None"]) };

		assert.deepEqual(await fileMatch({ ...failed, GetCommand: () => ({}) }), { outcome: "not-in-all" });
		assert.deepEqual(await fileMatch({ ...failed, GetCommand: () => allRow() }), { outcome: "removed-after-request" });
	});

	it("answers removed-after-request when only the readlist's own removal refuses, even over a filing it had accepted", async () => {
		assert.deepEqual(
			await fileMatch({
				TransactWriteCommand: cancelled(["None", "None", "None", "ConditionalCheckFailed"]),
				GetCommand: () => allRow({ "smartFiling#work": STORED_FILING }),
			}),
			{ outcome: "removed-after-request" },
		);
	});

	it("answers from the readlist row when the readlist's own removal refuses as well", async () => {
		assert.deepEqual(
			await fileMatch({
				TransactWriteCommand: cancelled(["None", "None", "ConditionalCheckFailed", "ConditionalCheckFailed"]),
				GetCommand: () => allRow({ "smartFiling#work": STORED_FILING }),
			}),
			{ outcome: "filed", filing: FILING },
		);
	});

	it("answers a lost readlist-row race with the accepted filing of the same membership, read consistently", async () => {
		const commands: Captured[] = [];
		const raced = { ...STORED_FILING, sharedSavedAt: "2026-11-27T19:08:59.400Z" };

		const result = await fileMatch(
			{
				TransactWriteCommand: cancelled(["None", "None", "ConditionalCheckFailed"]),
				GetCommand: () => allRow({ "smartFiling#work": raced }),
			},
			commands,
		);

		assert.deepEqual(result, {
			outcome: "filed",
			filing: { ...FILING, sharedSavedAt: new Date("2026-11-27T19:08:59.400Z") },
		});
		assert.deepEqual(commands[1]?.input, { TableName: "user-articles", Key: { userId: USER, url: KEY }, ConsistentRead: true });
	});

	it("answers newer-row-won when the readlist row belongs to another membership", async () => {
		const failed = { TransactWriteCommand: cancelled(["None", "None", "ConditionalCheckFailed"]) };

		assert.deepEqual(await fileMatch({ ...failed, GetCommand: () => allRow() }), { outcome: "newer-row-won" });
		assert.deepEqual(
			await fileMatch({ ...failed, GetCommand: () => allRow({ "smartFiling#work": { ...STORED_FILING, revision: 3 } }) }),
			{ outcome: "newer-row-won" },
		);
	});

	it("rethrows a cancellation that is not only a condition failure, and any other error", async () => {
		await assert.rejects(
			fileMatch({ TransactWriteCommand: cancelled(["None", "TransactionConflict", "ConditionalCheckFailed"]) }),
			TransactionCanceledException,
		);
		await assert.rejects(fileMatch({ TransactWriteCommand: cancelled(["None", "None", "None"]) }), TransactionCanceledException);
		await assert.rejects(fileMatch({ TransactWriteCommand: cancelled(undefined) }), TransactionCanceledException);
		await assert.rejects(
			fileMatch({
				TransactWriteCommand: () => {
					throw new Error("AccessDeniedException");
				},
			}),
			/AccessDeniedException/,
		);
	});
});

describe("initCompleteSmartReadlistFiling", () => {
	it("advances the shared savedAt only while the rule, save, removal, accepted filing and membership still hold", async () => {
		const commands: Captured[] = [];

		assert.deepEqual(await complete({}, commands), { outcome: "filed", shared: "updated" });

		const [rule, all, readlistRow, shared] = itemsOf(commands);
		assert.equal(rule?.ConditionCheck?.ConditionExpression, "attribute_exists(#url) AND attribute_not_exists(deletingAt) AND filingMode = :smart AND filingRuleRevision = :revision");
		assert.deepEqual(all?.ConditionCheck, {
			TableName: "user-articles",
			Key: { userId: USER, url: KEY },
			ConditionExpression:
				"attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAt) AND #filing.#revision = :revision AND #filing.#filingRequestedAt = :filingRequestedAt AND #filing.#rowSavedAt = :rowSavedAt AND #filing.#sharedSavedAt = :sharedSavedAt",
			ExpressionAttributeNames: {
				"#removedAt": "readlistRemovedAt#work",
				"#filing": "smartFiling#work",
				"#revision": "revision",
				"#filingRequestedAt": "requestedAt",
				"#rowSavedAt": "rowSavedAt",
				"#sharedSavedAt": "sharedSavedAt",
			},
			ExpressionAttributeValues: {
				":requestedAt": "2026-11-27T19:08:58Z",
				":revision": 4,
				":filingRequestedAt": STORED_FILING.requestedAt,
				":rowSavedAt": STORED_FILING.rowSavedAt,
				":sharedSavedAt": STORED_FILING.sharedSavedAt,
			},
		});
		assert.deepEqual(readlistRow?.ConditionCheck, {
			TableName: "user-articles",
			Key: { userId: `${USER}#queue/work`, url: KEY },
			ConditionExpression: "savedAt = :rowSavedAt",
			ExpressionAttributeValues: { ":rowSavedAt": STORED_FILING.rowSavedAt },
		});
		assert.deepEqual(shared?.Update, {
			TableName: "articles",
			Key: { url: KEY },
			UpdateExpression: "SET savedAt = :sharedSavedAt",
			ConditionExpression: "attribute_exists(#url) AND (attribute_not_exists(savedAt) OR savedAt < :sharedSavedAt)",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":sharedSavedAt": STORED_FILING.sharedSavedAt },
		});
	});

	it("completes without a write when the shared row holds a later timestamp, or no longer exists", async () => {
		const failed = { TransactWriteCommand: cancelled(["None", "None", "None", "ConditionalCheckFailed"]) };
		const commands: Captured[] = [];

		assert.deepEqual(await complete({ ...failed, GetCommand: () => ({ Item: { url: KEY, savedAt: "2026-12-01T00:00:00.000Z" } }) }, commands), {
			outcome: "filed",
			shared: "already-later",
		});
		assert.deepEqual(commands[1]?.input, { TableName: "articles", Key: { url: KEY }, ConsistentRead: true });
		assert.deepEqual(await complete({ ...failed, GetCommand: () => ({}) }), { outcome: "filed", shared: "article-missing" });
	});

	it("answers smart-rule-changed and newer-row-won from the rule and membership checks", async () => {
		assert.deepEqual(await complete({ TransactWriteCommand: cancelled(["ConditionalCheckFailed", "None", "None", "None"]) }), {
			outcome: "smart-rule-changed",
		});
		assert.deepEqual(await complete({ TransactWriteCommand: cancelled(["None", "None", "ConditionalCheckFailed", "None"]) }), {
			outcome: "newer-row-won",
		});
	});

	it("reads the All row to tell a save gone from All, a later removal and a superseded filing apart", async () => {
		const failed = { TransactWriteCommand: cancelled(["None", "ConditionalCheckFailed", "None", "None"]) };

		assert.deepEqual(await complete({ ...failed, GetCommand: () => ({}) }), { outcome: "not-in-all" });
		assert.deepEqual(await complete({ ...failed, GetCommand: () => allRow({ "smartFiling#work": STORED_FILING }) }), {
			outcome: "removed-after-request",
		});
		assert.deepEqual(
			await complete({
				...failed,
				GetCommand: () => allRow({ "smartFiling#work": { ...STORED_FILING, revision: 5 } }),
			}),
			{ outcome: "newer-row-won" },
		);
		assert.deepEqual(await complete({ ...failed, GetCommand: () => allRow() }), { outcome: "newer-row-won" });
	});

	it("leaves an unexpected storage failure to the caller to retry", async () => {
		await assert.rejects(
			complete({
				TransactWriteCommand: () => {
					throw Object.assign(new Error("not authorized to perform: dynamodb:UpdateItem"), { name: "AccessDeniedException" });
				},
			}),
			/dynamodb:UpdateItem/,
		);
	});
});
