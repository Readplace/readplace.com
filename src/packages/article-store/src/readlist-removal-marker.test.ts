import assert from "node:assert/strict";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import { initFindReadlistRemoval, initRecordReadlistRemoval, readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { canonicalRemovalKey } from "./user-readlist-partition";

type Captured = { name: string; input: Record<string, unknown> };

/**
 * 1. The DocumentClient `send` is a heavily-overloaded generic the test fake
 *    cannot structurally satisfy; the single contained cast is the isolated
 *    SDK-wrapper exception in CLAUDE.md "Avoid TypeScript Type Assertions".
 */
function fakeClient(respond: () => Record<string, unknown>, commands: Captured[]): DynamoDBDocumentClient {
	const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
		commands.push({ name: command.constructor.name, input: command.input });
		return respond();
	};
	return { send } as unknown as DynamoDBDocumentClient /* 1 */;
}

const USER = UserIdSchema.parse("user-a");
const WORK = ReadlistSlugSchema.parse("work");
const READLIST_MARKER = canonicalRemovalKey("user-a#queue/work", "example.com/post");

function conditionFailed(): never {
	throw new ConditionalCheckFailedException({ message: "conditional", $metadata: {} });
}

function answers(...responses: (() => Record<string, unknown>)[]): () => Record<string, unknown> {
	return () => {
		const respond = responses.shift();
		assert(respond, "every command has an answer");
		return respond();
	};
}

function record(
	respond: () => Record<string, unknown>,
	commands: Captured[] = [],
	now = () => new Date("2026-11-03T10:00:00.750Z"),
) {
	return initRecordReadlistRemoval({
		client: fakeClient(respond, commands),
		userArticlesTableName: "user-articles",
		now,
	})({ userId: USER, readlist: WORK, url: "https://example.com/post" });
}

describe("readlistRemovedAtAttribute", () => {
	it("names one attribute per readlist slug", () => {
		assert.equal(readlistRemovedAtAttribute(WORK), "readlistRemovedAt#work");
	});
});

describe("initRecordReadlistRemoval", () => {
	it("sets the slug's marker on the All row, only while that row exists, and the readlist's own marker to the millisecond", async () => {
		const commands: Captured[] = [];

		await record(() => ({}), commands);

		assert.deepEqual(commands, [
			{
				name: "UpdateCommand",
				input: {
					TableName: "user-articles",
					Key: { userId: USER, url: "example.com/post" },
					UpdateExpression: "SET #removedAt = :removedAt",
					ConditionExpression: "attribute_exists(savedAt)",
					ExpressionAttributeNames: { "#removedAt": "readlistRemovedAt#work" },
					ExpressionAttributeValues: { ":removedAt": "2026-11-03T10:00:00Z" },
				},
			},
			{
				name: "UpdateCommand",
				input: {
					TableName: "user-articles",
					Key: READLIST_MARKER,
					UpdateExpression: "SET removedAt = :removedAt",
					ConditionExpression: "attribute_not_exists(removedAt) OR removedAt <= :removedAt",
					ExpressionAttributeValues: { ":removedAt": "2026-11-03T10:00:00.750Z" },
				},
			},
		]);
	});

	it("gives both markers one reading of the clock", async () => {
		const commands: Captured[] = [];
		const times = ["2026-11-03T10:00:00.750Z", "2026-11-03T10:00:09.000Z"];

		await record(() => ({}), commands, () => new Date(times.shift() ?? ""));

		assert.deepEqual(
			commands.map(({ input }) => input.ExpressionAttributeValues),
			[{ ":removedAt": "2026-11-03T10:00:00Z" }, { ":removedAt": "2026-11-03T10:00:00.750Z" }],
		);
	});

	it("writes the readlist's own marker when the All row is gone", async () => {
		const commands: Captured[] = [];

		await record(answers(conditionFailed, () => ({})), commands);

		assert.deepEqual(commands[1]?.input.Key, READLIST_MARKER);
	});

	it("lets a later removal already on the readlist's own marker stand", async () => {
		const commands: Captured[] = [];

		await record(answers(() => ({}), conditionFailed), commands);

		assert.equal(commands.length, 2);
	});

	it("passes on any other failure of either marker", async () => {
		const throttled = () => {
			throw new Error("throttled");
		};

		await assert.rejects(record(answers(throttled)), /throttled/);
		await assert.rejects(record(answers(() => ({}), throttled)), /throttled/);
	});
});

describe("initFindReadlistRemoval", () => {
	const find = (respond: () => Record<string, unknown>, commands: Captured[] = []) =>
		initFindReadlistRemoval({ client: fakeClient(respond, commands), userArticlesTableName: "user-articles" })({
			userId: USER,
			readlist: WORK,
			url: "https://example.com/post?utm_source=newsletter",
		});

	it("reads the slug's marker consistently from the All row keyed without tracking parameters", async () => {
		const commands: Captured[] = [];

		const removedAt = await find(() => ({ Item: { userId: USER, url: "example.com/post", "readlistRemovedAt#work": "2026-11-03T10:00:00Z" } }), commands);

		assert.equal(removedAt, "2026-11-03T10:00:00Z");
		assert.deepEqual(commands, [
			{
				name: "GetCommand",
				input: {
					TableName: "user-articles",
					Key: { userId: USER, url: "example.com/post" },
					ConsistentRead: true,
				},
			},
		]);
	});

	it("answers undefined for an All row without the marker and for no All row", async () => {
		assert.equal(await find(() => ({ Item: {} })), undefined);
		assert.equal(await find(() => ({})), undefined);
	});
});
