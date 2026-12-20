import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import { UserIdSchema } from "@packages/domain/user";
import { z } from "zod";
import { initRecordSystemLocale, initSetUserLocale } from "./set-user-locale";

interface CapturedCommand {
	name: string;
	input: Record<string, unknown>;
}

const USER = UserIdSchema.parse("abc123");

function localeClient(opts: {
	userRow?: Record<string, unknown>;
	sessionPages: { rows: Record<string, unknown>[]; lastEvaluatedKey?: Record<string, unknown> }[];
	userConditionFails?: boolean;
	goneSessionIds?: string[];
}): {
	setUserLocale: ReturnType<typeof initSetUserLocale>;
	recordSystemLocale: ReturnType<typeof initRecordSystemLocale>;
	commands: CapturedCommand[];
} {
	const commands: CapturedCommand[] = [];
	let sessionQueries = 0;
	const client: Partial<DynamoDBDocumentClient> = {
		send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
			const name = command.constructor.name;
			commands.push({ name, input: command.input });
			if (name === "QueryCommand" && command.input.TableName === "users") {
				const rows = opts.userRow ? [opts.userRow] : [];
				return { Items: rows, Count: rows.length };
			}
			if (name === "QueryCommand") {
				const page = opts.sessionPages[Math.min(sessionQueries, opts.sessionPages.length - 1)];
				sessionQueries += 1;
				return { Items: page.rows, Count: page.rows.length, LastEvaluatedKey: page.lastEvaluatedKey };
			}
			if (command.input.TableName === "users" && opts.userConditionFails) {
				throw new ConditionalCheckFailedException({ $metadata: {}, message: "deleted" });
			}
			const sessionKey = z.object({ sessionId: z.string() }).safeParse(command.input.Key);
			if (sessionKey.success && opts.goneSessionIds?.includes(sessionKey.data.sessionId)) {
				throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" });
			}
			return {};
		}) as DynamoDBDocumentClient["send"],
	};
	const setUserLocale = initSetUserLocale({
		client: client as DynamoDBDocumentClient,
		usersTableName: "users",
		sessionsTableName: "sessions",
	});
	const recordSystemLocale = initRecordSystemLocale({
		client: client as DynamoDBDocumentClient,
		usersTableName: "users",
		sessionsTableName: "sessions",
	});
	return { setUserLocale, recordSystemLocale, commands };
}

const userRow = { email: "user@example.com", userId: "abc123" };

describe("initSetUserLocale", () => {
	it("writes the choice to the live user row and to every session across query pages", async () => {
		const { setUserLocale, commands } = localeClient({
			userRow,
			sessionPages: [
				{ rows: [{ sessionId: "sess-1" }], lastEvaluatedKey: { sessionId: "sess-1" } },
				{ rows: [{ sessionId: "sess-2" }] },
			],
		});

		expect(await setUserLocale({ userId: USER, locale: "en-AU" })).toBe(true);

		const updates = commands.filter((c) => c.name === "UpdateCommand");
		expect(updates[0]?.input).toMatchObject({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "SET #locale = :locale",
			ExpressionAttributeNames: { "#locale": "locale" },
			ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
			ExpressionAttributeValues: { ":userId": "abc123", ":locale": "en-AU" },
		});
		const userQuery = commands.find((c) => c.name === "QueryCommand" && c.input.TableName === "users");
		expect(userQuery?.input).toMatchObject({ IndexName: "userId-index", Limit: 1, ExpressionAttributeValues: { ":userId": "abc123" } });
		const sessionQueries = commands.filter((c) => c.name === "QueryCommand" && c.input.TableName === "sessions");
		expect(sessionQueries[0]?.input).toMatchObject({ IndexName: "userId-index", ExpressionAttributeValues: { ":userId": "abc123" } });
		expect(sessionQueries[1]?.input.ExclusiveStartKey).toEqual({ sessionId: "sess-1" });
		expect(updates.slice(1).map((c) => c.input)).toMatchObject([
			{ TableName: "sessions", Key: { sessionId: "sess-1" }, UpdateExpression: "SET #locale = :locale", ConditionExpression: "attribute_exists(sessionId)", ExpressionAttributeValues: { ":locale": "en-AU" } },
			{ TableName: "sessions", Key: { sessionId: "sess-2" }, UpdateExpression: "SET #locale = :locale", ConditionExpression: "attribute_exists(sessionId)", ExpressionAttributeValues: { ":locale": "en-AU" } },
		]);
	});

	it("removes the stored choice from the user row and every session when the reader picks System Settings", async () => {
		const { setUserLocale, commands } = localeClient({
			userRow,
			sessionPages: [{ rows: [{ sessionId: "sess-1" }, { sessionId: "sess-2" }] }],
		});

		expect(await setUserLocale({ userId: USER, locale: undefined })).toBe(true);

		const updates = commands.filter((c) => c.name === "UpdateCommand").map((c) => c.input);
		expect(updates).toStrictEqual([
			{
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "REMOVE #locale",
				ExpressionAttributeNames: { "#locale": "locale" },
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
				ExpressionAttributeValues: { ":userId": "abc123" },
			},
			{
				TableName: "sessions",
				Key: { sessionId: "sess-1" },
				UpdateExpression: "REMOVE #locale",
				ExpressionAttributeNames: { "#locale": "locale" },
				ConditionExpression: "attribute_exists(sessionId)",
			},
			{
				TableName: "sessions",
				Key: { sessionId: "sess-2" },
				UpdateExpression: "REMOVE #locale",
				ExpressionAttributeNames: { "#locale": "locale" },
				ConditionExpression: "attribute_exists(sessionId)",
			},
		]);
	});

	it("skips a session deleted between the query and its update", async () => {
		const { setUserLocale, commands } = localeClient({
			userRow,
			sessionPages: [{ rows: [{ sessionId: "gone" }, { sessionId: "live" }] }],
			goneSessionIds: ["gone"],
		});

		expect(await setUserLocale({ userId: USER, locale: "en-AU" })).toBe(true);

		const sessionUpdates = commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "sessions");
		expect(sessionUpdates.map((c) => c.input.Key)).toEqual([{ sessionId: "gone" }, { sessionId: "live" }]);
	});

	it("returns false and writes nothing when no user has the id", async () => {
		const { setUserLocale, commands } = localeClient({ sessionPages: [{ rows: [{ sessionId: "sess-1" }] }] });

		expect(await setUserLocale({ userId: USER, locale: "en-AU" })).toBe(false);

		expect(commands.some((c) => c.name === "UpdateCommand")).toBe(false);
	});

	it("returns false and leaves the sessions alone when the account's deletion is in flight", async () => {
		const { setUserLocale, commands } = localeClient({
			userRow: { ...userRow, deletedAt: "2026-12-01T00:00:00.000Z" },
			sessionPages: [{ rows: [{ sessionId: "sess-1" }] }],
			userConditionFails: true,
		});

		expect(await setUserLocale({ userId: USER, locale: "en-AU" })).toBe(false);

		expect(commands.some((c) => c.input.TableName === "sessions")).toBe(false);
	});
});

describe("initRecordSystemLocale", () => {
	it("records the language on the live user row and on every session across query pages", async () => {
		const { recordSystemLocale, commands } = localeClient({
			userRow,
			sessionPages: [
				{ rows: [{ sessionId: "sess-1" }], lastEvaluatedKey: { sessionId: "sess-1" } },
				{ rows: [{ sessionId: "sess-2" }] },
			],
		});

		await recordSystemLocale({ userId: USER, locale: "en-AU" });

		const updates = commands.filter((c) => c.name === "UpdateCommand");
		expect(updates.map((c) => c.input)).toStrictEqual([
			{
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET #locale = :locale",
				ExpressionAttributeNames: { "#locale": "systemLocale" },
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
				ExpressionAttributeValues: { ":userId": "abc123", ":locale": "en-AU" },
			},
			{
				TableName: "sessions",
				Key: { sessionId: "sess-1" },
				UpdateExpression: "SET #locale = :locale",
				ExpressionAttributeNames: { "#locale": "systemLocale" },
				ConditionExpression: "attribute_exists(sessionId)",
				ExpressionAttributeValues: { ":locale": "en-AU" },
			},
			{
				TableName: "sessions",
				Key: { sessionId: "sess-2" },
				UpdateExpression: "SET #locale = :locale",
				ExpressionAttributeNames: { "#locale": "systemLocale" },
				ConditionExpression: "attribute_exists(sessionId)",
				ExpressionAttributeValues: { ":locale": "en-AU" },
			},
		]);
	});

	it("writes nothing when the user has no row", async () => {
		const { recordSystemLocale, commands } = localeClient({ sessionPages: [{ rows: [{ sessionId: "sess-1" }] }] });

		await recordSystemLocale({ userId: USER, locale: "en-AU" });

		expect(commands.filter((c) => c.name === "UpdateCommand")).toStrictEqual([]);
	});

	it("writes no session and still resolves when the account's deletion is in flight", async () => {
		const { recordSystemLocale, commands } = localeClient({
			userRow,
			userConditionFails: true,
			sessionPages: [{ rows: [{ sessionId: "sess-1" }] }],
		});

		await recordSystemLocale({ userId: USER, locale: "en-AU" });

		expect(commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "sessions")).toStrictEqual([]);
	});

	it("skips a session that disappears mid-write", async () => {
		const { recordSystemLocale, commands } = localeClient({
			userRow,
			sessionPages: [{ rows: [{ sessionId: "sess-1" }, { sessionId: "sess-2" }] }],
			goneSessionIds: ["sess-1"],
		});

		await recordSystemLocale({ userId: USER, locale: "en-AU" });

		const sessionUpdates = commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "sessions");
		expect(sessionUpdates.map((c) => c.input.Key)).toStrictEqual([{ sessionId: "sess-1" }, { sessionId: "sess-2" }]);
	});
});
