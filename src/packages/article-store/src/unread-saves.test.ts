import assert from "node:assert/strict";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initFindReadlistStandings, initFindUnreadSaves } from "./unread-saves";
import { canonicalRemovalKey } from "./user-readlist-partition";

type Captured = { name: string; input: Record<string, unknown> };

function fakeClient(respond: () => Record<string, unknown>, commands: Captured[]): DynamoDBDocumentClient {
	const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
		commands.push({ name: command.constructor.name, input: command.input });
		return respond();
	};
	const client: Partial<DynamoDBDocumentClient> = { send };
	return client as DynamoDBDocumentClient;
}

const USER = UserIdSchema.parse("user-a");
const WORK = ReadlistSlugSchema.parse("work");
const TABLE = "user-articles";
const PARTITION = "user-a#queue/work";
const SAVED_AT = "2026-11-20T08:00:00.000Z";

function find(respond: () => Record<string, unknown>, commands: Captured[] = []) {
	const findUnreadSaves = initFindUnreadSaves({ client: fakeClient(respond, commands), userArticlesTableName: TABLE });
	return (cursor?: { savedAt: string; url: string }) =>
		findUnreadSaves({
			userId: USER,
			readlist: WORK,
			savedAtOrBefore: new Date("2026-12-01T00:00:00.000Z"),
			limit: 200,
			cursor,
		});
}

describe("initFindUnreadSaves", () => {
	it("reads one page of unread saves, newest first, after the cursor", async () => {
		const commands: Captured[] = [];
		const cursor = { savedAt: "2026-11-21T08:00:00.000Z", url: "example.com/before" };

		const page = await find(
			() => ({
				Items: [
					{
						userId: USER,
						url: "example.com/post",
						status: "unread",
						savedAt: SAVED_AT,
						provenance: { kind: "web" },
						"readlistRemovedAt#work": "2026-11-22T08:00:00Z",
						"readlistRemovedAt#home": "2026-11-23T08:00:00Z",
						"smartMatchRevision#work": 2,
						"smartFiling#work": {
							revision: 3,
							requestedAt: SAVED_AT,
							rowSavedAt: SAVED_AT,
							sharedSavedAt: SAVED_AT,
						},
					},
					{ userId: USER, url: "example.com/legacy", status: "unread", savedAt: "2026-11-19T08:00:00.000Z", provenance: null },
				],
			}),
			commands,
		)(cursor);

		assert.deepEqual(commands, [
			{
				name: "QueryCommand",
				input: {
					TableName: TABLE,
					IndexName: "userId-savedAt-index",
					KeyConditionExpression: "userId = :userId AND savedAt <= :cutoff",
					FilterExpression: "#status = :unread",
					ExpressionAttributeNames: { "#status": "status" },
					ExpressionAttributeValues: { ":userId": USER, ":cutoff": "2026-12-01T00:00:00.000Z", ":unread": "unread" },
					ScanIndexForward: false,
					Limit: 200,
					ExclusiveStartKey: { userId: USER, ...cursor },
				},
			},
		]);
		const savedAt = new Date(SAVED_AT);
		assert.deepEqual(page, {
			saves: [
				{
					storedKey: "example.com/post",
					savedAt,
					provenance: { kind: "web" },
					revisions: new Map([[WORK, 2]]),
					filings: new Map([[WORK, { revision: 3, requestedAt: savedAt, rowSavedAt: savedAt, sharedSavedAt: savedAt }]]),
					removedAt: new Date("2026-11-22T08:00:00.000Z"),
					cursor: { savedAt: SAVED_AT, url: "example.com/post" },
				},
				{
					storedKey: "example.com/legacy",
					savedAt: new Date("2026-11-19T08:00:00.000Z"),
					provenance: undefined,
					revisions: new Map(),
					filings: new Map(),
					removedAt: undefined,
					cursor: { savedAt: "2026-11-19T08:00:00.000Z", url: "example.com/legacy" },
				},
			],
			nextCursor: undefined,
		});
	});

	it("returns the next cursor of a page whose every row was filtered out", async () => {
		const commands: Captured[] = [];

		const page = await find(
			() => ({ Items: [], LastEvaluatedKey: { userId: USER, url: "example.com/last", savedAt: SAVED_AT } }),
			commands,
		)();

		assert.deepEqual(page, { saves: [], nextCursor: { savedAt: SAVED_AT, url: "example.com/last" } });
		assert.equal(commands[0]?.input.ExclusiveStartKey, undefined);
	});

	it("rejects the page when a row cannot be read, instead of leaving the row out", async () => {
		await assert.rejects(find(() => ({ Items: [{ userId: USER, url: "example.com/post", savedAt: SAVED_AT, provenance: { kind: "?" } }] }))());
	});
});

describe("initFindReadlistStandings", () => {
	it("reads copies and removals in one batch", async () => {
		const commands: Captured[] = [];
		const removalOf = (storedKey: string) => canonicalRemovalKey(PARTITION, storedKey);
		const findReadlistStandings = initFindReadlistStandings({
			client: fakeClient(
				() => ({
					Responses: {
						[TABLE]: [
							{ url: "example.com/held", savedAt: SAVED_AT },
							{ url: "example.com/marker-only" },
							{ url: removalOf("example.com/removed").url, removedAt: "2026-11-22T08:00:00.123Z" },
							{ url: removalOf("example.com/marker-only").url },
						],
					},
				}),
				commands,
			),
			userArticlesTableName: TABLE,
		});

		const standings = await findReadlistStandings({
			userId: USER,
			readlist: WORK,
			storedKeys: ["example.com/held", "example.com/removed", "example.com/marker-only"],
		});

		assert.deepEqual(commands, [
			{
				name: "BatchGetCommand",
				input: {
					RequestItems: {
						[TABLE]: {
							Keys: [
								{ userId: PARTITION, url: "example.com/held" },
								removalOf("example.com/held"),
								{ userId: PARTITION, url: "example.com/removed" },
								removalOf("example.com/removed"),
								{ userId: PARTITION, url: "example.com/marker-only" },
								removalOf("example.com/marker-only"),
							],
							ProjectionExpression: "#url, #savedAt, #removedAt",
							ExpressionAttributeNames: { "#url": "url", "#savedAt": "savedAt", "#removedAt": "removedAt" },
							ConsistentRead: true,
						},
					},
				},
			},
		]);
		assert.deepEqual(
			standings,
			new Map([
				["example.com/held", { held: true, removedAt: undefined }],
				["example.com/removed", { held: false, removedAt: new Date("2026-11-22T08:00:00.123Z") }],
				["example.com/marker-only", { held: false, removedAt: undefined }],
			]),
		);
	});
});
