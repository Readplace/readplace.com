import assert from "node:assert/strict";
import { z } from "zod";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
	TransactionCanceledException,
} from "@packages/storage-client";
import { HomeReadlistSlugSchema, ReadlistSlugSchema } from "@packages/domain/readlist";
import { OAuthClientIdSchema, OAuthGrantIdSchema } from "@packages/domain/oauth";
import { AccountEmailSchema, AppearancePreferenceSchema, DisplayNameSchema, KindleAddressSchema, UserIdSchema, hashPassword } from "@packages/domain/user";
import { initDynamoDbAuth, initDynamoDbUserContact, initDynamoDbWeeklyBook } from "./dynamodb-auth";

/** Fake that honours the GetCommand projection so a row with fields missing from it round-trips as real DynamoDB would. */
function createFakeClient(
	storedRow: Record<string, unknown>,
): Partial<DynamoDBDocumentClient> {
	return {
		send: (async (command: {
			input: { ExpressionAttributeNames: Record<string, string> };
		}) => {
			const attrs = Object.values(command.input.ExpressionAttributeNames);
			const Item = Object.fromEntries(attrs.map((a) => [a, storedRow[a]]));
			return { Item };
		}) as DynamoDBDocumentClient["send"],
	};
}

interface CapturedCommand {
	name: string;
	input: Record<string, unknown>;
}

/** Replays a sequence of query pages: each page carries its rows and the
 * LastEvaluatedKey that drives the next iteration (omitted on the final page to
 * end pagination). Queries past the last page replay the final page, so
 * single-page fakes serve any number of independent queries. */
function createPaginatedQueryFakeClient(
	pages: { rows: Record<string, unknown>[]; lastEvaluatedKey?: Record<string, unknown> }[],
	opts: { onDelete?: (input: Record<string, unknown>) => Promise<unknown> } = {},
): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
	const commands: CapturedCommand[] = [];
	let queryCount = 0;
	const client = {
		send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
			const name = command.constructor.name;
			commands.push({ name, input: command.input });
			if (name === "QueryCommand") {
				const page = pages[Math.min(queryCount, pages.length - 1)];
				queryCount += 1;
				return { Items: page.rows, Count: page.rows.length, LastEvaluatedKey: page.lastEvaluatedKey };
			}
			if (name === "DeleteCommand" && opts.onDelete) return opts.onDelete(command.input);
			return {};
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

/** Records commands and replays a single queried user row (or none). */
function createQueryFakeClient(opts: {
	row?: Record<string, unknown>;
}): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
	return createPaginatedQueryFakeClient([{ rows: opts.row ? [opts.row] : [] }]);
}

/** Records write commands and optionally fails every send with a given error. */
function createWriteFakeClient(opts: { fail?: Error; failOnTable?: string } = {}): {
	client: DynamoDBDocumentClient;
	commands: CapturedCommand[];
} {
	const commands: CapturedCommand[] = [];
	const client = {
		send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
			commands.push({ name: command.constructor.name, input: command.input });
			if (opts.fail && (opts.failOnTable === undefined || command.input.TableName === opts.failOnTable)) {
				throw opts.fail;
			}
			return {};
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

function createCounterFakeClient(opts: {
	row?: Record<string, unknown>;
	onUpdate?: () => Record<string, unknown>;
}): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
	const commands: CapturedCommand[] = [];
	const client = {
		send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
			commands.push({ name: command.constructor.name, input: command.input });
			if (command.constructor.name === "QueryCommand") {
				const rows = opts.row ? [opts.row] : [];
				return { Items: rows, Count: rows.length };
			}
			assert(opts.onUpdate, "the fake only expects an update when one is scripted");
			return { Attributes: opts.onUpdate() };
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

function cancelled(codes: (string | undefined)[]): TransactionCanceledException {
	return new TransactionCanceledException({
		$metadata: {},
		message: "transaction cancelled",
		CancellationReasons: codes.map((Code) => ({ Code })),
	});
}

function initAuth(client: DynamoDBDocumentClient) {
	return initDynamoDbAuth({
		observeSession: () => {},
		client,
		usersTableName: "users",
		sessionsTableName: "sessions",
	});
}

const USER = UserIdSchema.parse("abc123");

describe("initDynamoDbAuth", () => {
	describe("findUserByEmail", () => {
		it("returns the user when the row exists", async () => {
			const client = createFakeClient({
				email: "existing@example.com",
				userId: "abc123",
				passwordHash: "hashed",
				emailVerified: true,
				registeredAt: "2026-04-20T00:00:00.000Z",
				locale: "en-AU",
			});
			const auth = initDynamoDbAuth({
		observeSession: () => {},
				client: client as typeof client & DynamoDBDocumentClient,
				usersTableName: "users",
				sessionsTableName: "sessions",
			});

			const result = await auth.findUserByEmail("existing@example.com");

			expect(result).toEqual({
				userId: "abc123",
				emailVerified: true,
				registeredAt: "2026-04-20T00:00:00.000Z",
				locale: "en-AU",
			});
		});
	});

	describe("findUserByEmail — deletion in flight", () => {
		it("returns null for a row carrying deletedAt, so a deleted account cannot be signed back into", async () => {
			const client = createFakeClient({
				email: "gone@example.com",
				userId: "abc123",
				emailVerified: true,
				registeredAt: "2026-04-20T00:00:00.000Z",
				deletedAt: "2026-08-31T00:00:00.000Z",
			});
			const auth = initDynamoDbAuth({
		observeSession: () => {},
				client: client as typeof client & DynamoDBDocumentClient,
				usersTableName: "users",
				sessionsTableName: "sessions",
			});

			const result = await auth.findUserByEmail("gone@example.com");

			expect(result).toBeNull();
		});
	});

	describe("verifyCredentials — deletion in flight", () => {
		it("refuses a correct password once the row carries deletedAt", async () => {
			const storedRow = {
				email: "gone@example.com",
				userId: "abc123",
				passwordHash: "hashed",
				emailVerified: true,
				deletedAt: "2026-08-31T00:00:00.000Z",
			};
			const client = {
				send: (async () => ({ Item: storedRow })) as DynamoDBDocumentClient["send"],
			};
			const auth = initAuth(client as typeof client & DynamoDBDocumentClient);

			const result = await auth.verifyCredentials({
				email: "gone@example.com",
				password: "password",
			});

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
		});
	});

	describe("markAccountDeleted", () => {
		it("tombstones the row set-once and conditionally, so a deleted account cannot resurrect or lose its marker", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).markAccountDeleted({
				userId: USER,
				at: "2026-08-31T00:00:00.000Z",
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET deletedAt = if_not_exists(deletedAt, :at)",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":at": "2026-08-31T00:00:00.000Z" },
			});
		});

		it("no-ops when the user row is already gone, so a stale session cannot 500 the delete route", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).markAccountDeleted({
				userId: USER,
				at: "2026-08-31T00:00:00.000Z",
			});

			expect(commands.find((c) => c.name === "UpdateCommand")).toBeUndefined();
		});
	});

	describe("findExportRecipient", () => {
		function createRecipientFakeClient(opts: {
			indexed?: Record<string, unknown>;
			byEmail?: Record<string, unknown>;
		}): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
			const commands: CapturedCommand[] = [];
			const client = {
				send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
					const name = command.constructor.name;
					commands.push({ name, input: command.input });
					if (name === "QueryCommand") {
						const rows = opts.indexed ? [opts.indexed] : [];
						return { Items: rows, Count: rows.length };
					}
					return { Item: opts.byEmail };
				}) as DynamoDBDocumentClient["send"],
			};
			return { client: client as typeof client & DynamoDBDocumentClient, commands };
		}

		it("returns the address, deletedAt and marker from a consistent read", async () => {
			const { client, commands } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: {
					email: "user@example.com",
					userId: "abc123",
					deletedAt: "2026-08-31T00:00:00.000Z",
					exportDeliveredRequestedAt: "2026-08-30T00:00:00.000Z",
					exportFailedRequestedAt: "2026-08-31T00:00:00.000Z",
				},
			});

			const recipient = await initAuth(client).findExportRecipient(USER);

			expect(recipient).toEqual({
				email: "user@example.com",
				deletedAt: "2026-08-31T00:00:00.000Z",
				exportDeliveredRequestedAt: "2026-08-30T00:00:00.000Z",
				exportFailedRequestedAt: "2026-08-31T00:00:00.000Z",
			});
			const get = commands.find((c) => c.name === "GetCommand");
			expect(get?.input).toMatchObject({
				TableName: "users",
				Key: { email: "user@example.com" },
				ConsistentRead: true,
			});
		});

		it("reads the stored Send to Kindle address so the export carries it", async () => {
			const { client, commands } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: { email: "user@example.com", userId: "abc123", kindleAddress: "reader@kindle.com" },
			});

			const recipient = await initAuth(client).findExportRecipient(USER);

			expect(recipient?.kindleAddress).toBe("reader@kindle.com");
			const get = commands.find((c) => c.name === "GetCommand");
			expect(Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames))).toContain("kindleAddress");
		});

		it("reads the weekly book switch and last sent time so the export carries them", async () => {
			const { client, commands } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: {
					email: "user@example.com",
					userId: "abc123",
					weeklyBook: "on",
					weeklyBookSentAt: "2026-12-20T00:00:00.000Z",
				},
			});

			const recipient = await initAuth(client).findExportRecipient(USER);

			expect(recipient?.weeklyBook).toBe("on");
			expect(recipient?.weeklyBookSentAt).toBe("2026-12-20T00:00:00.000Z");
			const get = commands.find((c) => c.name === "GetCommand");
			expect(Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames))).toEqual(
				expect.arrayContaining(["weeklyBook", "weeklyBookSentAt"]),
			);
		});

		it("reads the reader's stored language so the export email is written in it", async () => {
			const { client, commands } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: { email: "user@example.com", userId: "abc123", locale: "en-AU" },
			});

			const recipient = await initAuth(client).findExportRecipient(USER);

			expect(recipient?.locale).toBe("en-AU");
			const get = commands.find((c) => c.name === "GetCommand");
			expect(Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames))).toContain("locale");
		});

		it("reads the language the reader's browser last asked for so the export email can follow System Settings", async () => {
			const { client, commands } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: { email: "user@example.com", userId: "abc123", systemLocale: "en-AU" },
			});

			const recipient = await initAuth(client).findExportRecipient(USER);

			expect(recipient?.systemLocale).toBe("en-AU");
			const get = commands.find((c) => c.name === "GetCommand");
			expect(Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames))).toContain("systemLocale");
		});

		it("returns null when the index has no row", async () => {
			const { client } = createRecipientFakeClient({});

			expect(await initAuth(client).findExportRecipient(USER)).toBeNull();
		});

		it("returns null when the index is stale and the row is gone", async () => {
			const { client } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
			});

			expect(await initAuth(client).findExportRecipient(USER)).toBeNull();
		});

		it("returns null when the address now belongs to another userId", async () => {
			const { client } = createRecipientFakeClient({
				indexed: { email: "user@example.com", userId: "abc123" },
				byEmail: { email: "user@example.com", userId: "someone-else" },
			});

			expect(await initAuth(client).findExportRecipient(USER)).toBeNull();
		});
	});

	describe("markExportDelivered", () => {
		it("writes the marker conditioned on the same user and an older marker", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).markExportDelivered({
				userId: USER,
				email: "user@example.com",
				requestedAt: "2026-08-31T00:00:00.000Z",
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET exportDeliveredRequestedAt = :requestedAt",
				ExpressionAttributeValues: { ":requestedAt": "2026-08-31T00:00:00.000Z", ":userId": "abc123" },
			});
			expect(update?.input.ConditionExpression).toContain("attribute_exists(email)");
			expect(update?.input.ConditionExpression).toContain("userId = :userId");
			expect(update?.input.ConditionExpression).toContain(
				"(attribute_not_exists(exportDeliveredRequestedAt) OR exportDeliveredRequestedAt < :requestedAt)",
			);
		});

		it("treats a refused condition as success", async () => {
			const { client } = createWriteFakeClient({
				fail: new ConditionalCheckFailedException({ $metadata: {}, message: "refused" }),
			});

			await initAuth(client).markExportDelivered({
				userId: USER,
				email: "user@example.com",
				requestedAt: "2026-08-31T00:00:00.000Z",
			});
		});

		it("rethrows any other error", async () => {
			const { client } = createWriteFakeClient({ fail: new Error("throttled") });

			await expect(
				initAuth(client).markExportDelivered({
					userId: USER,
					email: "user@example.com",
					requestedAt: "2026-08-31T00:00:00.000Z",
				}),
			).rejects.toThrow("throttled");
		});
	});

	describe("markExportFailed", () => {
		it("fences an older failure against the account and both export markers", async () => {
			const { client, commands } = createQueryFakeClient({ row: { email: "user@example.com", userId: "abc123" } });
			const requestedAt = "2026-08-31T00:00:00.000Z";
			await initAuth(client).markExportFailed({ userId: USER, requestedAt });
			const update = commands.find((command) => command.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET exportFailedRequestedAt = :requestedAt",
				ExpressionAttributeValues: { ":requestedAt": requestedAt, ":userId": USER },
			});
			expect(update?.input.ConditionExpression).toContain("userId = :userId AND attribute_not_exists(deletedAt)");
			expect(update?.input.ConditionExpression).toContain("exportFailedRequestedAt < :requestedAt");
			expect(update?.input.ConditionExpression).toContain("exportDeliveredRequestedAt < :requestedAt");
		});

		it("only queries for the user when the account has gone", async () => {
			const { client, commands } = createQueryFakeClient({});
			await initAuth(client).markExportFailed({ userId: USER, requestedAt: "2026-08-31T00:00:00.000Z" });
			expect(commands.map((command) => command.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("userExistsByEmail", () => {
		it("returns true when a matching row exists", async () => {
			const client: Partial<DynamoDBDocumentClient> = {
				send: (async () => ({ Count: 1 })) as DynamoDBDocumentClient["send"],
			};
			const auth = initDynamoDbAuth({
		observeSession: () => {},
				client: client as typeof client & DynamoDBDocumentClient,
				usersTableName: "users",
				sessionsTableName: "sessions",
			});

			const exists = await auth.userExistsByEmail("existing@example.com");

			expect(exists).toBe(true);
		});

		it("returns false when no row matches", async () => {
			const client: Partial<DynamoDBDocumentClient> = {
				send: (async () => ({ Count: 0 })) as DynamoDBDocumentClient["send"],
			};
			const auth = initDynamoDbAuth({
		observeSession: () => {},
				client: client as typeof client & DynamoDBDocumentClient,
				usersTableName: "users",
				sessionsTableName: "sessions",
			});

			const exists = await auth.userExistsByEmail("missing@example.com");

			expect(exists).toBe(false);
		});
	});

	describe("findUserContactByUserId", () => {
		it("returns email and verification status via the userId-index", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", emailVerified: true },
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact).toEqual({ email: "user@example.com", emailVerified: true, earlyIntentionalSaves: 0 });
			expect(commands.find((c) => c.name === "QueryCommand")?.input.IndexName).toBe("userId-index");
		});

		it("returns null when no row exists for the id", async () => {
			const { client } = createQueryFakeClient({});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact).toBeNull();
		});

		it("carries the deletion instant so background senders can tell an account being erased", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					deletedAt: "2026-10-10T12:00:00.000Z",
				},
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact?.deletedAt).toBe("2026-10-10T12:00:00.000Z");
		});

		it("carries the queue digest opt-out instant from the row", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					queueDigestOptOutAt: "2026-09-30T10:00:00.000Z",
				},
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact).toStrictEqual({
				email: "user@example.com",
				emailVerified: true,
				queueDigestOptOutAt: "2026-09-30T10:00:00.000Z",
				registeredAt: undefined,
				earlyIntentionalSaves: 0,
				deletedAt: undefined,
				locale: undefined,
				systemLocale: undefined,
				mainlandChinaSeenAt: undefined,
			});
		});

		it("reports no queue digest opt-out for a row that never opted out", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", emailVerified: true },
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact).toStrictEqual({
				email: "user@example.com",
				emailVerified: true,
				queueDigestOptOutAt: undefined,
				registeredAt: undefined,
				earlyIntentionalSaves: 0,
				deletedAt: undefined,
				locale: undefined,
				systemLocale: undefined,
				mainlandChinaSeenAt: undefined,
			});
		});

		it("carries the signup instant and the early intentional save count from the row", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-11-06T00:00:00.000Z",
					earlyIntentionalSaves: 3,
				},
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact?.registeredAt).toBe("2026-11-06T00:00:00.000Z");
			expect(contact?.earlyIntentionalSaves).toBe(3);
		});

		it("carries the reader's stored language so background emails use it", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", emailVerified: true, locale: "en-AU" },
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact?.locale).toBe("en-AU");
		});

		it("carries the language the reader's browser last asked for so background emails can follow System Settings", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", emailVerified: true, systemLocale: "en-AU" },
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact?.systemLocale).toBe("en-AU");
		});

		it("carries when the reader was first seen in mainland China, so emails can leave generated text out", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", mainlandChinaSeenAt: "2026-12-26T10:00:00.000Z" },
			});

			const contact = await initAuth(client).findUserContactByUserId(USER);

			expect(contact?.mainlandChinaSeenAt).toBe("2026-12-26T10:00:00.000Z");
		});
	});

	describe("setQueueDigestOptOut", () => {
		it("sets the opt-out instant conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setQueueDigestOptOut({
				userId: USER,
				optedOutAt: "2026-09-30T10:00:00.000Z",
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET queueDigestOptOutAt = :optedOutAt",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":optedOutAt": "2026-09-30T10:00:00.000Z" },
			});
		});

		it("removes the opt-out instant when opting back in", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setQueueDigestOptOut({ userId: USER, optedOutAt: undefined });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "REMOVE queueDigestOptOutAt",
				ConditionExpression: "attribute_exists(email)",
			});
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setQueueDigestOptOut({
				userId: USER,
				optedOutAt: "2026-09-30T10:00:00.000Z",
			});

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("setKindleAddress", () => {
		it("stores the address conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setKindleAddress({
				userId: USER,
				kindleAddress: KindleAddressSchema.parse("reader@kindle.com"),
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET kindleAddress = :kindleAddress",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":kindleAddress": "reader@kindle.com" },
			});
		});

		it("removes the address, the switch and any claimed book together", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setKindleAddress({ userId: USER, kindleAddress: undefined });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "REMOVE kindleAddress, weeklyBook, weeklyBookIssue",
				ConditionExpression: "attribute_exists(email)",
			});
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setKindleAddress({
				userId: USER,
				kindleAddress: KindleAddressSchema.parse("reader@kindle.com"),
			});

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("markActivationThresholdReached", () => {
		it("stores the crossing instant conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).markActivationThresholdReached({
				userId: USER,
				at: new Date("2026-12-08T10:00:00.000Z"),
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET activationThresholdReachedAt = :at",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":at": "2026-12-08T10:00:00.000Z" },
			});
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).markActivationThresholdReached({
				userId: USER,
				at: new Date("2026-12-08T10:00:00.000Z"),
			});

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("recordMainlandChinaSeen", () => {
		const AT = new Date("2026-12-26T10:00:00.000Z");

		it("stores the instant only on this reader's live row that does not hold one yet", async () => {
			const { client, commands } = createQueryFakeClient({ row: { email: "user@example.com", userId: "abc123" } });

			await initAuth(client).recordMainlandChinaSeen({ userId: USER, at: AT });

			expect(commands.find((c) => c.name === "UpdateCommand")?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET mainlandChinaSeenAt = :at",
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt) AND attribute_not_exists(mainlandChinaSeenAt)",
				ExpressionAttributeValues: { ":userId": USER, ":at": "2026-12-26T10:00:00.000Z" },
			});
		});

		it("costs a marked reader one index read and no write", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", mainlandChinaSeenAt: "2026-12-20T10:00:00.000Z" },
			});

			await initAuth(client).recordMainlandChinaSeen({ userId: USER, at: AT });

			expect(commands.map((c) => [c.name, c.input.IndexName])).toEqual([["QueryCommand", "userId-index"]]);
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).recordMainlandChinaSeen({ userId: USER, at: AT });

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});

		it("accepts losing to a concurrent mark or an account deletion", async () => {
			let updates = 0;
			const { client } = createCounterFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
				onUpdate: () => {
					updates++;
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "conditional" });
				},
			});

			await initAuth(client).recordMainlandChinaSeen({ userId: USER, at: AT });

			expect(updates).toBe(1);
		});
	});

	describe("setKeepOfferDismissed", () => {
		it("stores the dismissal instant conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setKeepOfferDismissed({
				userId: USER,
				dismissedAt: new Date("2026-12-09T10:00:00.000Z"),
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET keepOfferDismissedAt = :dismissedAt",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":dismissedAt": "2026-12-09T10:00:00.000Z" },
			});
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setKeepOfferDismissed({
				userId: USER,
				dismissedAt: new Date("2026-12-09T10:00:00.000Z"),
			});

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("setUserDisplayName", () => {
		it("sets the display name conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setUserDisplayName({
				userId: USER,
				displayName: DisplayNameSchema.parse("James Davis"),
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET displayName = :displayName",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":displayName": "James Davis" },
			});
		});

		it("removes the display name when it is cleared", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setUserDisplayName({ userId: USER, displayName: undefined });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "REMOVE displayName",
				ConditionExpression: "attribute_exists(email)",
			});
		});

		it("no-ops when the user row is already gone", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setUserDisplayName({
				userId: USER,
				displayName: DisplayNameSchema.parse("James Davis"),
			});

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("countEarlyIntentionalSave", () => {
		const AT = new Date("2026-11-04T00:00:00.000Z");
		const ROW = { email: "user@example.com", userId: "abc123" };

		it("adds to the counter on the row the userId-index names, guarded by the 72 h window", async () => {
			const { client, commands } = createCounterFakeClient({
				row: ROW,
				onUpdate: () => ({
					...ROW,
					registeredAt: "2026-11-03T00:00:00.000Z",
					earlyIntentionalSaves: 2,
					signupOAuthClientId: "hutch-firefox-extension",
				}),
			});

			const result = await initAuth(client).countEarlyIntentionalSave({ userId: USER, at: AT });

			expect(result).toEqual({
				inWindow: true,
				count: 2,
				registeredAt: "2026-11-03T00:00:00.000Z",
				signupOAuthClientId: OAuthClientIdSchema.parse("hutch-firefox-extension"),
			});
			expect(commands.map((c) => c.name)).toEqual(["QueryCommand", "UpdateCommand"]);
			expect(commands[0].input.IndexName).toBe("userId-index");
			const update = commands[1].input;
			expect(update.Key).toEqual({ email: "user@example.com" });
			expect(update.UpdateExpression).toContain("ADD earlyIntentionalSaves");
			expect(update.ConditionExpression).toContain("registeredAt >= :windowStart");
			expect(update.ReturnValues).toBe("ALL_NEW");
			expect(update.ExpressionAttributeValues).toEqual({
				":one": 1,
				":windowStart": "2026-11-01T00:00:00.000Z",
			});
		});

		it("reports a null client for a row with no signup client", async () => {
			const { client } = createCounterFakeClient({
				row: ROW,
				onUpdate: () => ({ ...ROW, registeredAt: "2026-11-03T00:00:00.000Z", earlyIntentionalSaves: 1 }),
			});

			const result = await initAuth(client).countEarlyIntentionalSave({ userId: USER, at: AT });

			expect(result).toMatchObject({ inWindow: true, count: 1, signupOAuthClientId: null });
		});

		it("reports out of the window when the condition fails, as on a legacy row with no registeredAt", async () => {
			const { client } = createCounterFakeClient({
				row: ROW,
				onUpdate: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "outside" });
				},
			});

			expect(await initAuth(client).countEarlyIntentionalSave({ userId: USER, at: AT })).toEqual({ inWindow: false });
		});

		it("rethrows any other update failure", async () => {
			const { client } = createCounterFakeClient({
				row: ROW,
				onUpdate: () => {
					throw new Error("throttled");
				},
			});

			await expect(initAuth(client).countEarlyIntentionalSave({ userId: USER, at: AT })).rejects.toThrow("throttled");
		});

		it("sends no update when the userId-index finds no row", async () => {
			const { client, commands } = createCounterFakeClient({});

			expect(await initAuth(client).countEarlyIntentionalSave({ userId: USER, at: AT })).toEqual({ inWindow: false });
			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});
	});

	describe("findUserById", () => {
		it("returns id, verification status, and registeredAt via the userId-index", async () => {
			const { client, commands } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-04-20T00:00:00.000Z",
				},
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user).toEqual({
				userId: "abc123",
				email: "user@example.com",
				emailVerified: true,
				registeredAt: "2026-04-20T00:00:00.000Z",
				signupOAuthClientId: null,
				earlyIntentionalSaves: 0,
			});
			expect(commands.find((c) => c.name === "QueryCommand")?.input.IndexName).toBe("userId-index");
		});

		it("carries the language choice the row holds", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", locale: "en-AU" },
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user?.locale).toBe("en-AU");
		});

		it("carries the Send to Kindle address the row holds", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", kindleAddress: "reader@free.kindle.com" },
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user?.kindleAddress).toBe("reader@free.kindle.com");
		});

		it("carries the keep-offer state the row holds", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-04-20T00:00:00.000Z",
					activationThresholdReachedAt: "2026-04-21T00:00:00.000Z",
					keepOfferDismissedAt: "2026-04-22T00:00:00.000Z",
					earlyIntentionalSaves: 3,
				},
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user).toMatchObject({
				activationThresholdReachedAt: "2026-04-21T00:00:00.000Z",
				keepOfferDismissedAt: "2026-04-22T00:00:00.000Z",
				earlyIntentionalSaves: 3,
			});
		});

		it("returns the OAuth client the user signed up through", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-04-20T00:00:00.000Z",
					signupOAuthClientId: "ios-app",
				},
			});

			const user = await initAuth(client).findUserById(USER);

			assert(user, "user must be returned");
			expect(user.signupOAuthClientId).toBe("ios-app");
		});

		it("returns null when no row exists for the id", async () => {
			const { client } = createQueryFakeClient({});

			const user = await initAuth(client).findUserById(USER);

			expect(user).toBeNull();
		});

		it("carries the deletion instant so background jobs can tell an account being erased", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-04-20T00:00:00.000Z",
					deletedAt: "2026-10-10T12:00:00.000Z",
				},
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user?.deletedAt).toBe("2026-10-10T12:00:00.000Z");
		});

		it("carries the display name the reader set, so the header can name them", async () => {
			const { client } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					emailVerified: true,
					registeredAt: "2026-04-20T00:00:00.000Z",
					displayName: "James Davis",
				},
			});

			const user = await initAuth(client).findUserById(USER);

			expect(user).toEqual({
				userId: "abc123",
				email: "user@example.com",
				emailVerified: true,
				registeredAt: "2026-04-20T00:00:00.000Z",
				displayName: "James Davis",
				signupOAuthClientId: null,
				earlyIntentionalSaves: 0,
			});
		});
	});

	describe("findUserPasswordStatus", () => {
		it("reports the password and when it last changed via the userId-index", async () => {
			const { client, commands } = createQueryFakeClient({
				row: {
					email: "user@example.com",
					userId: "abc123",
					passwordHash: "hashed",
					passwordUpdatedAt: "2026-04-18T09:30:00.000Z",
				},
			});

			const status = await initAuth(client).findUserPasswordStatus(USER);

			expect(status).toEqual({ kind: "set", updatedAt: "2026-04-18T09:30:00.000Z" });
			expect(commands.find((c) => c.name === "QueryCommand")?.input.IndexName).toBe("userId-index");
		});

		it("reports a password with no known change time for a row written before the stamp existed", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", passwordHash: "hashed" },
			});

			const status = await initAuth(client).findUserPasswordStatus(USER);

			expect(status).toEqual({ kind: "set", updatedAt: undefined });
		});

		it("reports no password for an account that signs in with Google or Apple", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", emailVerified: true },
			});

			const status = await initAuth(client).findUserPasswordStatus(USER);

			expect(status).toEqual({ kind: "not-set" });
		});

		it("returns null when no row exists for the id", async () => {
			const { client } = createQueryFakeClient({});

			const status = await initAuth(client).findUserPasswordStatus(USER);

			expect(status).toBeNull();
		});
	});

	describe("updatePassword", () => {
		it("records when the password changed together with the new hash, conditionally so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).updatePassword({
				email: "User@Example.com",
				password: "a-new-password",
				updatedAt: "2026-10-15T08:00:00.000Z",
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET passwordHash = :hash, passwordUpdatedAt = :updatedAt",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":hash": expect.any(String), ":updatedAt": "2026-10-15T08:00:00.000Z" },
			});
		});
	});

	describe("createUserWithPasswordHash", () => {
		it("writes the user row and canonical claim in one transaction for Gmail", async () => {
			const { client, commands } = createWriteFakeClient();

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "John.Doe+promo@gmail.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			assert(result.ok, "create should succeed");
			const tx = commands.find((c) => c.name === "TransactWriteCommand");
			expect(tx?.input).toMatchObject({
				TransactItems: [
					{
						Put: {
							Item: {
								email: "john.doe+promo@gmail.com",
								userId: result.userId,
								canonicalEmail: "johndoe@gmail.com",
							},
							ConditionExpression: "attribute_not_exists(email)",
						},
					},
					{
						Put: {
							Item: { email: "canonical#johndoe@gmail.com", ownerUserId: result.userId },
							ConditionExpression: "attribute_not_exists(email)",
						},
					},
				],
			});
		});

		it("writes a single conditional put (no transaction) for a non-Gmail address", async () => {
			const { client, commands } = createWriteFakeClient();

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			expect(result.ok).toBe(true);
			expect(commands.some((c) => c.name === "TransactWriteCommand")).toBe(false);
			const put = commands.find((c) => c.name === "PutCommand");
			expect(put?.input).toMatchObject({
				Item: { email: "user@example.com", canonicalEmail: "user@example.com" },
				ConditionExpression: "attribute_not_exists(email)",
			});
		});

		it("maps a Gmail transaction cancelled on the delivery-email key to email-already-exists", async () => {
			const { client } = createWriteFakeClient({ fail: cancelled(["ConditionalCheckFailed", "None"]) });

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "john.doe@gmail.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("maps a Gmail transaction cancelled on the canonical-claim key to email-already-exists", async () => {
			const { client } = createWriteFakeClient({ fail: cancelled(["None", "ConditionalCheckFailed"]) });

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "john.doe@gmail.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("rethrows a Gmail transaction cancelled for a non-conditional reason (e.g. throttling)", async () => {
			const { client } = createWriteFakeClient({ fail: cancelled(["ThrottlingError", "None"]) });

			await expect(
				initAuth(client).createUserWithPasswordHash({
					email: "john.doe@gmail.com",
					passwordHash: "hashed",
					attribution: undefined,
					signupOAuthClientId: null,
				}),
			).rejects.toThrow(TransactionCanceledException);
		});

		it("maps a conditional-check failure on a non-Gmail put to email-already-exists", async () => {
			const { client } = createWriteFakeClient({
				fail: new ConditionalCheckFailedException({ $metadata: {}, message: "exists" }),
			});

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});
		it("records the password as changed at the instant the account was registered", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			const item = commands.find((c) => c.name === "PutCommand")?.input.Item;
			assert(item && typeof item === "object", "expected a PutCommand item");
			const { registeredAt, passwordUpdatedAt } = Object.fromEntries(Object.entries(item));
			expect(typeof registeredAt).toBe("string");
			expect(passwordUpdatedAt).toBe(registeredAt);
		});

		it("stores the OAuth client the user signed up through", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: OAuthClientIdSchema.parse("ios-app"),
			});

			const put = commands.find((c) => c.name === "PutCommand");
			expect(put?.input).toMatchObject({ Item: { signupOAuthClientId: "ios-app" } });
		});

		it("keeps the attribute off the row when the signup came through no OAuth client", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			const put = commands.find((c) => c.name === "PutCommand");
			assert(put, "expected a PutCommand");
			expect(put.input.Item).not.toHaveProperty("signupOAuthClientId");
		});
	});

	describe("createAppleUser", () => {
		it("stores the Apple refresh token on the verified user row", async () => {
			const { client, commands } = createWriteFakeClient();

			const result = await initAuth(client).createAppleUser({
				email: "User@Example.com",
				userId: USER,
				appleRefreshToken: "apple-refresh-1",
				signupOAuthClientId: null,
			});

			assert(result.ok, "create should succeed");
			const put = commands.find((c) => c.name === "PutCommand");
			expect(put?.input).toMatchObject({
				Item: {
					email: "user@example.com",
					userId: USER,
					emailVerified: true,
					appleRefreshToken: "apple-refresh-1",
				},
			});
		});

		it("stores the OAuth client the Apple user signed up through", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createAppleUser({
				email: "user@example.com",
				userId: USER,
				appleRefreshToken: "apple-refresh-1",
				signupOAuthClientId: OAuthClientIdSchema.parse("ios-app"),
			});

			const put = commands.find((c) => c.name === "PutCommand");
			expect(put?.input).toMatchObject({ Item: { signupOAuthClientId: "ios-app" } });
		});

		it("stores the OAuth client the Google user signed up through", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createGoogleUser({
				email: "user@example.com",
				userId: USER,
				signupOAuthClientId: OAuthClientIdSchema.parse("hutch-chrome-extension"),
			});

			const put = commands.find((c) => c.name === "PutCommand");
			expect(put?.input).toMatchObject({ Item: { signupOAuthClientId: "hutch-chrome-extension" } });
		});

		it("keeps Google rows free of the appleRefreshToken attribute", async () => {
			const { client, commands } = createWriteFakeClient();

			const result = await initAuth(client).createGoogleUser({
				email: "user@example.com",
				userId: USER,
				signupOAuthClientId: null,
			});

			assert(result.ok, "create should succeed");
			const put = commands.find((c) => c.name === "PutCommand");
			assert(put, "expected a PutCommand");
			expect(put.input.Item).not.toHaveProperty("appleRefreshToken");
		});

		it("writes a federated row with no password and so no record of a password change", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).createGoogleUser({ email: "user@example.com", userId: USER, signupOAuthClientId: null });

			const put = commands.find((c) => c.name === "PutCommand");
			assert(put, "expected a PutCommand");
			expect(put.input.Item).toEqual({
				email: "user@example.com",
				userId: USER,
				emailVerified: true,
				registeredAt: expect.any(String),
				canonicalEmail: "user@example.com",
			});
		});
	});

	describe("the reader's language choice at account creation", () => {
		const creators = [
			{
				name: "createUserWithPasswordHash",
				create: (client: DynamoDBDocumentClient, locale: "en-AU" | undefined) =>
					initAuth(client).createUserWithPasswordHash({ email: "user@example.com", passwordHash: "hashed", attribution: undefined, signupOAuthClientId: null, locale }),
			},
			{
				name: "createGoogleUser",
				create: (client: DynamoDBDocumentClient, locale: "en-AU" | undefined) =>
					initAuth(client).createGoogleUser({ email: "user@example.com", userId: USER, signupOAuthClientId: null, locale }),
			},
			{
				name: "createAppleUser",
				create: (client: DynamoDBDocumentClient, locale: "en-AU" | undefined) =>
					initAuth(client).createAppleUser({ email: "user@example.com", userId: USER, appleRefreshToken: "apple-refresh-1", signupOAuthClientId: null, locale }),
			},
		];

		it.each(creators)("$name writes the language it is given", async ({ create }) => {
			const { client, commands } = createWriteFakeClient();

			await create(client, "en-AU");

			expect(commands.find((c) => c.name === "PutCommand")?.input).toMatchObject({ Item: { locale: "en-AU" } });
		});

		it.each(creators)("$name writes no language attribute when none is given", async ({ create }) => {
			const { client, commands } = createWriteFakeClient();

			await create(client, undefined);

			const put = commands.find((c) => c.name === "PutCommand");
			assert(put, "expected a PutCommand");
			expect(put.input.Item).not.toHaveProperty("locale");
		});
	});

	describe("saveAppleRefreshToken", () => {
		it("updates the normalized row conditionally so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).saveAppleRefreshToken({
				email: "User@Example.com",
				appleRefreshToken: "apple-refresh-2",
			});

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET appleRefreshToken = :token",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":token": "apple-refresh-2" },
			});
		});
	});

	describe("findAppleRefreshTokenByUserId", () => {
		it("returns the stored token via the userId-index", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "u@example.com", userId: "abc123", appleRefreshToken: "apple-refresh-3" },
			});

			const token = await initAuth(client).findAppleRefreshTokenByUserId(USER);

			expect(token).toBe("apple-refresh-3");
			const query = commands.find((c) => c.name === "QueryCommand");
			expect(query?.input).toMatchObject({ IndexName: "userId-index" });
		});

		it("returns null when the user row has no stored token", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "u@example.com", userId: "abc123" },
			});

			expect(await initAuth(client).findAppleRefreshTokenByUserId(USER)).toBe(null);
		});

		it("returns null when no row exists for the id", async () => {
			const { client } = createQueryFakeClient({});

			expect(await initAuth(client).findAppleRefreshTokenByUserId(USER)).toBe(null);
		});
	});

	describe("destroyUserSessions", () => {
		it("queries the sessions userId-index and deletes each session by id", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { sessionId: "sess-1", userId: "abc123", expiresAt: 9999999999, emailVerified: true },
			});

			await initAuth(client).destroyUserSessions(USER);

			const query = commands.find((c) => c.name === "QueryCommand");
			expect(query?.input).toMatchObject({
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": "abc123" },
			});
			const del = commands.find((c) => c.name === "DeleteCommand");
			expect(del?.input).toMatchObject({ Key: { sessionId: "sess-1" } });
		});

		it("deletes nothing when the user has no sessions", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).destroyUserSessions(USER);

			expect(commands.some((c) => c.name === "DeleteCommand")).toBe(false);
		});

		it("paginates the userId-index, feeding each page's key back as ExclusiveStartKey", async () => {
			const { client, commands } = createPaginatedQueryFakeClient([
				{
					rows: [{ sessionId: "sess-1", userId: "abc123", expiresAt: 9999999999, emailVerified: true }],
					lastEvaluatedKey: { sessionId: "sess-1" },
				},
				{ rows: [{ sessionId: "sess-2", userId: "abc123", expiresAt: 9999999999, emailVerified: true }] },
			]);

			await initAuth(client).destroyUserSessions(USER);

			const queries = commands.filter((c) => c.name === "QueryCommand");
			expect(queries).toHaveLength(2);
			expect(queries[0]?.input.ExclusiveStartKey).toBeUndefined();
			expect(queries[1]?.input.ExclusiveStartKey).toEqual({ sessionId: "sess-1" });
			const deleted = commands.filter((c) => c.name === "DeleteCommand").map((c) => c.input.Key);
			expect(deleted).toEqual([{ sessionId: "sess-1" }, { sessionId: "sess-2" }]);
		});
	});

	describe("destroyOAuthGrantSessions", () => {
		const GRANT = OAuthGrantIdSchema.parse("grant-a");
		const sessionRow = (sessionId: string) => ({ sessionId, userId: "abc123", expiresAt: 9999999999, emailVerified: true, oauthGrantId: "grant-a" });
		const conditionFailed = () => new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" });

		it("queries the sessions userId-index the same way destroyUserSessions does", async () => {
			const grantScoped = createQueryFakeClient({ row: sessionRow("sess-1") });
			const userWide = createQueryFakeClient({ row: sessionRow("sess-1") });

			await initAuth(grantScoped.client).destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT });
			await initAuth(userWide.client).destroyUserSessions(USER);

			const grantScopedQuery = grantScoped.commands.find((c) => c.name === "QueryCommand");
			const userWideQuery = userWide.commands.find((c) => c.name === "QueryCommand");
			assert(grantScopedQuery, "the grant-scoped delete must query the index");
			expect(grantScopedQuery.input).toEqual(userWideQuery?.input);
		});

		it("deletes each session only on the condition that it carries the grant, returning the deleted row", async () => {
			const { client, commands } = createPaginatedQueryFakeClient([{ rows: [sessionRow("sess-1"), sessionRow("sess-2")] }]);

			await initAuth(client).destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT });

			const deletes = commands.filter((c) => c.name === "DeleteCommand").map((c) => c.input);
			expect(deletes).toEqual([
				{ TableName: "sessions", Key: { sessionId: "sess-1" }, ConditionExpression: "oauthGrantId = :grant", ExpressionAttributeValues: { ":grant": "grant-a" }, ReturnValues: "ALL_OLD" },
				{ TableName: "sessions", Key: { sessionId: "sess-2" }, ConditionExpression: "oauthGrantId = :grant", ExpressionAttributeValues: { ":grant": "grant-a" }, ReturnValues: "ALL_OLD" },
			]);
		});

		it("keeps a session the condition refuses, still deletes the others, and observes only the deleted ones", async () => {
			const { client, commands } = createPaginatedQueryFakeClient(
				[{ rows: [sessionRow("sess-web"), sessionRow("sess-app")] }],
				{
					onDelete: async (input) => {
						const key = z.object({ Key: z.object({ sessionId: z.string() }) }).parse(input).Key;
						if (key.sessionId === "sess-web") throw conditionFailed();
						return { Attributes: sessionRow(key.sessionId) };
					},
				},
			);
			const observations: unknown[] = [];
			const auth = initDynamoDbAuth({ client, usersTableName: "users", sessionsTableName: "sessions", observeSession: (event) => { observations.push(event); } });

			await auth.destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT });

			expect(commands.filter((c) => c.name === "DeleteCommand").map((c) => c.input.Key)).toEqual([{ sessionId: "sess-web" }, { sessionId: "sess-app" }]);
			expect(observations).toEqual([{ event: "session_deleted", sessionId: "sess-app", userId: "abc123", expiresAt: 9999999999 }]);
		});

		it("rejects when a delete fails for any reason other than the grant condition", async () => {
			const { client } = createPaginatedQueryFakeClient(
				[{ rows: [sessionRow("sess-1")] }],
				{ onDelete: async () => { throw new Error("throughput exceeded"); } },
			);

			await expect(initAuth(client).destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT })).rejects.toThrow("throughput exceeded");
		});

		it("paginates the userId-index, feeding each page's key back as ExclusiveStartKey", async () => {
			const { client, commands } = createPaginatedQueryFakeClient([
				{ rows: [sessionRow("sess-1")], lastEvaluatedKey: { sessionId: "sess-1" } },
				{ rows: [sessionRow("sess-2")] },
			]);

			await initAuth(client).destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT });

			const queries = commands.filter((c) => c.name === "QueryCommand");
			expect(queries).toHaveLength(2);
			expect(queries[0]?.input.ExclusiveStartKey).toBeUndefined();
			expect(queries[1]?.input.ExclusiveStartKey).toEqual({ sessionId: "sess-1" });
			expect(commands.filter((c) => c.name === "DeleteCommand").map((c) => c.input.Key)).toEqual([{ sessionId: "sess-1" }, { sessionId: "sess-2" }]);
		});

		it("deletes nothing when the user has no sessions", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).destroyOAuthGrantSessions({ userId: USER, oauthGrantId: GRANT });

			expect(commands.filter((c) => c.name === "DeleteCommand")).toEqual([]);
		});
	});

	describe("createSession", () => {
		it("remembers the grant that minted the session when the bearer carries one", async () => {
			const { client, commands } = createWriteFakeClient();

			const sessionId = await initAuth(client).createSession({ userId: USER, emailVerified: true, oauthGrantId: OAuthGrantIdSchema.parse("grant-1") });

			const put = commands.find((command) => command.name === "PutCommand");
			assert(put, "createSession issues a PutCommand");
			expect(put.input.Item).toStrictEqual({ sessionId, userId: "abc123", emailVerified: true, expiresAt: expect.any(Number), oauthGrantId: "grant-1" });
		});

		it("writes no grant attribute for a session minted by a login", async () => {
			const { client, commands } = createWriteFakeClient();

			const sessionId = await initAuth(client).createSession({ userId: USER, emailVerified: true });

			const put = commands.find((command) => command.name === "PutCommand");
			assert(put, "createSession issues a PutCommand");
			expect(put.input.Item).toStrictEqual({ sessionId, userId: "abc123", emailVerified: true, expiresAt: expect.any(Number) });
		});
	});

	describe("createSession for an age-locked account", () => {
		function lockedUserClient(userRow: Record<string, unknown>) {
			const commands: CapturedCommand[] = [];
			const client = {
				send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
					commands.push({ name: command.constructor.name, input: command.input });
					if (command.constructor.name === "QueryCommand") return { Items: [userRow], Count: 1 };
					if (command.constructor.name === "GetCommand") return { Item: userRow };
					return {};
				}) as DynamoDBDocumentClient["send"],
			};
			return { client: client as typeof client & DynamoDBDocumentClient, commands };
		}

		it("marks the session locked when the user row holds a lock, read consistently", async () => {
			const { client, commands } = lockedUserClient({ email: "user@example.com", userId: "abc123", ageLockedAt: "2026-11-20T00:00:00.000Z" });

			const sessionId = await initAuth(client).createSession({ userId: USER, emailVerified: true });

			const get = commands.find((command) => command.name === "GetCommand");
			expect(get?.input).toMatchObject({ Key: { email: "user@example.com" }, ConsistentRead: true });
			const put = commands.find((command) => command.name === "PutCommand");
			assert(put, "createSession issues a PutCommand");
			expect(put.input.Item).toStrictEqual({ sessionId, userId: "abc123", emailVerified: true, expiresAt: expect.any(Number), ageLocked: true });
		});

		it("copies the reader's language choice and the language the browser last asked for from the user row onto the session, read in the same consistent get", async () => {
			const { client, commands } = lockedUserClient({ email: "user@example.com", userId: "abc123", locale: "en-AU", systemLocale: "en-US" });

			const sessionId = await initAuth(client).createSession({ userId: USER, emailVerified: true });

			const get = commands.find((command) => command.name === "GetCommand");
			expect(get?.input).toMatchObject({ ConsistentRead: true });
			const projected = Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames));
			expect(projected).toContain("locale");
			expect(projected).toContain("systemLocale");
			const put = commands.find((command) => command.name === "PutCommand");
			assert(put, "createSession issues a PutCommand");
			expect(put.input.Item).toStrictEqual({
				sessionId,
				userId: "abc123",
				emailVerified: true,
				expiresAt: expect.any(Number),
				locale: "en-AU",
				systemLocale: "en-US",
			});
		});

		it("leaves the session unlocked when the user row holds no lock", async () => {
			const { client, commands } = lockedUserClient({ email: "user@example.com", userId: "abc123" });

			const sessionId = await initAuth(client).createSession({ userId: USER, emailVerified: true });

			const put = commands.find((command) => command.name === "PutCommand");
			assert(put, "createSession issues a PutCommand");
			expect(put.input.Item).toStrictEqual({ sessionId, userId: "abc123", emailVerified: true, expiresAt: expect.any(Number) });
		});
	});

	describe("markAgeLocked", () => {
		it("sets the lock once, conditionally on the row existing", async () => {
			const { client, commands } = createQueryFakeClient({ row: { email: "user@example.com", userId: "abc123" } });

			await initAuth(client).markAgeLocked({ userId: USER, at: "2026-11-20T00:00:00.000Z" });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "SET ageLockedAt = if_not_exists(ageLockedAt, :at)",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":at": "2026-11-20T00:00:00.000Z" },
			});
		});

		it("refuses a user with no row", async () => {
			const { client } = createQueryFakeClient({});

			await expect(initAuth(client).markAgeLocked({ userId: USER, at: "2026-11-20T00:00:00.000Z" })).rejects.toThrow(
				"markAgeLocked: no user row for userId",
			);
		});
	});

	describe("clearAgeLock", () => {
		it("removes a lock from a live account", async () => {
			const { client, commands } = createQueryFakeClient({ row: { email: "user@example.com", userId: "abc123" } });

			expect(await initAuth(client).clearAgeLock(USER)).toBe("unlocked");

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toMatchObject({
				Key: { email: "user@example.com" },
				UpdateExpression: "REMOVE ageLockedAt",
				ConditionExpression: "attribute_exists(ageLockedAt) AND attribute_not_exists(deletedAt)",
			});
		});

		it("reports not-locked when the condition fails or the user row is gone", async () => {
			const conditionFailed = {
				send: (async (command: { constructor: { name: string } }) => {
					if (command.constructor.name === "QueryCommand") return { Items: [{ email: "user@example.com", userId: "abc123" }], Count: 1 };
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" });
				}) as DynamoDBDocumentClient["send"],
			};
			const { client: noRow } = createQueryFakeClient({});

			expect(await initAuth(conditionFailed as typeof conditionFailed & DynamoDBDocumentClient).clearAgeLock(USER)).toBe("not-locked");
			expect(await initAuth(noRow).clearAgeLock(USER)).toBe("not-locked");
		});
	});

	describe("renewSession", () => {
		it("attributes renewal and deletion to the previous session row", async () => {
			const observations: unknown[] = [];
			const userId = UserIdSchema.parse("session-owner");
			const previous = { sessionId: "sid", userId, expiresAt: 123, emailVerified: true };
			const commands: CapturedCommand[] = [];
			const client = { send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
				commands.push({ name: command.constructor.name, input: command.input });
				return { Attributes: previous };
			}) as DynamoDBDocumentClient["send"] } as DynamoDBDocumentClient;
			const auth = initDynamoDbAuth({ client, usersTableName: "users", sessionsTableName: "sessions", observeSession: event => { observations.push(event); } });
			await auth.renewSession({ sessionId: "sid" });
			await auth.destroySession("sid");
			expect(commands.map(command => command.input.ReturnValues)).toEqual(["ALL_OLD", "ALL_OLD"]);
			expect(observations).toEqual([
				{ event: "session_renewed", sessionId: "sid", userId, previousExpiresAt: 123, expiresAt: expect.any(Number) },
				{ event: "session_deleted", sessionId: "sid", userId, expiresAt: 123 },
			]);
		});
		it("renews conditionally so a deleted or expired row is never resurrected", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);

			const outcome = await auth.renewSession({ sessionId: "sid" });

			expect(outcome).toBe("renewed");
			const update = commands.find((command) => command.name === "UpdateCommand");
			assert(update, "renewSession issues an UpdateCommand");
			expect(update.input).toMatchObject({
				Key: { sessionId: "sid" },
				UpdateExpression: "SET expiresAt = :expiresAt",
				ConditionExpression: "attribute_exists(sessionId) AND expiresAt >= :now",
			});
			expect(update.input.ExpressionAttributeValues).toStrictEqual({ ":expiresAt": expect.any(Number), ":now": expect.any(Number) });
			const values = z.object({ ":expiresAt": z.number(), ":now": z.number() }).parse(update.input.ExpressionAttributeValues);
			expect(values[":expiresAt"] - values[":now"]).toBe(180 * 24 * 60 * 60);
		});

		it("rebinds the session to the grant that renewed it when the bearer carries one", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);

			const outcome = await auth.renewSession({ sessionId: "sid", oauthGrantId: OAuthGrantIdSchema.parse("grant-1") });

			expect(outcome).toBe("renewed");
			const update = commands.find((command) => command.name === "UpdateCommand");
			assert(update, "renewSession issues an UpdateCommand");
			expect(update.input).toMatchObject({
				Key: { sessionId: "sid" },
				UpdateExpression: "SET expiresAt = :expiresAt, oauthGrantId = :grant",
				ConditionExpression: "attribute_exists(sessionId) AND expiresAt >= :now",
				ExpressionAttributeValues: { ":grant": "grant-1" },
			});
		});

		it("reports session-gone when the row is missing or already expired", async () => {
			const { client } = createWriteFakeClient({
				fail: new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" }),
			});
			const auth = initAuth(client);

			expect(await auth.renewSession({ sessionId: "sid" })).toBe("session-gone");
		});

		it("rethrows any other write failure rather than reporting session-gone", async () => {
			const { client } = createWriteFakeClient({ fail: new Error("dynamo unavailable") });
			const auth = initAuth(client);

			await expect(auth.renewSession({ sessionId: "sid" })).rejects.toThrow("dynamo unavailable");
		});
	});

	describe("setSessionReadlistFilter", () => {
		it("stores the chips on the session row, only while the row exists", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);

			await auth.setSessionReadlistFilter({ sessionId: "sid", filter: { time: ["5-10"], saved: ["week"] } });

			expect(commands).toEqual([
				{
					name: "UpdateCommand",
					input: expect.objectContaining({
						Key: { sessionId: "sid" },
						UpdateExpression: "SET readlistFilter = :filter",
						ConditionExpression: "attribute_exists(sessionId)",
						ExpressionAttributeValues: { ":filter": { time: ["5-10"], saved: ["week"] } },
					}),
				},
			]);
		});

		it("removes the attribute when no chip is ticked", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);

			await auth.setSessionReadlistFilter({ sessionId: "sid", filter: { time: [], saved: [] } });

			expect(commands[0]?.input).toMatchObject({
				UpdateExpression: "REMOVE readlistFilter",
				ConditionExpression: "attribute_exists(sessionId)",
			});
		});

		it("does nothing when the session was already destroyed", async () => {
			const { client } = createWriteFakeClient({
				fail: new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" }),
			});
			const auth = initAuth(client);

			await auth.setSessionReadlistFilter({ sessionId: "sid", filter: { time: ["5-10"], saved: [] } });
		});

		it("rethrows any other write failure", async () => {
			const { client } = createWriteFakeClient({ fail: new Error("dynamo unavailable") });
			const auth = initAuth(client);

			await expect(
				auth.setSessionReadlistFilter({ sessionId: "sid", filter: { time: ["5-10"], saved: [] } }),
			).rejects.toThrow("dynamo unavailable");
		});
	});

	describe("markSessionAdminMfaVerified", () => {
		const mark = { sessionId: "sid", at: 1_800_000_000, email: "Ops@Readplace.com", totpStep: 60_000_000 };
		const conditionFailed = () => new ConditionalCheckFailedException({ $metadata: {}, message: "condition failed" });

		it("claims the code's step on the admin's row, then stamps the time on the session row", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);

			const outcome = await auth.markSessionAdminMfaVerified(mark);

			expect(outcome).toEqual({ kind: "verified" });
			expect(commands).toEqual([
				{
					name: "UpdateCommand",
					input: expect.objectContaining({
						TableName: "users",
						Key: { email: "ops@readplace.com" },
						UpdateExpression: "SET adminTotpLastStep = :step",
						ConditionExpression:
							"attribute_exists(email) AND (attribute_not_exists(adminTotpLastStep) OR adminTotpLastStep < :step)",
						ExpressionAttributeValues: { ":step": 60_000_000 },
					}),
				},
				{
					name: "UpdateCommand",
					input: expect.objectContaining({
						TableName: "sessions",
						Key: { sessionId: "sid" },
						UpdateExpression: "SET adminMfaVerifiedAt = :at",
						ConditionExpression: "attribute_exists(sessionId)",
						ExpressionAttributeValues: { ":at": 1_800_000_000 },
					}),
				},
			]);
		});

		it("refuses a step that is not newer than the last accepted one and leaves the session unmarked", async () => {
			const { client, commands } = createWriteFakeClient({ fail: conditionFailed(), failOnTable: "users" });
			const auth = initAuth(client);

			const outcome = await auth.markSessionAdminMfaVerified(mark);

			expect(outcome).toEqual({ kind: "code-already-used" });
			expect(commands.map((command) => command.input.TableName)).toEqual(["users"]);
		});

		it("writes nothing to a session that was already destroyed", async () => {
			const { client } = createWriteFakeClient({ fail: conditionFailed(), failOnTable: "sessions" });
			const auth = initAuth(client);

			const outcome = await auth.markSessionAdminMfaVerified(mark);

			expect(outcome).toEqual({ kind: "verified" });
		});

		it("survives a renewal, which only sets the session's other fields", async () => {
			const { client, commands } = createWriteFakeClient();
			const auth = initAuth(client);
			await auth.markSessionAdminMfaVerified(mark);

			await auth.renewSession({ sessionId: "sid" });
			await auth.renewSession({ sessionId: "sid", oauthGrantId: OAuthGrantIdSchema.parse("grant-1") });

			const renewals = commands.slice(2);
			expect(renewals.map((command) => command.name)).toEqual(["UpdateCommand", "UpdateCommand"]);
			expect(renewals.map((command) => command.input.UpdateExpression)).toEqual([
				"SET expiresAt = :expiresAt",
				"SET expiresAt = :expiresAt, oauthGrantId = :grant",
			]);
		});

		it("rethrows any other write failure", async () => {
			const { client } = createWriteFakeClient({ fail: new Error("dynamo unavailable") });
			const auth = initAuth(client);

			await expect(auth.markSessionAdminMfaVerified(mark)).rejects.toThrow("dynamo unavailable");
		});
	});

	describe("findSessionAdminMfaVerifiedAt", () => {
		function capturingSessionRowClient(item: Record<string, unknown> | undefined): {
			client: DynamoDBDocumentClient;
			commands: CapturedCommand[];
		} {
			const commands: CapturedCommand[] = [];
			const client = {
				send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
					commands.push({ name: command.constructor.name, input: command.input });
					return { Item: item };
				}) as DynamoDBDocumentClient["send"],
			};
			return { client: client as typeof client & DynamoDBDocumentClient, commands };
		}

		it("reads the mark back with a consistent read", async () => {
			const { client, commands } = capturingSessionRowClient({
				sessionId: "sid",
				userId: "abc123",
				expiresAt: 1,
				adminMfaVerifiedAt: 1_800_000_000,
			});
			const auth = initAuth(client);

			expect(await auth.findSessionAdminMfaVerifiedAt("sid")).toBe(1_800_000_000);
			expect(commands[0]?.input).toMatchObject({ Key: { sessionId: "sid" }, ConsistentRead: true });
		});

		it("reads no mark from a session that never passed the challenge", async () => {
			const { client } = capturingSessionRowClient({ sessionId: "sid", userId: "abc123", expiresAt: 1 });

			expect(await initAuth(client).findSessionAdminMfaVerifiedAt("sid")).toBe(undefined);
		});

		it("reads no mark for a missing session", async () => {
			const { client } = capturingSessionRowClient(undefined);

			expect(await initAuth(client).findSessionAdminMfaVerifiedAt("sid")).toBe(undefined);
		});
	});

	function sessionRowClient(item: Record<string, unknown> | undefined): DynamoDBDocumentClient {
		const client = {
			send: (async () => ({ Item: item })) as DynamoDBDocumentClient["send"],
		};
		return client as typeof client & DynamoDBDocumentClient;
	}

	describe("findSessionReadlistFilter", () => {
		it("reads the chips stored on the session row", async () => {
			const auth = initAuth(
				sessionRowClient({
					sessionId: "sid",
					userId: "abc123",
					expiresAt: 1,
					readlistFilter: { time: ["5-10"], saved: [] },
				}),
			);

			expect(await auth.findSessionReadlistFilter("sid")).toEqual({ time: ["5-10"], saved: [] });
		});

		it("reads no filter from a session row that holds none", async () => {
			const auth = initAuth(sessionRowClient({ sessionId: "sid", userId: "abc123", expiresAt: 1 }));

			expect(await auth.findSessionReadlistFilter("sid")).toBe(undefined);
		});

		it("reads no filter for a missing session", async () => {
			const auth = initAuth(sessionRowClient(undefined));

			expect(await auth.findSessionReadlistFilter("sid")).toBe(undefined);
		});
	});

	describe("findSessionOAuthGrant", () => {
		it("reads the grant the session row remembers", async () => {
			const auth = initAuth(sessionRowClient({ sessionId: "sid", userId: "abc123", expiresAt: 1, oauthGrantId: "grant-1" }));

			expect(await auth.findSessionOAuthGrant("sid")).toBe("grant-1");
		});

		it("reads no grant from a session row that holds none", async () => {
			const auth = initAuth(sessionRowClient({ sessionId: "sid", userId: "abc123", expiresAt: 1 }));

			expect(await auth.findSessionOAuthGrant("sid")).toBe(undefined);
		});

		it("reads no grant for a missing session", async () => {
			const auth = initAuth(sessionRowClient(undefined));

			expect(await auth.findSessionOAuthGrant("sid")).toBe(undefined);
		});
	});

	describe("verifyCredentials", () => {
		async function verifyAgainstStoredPassword(password: string) {
			const storedRow = {
				email: "user@example.com",
				userId: "abc123",
				passwordHash: await hashPassword("password123"),
				emailVerified: true,
			};
			const client = {
				send: (async () => ({ Item: storedRow })) as DynamoDBDocumentClient["send"],
			};
			return initAuth(client as typeof client & DynamoDBDocumentClient).verifyCredentials({
				email: "User@Example.com",
				password,
			});
		}

		it("accepts the password the row was stored with", async () => {
			expect(await verifyAgainstStoredPassword("password123")).toEqual({
				ok: true,
				userId: "abc123",
				emailVerified: true,
			});
		});

		it("refuses any other password", async () => {
			expect(await verifyAgainstStoredPassword("wrong-password")).toEqual({
				ok: false,
				reason: "invalid-credentials",
			});
		});
	});

	describe("markEmailVerified", () => {
		it("marks the normalized email's row verified only while the row exists", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).markEmailVerified("User@Example.com");

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET emailVerified = :val",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":val": true },
			});
		});
	});

	describe("markSessionEmailVerified", () => {
		it("marks the session verified", async () => {
			const { client, commands } = createWriteFakeClient();

			await initAuth(client).markSessionEmailVerified("sess-1");

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "sessions",
				Key: { sessionId: "sess-1" },
				UpdateExpression: "SET emailVerified = :val",
				ExpressionAttributeValues: { ":val": true },
			});
		});
	});

	describe("closeUserAccount", () => {
		it("writes nothing when no user has the id", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).closeUserAccount(USER);

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});

		it("deletes the user row of a non-Gmail account", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).closeUserAccount(USER);

			const del = commands.find((c) => c.name === "DeleteCommand");
			expect(del?.input).toStrictEqual({ TableName: "users", Key: { email: "user@example.com" } });
		});

		it("deletes a Gmail account's user row and canonical claim in one transaction", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "john.doe+promo@gmail.com", userId: "abc123" },
			});

			await initAuth(client).closeUserAccount(USER);

			const tx = commands.find((c) => c.name === "TransactWriteCommand");
			expect(tx?.input).toStrictEqual({
				TransactItems: [
					{ Delete: { TableName: "users", Key: { email: "john.doe+promo@gmail.com" } } },
					{ Delete: { TableName: "users", Key: { email: "canonical#johndoe@gmail.com" } } },
				],
			});
		});
	});

	describe("home readlist preference", () => {
		const preference = { slug: ReadlistSlugSchema.parse("weekend"), createdAt: "2026-11-01T00:00:00.000Z" };

		it("writes the preference to the live account and reads it from the base table", async () => {
			const row = { email: "user@example.com", userId: USER };
			const { client, commands } = createQueryFakeClient({ row });
			const query = client.send;
			client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
				if (command.constructor.name === "GetCommand") {
					commands.push({ name: "GetCommand", input: command.input });
					return { Item: { ...row, homeReadlist: preference } };
				}
				return Reflect.apply(query, client, [command]);
			}) as DynamoDBDocumentClient["send"];
			const auth = initAuth(client);

			expect(await auth.setHomeReadlist({ userId: USER, preference })).toBe(true);
			expect(await auth.findHomeReadlist(USER)).toEqual(preference);
			expect(commands.find(({ name }) => name === "UpdateCommand")?.input).toMatchObject({
				Key: { email: row.email },
				UpdateExpression: "SET homeReadlist = :preference",
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
				ExpressionAttributeValues: { ":userId": USER, ":preference": preference },
			});
			expect(commands.find(({ name }) => name === "GetCommand")?.input).toMatchObject({ ConsistentRead: true });
		});

		it.each([
			{ slug: HomeReadlistSlugSchema.parse("~hand-picked") },
			{ slug: HomeReadlistSlugSchema.parse("default") },
			preference,
		])("reads back a stored %o", async (stored) => {
			const row = { email: "user@example.com", userId: USER, homeReadlist: stored };
			const { client } = createQueryFakeClient({ row });
			const query = client.send;
			client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
				if (command.constructor.name === "GetCommand") return { Item: row };
				return Reflect.apply(query, client, [command]);
			}) as DynamoDBDocumentClient["send"];

			expect(await initAuth(client).findHomeReadlist(USER)).toEqual(stored);
		});

		it("has no preference to read or write when the account is missing", async () => {
			const auth = initAuth(createQueryFakeClient({}).client);
			expect(await auth.findHomeReadlist(USER)).toBeUndefined();
			expect(await auth.setHomeReadlist({ userId: USER, preference })).toBe(false);
		});
	});

	describe("setUserLocale", () => {
		function localeClient(opts: {
			userRow?: Record<string, unknown>;
			sessionPages: { rows: Record<string, unknown>[]; lastEvaluatedKey?: Record<string, unknown> }[];
			userConditionFails?: boolean;
			goneSessionIds?: string[];
		}): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
			const commands: CapturedCommand[] = [];
			let sessionQueries = 0;
			const client = {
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
			return { client: client as typeof client & DynamoDBDocumentClient, commands };
		}

		const userRow = { email: "user@example.com", userId: "abc123" };

		it("writes the choice to the live user row and to every session across query pages", async () => {
			const { client, commands } = localeClient({
				userRow,
				sessionPages: [
					{ rows: [{ sessionId: "sess-1" }], lastEvaluatedKey: { sessionId: "sess-1" } },
					{ rows: [{ sessionId: "sess-2" }] },
				],
			});

			expect(await initAuth(client).setUserLocale({ userId: USER, locale: "en-AU" })).toBe(true);

			const updates = commands.filter((c) => c.name === "UpdateCommand");
			expect(updates[0]?.input).toMatchObject({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET #locale = :locale",
				ExpressionAttributeNames: { "#locale": "locale" },
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
				ExpressionAttributeValues: { ":userId": "abc123", ":locale": "en-AU" },
			});
			const sessionQueries = commands.filter((c) => c.name === "QueryCommand" && c.input.TableName === "sessions");
			expect(sessionQueries[0]?.input).toMatchObject({ IndexName: "userId-index", ExpressionAttributeValues: { ":userId": "abc123" } });
			expect(sessionQueries[1]?.input.ExclusiveStartKey).toEqual({ sessionId: "sess-1" });
			expect(updates.slice(1).map((c) => c.input)).toMatchObject([
				{ TableName: "sessions", Key: { sessionId: "sess-1" }, UpdateExpression: "SET #locale = :locale", ConditionExpression: "attribute_exists(sessionId)", ExpressionAttributeValues: { ":locale": "en-AU" } },
				{ TableName: "sessions", Key: { sessionId: "sess-2" }, UpdateExpression: "SET #locale = :locale", ConditionExpression: "attribute_exists(sessionId)", ExpressionAttributeValues: { ":locale": "en-AU" } },
			]);
		});

		it("skips a session deleted between the query and its update", async () => {
			const { client, commands } = localeClient({
				userRow,
				sessionPages: [{ rows: [{ sessionId: "gone" }, { sessionId: "live" }] }],
				goneSessionIds: ["gone"],
			});

			expect(await initAuth(client).setUserLocale({ userId: USER, locale: "en-AU" })).toBe(true);

			const sessionUpdates = commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "sessions");
			expect(sessionUpdates.map((c) => c.input.Key)).toEqual([{ sessionId: "gone" }, { sessionId: "live" }]);
		});

		it("returns false and writes nothing when no user has the id", async () => {
			const { client, commands } = localeClient({ sessionPages: [{ rows: [{ sessionId: "sess-1" }] }] });

			expect(await initAuth(client).setUserLocale({ userId: USER, locale: "en-AU" })).toBe(false);

			expect(commands.some((c) => c.name === "UpdateCommand")).toBe(false);
		});

		it("returns false and leaves the sessions alone when the account's deletion is in flight", async () => {
			const { client, commands } = localeClient({
				userRow: { ...userRow, deletedAt: "2026-12-01T00:00:00.000Z" },
				sessionPages: [{ rows: [{ sessionId: "sess-1" }] }],
				userConditionFails: true,
			});

			expect(await initAuth(client).setUserLocale({ userId: USER, locale: "en-AU" })).toBe(false);

			expect(commands.some((c) => c.input.TableName === "sessions")).toBe(false);
		});
	});

	describe("setUserTextSize", () => {
		it("writes nothing when no user has the id", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setUserTextSize({ userId: USER, textSize: "large" });

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});

		it("sets the size conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setUserTextSize({ userId: USER, textSize: "large" });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET textSize = :textSize",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":textSize": "large" },
			});
		});

		it("is read back with the user", async () => {
			const { client } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123", textSize: "largest" },
			});

			expect((await initAuth(client).findUserById(USER))?.textSize).toBe("largest");
		});
	});

	describe("setUserAppearance", () => {
		it("writes nothing when no user has the id", async () => {
			const { client, commands } = createQueryFakeClient({});

			await initAuth(client).setUserAppearance({ userId: USER, appearance: AppearancePreferenceSchema.parse("dark") });

			expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
		});

		it("sets the appearance conditionally on the user's row, so a deleted account cannot be resurrected", async () => {
			const { client, commands } = createQueryFakeClient({
				row: { email: "user@example.com", userId: "abc123" },
			});

			await initAuth(client).setUserAppearance({ userId: USER, appearance: AppearancePreferenceSchema.parse("dark") });

			const update = commands.find((c) => c.name === "UpdateCommand");
			expect(update?.input).toStrictEqual({
				TableName: "users",
				Key: { email: "user@example.com" },
				UpdateExpression: "SET appearance = :appearance",
				ConditionExpression: "attribute_exists(email)",
				ExpressionAttributeValues: { ":appearance": "dark" },
			});
		});
	});

	describe("signup on an email that already has an account", () => {
		const exists = () => new ConditionalCheckFailedException({ $metadata: {}, message: "exists" });

		it("refuses a password-hash signup", async () => {
			const { client } = createWriteFakeClient({ fail: exists() });

			const result = await initAuth(client).createUserWithPasswordHash({
				email: "user@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("refuses an Apple signup", async () => {
			const { client } = createWriteFakeClient({ fail: exists() });

			const result = await initAuth(client).createAppleUser({
				email: "user@example.com",
				userId: USER,
				appleRefreshToken: "apple-refresh-1",
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});
	});
});

describe("initDynamoDbUserContact", () => {
	function initUserContact(client: DynamoDBDocumentClient) {
		return initDynamoDbUserContact({ client, usersTableName: "users" });
	}

	it("finds the email through the users table's userId-index alone", async () => {
		const { client, commands } = createQueryFakeClient({
			row: { email: "user@example.com", userId: "abc123" },
		});

		const email = await initUserContact(client).findEmailByUserId(USER);

		expect(email).toBe("user@example.com");
		expect(commands.map((c) => [c.name, c.input.TableName, c.input.IndexName])).toEqual([
			["QueryCommand", "users", "userId-index"],
		]);
	});

	it("returns a null email when no row exists for the id", async () => {
		const { client } = createQueryFakeClient({});

		expect(await initUserContact(client).findEmailByUserId(USER)).toBeNull();
	});

	it("returns the same contact the full auth provider returns", async () => {
		const row = {
			email: "user@example.com",
			userId: "abc123",
			emailVerified: true,
			registeredAt: "2026-10-01T00:00:00.000Z",
			earlyIntentionalSaves: 2,
		};

		const contact = await initUserContact(createQueryFakeClient({ row }).client).findUserContactByUserId(USER);

		expect(contact).toEqual(await initAuth(createQueryFakeClient({ row }).client).findUserContactByUserId(USER));
		expect(contact).toEqual({
			email: "user@example.com",
			emailVerified: true,
			registeredAt: "2026-10-01T00:00:00.000Z",
			earlyIntentionalSaves: 2,
		});
	});

	it("returns a null contact when no row exists for the id", async () => {
		const { client } = createQueryFakeClient({});

		expect(await initUserContact(client).findUserContactByUserId(USER)).toBeNull();
	});
});

describe("initDynamoDbWeeklyBook", () => {
	const INDEXED = { email: "user@example.com", userId: "abc123" };
	const EMAIL = AccountEmailSchema.parse("user@example.com");
	const KINDLE = KindleAddressSchema.parse("reader@kindle.com");
	const DUE_AT = "2026-12-20T00:00:00.000Z";
	const AT = new Date("2026-12-20T01:00:00.000Z");
	const NEXT = new Date("2026-12-27T00:30:00.000Z");

	const initWeeklyBook = (client: DynamoDBDocumentClient) => initDynamoDbWeeklyBook({ client, usersTableName: "users" });

	function createWeeklyBookFakeClient(opts: {
		indexed?: Record<string, unknown>;
		byEmail?: Record<string, unknown>;
		conditionFails?: boolean;
	}): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
		const commands: CapturedCommand[] = [];
		const client = {
			send: (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
				const name = command.constructor.name;
				commands.push({ name, input: command.input });
				if (name === "QueryCommand") return { Items: opts.indexed ? [opts.indexed] : [], Count: 1 };
				if (name === "GetCommand") return { Item: opts.byEmail };
				if (opts.conditionFails) {
					throw new ConditionalCheckFailedException({ message: "condition failed", $metadata: {} });
				}
				return {};
			}) as DynamoDBDocumentClient["send"],
		};
		return { client: client as typeof client & DynamoDBDocumentClient, commands };
	}

	it("turns the book on only for a live, verified reader with an address, and keeps an existing due time", async () => {
		const { client, commands } = createWeeklyBookFakeClient({ indexed: INDEXED });

		expect(await initWeeklyBook(client).setWeeklyBook({ userId: USER, on: true, at: AT })).toBe("saved");

		expect(commands.find((c) => c.name === "UpdateCommand")?.input).toStrictEqual({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "SET weeklyBook = :on, weeklyBookDueAt = if_not_exists(weeklyBookDueAt, :at)",
			ConditionExpression:
				"attribute_exists(kindleAddress) AND emailVerified = :verified AND attribute_not_exists(deletedAt)",
			ExpressionAttributeValues: { ":on": "on", ":at": "2026-12-20T01:00:00.000Z", ":verified": true },
		});
	});

	it("turns the book off and drops a claimed book, keeping the due and sent times", async () => {
		const { client, commands } = createWeeklyBookFakeClient({ indexed: INDEXED });

		expect(await initWeeklyBook(client).setWeeklyBook({ userId: USER, on: false, at: AT })).toBe("saved");

		expect(commands.find((c) => c.name === "UpdateCommand")?.input).toStrictEqual({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "REMOVE weeklyBook, weeklyBookIssue",
			ConditionExpression: "attribute_exists(email)",
		});
	});

	it("answers refused when the condition fails", async () => {
		const { client } = createWeeklyBookFakeClient({ indexed: INDEXED, conditionFails: true });

		expect(await initWeeklyBook(client).setWeeklyBook({ userId: USER, on: true, at: AT })).toBe("refused");
	});

	it("answers refused without a write when no row exists for the id", async () => {
		const { client, commands } = createWeeklyBookFakeClient({});

		expect(await initWeeklyBook(client).setWeeklyBook({ userId: USER, on: true, at: AT })).toBe("refused");
		expect(commands.map((c) => c.name)).toEqual(["QueryCommand"]);
	});

	it("lists the due readers of every index page", async () => {
		const { client, commands } = createPaginatedQueryFakeClient([
			{
				rows: [{ email: "a@example.com", userId: "reader-a", weeklyBook: "on", weeklyBookDueAt: "2026-12-19T00:00:00.000Z" }],
				lastEvaluatedKey: { email: "a@example.com" },
			},
			{ rows: [{ email: "b@example.com", userId: "reader-b", weeklyBook: "on", weeklyBookDueAt: DUE_AT }] },
		]);

		expect(await initWeeklyBook(client).listDueWeeklyBooks({ dueBy: AT })).toEqual([
			{ userId: "reader-a", dueAt: "2026-12-19T00:00:00.000Z" },
			{ userId: "reader-b", dueAt: DUE_AT },
		]);
		expect(commands.map((c) => c.input.ExclusiveStartKey)).toEqual([undefined, { email: "a@example.com" }]);
		expect(commands[0].input).toMatchObject({
			TableName: "users",
			IndexName: "weekly-book-index",
			KeyConditionExpression: "weeklyBook = :on AND weeklyBookDueAt <= :dueBy",
			ExpressionAttributeValues: { ":on": "on", ":dueBy": "2026-12-20T01:00:00.000Z" },
		});
	});

	it("reads every weekly book field of the reader from a consistent read", async () => {
		const issue = { dueAt: DUE_AT, claimedAt: "2026-12-20T00:10:00.000Z", urls: ["https://example.com/a"] };
		const { client, commands } = createWeeklyBookFakeClient({
			indexed: INDEXED,
			byEmail: {
				...INDEXED,
				emailVerified: true,
				kindleAddress: "reader@kindle.com",
				weeklyBook: "on",
				weeklyBookDueAt: NEXT.toISOString(),
				weeklyBookSentAt: "2026-12-13T00:00:00.000Z",
				weeklyBookIssue: issue,
				deletedAt: "2026-12-21T00:00:00.000Z",
				ageLockedAt: "2026-12-22T00:00:00.000Z",
				locale: "en-AU",
				systemLocale: "en-US",
			},
		});

		expect(await initWeeklyBook(client).findWeeklyBookReader(USER)).toEqual({
			email: "user@example.com",
			emailVerified: true,
			on: true,
			kindleAddress: "reader@kindle.com",
			dueAt: NEXT.toISOString(),
			sentAt: "2026-12-13T00:00:00.000Z",
			issue,
			deletedAt: "2026-12-21T00:00:00.000Z",
			ageLockedAt: "2026-12-22T00:00:00.000Z",
			locale: "en-AU",
			systemLocale: "en-US",
		});
		const get = commands.find((c) => c.name === "GetCommand");
		expect(get?.input).toMatchObject({ TableName: "users", Key: { email: "user@example.com" }, ConsistentRead: true });
		expect(
			Object.values(z.record(z.string(), z.string()).parse(get?.input.ExpressionAttributeNames)).sort(),
		).toEqual([
			"ageLockedAt", "deletedAt", "email", "emailVerified", "kindleAddress", "locale", "systemLocale", "userId",
			"weeklyBook", "weeklyBookDueAt", "weeklyBookIssue", "weeklyBookSentAt",
		]);
	});

	it("reads no reader when the id is unknown, the row is gone, or the address belongs to another userId", async () => {
		const unknown = createWeeklyBookFakeClient({});
		const gone = createWeeklyBookFakeClient({ indexed: INDEXED });
		const reassigned = createWeeklyBookFakeClient({
			indexed: INDEXED,
			byEmail: { email: "user@example.com", userId: "someone-else" },
		});

		for (const { client } of [unknown, gone, reassigned]) {
			expect(await initWeeklyBook(client).findWeeklyBookReader(USER)).toBeNull();
		}
	});

	it("claims the due week for the address the book was built for", async () => {
		const { client, commands } = createWeeklyBookFakeClient({});

		const outcome = await initWeeklyBook(client).claimWeeklyBook({
			userId: USER,
			email: EMAIL,
			kindleAddress: KINDLE,
			dueAt: DUE_AT,
			nextDueAt: NEXT,
			claimedAt: AT,
			urls: ["https://example.com/a"],
		});

		expect(outcome).toBe("claimed");
		expect(commands[0].input).toStrictEqual({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "SET weeklyBookDueAt = :nextDueAt, weeklyBookIssue = :issue",
			ConditionExpression:
				"userId = :userId AND weeklyBook = :on AND weeklyBookDueAt = :dueAt AND kindleAddress = :kindleAddress AND emailVerified = :verified AND attribute_not_exists(deletedAt) AND attribute_not_exists(ageLockedAt)",
			ExpressionAttributeValues: {
				":nextDueAt": "2026-12-27T00:30:00.000Z",
				":issue": { dueAt: DUE_AT, claimedAt: "2026-12-20T01:00:00.000Z", urls: ["https://example.com/a"] },
				":userId": "abc123",
				":on": "on",
				":dueAt": DUE_AT,
				":kindleAddress": "reader@kindle.com",
				":verified": true,
			},
		});
	});

	it("answers lost when another run took the week or the reader changed something", async () => {
		const { client } = createWeeklyBookFakeClient({ conditionFails: true });

		const outcome = await initWeeklyBook(client).claimWeeklyBook({
			userId: USER,
			email: EMAIL,
			kindleAddress: KINDLE,
			dueAt: DUE_AT,
			nextDueAt: NEXT,
			claimedAt: AT,
			urls: [],
		});

		expect(outcome).toBe("lost");
	});

	it("moves the due time on only while the book is still due then", async () => {
		const { client, commands } = createWeeklyBookFakeClient({ conditionFails: true });

		await initWeeklyBook(client).postponeWeeklyBook({ userId: USER, email: EMAIL, dueAt: DUE_AT, nextDueAt: NEXT });

		expect(commands[0].input).toStrictEqual({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "SET weeklyBookDueAt = :nextDueAt",
			ConditionExpression: "userId = :userId AND weeklyBook = :on AND weeklyBookDueAt = :dueAt",
			ExpressionAttributeValues: {
				":nextDueAt": "2026-12-27T00:30:00.000Z",
				":userId": "abc123",
				":on": "on",
				":dueAt": DUE_AT,
			},
		});
	});

	it("records the send and drops the claimed book", async () => {
		const { client, commands } = createWeeklyBookFakeClient({});

		await initWeeklyBook(client).finishWeeklyBook({ userId: USER, email: EMAIL, sentAt: AT });

		expect(commands[0].input).toStrictEqual({
			TableName: "users",
			Key: { email: "user@example.com" },
			UpdateExpression: "SET weeklyBookSentAt = :sentAt REMOVE weeklyBookIssue",
			ConditionExpression: "userId = :userId",
			ExpressionAttributeValues: { ":sentAt": "2026-12-20T01:00:00.000Z", ":userId": "abc123" },
		});
	});
});
