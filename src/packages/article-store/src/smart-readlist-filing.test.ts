import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { SmartFilingIntent } from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { z } from "zod";
import { initSmartReadlistFiling } from "./smart-readlist-filing";

type Captured = { name: string; input: Record<string, unknown> };
type Respond = Partial<Record<"TransactWriteCommand" | "GetCommand", () => Record<string, unknown>>>;

function fakeClient(respond: Respond, commands: Captured[]): DynamoDBDocumentClient {
	const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
		commands.push({ name: command.constructor.name, input: command.input });
		const name = z.enum(["TransactWriteCommand", "GetCommand"]).parse(command.constructor.name);
		return respond[name]?.() ?? {};
	};
	return { send } as unknown as DynamoDBDocumentClient;
}

const cancelled = (codes: (string | undefined)[] | undefined) => () => {
	throw new TransactionCanceledException({
		message: "cancelled",
		$metadata: {},
		CancellationReasons: codes?.map((Code) => ({ Code })),
	});
};

const USER = UserIdSchema.parse("user-a");
const WORK = ReadlistSlugSchema.parse("work");
const URL = "https://example.com/post";
const KEY = ArticleResourceUniqueId.parse(URL).value;
const INTENT: SmartFilingIntent = {
	readlist: WORK,
	revision: 3,
	requestedAt: new Date("2026-11-27T19:08:00.250Z"),
	membershipSavedAt: new Date("2026-11-27T19:07:00.000Z"),
	sharedSavedAt: new Date("2026-11-27T19:08:59.000Z"),
};
const STORED_MARKER = {
	requestedAt: "2026-11-27T19:08:00.250Z",
	membershipSavedAt: "2026-11-27T19:07:00.000Z",
	sharedSavedAt: "2026-11-27T19:08:30.000Z",
};

const TransactItems = z.array(
	z.object({
		ConditionCheck: z
			.object({
				TableName: z.string(),
				Key: z.record(z.string(), z.unknown()),
				ConditionExpression: z.string(),
				ExpressionAttributeNames: z.record(z.string(), z.string()).optional(),
				ExpressionAttributeValues: z.record(z.string(), z.unknown()).optional(),
			})
			.optional(),
		Update: z
			.object({
				TableName: z.string(),
				Key: z.record(z.string(), z.unknown()),
				UpdateExpression: z.string(),
				ConditionExpression: z.string(),
				ExpressionAttributeNames: z.record(z.string(), z.string()),
				ExpressionAttributeValues: z.record(z.string(), z.unknown()),
			})
			.optional(),
	}),
);

function itemsOf(commands: Captured[]) {
	const transaction = commands.find((command) => command.name === "TransactWriteCommand");
	assert(transaction, "the store must have sent a TransactWriteCommand");
	return TransactItems.parse(transaction.input.TransactItems);
}

function storeWith(respond: Respond) {
	const commands: Captured[] = [];
	const filing = initSmartReadlistFiling({
		client: fakeClient(respond, commands),
		tableName: "articles",
		userArticlesTableName: "user-articles",
	});
	return { ...filing, commands };
}

const allRow = (extra: Record<string, unknown>) => () => ({
	Item: { userId: USER, url: KEY, savedAt: "2026-11-27T19:07:00.000Z", ...extra },
});

const fileUnread = (store: ReturnType<typeof storeWith>) =>
	store.fileIntoSmartReadlist({ userId: USER, url: URL, provenance: { kind: "web" }, landsAs: { status: "unread" }, intent: INTENT });

const complete = (store: ReturnType<typeof storeWith>) => store.completeSmartFiling({ userId: USER, url: URL, intent: INTENT });

describe("initSmartReadlistFiling fileIntoSmartReadlist", () => {
	it("records the accepted filing on the All row in the same transaction as the membership, under the live rule", async () => {
		const store = storeWith({});

		assert.deepEqual(await fileUnread(store), { outcome: "filed", intent: INTENT });

		const [definition, all, membership, ...rest] = itemsOf(store.commands);
		assert.equal(rest.length, 0);
		assert.deepEqual(definition?.ConditionCheck?.Key, { userId: USER, url: "readplace:queue-def/work" });
		assert.equal(
			definition?.ConditionCheck?.ConditionExpression,
			"attribute_exists(#url) AND filingMode = :smart AND filingRuleRevision = :revision",
		);
		assert.deepEqual(definition?.ConditionCheck?.ExpressionAttributeValues, { ":smart": "smart", ":revision": 3 });
		assert.equal(all?.Update?.TableName, "user-articles");
		assert.deepEqual(all?.Update?.Key, { userId: USER, url: KEY });
		assert.equal(all?.Update?.UpdateExpression, "SET #filing = :filing");
		assert.equal(
			all?.Update?.ConditionExpression,
			"attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAtInstant) AND (attribute_not_exists(#filing) OR #filing.requestedAt <> :requestedAt)",
		);
		assert.deepEqual(all?.Update?.ExpressionAttributeNames, {
			"#removedAt": "readlistRemovedAt#work",
			"#filing": "smartFiling#work#3",
		});
		assert.deepEqual(all?.Update?.ExpressionAttributeValues, {
			":requestedAtInstant": "2026-11-27T19:08:00Z",
			":requestedAt": "2026-11-27T19:08:00.250Z",
			":filing": {
				requestedAt: "2026-11-27T19:08:00.250Z",
				membershipSavedAt: "2026-11-27T19:07:00.000Z",
				sharedSavedAt: "2026-11-27T19:08:59.000Z",
			},
		});
		assert.deepEqual(membership?.Update?.Key, { userId: `${USER}#queue/work`, url: KEY });
		assert.equal(membership?.Update?.ConditionExpression, "attribute_not_exists(savedAt) OR savedAt < :savedAt");
		assert.deepEqual(membership?.Update?.ExpressionAttributeValues, {
			":savedAt": "2026-11-27T19:07:00.000Z",
			":provenance": { kind: "web" },
			":unread": "unread",
		});
	});

	it("lands a row read only where the readlist holds no row", async () => {
		const store = storeWith({});
		const readAt = new Date("2026-11-27T19:07:30.000Z");

		await store.fileIntoSmartReadlist({
			userId: USER,
			url: URL,
			provenance: { kind: "web" },
			landsAs: { status: "read", readAt },
			intent: INTENT,
		});

		const membership = itemsOf(store.commands)[2]?.Update;
		assert.equal(membership?.UpdateExpression, "SET savedAt = :savedAt, provenance = :provenance, #status = :read, readAt = :readAt");
		assert.equal(membership?.ConditionExpression, "attribute_not_exists(savedAt)");
		assert.equal(membership?.ExpressionAttributeValues[":readAt"], readAt.toISOString());
	});

	it.each([
		["the rule revision", ["ConditionalCheckFailed", "ConditionalCheckFailed", "None"], "smart-rule-changed"],
		["the membership, to a newer row", ["None", "None", "ConditionalCheckFailed"], "newer-row-won"],
	])("answers from a failed check on %s without reading the All row", async (_name, codes, outcome) => {
		const store = storeWith({ TransactWriteCommand: cancelled(codes) });

		assert.deepEqual(await fileUnread(store), { outcome });
		assert.deepEqual(
			store.commands.map((command) => command.name),
			["TransactWriteCommand"],
		);
	});

	it.each([
		["no All row", () => ({}), { outcome: "not-in-all" }],
		["a removal after the request", allRow({ "readlistRemovedAt#work": "2026-11-27T19:08:01Z" }), { outcome: "removed-after-request" }],
		[
			"a removal before the request and a filing of another request",
			allRow({ "readlistRemovedAt#work": "2026-11-27T19:08:00Z", "smartFiling#work#3": { ...STORED_MARKER, requestedAt: "2026-11-27T19:00:00.000Z" } }),
			{ outcome: "newer-row-won" },
		],
		["no filing marker", allRow({}), { outcome: "newer-row-won" }],
		[
			"this request's filing, accepted by another delivery",
			allRow({ "smartFiling#work#3": STORED_MARKER }),
			{ outcome: "filed", intent: { ...INTENT, sharedSavedAt: new Date(STORED_MARKER.sharedSavedAt) } },
		],
	])("reads the All row after its check failed: %s", async (_name, row, expected) => {
		const store = storeWith({
			TransactWriteCommand: cancelled(["None", "ConditionalCheckFailed", "ConditionalCheckFailed"]),
			GetCommand: row,
		});

		assert.deepEqual(await fileUnread(store), expected);
		const read = store.commands[1];
		assert.equal(read?.name, "GetCommand");
		assert.deepEqual(read?.input.Key, { userId: USER, url: KEY });
		assert.equal(read?.input.ConsistentRead, true);
	});

	it.each([
		["a transaction conflict", cancelled(["None", "TransactionConflict", "None"])],
		["a cancellation with no reasons", cancelled(undefined)],
		[
			"a storage error",
			() => {
				throw new Error("AccessDeniedException");
			},
		],
	])("rethrows %s so the delivery is retried", async (_name, respond) => {
		await assert.rejects(fileUnread(storeWith({ TransactWriteCommand: respond })));
	});
});

describe("initSmartReadlistFiling completeSmartFiling", () => {
	it("moves the shared timestamp forward only while the rule, the filing, the removal marker and the membership still hold", async () => {
		const store = storeWith({});

		assert.deepEqual(await complete(store), { outcome: "filed" });

		const [definition, all, membership, shared, ...rest] = itemsOf(store.commands);
		assert.equal(rest.length, 0);
		assert.deepEqual(definition?.ConditionCheck?.ExpressionAttributeValues, { ":smart": "smart", ":revision": 3 });
		assert.deepEqual(all?.ConditionCheck?.Key, { userId: USER, url: KEY });
		assert.equal(
			all?.ConditionCheck?.ConditionExpression,
			"attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAtInstant) AND #filing.requestedAt = :requestedAt AND #filing.sharedSavedAt = :sharedSavedAt",
		);
		assert.deepEqual(all?.ConditionCheck?.ExpressionAttributeValues, {
			":requestedAtInstant": "2026-11-27T19:08:00Z",
			":requestedAt": "2026-11-27T19:08:00.250Z",
			":sharedSavedAt": "2026-11-27T19:08:59.000Z",
		});
		assert.deepEqual(membership?.ConditionCheck?.Key, { userId: `${USER}#queue/work`, url: KEY });
		assert.equal(membership?.ConditionCheck?.ConditionExpression, "savedAt = :membershipSavedAt");
		assert.deepEqual(membership?.ConditionCheck?.ExpressionAttributeValues, {
			":membershipSavedAt": "2026-11-27T19:07:00.000Z",
		});
		assert.equal(shared?.Update?.TableName, "articles");
		assert.deepEqual(shared?.Update?.Key, { url: KEY });
		assert.equal(shared?.Update?.UpdateExpression, "SET savedAt = :sharedSavedAt");
		assert.equal(
			shared?.Update?.ConditionExpression,
			"attribute_exists(#url) AND (attribute_not_exists(savedAt) OR savedAt < :sharedSavedAt)",
		);
		assert.deepEqual(shared?.Update?.ExpressionAttributeValues, { ":sharedSavedAt": "2026-11-27T19:08:59.000Z" });
	});

	it.each([
		["the rule revision", ["ConditionalCheckFailed", "None", "None", "None"], "smart-rule-changed"],
		["the membership, replaced by a newer row", ["None", "None", "ConditionalCheckFailed", "None"], "newer-row-won"],
		["the shared row alone, missing or already later", ["None", "None", "None", "ConditionalCheckFailed"], "filed"],
	])("answers from a failed check on %s without reading the All row", async (_name, codes, outcome) => {
		const store = storeWith({ TransactWriteCommand: cancelled(codes) });

		assert.deepEqual(await complete(store), { outcome });
		assert.deepEqual(
			store.commands.map((command) => command.name),
			["TransactWriteCommand"],
		);
	});

	it.each([
		["no All row", () => ({}), "not-in-all"],
		["a removal after the request", allRow({ "readlistRemovedAt#work": "2026-11-27T19:08:01Z", "smartFiling#work#3": STORED_MARKER }), "removed-after-request"],
		["no filing marker, cleared when another delivery recorded the revision", allRow({}), "filed"],
		["a filing marker of another request", allRow({ "smartFiling#work#3": { ...STORED_MARKER, requestedAt: "2026-11-27T19:00:00.000Z" } }), "newer-row-won"],
	])("reads the All row after its check failed: %s", async (_name, row, outcome) => {
		const store = storeWith({
			TransactWriteCommand: cancelled(["None", "ConditionalCheckFailed", "None", "None"]),
			GetCommand: row,
		});

		assert.deepEqual(await complete(store), { outcome });
	});

	it("rethrows a denied shared write so the delivery is retried", async () => {
		const store = storeWith({
			TransactWriteCommand: () => {
				throw new Error("AccessDeniedException: not authorized to perform dynamodb:UpdateItem");
			},
		});

		await assert.rejects(complete(store), /AccessDeniedException/);
	});
});
