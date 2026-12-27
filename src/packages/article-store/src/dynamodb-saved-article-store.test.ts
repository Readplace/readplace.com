import { emailIssueKeyPrefix } from "@packages/domain/inbox";
import { canonicalRemovalKey, HIGHLIGHT_KEY_PREFIX } from "./user-readlist-partition";
import { bookmarkKey, bookmarkKeyForId, SaveAttemptIdSchema } from "@packages/domain/article";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { z } from "zod";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
	TransactionCanceledException,
} from "@packages/storage-client";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { articleWords, GENERATED_CONTENT_OUTSIDE_A_REQUEST, MinutesSchema, ReaderArticleHashId, resolveArticleDiscovery, viewerFor } from "@packages/domain/article";
import type { SaveProvenance } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import { EnclosureSchema } from "@packages/media-contracts";
import { ArticlePurgedAfterRequest } from "@packages/provider-contracts/article-store";
import { ArticleSummaryRow } from "./dynamodb-generated-summary";
import { initDynamoDbSavedArticleStore, savedBookmarkFromRow } from "./dynamodb-saved-article-store";

const USER = "abc123" as UserId;
const URL = "https://example.com/article";
const RESOURCE_ID = "example.com/article";
const ROUTE_ID = ReaderArticleHashId.from(URL).value;
const TWO_MINUTES = MinutesSchema.parse(2);
const provenance: SaveProvenance = { kind: "client", clientName: "chrome" };

const OPEN_CHECK = "attribute_exists(#url) AND attribute_not_exists(deletingAt)";

const copyPut = (commands: CapturedCommand[]) =>
	commands.flatMap((command) => command.input.TransactItems ?? []).find((item) => item.Put !== undefined)?.Put;

const cancelledWith = (...reasons: { Code: string; Item?: Record<string, { S: string }> }[]) => () => {
	throw new TransactionCanceledException({ message: "cancelled", $metadata: {}, CancellationReasons: reasons });
};
const PASSED = { Code: "None" };
const FAILED = { Code: "ConditionalCheckFailed" };
const CONFLICT = { Code: "TransactionConflict" };

interface CapturedCommand {
	name: string;
	input: {
		TransactItems?: { Put?: CapturedCommand["input"]; Update?: CapturedCommand["input"]; ConditionCheck?: CapturedCommand["input"] }[];
		ConditionExpression?: string;
		ConsistentRead?: boolean;
		ExclusiveStartKey?: Record<string, unknown>;
		ExpressionAttributeNames?: Record<string, string>;
		ExpressionAttributeValues?: Record<string, unknown>;
		FilterExpression?: string;
		IndexName?: string;
		Item?: Record<string, unknown>;
		Key?: Record<string, unknown>;
		KeyConditionExpression?: string;
		Limit?: number;
		ProjectionExpression?: string;
		RequestItems?: Record<string, { Keys?: Record<string, unknown>[]; ProjectionExpression?: string; ConsistentRead?: boolean }>;
		ReturnValues?: string;
		ReturnValuesOnConditionCheckFailure?: string;
		ScanIndexForward?: boolean;
		Select?: string;
		TableName?: string;
		UpdateExpression?: string;
	};
}

type CommandResponse = Record<string, unknown> | ((input: CapturedCommand["input"]) => Record<string, unknown>);

/** Records every command sent and replays canned responses keyed by command
 * type, so a test can assert the exact UpdateExpression / ConditionExpression /
 * IndexName the store builds. Each command type can be given a FIFO readlist of
 * responses (to drive the store's `do/while` pagination loops over
 * `LastEvaluatedKey`) plus a default for any further calls. A function response
 * is invoked so a test can throw to simulate a failed conditional write. */
const isHighlightQuery = (input: CapturedCommand["input"]) =>
	String(input.ExpressionAttributeValues?.[":prefix"]).startsWith(HIGHLIGHT_KEY_PREFIX);

function createFakeClient(
	responses: Partial<Record<string, { readlist?: CommandResponse[]; default?: CommandResponse }>> = {},
): { client: DynamoDBDocumentClient; commands: CapturedCommand[] } {
	const commands: CapturedCommand[] = [];
	const readlists = new Map<string, CommandResponse[]>();
	for (const [name, spec] of Object.entries(responses)) {
		readlists.set(name, [...(spec?.readlist ?? [])]);
	}
	const resolve = (value: CommandResponse, input: CapturedCommand["input"]): Record<string, unknown> =>
		typeof value === "function" ? value(input) : value;
	const client = {
		send: (async (command: { constructor: { name: string }; input: CapturedCommand["input"] }) => {
			const name = command.constructor.name;
			commands.push({ name, input: command.input });
			const key = command.input.Key;
			const responseKey = command.input.ExpressionAttributeValues?.[":bookmarks"] ? "BookmarkCount" :
				isHighlightQuery(command.input) ? "Highlights" :
				name === "GetCommand" && String(key?.url).startsWith("readplace:save-cursor/") ? "Cursor" :
				name !== "GetCommand" ? name : key?.userId === "readplace:hand-picked-rollout" ? "Rollout" :
				String(key?.url).startsWith("readplace:removed-article/") ? "DecisionMarker" : name;
			const readlist = readlists.get(responseKey);
			if (readlist && readlist.length > 0) return resolve(readlist.shift() as CommandResponse, command.input);
			const fallback = responses[responseKey]?.default;
			return fallback ? resolve(fallback, command.input) : {};
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

const BatchGetArticleKeys = z.object({
	RequestItems: z.object({ articles: z.object({ Keys: z.array(z.object({ url: z.string() })) }) }),
});

function queryCommands(commands: CapturedCommand[]): CapturedCommand[] {
	return commands.filter(
		(c) => c.name === "QueryCommand" && !c.input.ExpressionAttributeValues?.[":bookmarks"] && !isHighlightQuery(c.input),
	);
}

function highlightQueries(commands: CapturedCommand[]): CapturedCommand[] {
	return commands.filter((c) => c.name === "QueryCommand" && isHighlightQuery(c.input));
}

function countQueries(commands: CapturedCommand[]): CapturedCommand[] {
	return queryCommands(commands).filter((c) => c.input.Select === "COUNT");
}

function batchGetKeys(commands: CapturedCommand[]): { url: string }[] {
	const batchGet = commands.find((c) => c.name === "BatchGetCommand");
	assert(batchGet, "the store must have sent a BatchGetCommand");
	return BatchGetArticleKeys.parse(batchGet.input).RequestItems.articles.Keys;
}

const STORE_NOW = new Date("2026-05-30T12:00:00.000Z");
const OPERATION_SAVED_AT = new Date("2026-05-30T11:30:00.000Z");

function initStore(client: DynamoDBDocumentClient, logger: Logger = Logger.from(noopLogger)) {
	return initDynamoDbSavedArticleStore({
		client,
		tableName: "articles",
		rateLimitsTableName: "rate-limits",
		userArticlesTableName: "user-articles",
		logger,
		now: () => STORE_NOW,
	});
}

function articleItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		url: RESOURCE_ID,
		routeId: ROUTE_ID,
		originalUrl: URL,
		title: "Title",
		siteName: "Example",
		excerpt: "Excerpt",
		wordCount: 250,
		imageUrl: "https://example.com/image.jpg",
		content: "<p>body</p>",
		estimatedReadTime: 2,
		savedAt: "2026-05-30T09:00:00.000Z",
		...overrides,
	};
}

function userArticleItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		userId: USER,
		url: RESOURCE_ID,
		status: "unread",
		savedAt: "2026-05-30T09:00:00.000Z",
		...overrides,
	};
}

describe("initDynamoDbSavedArticleStore suggestion provenance", () => {
	const suggestionAttribution = {
		campaignId: "hn-starter-v1",
		snapshotAt: STORE_NOW.toISOString(),
		hnItemId: 1,
		rank: 1,
	};
	const suggestion = { kind: "hn-suggestion", ...suggestionAttribution };

	it("copies suggestion provenance, campaign attribution and read status when filing into another list", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				default: {
					Item: userArticleItem({
						provenance: suggestion,
						suggestionAttribution,
						status: "read",
						readAt: STORE_NOW.toISOString(),
					}),
				},
			},
		});

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			url: URL,
			from: DEFAULT_READLIST_SLUG,
			readlist: ReadlistSlugSchema.parse("work"),
			savedAt: STORE_NOW,
		});

		expect(result).toEqual({ outcome: "assigned" });
		expect(copyPut(commands)?.Item).toMatchObject({
			provenance: suggestion,
			suggestionAttribution,
			status: "read",
			readAt: STORE_NOW.toISOString(),
			userId: `${USER}#queue/work`,
		});
	});

	it("counts personal copies after excluding suggestion memberships, including read articles and Gmail duplicates", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [
							{
								userId: USER,
								url: "readplace:queue-def/gmail",
								queueSlug: "gmail",
								queueLabel: "Gmail",
								createdAt: STORE_NOW.toISOString(),
							},
						],
					},
					{
						Items: [
							userArticleItem({ provenance: suggestion }),
							userArticleItem({ url: "example.com/personal", status: "read" }),
							userArticleItem({ url: "example.com/seed", provenance: { kind: "founder-seed" } }),
						],
						LastEvaluatedKey: { userId: USER, url: "example.com/personal" },
					},
					{
						Items: [
							userArticleItem({
								url: "example.com/mail",
								provenance: { kind: "email", senderEmail: "newsletter@sender.com" },
							}),
						],
					},
					{
						Items: [
							userArticleItem({ userId: `${USER}#queue/gmail`, provenance: { kind: "web" } }),
							userArticleItem({
								userId: `${USER}#queue/gmail`,
								url: "example.com/mail",
								provenance: { kind: "email", senderEmail: "newsletter@sender.com" },
							}),
						],
					},
				],
			},
		});

		const library = await initStore(client).findPersonalLibrary(USER);

		expect(library).toEqual({
			personalCount: 3,
			urls: [RESOURCE_ID, "example.com/personal", "example.com/seed", "example.com/mail"],
		});
		const queries = commands.filter((command) => command.name === "QueryCommand");
		expect(queries.every((query) => query.input.ConsistentRead === true)).toBe(true);
	});

	it("reports an empty library for a reader with no saves", async () => {
		const library = await initStore(createFakeClient().client).findPersonalLibrary(USER);

		expect(library).toEqual({ personalCount: 0, urls: [] });
	});

	it("retains immutable suggestion attribution when an explicit save acquires personal provenance", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [
					{ Item: articleItem() },
					{ Item: userArticleItem({ provenance: { kind: "web" }, suggestionAttribution }) },
				],
			},
		});

		const result = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance: { kind: "web" },
			suggestionAttribution,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(result.saved.suggestionAttribution).toEqual(suggestionAttribution);
		const userRowUpdate = commands.find(
			(command) => command.name === "UpdateCommand" && command.input.ReturnValues === "ALL_OLD",
		);
		expect(userRowUpdate?.input.UpdateExpression).toContain(
			"suggestionAttribution = if_not_exists(suggestionAttribution, :attribution)",
		);
		expect(userRowUpdate?.input.ExpressionAttributeValues?.[":attribution"]).toEqual(
			suggestionAttribution,
		);
	});
});

describe("initDynamoDbSavedArticleStore reader-ready columns", () => {
	it("markArticleViewed stamps viewedAt only on a row that still exists so a delete race cannot resurrect it", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markArticleViewed({ userId: USER, url: URL, at: new Date("2026-05-30T10:00:00.000Z") });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe("SET viewedAt = :viewedAt");
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(update?.input.ExpressionAttributeValues?.[":viewedAt"]).toBe("2026-05-30T10:00:00.000Z");
	});

	it("markSummaryToggled with state=open overwrites lastSummaryOpenedAt (last-write-wins) on a still-saved row", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markSummaryToggled({ userId: USER, url: URL, state: "open", at: new Date("2026-05-30T10:00:00.000Z") });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe("SET lastSummaryOpenedAt = :lastSummaryOpenedAt");
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(update?.input.ExpressionAttributeValues?.[":lastSummaryOpenedAt"]).toBe("2026-05-30T10:00:00.000Z");
	});

	it("markSummaryToggled with state=closed overwrites lastSummaryClosedAt", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markSummaryToggled({ userId: USER, url: URL, state: "closed", at: new Date("2026-05-30T10:01:00.000Z") });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe("SET lastSummaryClosedAt = :lastSummaryClosedAt");
	});

	it("markRelatedDismissed records the suggestion that was waved away, so a later render can tell a snooze from a permanent dismissal", async () => {
		const { client, commands } = createFakeClient();
		const suggestionId = ReaderArticleHashId.fromHash("0123456789abcdef0123456789abcdef");
		await initStore(client).markRelatedDismissed({ userId: USER, url: URL, at: new Date("2026-05-30T10:02:00.000Z"), suggestionId });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe(
			"SET relatedDismissedAt = :relatedDismissedAt, relatedDismissedSuggestionId = :relatedDismissedSuggestionId",
		);
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(update?.input.ExpressionAttributeValues).toEqual({
			":relatedDismissedAt": "2026-05-30T10:02:00.000Z",
			":relatedDismissedSuggestionId": suggestionId.value,
		});
	});

	it("markOcrPagesHeld records the page allowance hold on the saver's own row only while it is saved", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markOcrPagesHeld({
			userId: USER,
			url: URL,
			hold: { pages: 40, pagesLeft: 12, retryAt: new Date("2026-11-16T03:00:00.000Z") },
		});

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe("SET ocrPagesHold = :ocrPagesHold");
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(update?.input.Key).toEqual({ userId: USER, url: expect.any(String) });
		expect(update?.input.ExpressionAttributeValues).toEqual({
			":ocrPagesHold": { pages: 40, pagesLeft: 12, retryAt: "2026-11-16T03:00:00.000Z" },
		});
	});

	it("markRelatedDismissed clears any previously recorded suggestion when the dismissal names none", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markRelatedDismissed({ userId: USER, url: URL, at: new Date("2026-05-30T10:02:00.000Z"), suggestionId: undefined });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe(
			"SET relatedDismissedAt = :relatedDismissedAt REMOVE relatedDismissedSuggestionId",
		);
		expect(update?.input.ExpressionAttributeValues).toEqual({
			":relatedDismissedAt": "2026-05-30T10:02:00.000Z",
		});
	});

	it("mark stamps swallow ConditionalCheckFailedException so a concurrent delete makes the stamp a no-op", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "row deleted" });
				},
			},
		});

		await expect(
			initStore(client).markArticleViewed({ userId: USER, url: URL, at: new Date() }),
		).resolves.toBeUndefined();
	});

	it("mark stamps rethrow non-conditional errors", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(
			initStore(client).markArticleViewed({ userId: USER, url: URL, at: new Date() }),
		).rejects.toThrow("throttled");
	});

	it("markReaderReadyEmailSent guards on row existence and attribute_not_exists(emailSentAt) so it is set-once and cannot resurrect a deleted row", async () => {
		const { client, commands } = createFakeClient();
		await initStore(client).markReaderReadyEmailSent({ userId: USER, url: URL, at: new Date("2026-05-30T10:05:00.000Z") });

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt) AND attribute_not_exists(emailSentAt)");
	});

	it("markReaderReadyEmailSent swallows ConditionalCheckFailedException so a duplicate stamp is a no-op", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "exists" });
				},
			},
		});

		await expect(
			initStore(client).markReaderReadyEmailSent({ userId: USER, url: URL, at: new Date() }),
		).resolves.toBeUndefined();
	});

	it("markReaderReadyEmailSent rethrows non-conditional errors", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(
			initStore(client).markReaderReadyEmailSent({ userId: USER, url: URL, at: new Date() }),
		).rejects.toThrow("throttled");
	});

	it("markSavesInWeeklyBook writes each save once and cannot recreate a deleted row", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "marked before" });
				},
			},
		});

		await initStore(client).markSavesInWeeklyBook({
			userId: USER,
			urls: ["https://example.com/one", "https://example.com/two"],
			at: new Date("2026-05-30T10:05:00.000Z"),
		});

		const updates = commands.filter((c) => c.name === "UpdateCommand");
		expect(updates.map((c) => c.input.Key)).toEqual([
			{ userId: USER, url: "example.com/one" },
			{ userId: USER, url: "example.com/two" },
		]);
		for (const update of updates) {
			expect(update.input.UpdateExpression).toContain("weeklyBookAt = :weeklyBookAt");
			expect(update.input.ExpressionAttributeValues).toEqual({ ":weeklyBookAt": "2026-05-30T10:05:00.000Z" });
			expect(update.input.ConditionExpression).toBe("attribute_exists(savedAt) AND attribute_not_exists(weeklyBookAt)");
		}
	});
});

describe("initDynamoDbSavedArticleStore global writes", () => {
	it("saveArticleGlobally reports created=true on a fresh conditional update", async () => {
		const { client, commands } = createFakeClient();
		const result = await initStore(client).saveArticleGlobally({
			url: URL,
			metadata: { title: "T", siteName: "S", excerpt: "E", wordCount: 1, imageUrl: "https://x/i.jpg", publishedOn: "2025-10-08" },
			estimatedReadTime: TWO_MINUTES,
			savedAt: new Date("2026-05-30T09:00:00.000Z"),
		});

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.ConditionExpression).toBe("attribute_not_exists(#url) OR attribute_exists(purgedAt)");
		expect(update?.input.ExpressionAttributeValues?.[":imageUrl"]).toBe("https://x/i.jpg");
		expect(update?.input.ExpressionAttributeValues?.[":publishedOn"]).toBe("2025-10-08");
		expect(update?.input.UpdateExpression).toContain("publishedOn = :publishedOn");
		expect(result).toEqual({ created: true });
	});

	it("saveArticleGlobally reports created=false when the row already exists", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "exists" });
				},
			},
		});

		const result = await initStore(client).saveArticleGlobally({
			url: URL,
			metadata: { title: "T", siteName: "S", excerpt: "E", wordCount: 1, imageUrl: "https://x/i.jpg" },
			estimatedReadTime: TWO_MINUTES,
			savedAt: new Date("2026-05-30T09:00:00.000Z"),
		});

		expect(result).toEqual({ created: false });
	});

	it("saveArticleGlobally rethrows a non-conditional update error", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(
			initStore(client).saveArticleGlobally({
				url: URL,
				metadata: { title: "T", siteName: "S", excerpt: "E", wordCount: 1, imageUrl: "https://x/i.jpg" },
				estimatedReadTime: TWO_MINUTES,
				savedAt: new Date("2026-05-30T09:00:00.000Z"),
			}),
		).rejects.toThrow("throttled");
	});
	it("keeps revoked capture identities after revival while advancing the selection revision", async () => {
		const cutoff = "2026-05-30T10:00:00.000Z";
		const durable = { revokedCandidateIds: new Set(["removed-candidate"]) };
		const row: Record<string, unknown> = { ...articleItem(), ...durable, purgedAt: cutoff, contentSelectionRevision: 9, contentLocation: "s3://content/old.html", canonicalCandidateId: "removed-candidate", summaryStatus: "skipped", summarySkippedReason: "content-purged" };
		let writes: CapturedCommand[] = [];
		const fake = createFakeClient({
			UpdateCommand: { default: () => {
				const command = writes.at(-1)?.input;
				assert(command?.UpdateExpression && command.ExpressionAttributeValues);
				const clauses = /^SET (.+) ADD (.+) REMOVE (.+)$/.exec(command.UpdateExpression);
				assert(clauses);
				for (const assignment of clauses[1].split(", ")) {
					const [field, token] = assignment.split(" = ");
					row[field] = command.ExpressionAttributeValues[token];
				}
				const [counter, amount] = clauses[2].split(" ");
				const prior = row[counter];
				const increment = command.ExpressionAttributeValues[amount];
				assert(typeof prior === "number" && typeof increment === "number");
				row[counter] = prior + increment;
				for (const field of clauses[3].split(", ")) delete row[field];
				return {};
			} },
		});
		writes = fake.commands;

		expect(await initStore(fake.client).saveArticleGlobally({ url: URL, metadata: { title: "New save", siteName: "Example", excerpt: "", wordCount: 0 }, estimatedReadTime: TWO_MINUTES, savedAt: OPERATION_SAVED_AT })).toEqual({ created: true });

		expect(row).toMatchObject({ ...durable, contentSelectionRevision: 10, title: "New save", imageUrl: null, publishedOn: null });
		expect(Object.keys(row).sort()).toEqual(["contentSelectionRevision", "estimatedReadTime", "excerpt", "imageUrl", "originalUrl", "publishedOn", "revokedCandidateIds", "routeId", "savedAt", "siteName", "title", "url", "wordCount"]);
	});

	it("saveArticle inserts the global row, upserts the user row, and returns the saved article", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem({ readAt: "2026-05-30T11:00:00.000Z", status: "read" }) }],
			},
		});

		const { saved, createdUserArticle } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250, imageUrl: "https://example.com/image.jpg" },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const globalUpdate = commands.find((c) => c.name === "UpdateCommand" && c.input.TableName === "articles");
		expect(globalUpdate?.input.Key).toEqual({ url: RESOURCE_ID });
		expect(globalUpdate?.input.ConditionExpression).toBe("attribute_not_exists(#url) OR attribute_exists(purgedAt)");
		// Read-back-after-write must be strongly consistent, otherwise an
		// eventually-consistent miss trips the "must exist immediately after save"
		// asserts and 500s a healthy save (the readplace save-failure RCA).
		const reads = commands.filter((c) => c.name === "GetCommand" && c.input.Key?.url === RESOURCE_ID);
		expect(reads).toHaveLength(2);
		expect(reads.every((c) => c.input.ConsistentRead === true)).toBe(true);
		expect(saved.id).toBeInstanceOf(ReaderArticleHashId);
		expect(saved.url).toBe(URL);
		expect(saved.status).toBe("read");
		expect(saved.readAt).toEqual(new Date("2026-05-30T11:00:00.000Z"));
		expect(createdUserArticle).toBe(true);
	});

	it("saveArticle stamps provenance on the user row and reads it back onto the saved article", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem({ provenance }) }],
			},
		});

		const { saved } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const userRowUpdate = commands.find(
			(c) => c.name === "UpdateCommand" && c.input.ReturnValues === "ALL_OLD",
		);
		expect(userRowUpdate?.input.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread), handPickedAt = if_not_exists(handPickedAt, :savedAt)",
		);
		expect(userRowUpdate?.input.ExpressionAttributeValues?.[":provenance"]).toEqual(provenance);
		expect(saved.provenance).toEqual(provenance);
	});

	it("reads a row saved before provenance was captured without one, so the reader can leave the tag off", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		const { saved } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(saved.provenance).toBeUndefined();
	});

	it("saveArticle reports the user row as created when the update returned no prior item", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		const { createdUserArticle } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const userRowUpdate = commands.find(
			(c) => c.name === "UpdateCommand" && c.input.TableName === "user-articles",
		);
		expect(userRowUpdate?.input.ReturnValues).toBe("ALL_OLD");
		expect(createdUserArticle).toBe(true);
	});

	it("saveArticle reports the user row as pre-existing when the update returned the prior item", async () => {
		const { client } = createFakeClient({
			UpdateCommand: { default: (input) => input.TableName === "user-articles" ? { Attributes: userArticleItem() } : {} },
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		const { createdUserArticle } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(createdUserArticle).toBe(false);
	});

	it("saveArticle bumps savedAt when the global row already exists", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName === "articles" && input.UpdateExpression !== "SET savedAt = :savedAt") {
						throw new ConditionalCheckFailedException({ $metadata: {}, message: "exists" });
					}
					return {};
				},
			},
			GetCommand: {
				default: (input) => ({ Item: input.TableName === "articles" ? articleItem() : userArticleItem() }),
			},
		});

		const { saved } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250, imageUrl: "https://example.com/image.jpg" },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const bump = commands.find((c) => c.name === "UpdateCommand" && c.input.UpdateExpression === "SET savedAt = :savedAt");
		expect(bump?.input.TableName).toBe("articles");
		expect(bump?.input.ConditionExpression).toBe("attribute_exists(#url)");
		expect(bump?.input.ExpressionAttributeValues?.[":savedAt"]).toBe(STORE_NOW.toISOString());
		const reads = commands.filter((c) => c.name === "GetCommand" && c.input.Key?.url === RESOURCE_ID);
		expect(reads).toHaveLength(2);
		expect(reads.every((c) => c.input.ConsistentRead === true)).toBe(true);
		expect(saved.readAt).toBeUndefined();
	});

	it("saveArticle completes when the global row vanishes before its savedAt bump", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName === "articles") {
						throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" });
					}
					return {};
				},
			},
			GetCommand: {
				default: (input) => ({ Item: input.TableName === "articles" ? articleItem() : userArticleItem() }),
			},
		});

		const { saved } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(saved.url).toBe(URL);
	});

	it("saveArticle rethrows a non-conditional error from its savedAt bump", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName !== "articles") return {};
					if (input.UpdateExpression === "SET savedAt = :savedAt") throw new Error("throttled");
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "exists" });
				},
			},
			GetCommand: {
				default: (input) => ({ Item: input.TableName === "articles" ? articleItem() : userArticleItem() }),
			},
		});

		await expect(
			initStore(client).saveArticle({
				userId: USER,
				url: URL,
				metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
				estimatedReadTime: TWO_MINUTES,
				provenance,
				savedAt: OPERATION_SAVED_AT,
				saveTrigger: "manual",
			}),
		).rejects.toThrow("throttled");
	});

	it("saveArticle stamps the user row with the caller's savedAt and the global row with its own clock", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const globalUpdate = commands.find((c) => c.name === "UpdateCommand" && c.input.TableName === "articles");
		assert(globalUpdate, "the store must update the global article row");
		expect(globalUpdate.input.ExpressionAttributeValues?.[":savedAt"]).toBe(STORE_NOW.toISOString());
		const userRowUpdate = commands.find(
			(c) => c.name === "UpdateCommand" && c.input.ReturnValues === "ALL_OLD",
		);
		assert(userRowUpdate, "the store must update the user row");
		expect(userRowUpdate.input.ExpressionAttributeValues?.[":savedAt"]).toBe(
			OPERATION_SAVED_AT.toISOString(),
		);
	});

	it("saveArticle only overwrites a user row whose savedAt is older, so a slow save cannot demote a newer one", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const userRowUpdate = commands.find(
			(c) => c.name === "UpdateCommand" && c.input.ReturnValues === "ALL_OLD",
		);
		assert(userRowUpdate, "the store must update the user row");
		expect(userRowUpdate.input.ConditionExpression).toBe(
			"attribute_not_exists(savedAt) OR savedAt < :savedAt",
		);
	});

	it("saveArticle treats a lost savedAt race as pre-existing and returns the newer row it read back", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName !== "user-articles") return {};
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "newer save won" });
				},
			},
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem({ savedAt: "2026-05-30T11:45:00.000Z" }) }],
			},
		});

		const { saved, createdUserArticle } = await initStore(client).saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(createdUserArticle).toBe(false);
		expect(saved.savedAt).toEqual(new Date("2026-05-30T11:45:00.000Z"));
	});

	it("saveArticle reports whether the user-row write applied, so a losing save never flips the winner's status", async () => {
		const winning = createFakeClient({
			GetCommand: { readlist: [{ Item: articleItem() }, { Item: userArticleItem() }] },
		});
		const losing = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName !== "user-articles") return {};
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "newer save won" });
				},
			},
			GetCommand: { readlist: [{ Item: articleItem() }, { Item: userArticleItem() }] },
		});
		const params = {
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual" as const,
		};

		const won = await initStore(winning.client).saveArticle(params);
		const lost = await initStore(losing.client).saveArticle(params);

		expect(won.wroteUserArticle).toBe(true);
		expect(lost.wroteUserArticle).toBe(false);
	});

	it("allocateSavedAt advances the per-user cursor to wall clock with a compare-and-set the fast path", async () => {
		const { client, commands } = createFakeClient();

		const allocated = await initStore(client).allocateSavedAt({ userId: USER });

		expect(allocated).toEqual(STORE_NOW);
		const cas = commands.find((c) => c.name === "UpdateCommand");
		assert(cas, "the allocator must write the cursor row");
		expect(cas.input.Key).toEqual({ userId: USER, url: `readplace:save-cursor/${USER}` });
		expect(cas.input.UpdateExpression).toBe("SET savedAtCursorMs = :endMs");
		expect(cas.input.ConditionExpression).toBe(
			"attribute_not_exists(savedAtCursorMs) OR savedAtCursorMs < :nowMs",
		);
		expect(cas.input.ExpressionAttributeValues).toEqual({
			":endMs": STORE_NOW.getTime(),
			":nowMs": STORE_NOW.getTime(),
		});
		expect(cas.input.ReturnValues).toBe("UPDATED_NEW");
	});

	it("allocateSavedAt increments past a cursor at or ahead of wall clock, so same-millisecond saves stay distinct", async () => {
		const cursorAheadMs = STORE_NOW.getTime() + 5;
		let updates = 0;
		const { client, commands } = createFakeClient({
			UpdateCommand: {
				readlist: [
					() => {
						updates += 1;
						throw new ConditionalCheckFailedException({ $metadata: {}, message: "cursor ahead" });
					},
					() => {
						updates += 1;
						return { Attributes: { savedAtCursorMs: cursorAheadMs + 1 } };
					},
				],
			},
		});

		const allocated = await initStore(client).allocateSavedAt({ userId: USER });

		expect(updates).toBe(2);
		expect(allocated).toEqual(new Date(cursorAheadMs + 1));
		const increment = commands[1];
		expect(increment.input.UpdateExpression).toBe("ADD savedAtCursorMs :count");
		expect(increment.input.ConditionExpression).toBe("attribute_exists(savedAtCursorMs)");
		expect(increment.input.ExpressionAttributeValues).toEqual({ ":count": 1 });
	});

	it("allocateSavedAt re-seeds from wall clock when the sentinel vanished between the two writes", async () => {
		const ccfe = () => {
			throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" });
		};
		const { client, commands } = createFakeClient({
			UpdateCommand: { readlist: [ccfe, ccfe, {}] },
		});

		const allocated = await initStore(client).allocateSavedAt({ userId: USER });

		expect(allocated).toEqual(STORE_NOW);
		expect(commands.filter((c) => c.name === "UpdateCommand")).toHaveLength(3);
		expect(commands[2].input.UpdateExpression).toBe("SET savedAtCursorMs = :endMs");
	});

	it("allocateSavedAtSequence claims a wall-clock span in one compare-and-set and returns ascending instants", async () => {
		const { client, commands } = createFakeClient();

		const allocated = await initStore(client).allocateSavedAtSequence({ userId: USER, count: 3 });

		expect(allocated).toEqual([
			STORE_NOW,
			new Date(STORE_NOW.getTime() + 1),
			new Date(STORE_NOW.getTime() + 2),
		]);
		const cas = commands.find((c) => c.name === "UpdateCommand");
		assert(cas, "the allocator must write the cursor row");
		expect(cas.input.UpdateExpression).toBe("SET savedAtCursorMs = :endMs");
		expect(cas.input.ExpressionAttributeValues).toEqual({
			":endMs": STORE_NOW.getTime() + 2,
			":nowMs": STORE_NOW.getTime(),
		});
	});

	it("allocateSavedAtSequence advances a cursor already ahead of wall clock in one atomic step, returning the trailing span", async () => {
		const cursorAheadMs = STORE_NOW.getTime() + 5;
		const { client, commands } = createFakeClient({
			UpdateCommand: {
				readlist: [
					() => {
						throw new ConditionalCheckFailedException({ $metadata: {}, message: "cursor ahead" });
					},
					{ Attributes: { savedAtCursorMs: cursorAheadMs + 3 } },
				],
			},
		});

		const allocated = await initStore(client).allocateSavedAtSequence({ userId: USER, count: 3 });

		expect(allocated).toEqual([
			new Date(cursorAheadMs + 1),
			new Date(cursorAheadMs + 2),
			new Date(cursorAheadMs + 3),
		]);
		expect(commands[1].input.UpdateExpression).toBe("ADD savedAtCursorMs :count");
		expect(commands[1].input.ExpressionAttributeValues).toEqual({ ":count": 3 });
	});

	it("allocateSavedAtSequence re-seeds the span from wall clock when the sentinel vanished between the two writes", async () => {
		const ccfe = () => {
			throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" });
		};
		const { client, commands } = createFakeClient({
			UpdateCommand: { readlist: [ccfe, ccfe, {}] },
		});

		const allocated = await initStore(client).allocateSavedAtSequence({ userId: USER, count: 2 });

		expect(allocated).toEqual([STORE_NOW, new Date(STORE_NOW.getTime() + 1)]);
		expect(commands.filter((c) => c.name === "UpdateCommand")).toHaveLength(3);
		expect(commands[2].input.ExpressionAttributeValues).toEqual({
			":endMs": STORE_NOW.getTime() + 1,
			":nowMs": STORE_NOW.getTime(),
		});
	});

	it("findSavedUrls reports back only the URLs the user already has, keyed on the resource id", async () => {
		const { client, commands } = createFakeClient({
			BatchGetCommand: {
				default: { Responses: { "user-articles": [userArticleItem()] } },
			},
		});

		const saved = await initStore(client).findSavedUrls({
			userId: USER,
			urls: [URL, "https://example.com/never-saved"],
		});

		expect(saved).toEqual([URL]);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		assert(batchGet, "the store must have sent a BatchGetCommand");
		expect(batchGet.input).toEqual({
			RequestItems: {
				"user-articles": {
					Keys: [
						{ userId: USER, url: RESOURCE_ID },
						{ userId: USER, url: "example.com/never-saved" },
					],
					ConsistentRead: true,
					ProjectionExpression: "#userId, #url, #bookmarkTarget, #personalPickedAt, #personalDecision",
					ExpressionAttributeNames: {
						"#userId": "userId", "#url": "url", "#bookmarkTarget": "bookmarkTarget",
						"#personalPickedAt": "personalPickedAt", "#personalDecision": "personalDecision",
					},
				},
			},
		});
	});

	it("findSavedUrls collapses URLs that share one resource id, which DynamoDB rejects as duplicate keys", async () => {
		const { client, commands } = createFakeClient({
			BatchGetCommand: {
				default: { Responses: { "user-articles": [userArticleItem()] } },
			},
		});

		const saved = await initStore(client).findSavedUrls({
			userId: USER,
			urls: [URL, `${URL}#section`],
		});

		expect(saved).toEqual([URL, `${URL}#section`]);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		assert(batchGet, "the store must have sent a BatchGetCommand");
		expect(batchGet.input).toEqual({
			RequestItems: {
				"user-articles": {
					Keys: [{ userId: USER, url: RESOURCE_ID }],
					ConsistentRead: true,
					ProjectionExpression: "#userId, #url, #bookmarkTarget, #personalPickedAt, #personalDecision",
					ExpressionAttributeNames: {
						"#userId": "userId", "#url": "url", "#bookmarkTarget": "bookmarkTarget",
						"#personalPickedAt": "personalPickedAt", "#personalDecision": "personalDecision",
					},
				},
			},
		});
	});

	it("allocateSavedAt rethrows a non-conditional error from either cursor write", async () => {
		const throttled = () => {
			throw new Error("throttled");
		};
		const first = createFakeClient({ UpdateCommand: { readlist: [throttled] } });
		await expect(initStore(first.client).allocateSavedAt({ userId: USER })).rejects.toThrow("throttled");

		const ccfe = () => {
			throw new ConditionalCheckFailedException({ $metadata: {}, message: "cursor ahead" });
		};
		const second = createFakeClient({ UpdateCommand: { readlist: [ccfe, throttled] } });
		await expect(initStore(second.client).allocateSavedAt({ userId: USER })).rejects.toThrow("throttled");
	});

	it("saveArticleKeepingPosition only writes the user row when it does not exist yet, so a content upload never repositions", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		await initStore(client).saveArticleKeepingPosition({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		const userRowUpdate = commands.find(
			(c) => c.name === "UpdateCommand" && c.input.ReturnValues === "ALL_OLD",
		);
		assert(userRowUpdate, "the store must attempt the user-row write");
		expect(userRowUpdate.input.ConditionExpression).toBe("attribute_not_exists(savedAt)");
	});

	it("saveArticleKeepingPosition reports an existing row untouched and returns it as read back", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName !== "user-articles") return {};
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "row exists" });
				},
			},
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem({ savedAt: "2026-05-30T08:00:00.000Z", status: "read" }) }],
			},
		});

		const { saved, createdUserArticle, wroteUserArticle } = await initStore(client).saveArticleKeepingPosition({
			userId: USER,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
			saveTrigger: "manual",
		});

		expect(createdUserArticle).toBe(false);
		expect(wroteUserArticle).toBe(false);
		expect(saved.savedAt).toEqual(new Date("2026-05-30T08:00:00.000Z"));
		expect(saved.status).toBe("read");
	});

	it("saveArticle rethrows a non-conditional user-row write error", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				default: (input) => {
					if (input.TableName !== "user-articles") return {};
					throw new Error("throttled");
				},
			},
			GetCommand: {
				readlist: [{ Item: articleItem() }, { Item: userArticleItem() }],
			},
		});

		await expect(
			initStore(client).saveArticle({
				userId: USER,
				url: URL,
				metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
				estimatedReadTime: TWO_MINUTES,
				provenance,
				savedAt: OPERATION_SAVED_AT,
				saveTrigger: "manual",
			}),
		).rejects.toThrow("throttled");
	});
});

const WEBMAIL_ROW = {
	url: "mail.google.com/mail/u/2/",
	originalUrl: "https://mail.google.com/mail/u/2/#inbox",
	title: "Inbox (12) - private.person@example.com",
	siteName: "Gmail",
	excerpt: "A private message",
	imageUrl: "https://cdn.readplace.test/media/private-avatar.png",
	publishedOn: "2025-10-08",
	wordCount: 9,
	content: undefined,
};

const PRIVATE_ITEM_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const PRIVATE_ITEM_ROW = {
	url: "uploads.readplace.invalid/0123456789abcdef0123456789abcdef",
	originalUrl: PRIVATE_ITEM_URL,
	title: "My private book",
	siteName: "Private press",
	excerpt: "The first page of my book",
	wordCount: 9,
	content: undefined,
	ownerUserId: USER,
};

const PRIVATE_ITEM_STUB = { title: "Private upload", siteName: "Readplace", excerpt: "", wordCount: 0 };

describe("owner-only bookmarks", () => {
	const submittedUrl = "https://link.mail.beehiiv.com/ss/c/secret";
	const url = bookmarkKey(USER, submittedUrl);
	const id = ReaderArticleHashId.fromHash(url.slice(-32));
	const bookmark = { submittedUrl, attemptId: SaveAttemptIdSchema.parse("attempt"), status: "pending" as const };
	const pending = userArticleItem({ url, bookmark, savedAt: STORE_NOW.toISOString() });
	const pointer = { userId: USER, url, bookmarkTarget: RESOURCE_ID };

	it("uses the original URL and an owner-specific route when returning the accepted save", () => {
		expect(savedBookmarkFromRow(pending, USER)).toMatchObject({ id, bookmark, url: submittedUrl, userId: USER });
	});

	it("never exposes an owner-only route through the public permalink lookup or another account", async () => {
		const { client, commands } = createFakeClient();
		const store = initStore(client);
		expect(await store.findArticleUrlById(id)).toBeNull();
		const other = UserIdSchema.parse("other");
		expect(await store.findArticleById(id, other)).toBeNull();
		expect(commands.filter(command => command.name === "GetCommand").map(command => command.input.Key)).toEqual([
			{ userId: other, url }, { userId: other, url: `readplace:save-cursor/${other}` },
		]);
	});

	it("opens a pending or exhausted save from the owner's key without requiring a global article", async () => {
		for (const status of ["pending", "exhausted"]) {
			const { client, commands } = createFakeClient({ GetCommand: { default: { Item: { ...pending, bookmark: { ...bookmark, status } } } } });
			const article = await initStore(client).findArticleById(id, USER);
			expect(article).toMatchObject({ id, userId: USER, url: submittedUrl, destinationUrl: submittedUrl, bookmark: { ...bookmark, status } });
			expect(commands.find(command => command.name === "GetCommand")?.input).toMatchObject({
				TableName: "user-articles", Key: { userId: USER, url: bookmarkKeyForId(id) }, ConsistentRead: true,
			});
		}
	});

	it("keeps the old route working after resolution only while the reader has the destination saved", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{ Item: pointer }, { Item: articleItem() }, { Item: userArticleItem() }, { Item: pointer }, { Item: articleItem() }, {}] },
		});
		const store = initStore(client);
		expect(await store.findArticleById(id, USER)).toMatchObject({ id: ReaderArticleHashId.from(URL), url: URL });
		expect(await store.findArticleById(id, USER)).toBeNull();
		expect(commands.filter(command => command.name === "GetCommand").every(command => command.input.ConsistentRead)).toBe(true);
	});

	it("does not resurrect the private card after its canonical destination has gone", async () => {
		const { client } = createFakeClient({ GetCommand: { readlist: [{ Item: pointer }, {}] } });
		expect(await initStore(client).findArticleById(id, USER)).toBeNull();
	});

	it("treats deletion during resolution readback as a superseded request", async () => {
		const { client } = createFakeClient({
			GetCommand: { readlist: [{ Item: pending }, {}, {}, { Item: articleItem() }, {}] },
		});
		await expect(initStore(client).saveArticleAsRequested({
			userId: USER, url: URL, requestedAt: STORE_NOW, savedAt: STORE_NOW, saveTrigger: "manual", resolvingBookmark: bookmark,
			metadata: { title: "Story", siteName: "Example", excerpt: "", wordCount: 0 }, estimatedReadTime: TWO_MINUTES, provenance,
		})).rejects.toThrow(ArticlePurgedAfterRequest);
	});

	it("acknowledges the private save from its committed membership and reads the article after reconciliation", async () => {
		const { client, commands } = createFakeClient();
		const input = {
			userId: USER, requestedAt: STORE_NOW, savedAt: STORE_NOW, saveTrigger: "manual" as const,
			metadata: { title: "Story", siteName: "Example", excerpt: "", wordCount: 0 }, estimatedReadTime: TWO_MINUTES, provenance,
		};
		expect((await initStore(client).saveArticle({ ...input, url: submittedUrl, bookmark })).saved).toMatchObject({ id, bookmark });
		expect(commands.filter(command => command.input.TableName === "articles")).toHaveLength(0);
		const resolved = createFakeClient({
			GetCommand: { readlist: [{ Item: pending }, {}, {}, { Item: articleItem() }, { Item: userArticleItem() }] },
		});
		expect((await initStore(resolved.client).saveArticleAsRequested({
			...input, url: URL, resolvingBookmark: bookmark,
		})).saved).toMatchObject({ id: ReaderArticleHashId.from(URL), url: URL });
	});

	it("uses consistent memberships and readback when a just-saved direct link has not reached either index", async () => {
		const { client, commands } = createFakeClient({
			Cursor: { default: { Item: { savedAtCursorMs: STORE_NOW.getTime() } } },
			QueryCommand: { readlist: [
				{ Items: [userArticleItem()] }, { Items: [] }, { Items: [userArticleItem({ url: "other" })], LastEvaluatedKey: { url: "other" } }, { Items: [userArticleItem()] },
			] },
			GetCommand: { readlist: [{}, { Item: articleItem() }, { Item: userArticleItem() }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});
		const store = initStore(client);
		expect((await store.findArticlesByUser({ userId: USER })).articles.map(entry => entry.url)).toEqual([URL]);
		expect(queryCommands(commands)[0].input.ConsistentRead).toBe(true);
		expect((await store.findArticleById(ReaderArticleHashId.from(URL), USER))?.url).toBe(URL);
		expect(queryCommands(commands).at(-1)?.input).toMatchObject({ ConsistentRead: true, ExclusiveStartKey: { url: "other" } });
	});

	it("retains indexed pagination outside the recent-save window and returns null on a recent route miss", async () => {
		const { client, commands } = createFakeClient({
			Cursor: { readlist: [{ Item: { savedAtCursorMs: STORE_NOW.getTime() - 60_000 } }, { Item: { savedAtCursorMs: STORE_NOW.getTime() } }] },
		});
		const store = initStore(client);
		await store.findArticlesByUser({ userId: USER });
		expect(queryCommands(commands)[0].input.IndexName).toBe("userId-savedAt-index");
		expect(await store.findArticleById(id, USER)).toBeNull();
	});

	it("checks the live owner membership rather than counting a pointer as a saved link", async () => {
		const { client } = createFakeClient({
			BatchGetCommand: { readlist: [pending, pointer, userArticleItem(), pointer].map(row => ({
				Responses: { "user-articles": [row] },
			})) },
		});
		const lookup = () => initStore(client).findSavedUrls({ userId: USER, urls: [submittedUrl] });
		expect(await lookup()).toEqual([submittedUrl]);
		expect(await lookup()).toEqual([submittedUrl]);
		expect(await lookup()).toEqual([]);
	});

	it("checks private, resolved, oversized and legacy tracker keys when reading a filing", async () => {
		const oversized = `https://example.com/${"a".repeat(1025)}`;
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [
				{ Item: pending }, { Item: pending }, { Item: pointer }, { Item: userArticleItem() }, {}, {}, {}, {},
			] },
		});
		const store = initStore(client);
		for (const value of [submittedUrl, submittedUrl, submittedUrl, oversized]) {
			await store.findReadlistFiling({ userId: USER, readlist: ReadlistSlugSchema.parse("work"), url: value });
		}
		expect(commands.filter((_, index) => index % 2 === 1).map(command => command.input.Key?.url)).toEqual([
			url, RESOURCE_ID, ArticleResourceUniqueId.parse(submittedUrl).value, bookmarkKey(USER, oversized),
		]);
	});

	it("sorts private and shared saves together across database pages before selecting and hydrating the requested page", async () => {
		const { client, commands } = createFakeClient({
			BookmarkCount: { readlist: [{ Count: 0, LastEvaluatedKey: { url: "old" } }, { Count: 1 }] },
			QueryCommand: { readlist: [{ Items: [userArticleItem()], LastEvaluatedKey: { url: RESOURCE_ID } }, { Items: [pending] }] },
		});
		expect(await initStore(client).findArticlesByUser({ userId: USER, pageSize: 1, includeTotal: true })).toMatchObject({
			articles: [{ id, url: submittedUrl, bookmark }], total: 2, hasMore: true,
		});
		expect(commands[1].input).toMatchObject({
			ExclusiveStartKey: { url: "old" },
			ExpressionAttributeValues: { ":bookmarks": "readplace:bookmark/", ":cutoff": "2026-05-30T11:55:00.000Z" },
		});
		expect(commands).toHaveLength(4);
		expect(commands.every(command => command.input.ConsistentRead)).toBe(true);
	});

	it("orders Hand Picked by the reader's personal order, regardless of when the URL was saved", async () => {
		const { client } = createFakeClient({
			BookmarkCount: { default: { Count: 1 } },
			QueryCommand: { default: { Items: [{ ...pending, personalOrder: "a" }, userArticleItem({ personalOrder: "b" })] } },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});
		const result = await initStore(client).findArticlesByUser({ userId: USER, personalScope: "picked", status: "unread" });
		expect(result.articles.map(article => article.url)).toEqual([URL, submittedUrl]);
	});

	it("excludes aliases when counting a readlist and sorts the read page by read time with a stable tie break", async () => {
		const earlier = "2026-03-01T00:00:00.000Z";
		const read = { status: "read", readAt: STORE_NOW.toISOString() };
		const { client, commands } = createFakeClient({
			BookmarkCount: { default: { Count: 1 } },
			QueryCommand: { readlist: [
				{ Count: 3 },
				{ Items: [
					{ ...pending, ...read }, userArticleItem(read), userArticleItem({ url: "earlier", status: "read", readAt: earlier }),
				] },
			] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem(), articleItem({ url: "earlier", originalUrl: "https://earlier.example" })] } } },
		});
		const store = initStore(client);
		const query = { userId: USER, readlist: ReadlistSlugSchema.parse("work"), status: "read" as const };
		expect(await store.countReadlistArticles(query)).toBe(3);
		const result = await store.findReadlistArticles({ ...query, sort: "readAt", order: "asc" });
		expect(result.total).toBeUndefined();
		expect(result.articles[0].url).toEqual("https://earlier.example");
		expect(result.articles.slice(1).map(article => article.id.value)).toEqual([id.value, ROUTE_ID].sort());
		expect(queryCommands(commands)[0].input).toMatchObject({ ConsistentRead: true, Select: "COUNT", FilterExpression: expect.stringContaining("attribute_exists(savedAt)") });
		expect(queryCommands(commands)[1].input.FilterExpression).toContain("attribute_exists(readAt)");
	});

	it("does not offer private URLs for global content deletion or the email digest", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [pending] }, { Items: [pending] }] },
		});
		const store = initStore(client);
		const digest = await store.findUnreadSavesForDigest({
			userId: USER, cursor: undefined, emailFilter: { kind: "any" }, savedAtOrBefore: STORE_NOW, limit: 10,
		});
		expect(digest.candidates).toEqual([]);
		expect(await store.listUserArticleUrls(USER)).toEqual([]);
		expect(commands.filter(command => command.name === "BatchGetCommand")).toHaveLength(0);
	});

	it("copies a pending bookmark without a global article and removes only the private readlist membership", async () => {
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: pending } } });
		const store = initStore(client);
		const readlist = ReadlistSlugSchema.parse("work");
		const target = { userId: `${USER}#queue/work`, url };
		expect(await store.assignSavedArticleToReadlist({
			userId: USER, readlist, from: DEFAULT_READLIST_SLUG, url: submittedUrl, savedAt: STORE_NOW,
		})).toEqual({ outcome: "assigned" });
		expect(commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems).toContainEqual(expect.objectContaining({
			Put: expect.objectContaining({ Item: expect.objectContaining({ ...target, bookmark }) }),
		}));
		expect(await store.deleteReadlistArticle({ id, userId: USER, readlist })).toBe(true);
		expect(commands.find(command => command.name === "DeleteCommand")?.input.Key).toEqual(target);
	});

	it("files the private URL with its sender and does not touch a global article", async () => {
		const readlist = ReadlistSlugSchema.parse("work");
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: pending } } });
		const store = initStore(client);
		const input = { userId: USER, readlist, url: submittedUrl };
		expect(await store.fileIntoLiveReadlist({
			...input, provenance, requestedAt: STORE_NOW, savedAt: STORE_NOW, landsAs: { status: "unread" },
		})).toEqual({ outcome: "filed" });
		const transaction = commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems;
		expect(transaction?.[1]?.ConditionCheck).toMatchObject({ Key: { userId: USER, url }, ExpressionAttributeValues: { ":bookmark": bookmark } });
		expect(transaction?.[2]?.Update).toMatchObject({
			Key: { userId: `${USER}#queue/work`, url },
			UpdateExpression: expect.stringContaining("bookmark = :bookmark"),
			ExpressionAttributeValues: { ":bookmark": bookmark },
		});
		await store.recordEmailSender({ ...input, senderEmail: "newsletter@example.com" });
		expect(commands.filter(command => command.name === "UpdateCommand").map(command => command.input.Key)).toEqual([
			{ userId: USER, url }, { userId: `${USER}#queue/work`, url },
		]);
	});

	it("retries the filing against the destination if the bookmark resolves before the transaction commits", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{ Item: pending }, { Item: pointer }, { Item: pointer }] },
			TransactWriteCommand: { readlist: [() => {
				throw new TransactionCanceledException({ $metadata: {}, message: "resolved", CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }] });
			}] },
		});
		const result = await initStore(client).fileIntoLiveReadlist({
			userId: USER, readlist: ReadlistSlugSchema.parse("work"), url: submittedUrl,
			provenance, requestedAt: STORE_NOW, savedAt: STORE_NOW, landsAs: { status: "unread" },
		});
		expect(result).toEqual({ outcome: "filed" });
		expect(commands.at(-1)?.input.Key).toEqual({ url: RESOURCE_ID });
	});

	it("keeps the private save in the combined view and out of global metadata reads", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [] }, { Items: [pending, userArticleItem()] }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});
		const result = await initStore(client).findArticlesAcrossReadlists({ userId: USER });
		expect(result.articles.map(article => article.url)).toEqual([submittedUrl, URL]);
		expect(batchGetKeys(commands)).toEqual([{ url: RESOURCE_ID }]);
	});

	it("updates reading state and removes the bookmark by its private membership key", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: pending } },
			UpdateCommand: { default: { Attributes: { ...pending, status: "read", readAt: STORE_NOW.toISOString() } } },
		});
		const store = initStore(client);
		expect(await store.updateArticleStatus(id, USER, "read")).toMatchObject({ id, status: "read", url: submittedUrl });
		expect(commands.find(command => command.name === "UpdateCommand")?.input.Key).toEqual({ userId: USER, url });
		expect(await store.deleteArticle(id, USER)).toBe(true);
		expect(commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems?.[0]).toMatchObject({
			Delete: { Key: { userId: USER, url } },
		});
		expect(commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems?.[2]).toMatchObject({
			Delete: { Key: { userId: USER, url: "readplace:submission/attempt" } },
		});
	});
});

describe("initDynamoDbSavedArticleStore reads by id", () => {
	it("findArticleById joins the global row with the user row", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.url).toBe(URL);
		expect(article?.status).toBe("unread");
	});

	it("findArticleById carries the global row's publish date", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem({ publishedOn: "2025-10-08" })], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.metadata.publishedOn).toBe("2025-10-08");
	});

	it("findArticleById carries a private item's media and processing notice", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				default: {
					Items: [articleItem({
						media: { kind: "book", fileName: "dune.epub", routeId: ROUTE_ID, sectionCount: 12 },
						processingNotice: "This book is protected by DRM.",
					})],
					Count: 1,
				},
			},
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.media).toEqual({ kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.fromHash(ROUTE_ID), sectionCount: 12 });
		expect(article?.processingNotice).toBe("This book is protected by DRM.");
	});

	it.each([
		{ originalUrl: "https://archive.ph/abc12" },
		{ contentSourceUrl: "https://archive.ph/abc12" },
		{ contentSourceTier: "tier-2" },
	])("findArticleById keeps the saved card while withholding unverified wrapper content: %j", async (archiveFields) => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem(archiveFields)], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.id.value).toBe(ROUTE_ID);
		expect(article?.status).toBe("unread");
		expect(article?.savedAt).toEqual(new Date("2026-05-30T09:00:00.000Z"));
		expect(article?.content).toBeUndefined();
	});

	it("findArticleById exposes rebuilt verified content without changing a legacy wrapper card or its reading history", async () => {
		const archiveUrl = "https://archive.ph/abc12";
		const archiveId = ReaderArticleHashId.from(archiveUrl);
		const { client } = createFakeClient({
			QueryCommand: {
				default: {
					Items: [articleItem({
						url: "archive.ph/abc12", routeId: archiveId.value, originalUrl: archiveUrl,
						contentSourceUrl: archiveUrl, contentSourceTier: "tier-2",
						canonicalCandidateId: "rebuilt-candidate", canonicalOriginalUrl: URL, displayUrl: URL,
						contentLocation: "s3://content/rebuilt.html",
						content: "<p>Verified rebuilt article</p>",
					})],
					Count: 1,
				},
			},
			GetCommand: { default: { Item: userArticleItem({
				url: "archive.ph/abc12", status: "read", readAt: "2026-05-30T10:00:00.000Z",
			}) } },
		});

		const article = await initStore(client).findArticleById(archiveId, USER);

		expect(article?.id.value).toBe(archiveId.value);
		expect(article?.url).toBe(archiveUrl);
		expect(article?.content).toBe("<p>Verified rebuilt article</p>");
		expect(article?.status).toBe("read");
		expect(article?.savedAt).toEqual(new Date("2026-05-30T09:00:00.000Z"));
		expect(article?.readAt).toEqual(new Date("2026-05-30T10:00:00.000Z"));
	});

	it("findArticleById names a cross-host redirect after its destination and links to it, keeping the saved url as identity", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				default: {
					Items: [
						articleItem({
							originalUrl: "https://nodeweekly.com/link/190528",
							displayUrl: "https://memcached.org/",
							siteName: "nodeweekly.com",
						}),
					],
					Count: 1,
				},
			},
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect({
			url: article?.url,
			destinationUrl: article?.destinationUrl,
			siteName: article?.metadata.siteName,
		}).toEqual({
			url: "https://nodeweekly.com/link/190528",
			destinationUrl: "https://memcached.org/",
			siteName: "memcached.org",
		});
	});

	it("findArticleById shows only the host of a webmail page", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem(WEBMAIL_ROW)], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ url: WEBMAIL_ROW.url }) } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.metadata).toStrictEqual({
			title: "mail.google.com",
			siteName: "mail.google.com",
			excerpt: "",
			wordCount: 0,
		});
	});

	it("findArticleById gives the owner of a private upload its stored title", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem(PRIVATE_ITEM_ROW)], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ url: PRIVATE_ITEM_ROW.url }) } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.metadata).toStrictEqual({
			title: "My private book",
			siteName: "Private press",
			excerpt: "The first page of my book",
			wordCount: 9,
			imageUrl: "https://example.com/image.jpg",
		});
	});

	it("findArticleById carries the row's owner and enclosure", async () => {
		const enclosure = EnclosureSchema.parse({
			object: `objects/sha256/${"d".repeat(64)}/1`,
			mediaType: "audio/mpeg",
			durationSeconds: 2820,
		});
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem({ ...PRIVATE_ITEM_ROW, enclosure })], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ url: PRIVATE_ITEM_ROW.url }) } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		assert.deepEqual(article?.enclosure, enclosure);
		assert.equal(article?.ownerUserId, USER);
	});

	it("findArticleById shows the private upload stub to a reader who holds a link but does not own it", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem({ ...PRIVATE_ITEM_ROW, ownerUserId: "another-user" })], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ url: PRIVATE_ITEM_ROW.url }) } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.metadata).toStrictEqual(PRIVATE_ITEM_STUB);
	});

	it("findArticleById carries contentFetchedAt from the global row, so the reader can version its content", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				default: { Items: [articleItem({ contentFetchedAt: "2026-05-10T12:00:00.000Z" })], Count: 1 },
			},
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.contentFetchedAt).toEqual(new Date("2026-05-10T12:00:00.000Z"));
	});

	it.each([
		{
			name: "a committed candidate at its content location",
			fields: { canonicalCandidateId: "committed-candidate", canonicalOriginalUrl: URL, contentLocation: "s3://content/articles/a/candidates/aaa/content.html" },
			servedBody: { kind: "committed", location: "s3://content/articles/a/candidates/aaa/content.html" },
		},
		{ name: "the legacy body of a row without a candidate", fields: {}, servedBody: { kind: "legacy" } },
		{ name: "a withheld body for a purged row", fields: { purgedAt: "2026-10-05T00:00:00.000Z" }, servedBody: { kind: "withheld" } },
	])("findArticleById serves $name", async ({ fields, servedBody }) => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem(fields)], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.servedBody).toEqual(servedBody);
	});

	it("findArticleById leaves contentFetchedAt undefined on a legacy row that never recorded one", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.contentFetchedAt).toBeUndefined();
	});

	it("findArticleById surfaces the stored dismissal pin, so a dismissal keeps its snooze-or-permanent meaning after a round trip", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: {
				default: {
					Item: userArticleItem({
						relatedDismissedAt: "2026-05-30T10:02:00.000Z",
						relatedDismissedSuggestionId: "0123456789abcdef0123456789abcdef",
					}),
				},
			},
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		assert(article);
		expect({
			at: article.relatedDismissedAt,
			suggestion: article.relatedDismissedSuggestionId?.value,
		}).toEqual({
			at: new Date("2026-05-30T10:02:00.000Z"),
			suggestion: "0123456789abcdef0123456789abcdef",
		});
	});

	it("findArticleById surfaces the saver's OCR page hold with its retry time", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ ocrPagesHold: { pages: 40, pagesLeft: 12, retryAt: "2026-11-16T03:00:00.000Z" } }) } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		assert(article);
		expect(article.ocrPagesHold).toEqual({ pages: 40, pagesLeft: 12, retryAt: new Date("2026-11-16T03:00:00.000Z") });
	});

	it("findArticleById carries no OCR page hold for a row without one", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article?.ocrPagesHold).toBeUndefined();
	});

	it("findArticleById returns null when the route id matches no article", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article).toBeNull();
	});

	it("findArticleById returns null when the user has not saved the matched article", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: undefined } },
		});

		const article = await initStore(client).findArticleById(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(article).toBeNull();
	});

	it("findArticleById stops after the global lookup when the matched key cannot fit a user row", async () => {
		const key = "example.com/".padEnd(1025, "a");
		const originalUrl = `https://${key}`;
		const id = ReaderArticleHashId.from(originalUrl);
		const row = articleItem({ url: key, routeId: id.value, originalUrl });
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [row], Count: 1 } },
		});

		expect(await initStore(client).findArticleById(id, USER)).toBeNull();
		expect(commands.map(command => command.name)).toEqual(["QueryCommand"]);
	});

	it("findArticleUrlById resolves the original URL for a permalink", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: { Items: [articleItem()], Count: 1 } } });

		const url = await initStore(client).findArticleUrlById(ReaderArticleHashId.fromHash(ROUTE_ID));

		expect(url).toBe(URL);
	});

	it("findArticleUrlById returns null for an unknown hash", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		const url = await initStore(client).findArticleUrlById(ReaderArticleHashId.fromHash(ROUTE_ID));

		expect(url).toBeNull();
	});
});

describe("initDynamoDbSavedArticleStore findArticlesByUser", () => {
	it("uses the savedAt index with no filter by default and joins each user row to its article", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 1 },
					{ Items: [userArticleItem()], Count: 1 },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, includeTotal: true });

		const firstQuery = queryCommands(commands)[0];
		expect(firstQuery?.input.IndexName).toBe("userId-savedAt-index");
		expect(firstQuery?.input.FilterExpression).toBeUndefined();
		expect(result.total).toBe(1);
		expect(result.articles).toHaveLength(1);
		expect(result.articles[0]?.url).toBe(URL);
	});

	it("applies a status FilterExpression and the readAt index when sorting by readAt", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [userArticleItem({ status: "read", readAt: "2026-05-30T11:00:00.000Z" })], Count: 1 },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findArticlesByUser({
			userId: USER,
			status: "read",
			sort: "readAt",
			order: "asc",
		});

		const pageQuery = queryCommands(commands)[0];
		expect(pageQuery?.input.IndexName).toBe("userId-readAt-index");
		expect(pageQuery?.input.FilterExpression).toBe("#status = :status");
		expect(pageQuery?.input.ExpressionAttributeValues?.[":status"]).toBe("read");
		expect(pageQuery?.input.ScanIndexForward).toBe(true);
		expect(result.articles[0]?.readAt).toEqual(new Date("2026-05-30T11:00:00.000Z"));
	});

	it("passes a metadata-only projection to BatchGet when excludeContent is set", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [{ Items: [userArticleItem()], Count: 1 }],
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem({ content: undefined })] } } },
		});

		await initStore(client).findArticlesByUser({ userId: USER, excludeContent: true });

		const batch = commands.find((c) => c.name === "BatchGetCommand");
		expect(batch?.input.RequestItems?.articles.ProjectionExpression).toBe(
			"#originalUrl, #displayUrl, #contentSourceUrl, #directContentBeforePin, #contentSourceTier, #canonicalCandidateId, #canonicalOriginalUrl, #revokedCandidateIds, #contentLocation, #purgedAt, #url, #routeId, #title, #siteName, #excerpt, #wordCount, #imageUrl, #publishedOn, #estimatedReadTime, #savedAt, #readerAvailableAt, #contentFetchedAt, #ownerUserId, #media, #processingNotice, #enclosure",
		);
	});

	it("maps the projected content location onto the served body when excludeContent is set", async () => {
		const location = "s3://content/articles/a/candidates/aaa/content.html";
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [{ Items: [userArticleItem()], Count: 1 }],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [articleItem({
							content: undefined, canonicalCandidateId: "committed-candidate", canonicalOriginalUrl: URL, contentLocation: location,
						})],
					},
				},
			},
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, excludeContent: true });

		expect(result.articles[0]?.servedBody).toEqual({ kind: "committed", location });
	});

	it("sums COUNT pages and walks item pages, skipping earlier pages to reach the requested page", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 1, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 2 },
					{ Items: [userArticleItem({ url: "a" })], Count: 1, LastEvaluatedKey: { url: "a" } },
					{ Items: [userArticleItem({ url: "b" })], Count: 1 },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem({ url: "b", originalUrl: "https://example.com/b" })] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, page: 2, pageSize: 1, includeTotal: true });

		expect(queryCommands(commands)).toHaveLength(4);
		expect(result.total).toBe(3);
		expect(result.articles).toHaveLength(1);
		expect(result.articles[0]?.url).toBe("https://example.com/b");
	});

	it("returns an empty page when no user rows match", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
				],
			},
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, includeTotal: true });

		expect(commands.some((c) => c.name === "BatchGetCommand")).toBe(false);
		expect(result).toEqual({ articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 });
	});

	it("drops a user row whose article was deleted from the global table between query and batch-get", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 1 },
					{ Items: [userArticleItem({ url: "orphan" })], Count: 1 },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, includeTotal: true });

		expect(result.total).toBe(1);
		expect(result.articles).toEqual([]);
	});

	it("issues no COUNT query and leaves total undefined when includeTotal is not requested", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER });

		expect(countQueries(commands)).toHaveLength(0);
		expect(result.total).toBeUndefined();
		expect(result.articles).toHaveLength(1);
	});

	it("sums every COUNT page into total when includeTotal is requested", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 4, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 3 },
					{ Items: [userArticleItem()], Count: 1 },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, includeTotal: true });

		const counts = countQueries(commands);
		expect(counts).toHaveLength(2);
		expect(counts[1]?.input.ExclusiveStartKey).toEqual({ url: "p1" });
		expect(result.total).toBe(7);
		expect(result.articles).toHaveLength(1);
	});

	it("reports hasMore and truncates to the page when a row exists beyond it, in a single query", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [{ Items: [userArticleItem({ url: "a" }), userArticleItem({ url: "b" })], Count: 2 }],
			},
			BatchGetCommand: {
				default: { Responses: { articles: [articleItem({ url: "a", originalUrl: "https://example.com/a" })] } },
			},
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, pageSize: 1 });

		const queries = queryCommands(commands);
		expect(queries).toHaveLength(1);
		expect(queries[0]?.input.Limit).toBe(2);
		expect(batchGetKeys(commands)).toEqual([{ url: "a" }]);
		expect(result.hasMore).toBe(true);
		expect(result.articles).toHaveLength(1);
		expect(result.articles[0]?.url).toBe("https://example.com/a");
	});

	it("asks for one row beyond the default page size so a full page needs no second query", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		await initStore(client).findArticlesByUser({ userId: USER });

		const queries = queryCommands(commands);
		expect(queries).toHaveLength(1);
		expect(queries[0]?.input.Limit).toBe(21);
	});

	it("reports hasMore false on the last page", async () => {
		const { client } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, pageSize: 1 });

		expect(result.hasMore).toBe(false);
		expect(result.articles).toHaveLength(1);
	});
});

describe("initDynamoDbSavedArticleStore findUnreadSavesForDigest", () => {
	const SEND_INSTANT = new Date("2026-05-30T12:00:00.000Z");
	const SAVED_AT_OR_BEFORE = new Date("2026-05-29T12:00:00.000Z");

	it("reads the reader's own partition newest first up to the cutoff, keeping unread rows never emailed or emailed by this same send", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		await initStore(client).findUnreadSavesForDigest({
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "not-emailed-before", sendInstant: SEND_INSTANT },
			limit: 11,
			cursor: undefined,
		});

		const queries = queryCommands(commands);
		expect(queries).toHaveLength(1);
		expect(queries[0]?.input.IndexName).toBe("userId-savedAt-index");
		expect(queries[0]?.input.KeyConditionExpression).toBe("userId = :userId AND savedAt <= :cutoff");
		expect(queries[0]?.input.FilterExpression).toBe(
			`#status = :unread AND (attribute_not_exists(provenance.#kind) OR (provenance.#kind <> :suggestion AND provenance.#kind <> :seed)) AND (attribute_not_exists(emailSentAt) OR emailSentAt = :sendInstant)`,
		);
		expect(queries[0]?.input.ExpressionAttributeNames).toEqual({
			"#status": "status",
			"#kind": "kind",
		});
		expect(queries[0]?.input.ExpressionAttributeValues).toEqual({
			":userId": USER,
			":cutoff": "2026-05-29T12:00:00.000Z",
			":unread": "unread",
			":sendInstant": "2026-05-30T12:00:00.000Z",
			":suggestion": "hn-suggestion",
			":seed": "founder-seed",
		});
		expect(queries[0]?.input.ScanIndexForward).toBe(false);
		expect(queries[0]?.input.ExclusiveStartKey).toBeUndefined();
	});

	it("keeps every unread row whatever its emailSentAt when the filter is any", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		await initStore(client).findUnreadSavesForDigest({
			userId: USER,
			savedAtOrBefore: SEND_INSTANT,
			emailFilter: { kind: "any" },
			limit: 11,
			cursor: undefined,
		});

		const [query] = queryCommands(commands);
		expect(query?.input.FilterExpression).toBe(
			"#status = :unread AND (attribute_not_exists(provenance.#kind) OR (provenance.#kind <> :suggestion AND provenance.#kind <> :seed))",
		);
		expect(query?.input.ExpressionAttributeValues).toEqual({
			":userId": USER,
			":cutoff": "2026-05-30T12:00:00.000Z",
			":unread": "unread",
			":suggestion": "hn-suggestion",
			":seed": "founder-seed",
		});
	});

	it("keeps only unread rows in no weekly book, leaving the reader's newsletter issues out", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		await initStore(client).findUnreadSavesForDigest({
			userId: USER,
			savedAtOrBefore: SEND_INSTANT,
			emailFilter: { kind: "not-in-weekly-book" },
			limit: 11,
			cursor: undefined,
		});

		const [query] = queryCommands(commands);
		expect(query?.input.FilterExpression).toBe(
			"#status = :unread AND (attribute_not_exists(provenance.#kind) OR (provenance.#kind <> :suggestion AND provenance.#kind <> :seed)) AND attribute_not_exists(weeklyBookAt) AND NOT begins_with(#url, :issuePrefix)",
		);
		expect(query?.input.ExpressionAttributeNames).toEqual({ "#status": "status", "#kind": "kind", "#url": "url" });
		expect(query?.input.ExpressionAttributeValues).toEqual({
			":userId": USER,
			":cutoff": "2026-05-30T12:00:00.000Z",
			":unread": "unread",
			":suggestion": "hn-suggestion",
			":seed": "founder-seed",
			":issuePrefix": emailIssueKeyPrefix(USER),
		});
	});

	it("reads one index page per call with no row Limit, so saves the filter drops cost no extra round trips, and hands back what matched even when that is fewer than limit", async () => {
		const pageStoppedAt = { userId: USER, url: "skipped", savedAt: "2026-05-29T11:00:00.000Z" };
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [userArticleItem({ url: "a" })], Count: 1, ScannedCount: 900, LastEvaluatedKey: pageStoppedAt },
					{ Items: [], Count: 0 },
				],
			},
			BatchGetCommand: {
				default: { Responses: { articles: [articleItem({ url: "a", originalUrl: "https://example.com/a" })] } },
			},
		});
		const store = initStore(client);
		const query = {
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "any" },
			limit: 3,
		} as const;

		const page = await store.findUnreadSavesForDigest({ ...query, cursor: undefined });
		const queriesForFirstPage = queryCommands(commands).length;
		await store.findUnreadSavesForDigest({ ...query, cursor: page.nextCursor });

		const queries = queryCommands(commands);
		expect(queriesForFirstPage).toBe(1);
		expect(queries[0]?.input.Limit).toBeUndefined();
		expect(page.candidates.map((candidate) => candidate.article.url)).toEqual(["https://example.com/a"]);
		expect(queries[1]?.input.ExclusiveStartKey).toEqual(pageStoppedAt);
	});

	it("keeps only the first limit rows of a page, in index order, and resumes the next page right after the last row it kept", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [
							userArticleItem({ url: "a", savedAt: "2026-05-29T10:00:00.000Z" }),
							userArticleItem({ url: "b", savedAt: "2026-05-29T09:00:00.000Z" }),
							userArticleItem({ url: "c", savedAt: "2026-05-29T08:00:00.000Z" }),
						],
						Count: 3,
						LastEvaluatedKey: { userId: USER, url: "z", savedAt: "2026-05-28T00:00:00.000Z" },
					},
					{ Items: [], Count: 0 },
				],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							articleItem({ url: "b", originalUrl: "https://example.com/b" }),
							articleItem({ url: "a", originalUrl: "https://example.com/a" }),
						],
					},
				},
			},
		});
		const store = initStore(client);
		const query = {
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "any" },
			limit: 2,
		} as const;

		const page = await store.findUnreadSavesForDigest({ ...query, cursor: undefined });
		await store.findUnreadSavesForDigest({ ...query, cursor: page.nextCursor });

		expect(batchGetKeys(commands)).toEqual([{ url: "a" }, { url: "b" }]);
		expect(page.candidates.map((candidate) => candidate.article.url)).toEqual([
			"https://example.com/a",
			"https://example.com/b",
		]);
		expect(queryCommands(commands)[1]?.input.ExclusiveStartKey).toEqual({
			userId: USER,
			url: "b",
			savedAt: "2026-05-29T09:00:00.000Z",
		});
	});

	it("hands back where the index read stopped as an opaque cursor that resumes the next page exactly there, and reports no cursor once the index is exhausted", async () => {
		const stoppedAt = { userId: USER, url: "b", savedAt: "2026-05-29T08:00:00.000Z" };
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [userArticleItem({ url: "a" }), userArticleItem({ url: "b" })],
						Count: 2,
						LastEvaluatedKey: stoppedAt,
					},
					{ Items: [], Count: 0 },
				],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							articleItem({ url: "a", originalUrl: "https://example.com/a" }),
							articleItem({ url: "b", originalUrl: "https://example.com/b" }),
						],
					},
				},
			},
		});
		const store = initStore(client);
		const query = {
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "any" },
			limit: 2,
		} as const;

		const first = await store.findUnreadSavesForDigest({ ...query, cursor: undefined });
		const second = await store.findUnreadSavesForDigest({ ...query, cursor: first.nextCursor });

		const queries = queryCommands(commands);
		expect(queries).toHaveLength(2);
		expect(queries[1]?.input.ExclusiveStartKey).toEqual(stoppedAt);
		expect(second).toEqual({ candidates: [], nextCursor: undefined });
		expect(commands.filter((c) => c.name === "BatchGetCommand")).toHaveLength(1);
	});

	it("hydrates each candidate from the global row's metadata alone, carrying readerAvailableAt and purgedAt for the reader-ready gate", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [
							userArticleItem({ url: "ready", savedAt: "2026-05-29T10:00:00.000Z" }),
							userArticleItem({ url: "purged", savedAt: "2026-05-29T09:00:00.000Z" }),
							userArticleItem({ url: "loading", savedAt: "2026-05-29T08:00:00.000Z" }),
						],
						Count: 3,
					},
				],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							articleItem({
								url: "ready",
								routeId: ReaderArticleHashId.from("https://example.com/ready").value,
								originalUrl: "https://example.com/ready",
								title: "Ready to read",
								content: undefined,
								readerAvailableAt: "2026-05-29T10:01:00.000Z",
							}),
							articleItem({
								url: "purged",
								originalUrl: "https://example.com/purged",
								content: undefined,
								readerAvailableAt: "2026-05-29T09:01:00.000Z",
								purgedAt: "2026-05-29T11:00:00.000Z",
							}),
							articleItem({ url: "loading", originalUrl: "https://example.com/loading", content: undefined }),
						],
					},
				},
			},
		});

		const page = await initStore(client).findUnreadSavesForDigest({
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "not-emailed-before", sendInstant: SEND_INSTANT },
			limit: 3,
			cursor: undefined,
		});

		const batch = commands.find((c) => c.name === "BatchGetCommand");
		expect(batch?.input.RequestItems?.articles.ProjectionExpression).toBe(
			"#originalUrl, #displayUrl, #contentSourceUrl, #directContentBeforePin, #contentSourceTier, #canonicalCandidateId, #canonicalOriginalUrl, #revokedCandidateIds, #contentLocation, #purgedAt, #url, #routeId, #title, #siteName, #excerpt, #wordCount, #imageUrl, #publishedOn, #estimatedReadTime, #savedAt, #readerAvailableAt, #contentFetchedAt, #ownerUserId, #media, #processingNotice, #enclosure",
		);
		expect(
			page.candidates.map((candidate) => ({
				url: candidate.article.url,
				readerAvailableAt: candidate.readerAvailableAt,
				purgedAt: candidate.purgedAt,
			})),
		).toEqual([
			{ url: "https://example.com/ready", readerAvailableAt: new Date("2026-05-29T10:01:00.000Z"), purgedAt: undefined },
			{
				url: "https://example.com/purged",
				readerAvailableAt: new Date("2026-05-29T09:01:00.000Z"),
				purgedAt: new Date("2026-05-29T11:00:00.000Z"),
			},
			{ url: "https://example.com/loading", readerAvailableAt: undefined, purgedAt: undefined },
		]);
		const [ready] = page.candidates;
		expect(ready?.article.id.value).toBe(ReaderArticleHashId.from("https://example.com/ready").value);
		expect(ready?.article.userId).toBe(USER);
		expect(ready?.article.metadata.title).toBe("Ready to read");
		expect(ready?.article.savedAt).toEqual(new Date("2026-05-29T10:00:00.000Z"));
	});

	it("carries each save's own emailSentAt so a resurfacing digest can tell which saves were emailed before", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [
							userArticleItem({ url: "emailed", emailSentAt: "2026-05-28T06:00:00.000Z" }),
							userArticleItem({ url: "never-emailed" }),
						],
						Count: 2,
					},
				],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							articleItem({ url: "emailed", originalUrl: "https://example.com/emailed", content: undefined }),
							articleItem({ url: "never-emailed", originalUrl: "https://example.com/never-emailed", content: undefined }),
						],
					},
				},
			},
		});

		const page = await initStore(client).findUnreadSavesForDigest({
			userId: USER,
			savedAtOrBefore: SAVED_AT_OR_BEFORE,
			emailFilter: { kind: "any" },
			limit: 2,
			cursor: undefined,
		});

		expect(
			page.candidates.map((candidate) => ({ url: candidate.article.url, emailSentAt: candidate.emailSentAt })),
		).toEqual([
			{ url: "https://example.com/emailed", emailSentAt: new Date("2026-05-28T06:00:00.000Z") },
			{ url: "https://example.com/never-emailed", emailSentAt: undefined },
		]);
	});
});

describe("initDynamoDbSavedArticleStore countArticlesByUser", () => {
	it("sums COUNT pages without fetching rows", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 5, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 3 },
				],
			},
		});

		const total = await initStore(client).countArticlesByUser({ userId: USER });

		expect(countQueries(commands)).toHaveLength(2);
		expect(queryCommands(commands)).toHaveLength(2);
		expect(total).toBe(8);
	});

	it("applies a status FilterExpression when counting by status", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [], Count: 2 }] },
		});

		const total = await initStore(client).countArticlesByUser({ userId: USER, status: "unread" });

		const query = queryCommands(commands)[0];
		expect(query?.input.FilterExpression).toBe("#status = :status");
		expect(total).toBe(2);
	});

	it("stops paging once countLimit rows have been counted", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 5, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 3 },
				],
			},
		});

		const total = await initStore(client).countArticlesByUser({ userId: USER, countLimit: 5 });

		expect(queryCommands(commands)).toHaveLength(1);
		expect(total).toBe(5);
	});

	it("keeps paging while the count is still short of countLimit", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 2, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 1, LastEvaluatedKey: { url: "p2" } },
					{ Items: [], Count: 1 },
				],
			},
		});

		const total = await initStore(client).countArticlesByUser({ userId: USER, countLimit: 5 });

		expect(queryCommands(commands)).toHaveLength(3);
		expect(total).toBe(4);
	});

	it("clamps the reported total to countLimit when the last page overshoots it", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 3, LastEvaluatedKey: { url: "p1" } },
					{ Items: [], Count: 4, LastEvaluatedKey: { url: "p2" } },
				],
			},
		});

		const total = await initStore(client).countArticlesByUser({ userId: USER, countLimit: 5 });

		expect(queryCommands(commands)).toHaveLength(2);
		expect(total).toBe(5);
	});
});

describe("initDynamoDbSavedArticleStore deleteArticle", () => {
	it("deletes the user row and reports success", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const deleted = await initStore(client).deleteArticle(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		const transaction = commands.find(c => c.name === "TransactWriteCommand");
		expect(transaction?.input.TransactItems).toMatchObject([
			{ Delete: { ConditionExpression: expect.stringContaining("savedAt = :saved") } },
			{ Update: { UpdateExpression: "SET removedAt = :at" } },
		]);
		expect(commands.some((c) => c.name === "GetCommand" && c.input.ConsistentRead)).toBe(true);
		expect(deleted).toBe(true);
	});

	it("reports false when the article does not exist", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		const deleted = await initStore(client).deleteArticle(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(deleted).toBe(false);
	});

	it("reports false when the user never saved the article", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			TransactWriteCommand: {
				default: () => {
					throw new TransactionCanceledException({ $metadata: {}, message: "row deleted", CancellationReasons: [{ Code: "ConditionalCheckFailed" }, { Code: "None" }] });
				},
			},
		});

		const deleted = await initStore(client).deleteArticle(ReaderArticleHashId.fromHash(ROUTE_ID), USER);

		expect(deleted).toBe(false);
	});

	it("rethrows non-conditional errors", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(
			initStore(client).deleteArticle(ReaderArticleHashId.fromHash(ROUTE_ID), USER),
		).rejects.toThrow("throttled");
	});
});

describe("initDynamoDbSavedArticleStore deleteAllUserArticles", () => {
	it("deletes memberships and resolved aliases across consistent partition pages", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [userArticleItem({ url: "a" })], Count: 1, LastEvaluatedKey: { userId: USER, url: "a" } },
					{ Items: [userArticleItem({ url: "b" })], Count: 1 },
				],
			},
		});

		await initStore(client).deleteAllUserArticles(USER);

		const queries = commands.filter((c) => c.name === "QueryCommand");
		expect(queries).toHaveLength(7);
		expect(queries[6]?.input.ExpressionAttributeValues?.[":prefix"]).toBe("readplace:bulk-articles/");
		expect(queries[0]?.input.ConsistentRead).toBe(true);
		expect(queries[0]?.input.FilterExpression).toContain("attribute_exists(bookmarkTarget)");
		expect(queries[0]?.input.KeyConditionExpression).toBe("userId = :userId");
		expect(queries[0]?.input.ExpressionAttributeValues?.[":userId"]).toBe(USER);
		expect(queries[1]?.input.ExclusiveStartKey).toEqual({ userId: USER, url: "a" });
		expect(queries[2]?.input.KeyConditionExpression).toBe(
			"userId = :userId AND begins_with(#url, :prefix)",
		);
		expect(queries[3]?.input.ExpressionAttributeValues?.[":prefix"]).toBe("readplace:removed-article/");
		expect(queries[4]?.input.ExpressionAttributeValues?.[":prefix"]).toBe("readplace:queue-override/");

		const deletes = commands.filter((c) => c.name === "DeleteCommand");
		expect(deletes.map((d) => d.input.Key)).toEqual([
			{ userId: USER, url: "a" },
			{ userId: USER, url: "b" },
			{ userId: USER, url: `readplace:save-cursor/${USER}` },
			{ userId: USER, url: "readplace:queue-revision" },
			{ userId: USER, url: `readplace:saved-links-job/${USER}` },
		]);
	});

	it("deletes a reader's readlist choices, which carry no savedAt and so never reach the index sweep", async () => {
		const overrideUrl = "readplace:queue-override/work/0000000000000001-msg-0001";
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [canonicalRemovalKey(USER, RESOURCE_ID)], Count: 1 },
					{ Items: [{ userId: USER, url: overrideUrl }], Count: 1 },
				],
			},
		});

		await initStore(client).deleteAllUserArticles(USER);

		const deletes = commands.filter((c) => c.name === "DeleteCommand");
		expect(deletes.map((d) => d.input.Key)).toEqual([
			{ userId: USER, url: `readplace:save-cursor/${USER}` },
			{ userId: USER, url: "readplace:queue-revision" },
			canonicalRemovalKey(USER, RESOURCE_ID),
			{ userId: USER, url: overrideUrl },
			{ userId: USER, url: `readplace:saved-links-job/${USER}` },
		]);
	});

	it("still deletes the cursor sentinel when the user has no saved rows", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		await initStore(client).deleteAllUserArticles(USER);

		const deletes = commands.filter((c) => c.name === "DeleteCommand");
		expect(deletes.map((d) => d.input.Key)).toEqual([
			{ userId: USER, url: `readplace:save-cursor/${USER}` },
			{ userId: USER, url: "readplace:queue-revision" },
			{ userId: USER, url: `readplace:saved-links-job/${USER}` },
		]);
	});

	it("deletes the reader's held links and the saved-links job row, neither of which the index sweep owns", async () => {
		const heldKey = "readplace:removed/job-1/abc";
		const bulkKey = "readplace:bulk-articles/job-2/abc";
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [{ userId: `${USER}#removed`, url: heldKey, removedUrl: "example.com/held" }], Count: 1 },
					{ Items: [{ userId: USER, url: bulkKey }], Count: 1 },
				],
			},
		});

		await initStore(client).deleteAllUserArticles(USER);

		const heldQuery = queryCommands(commands).find(query => query.input.ExpressionAttributeValues?.[":userId"] === `${USER}#removed`);
		expect(heldQuery?.input.IndexName).toBeUndefined();
		expect(heldQuery?.input.ExpressionAttributeValues?.[":userId"]).toBe(`${USER}#removed`);
		const deletes = commands.filter((c) => c.name === "DeleteCommand");
		expect(deletes.map((d) => d.input.Key)).toEqual([
			{ userId: USER, url: `readplace:save-cursor/${USER}` },
			{ userId: USER, url: "readplace:queue-revision" },
			{ userId: USER, url: `readplace:saved-links-job/${USER}` },
			{ userId: `${USER}#removed`, url: heldKey },
			{ userId: USER, url: bulkKey },
		]);
	});
});

describe("initDynamoDbSavedArticleStore listUserArticleUrls", () => {
	it("pages the user's rows and resolves each to its global original URL via a batch get", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [userArticleItem({ url: "example.com/one" })], Count: 1, LastEvaluatedKey: { userId: USER, url: "example.com/one" } },
					{ Items: [userArticleItem({ url: "example.com/two" })], Count: 1 },
				],
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							{ originalUrl: "https://example.com/one" },
							{ originalUrl: "https://example.com/two" },
						],
					},
				},
			},
		});

		const urls = await initStore(client).listUserArticleUrls(USER);

		expect(urls.sort()).toEqual(["https://example.com/one", "https://example.com/two"]);
		const query = queryCommands(commands)[0];
		expect(query?.input.ConsistentRead).toBe(true);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		const requested = batchGet?.input.RequestItems?.articles.Keys;
		expect(requested).toEqual([{ url: "example.com/one" }, { url: "example.com/two" }]);
	});

	it("also lists the URLs of the reader's held links, by the stored key each held row names", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{
						Items: [{ userId: `${USER}#removed`, url: "readplace:removed/job-1/abc", removedUrl: "example.com/held" }],
						Count: 1,
					},
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [{ originalUrl: "https://example.com/held" }] } } },
		});

		expect(await initStore(client).listUserArticleUrls(USER)).toEqual(["https://example.com/held"]);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		expect(batchGet?.input.RequestItems?.articles.Keys).toEqual([{ url: "example.com/held" }]);
	});

	it("includes a canonical article held by a bulk removal when erasing its owner’s content", async () => {
		const { client } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [] }, { Items: [] }, { Items: [] }, { Items: [{ recovery: { url: "example.com/bulk-held" } }] }] },
			BatchGetCommand: { default: { Responses: { articles: [{ originalUrl: "https://example.com/bulk-held" }] } } },
		});
		expect(await initStore(client).listUserArticleUrls(USER)).toEqual(["https://example.com/bulk-held"]);
	});

	it("returns an empty list (and issues no batch get) when the user has no saved rows", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		expect(await initStore(client).listUserArticleUrls(USER)).toEqual([]);
		expect(commands.some((c) => c.name === "BatchGetCommand")).toBe(false);
	});

	it("skips a normalized row whose global original URL is missing (legacy row)", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [{ Items: [userArticleItem({ url: "example.com/legacy" })], Count: 1 }],
			},
			BatchGetCommand: { default: { Responses: { articles: [{}] } } },
		});

		expect(await initStore(client).listUserArticleUrls(USER)).toEqual([]);
	});
});

describe("initDynamoDbSavedArticleStore updateArticleStatus", () => {
	it("stamps readAt when marking an article read and answers with the row it wrote", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			UpdateCommand: {
				default: {
					Attributes: userArticleItem({ status: "read", readAt: "2026-05-30T12:00:00.000Z" }),
				},
			},
		});

		const updated = await initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read");

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe(
			"SET #status = :status, readAt = if_not_exists(readAt, :readAt) ADD statusRevision :one",
		);
		expect(update?.input.ConditionExpression).toBe("attribute_exists(savedAt) AND attribute_not_exists(personalScope)");
		expect(update?.input.ReturnValues).toBe("ALL_NEW");
		expect(commands.some((c) => c.name === "GetCommand")).toBe(false);
		expect(updated).toMatchObject({ status: "read", readAt: new Date("2026-05-30T12:00:00.000Z") });
	});

	it("removes readAt when marking an article unread and answers with the cleared row", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			UpdateCommand: { default: { Attributes: userArticleItem({ status: "unread" }) } },
		});

		const updated = await initStore(client).updateArticleStatus(
			ReaderArticleHashId.fromHash(ROUTE_ID),
			USER,
			"unread",
		);

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.UpdateExpression).toBe("SET #status = :status REMOVE readAt ADD statusRevision :one");
		expect(updated).toMatchObject({ status: "unread" });
		expect(updated?.readAt).toBeUndefined();
	});

	it("reports null when the article does not exist", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: { Items: [], Count: 0 } } });

		const updated = await initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read");

		expect(updated).toBeNull();
	});

	it("reports null when the user never saved the article", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "row deleted" });
				},
			},
		});

		const updated = await initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read");

		expect(updated).toBeNull();
	});

	it("rethrows non-conditional errors", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			UpdateCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(
			initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read"),
		).rejects.toThrow("throttled");
	});
});

describe("initDynamoDbSavedArticleStore freshness, notification state, content and url lookup", () => {
	it("findArticleFreshness returns the etag, lastModified and contentFetchedAt", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: { Item: { etag: '"e"', lastModified: "Sun, 10 May 2026 12:00:00 GMT", contentFetchedAt: "2026-05-10T12:00:00.000Z" } },
			},
		});

		const freshness = await initStore(client).findArticleFreshness(URL);

		expect(freshness).toEqual({
			etag: '"e"',
			lastModified: "Sun, 10 May 2026 12:00:00 GMT",
			contentFetchedAt: "2026-05-10T12:00:00.000Z",
		});
	});

	it("findArticleFreshness returns null when the row is absent", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: undefined } } });

		const freshness = await initStore(client).findArticleFreshness(URL);

		expect(freshness).toBeNull();
	});

	it("findArticleCrawlVersions maps the stored minute-id log to crawl versions, newest first", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: {
					Item: { crawlVersions: ["2026-07-10T09:41Z", "2026-06-28T22:01Z", "2026-03-26T14:32Z"] },
				},
			},
		});

		const versions = await initStore(client).findArticleCrawlVersions(URL);

		expect(versions).toEqual([
			{ crawledAtMinute: "2026-07-10T09:41Z" },
			{ crawledAtMinute: "2026-06-28T22:01Z" },
			{ crawledAtMinute: "2026-03-26T14:32Z" },
		]);
	});

	it("findArticleCrawlVersions carries each attributed entry's author through a mixed legacy/attributed log", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: {
					Item: {
						crawlVersions: [
							{ minuteId: "2026-07-10T09:41Z", authorUserId: "user-1" },
							{ minuteId: "2026-06-28T22:01Z" },
							"2026-03-26T14:32Z",
						],
					},
				},
			},
		});

		const versions = await initStore(client).findArticleCrawlVersions(URL);

		expect(versions).toEqual([
			{ crawledAtMinute: "2026-07-10T09:41Z", authorUserId: "user-1" },
			{ crawledAtMinute: "2026-06-28T22:01Z" },
			{ crawledAtMinute: "2026-03-26T14:32Z" },
		]);
	});

	it("findArticleCrawlVersions returns an empty list for a pre-feature row with no log", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: undefined } } });

		const versions = await initStore(client).findArticleCrawlVersions(URL);

		expect(versions).toEqual([]);
	});

	it("findArticleByUrl maps the global row including savedAt and contentSourceTier", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ contentSourceTier: "tier-1", content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data?.id).toBeInstanceOf(ReaderArticleHashId);
		expect(data?.url).toBe(URL);
		expect(data?.savedAt).toEqual(new Date("2026-05-30T09:00:00.000Z"));
		expect(data?.contentSourceTier).toBe("tier-1");
	});

	it("findArticleByUrl projects the publish date and maps a dated row to it", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ publishedOn: "2025-10-08", content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		const get = commands.find((c) => c.name === "GetCommand");
		const projected = Object.values(get?.input.ExpressionAttributeNames ?? {});
		expect(projected).toContain("publishedOn");
		expect(data?.metadata.publishedOn).toBe("2025-10-08");
	});

	it("findArticleByUrl projects a private item's media and maps it", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ media: { kind: "audio", fileName: "talk.mp3", routeId: ROUTE_ID }, content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		const get = commands.find((c) => c.name === "GetCommand");
		const projected = Object.values(get?.input.ExpressionAttributeNames ?? {});
		expect(projected).toContain("media");
		expect(data?.media).toEqual({ kind: "audio", fileName: "talk.mp3", routeId: ReaderArticleHashId.fromHash(ROUTE_ID) });
	});

	it("findArticleByUrl hydrates readerAvailableAt, the instant the digest gate measures presence against", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: { Item: articleItem({ readerAvailableAt: "2026-05-30T09:02:00.000Z", content: undefined }) },
			},
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data?.readerAvailableAt).toEqual(new Date("2026-05-30T09:02:00.000Z"));
	});

	it("findArticleByUrl leaves readerAvailableAt undefined on a row that never recorded one", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data?.readerAvailableAt).toBeUndefined();
	});

	it("findArticleByUrl shows only the host of a webmail page", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem(WEBMAIL_ROW) } },
		});

		const data = await initStore(client).findArticleByUrl("https://mail.google.com/mail/u/2/#inbox");

		expect(data?.metadata).toStrictEqual({
			title: "mail.google.com",
			siteName: "mail.google.com",
			excerpt: "",
			wordCount: 0,
		});
	});

	it("findArticleByUrl shows the private upload stub, because it reads for no particular reader", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem(PRIVATE_ITEM_ROW) } },
		});

		const data = await initStore(client).findArticleByUrl(PRIVATE_ITEM_URL);

		expect(data?.metadata).toStrictEqual(PRIVATE_ITEM_STUB);
	});

	it("findArticleByUrl shows a private upload's own title to its owner", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: articleItem(PRIVATE_ITEM_ROW) } },
		});

		const data = await initStore(client).findArticleByUrl(PRIVATE_ITEM_URL, viewerFor(USER));

		const get = commands.find((c) => c.name === "GetCommand");
		expect(Object.values(get?.input.ExpressionAttributeNames ?? {})).toContain("ownerUserId");
		expect(data?.metadata.title).toBe("My private book");
	});

	it("findArticleByUrl shows the private upload stub to a reader who does not own it", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem(PRIVATE_ITEM_ROW) } },
		});

		const data = await initStore(client).findArticleByUrl(PRIVATE_ITEM_URL, viewerFor(UserIdSchema.parse("another-user")));

		expect(data?.metadata).toStrictEqual(PRIVATE_ITEM_STUB);
	});

	it("findArticleByUrl surfaces the redirect destination for a merged row", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ displayUrl: "https://example.com/dest", content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data?.destinationUrl).toBe("https://example.com/dest");
	});

	it("findArticleByUrl names a cross-host redirect after its destination when the page declared no site name", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: {
					Item: articleItem({
						originalUrl: "https://nodeweekly.com/link/190528",
						displayUrl: "https://memcached.org/",
						title: "Article from nodeweekly.com",
						siteName: "nodeweekly.com",
						excerpt: "Content saved from nodeweekly.com.",
						content: undefined,
					}),
				},
			},
		});

		const data = await initStore(client).findArticleByUrl("https://nodeweekly.com/link/190528");

		expect(data?.metadata).toMatchObject({
			title: "Article from memcached.org",
			siteName: "memcached.org",
			excerpt: "Content saved from memcached.org.",
		});
	});

	it("findArticleByUrl falls back to the epoch savedAt for legacy rows missing the column", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ savedAt: undefined, content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data?.savedAt).toEqual(new Date(0));
	});

	it("findArticleByUrl returns null when the global row is absent", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: undefined } } });

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data).toBeNull();
	});

	it("findArticleByUrl reads a row missing both reader identity columns as absent and warns, instead of throwing (the canonical stub a crawl re-key creates has no routeId/originalUrl)", async () => {
		const { client } = createFakeClient({
			GetCommand: {
				default: { Item: articleItem({ routeId: undefined, originalUrl: undefined, savedAt: undefined, content: undefined }) },
			},
		});
		const warnings: unknown[] = [];
		const store = initStore(client, { ...noopLogger, warn: (...args: unknown[]) => warnings.push(args[0]) });

		const data = await store.findArticleByUrl(URL);

		expect(data).toBeNull();
		expect(warnings).toEqual([
			`[article-store] article row "${RESOURCE_ID}" is missing reader identity columns (routeId/originalUrl); treating it as not found`,
		]);
	});

	it("findArticleByUrl reads a row that has a routeId but no originalUrl as absent", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: articleItem({ originalUrl: undefined, content: undefined }) } },
		});

		const data = await initStore(client).findArticleByUrl(URL);

		expect(data).toBeNull();
	});

	it("readContent returns the legacy content body when present", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: { content: "<p>legacy</p>" } } } });

		const content = await initStore(client).readContent(ArticleResourceUniqueId.parse(URL));

		expect(content).toBe("<p>legacy</p>");
	});

	it("readContent withholds unverified wrapper bodies", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: { content: "<p>Unverified wrapper</p>", originalUrl: "https://archive.ph/abc12" } } },
		});

		expect(await initStore(client).readContent(ArticleResourceUniqueId.parse(URL))).toBeUndefined();
		const read = commands.find((command) => command.name === "GetCommand");
		expect(read?.input.ConsistentRead).toBe(true);
		expect(Object.values(read?.input.ExpressionAttributeNames ?? {})).toEqual(expect.arrayContaining([
			"originalUrl", "contentSourceUrl", "contentSourceTier", "canonicalCandidateId", "canonicalOriginalUrl",
		]));
	});

	it("readContent exposes a verified rebuild under its unchanged legacy wrapper key", async () => {
		const archiveUrl = "https://archive.ph/abc12";
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: {
				originalUrl: archiveUrl, contentSourceUrl: archiveUrl, contentSourceTier: "tier-2",
				canonicalCandidateId: "rebuilt-candidate", canonicalOriginalUrl: URL, displayUrl: URL,
				content: "<p>Verified rebuilt article</p>",
			} } },
		});

		expect(await initStore(client).readContent(ArticleResourceUniqueId.parse(archiveUrl))).toBe("<p>Verified rebuilt article</p>");
		expect(commands.find((command) => command.name === "GetCommand")?.input.Key).toEqual({ url: "archive.ph/abc12" });
	});

	it("readContent returns undefined when no legacy content row exists", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: undefined } } });

		const content = await initStore(client).readContent(ArticleResourceUniqueId.parse(URL));

		expect(content).toBeUndefined();
	});
});

const WORK = ReadlistSlugSchema.parse("work");
const WORK_PARTITION = `${USER}#queue/work`;
const LATER = ReadlistSlugSchema.parse("later");
const LATER_PARTITION = `${USER}#queue/later`;

describe("bulk private-upload retention", () => {
	const key = `uploads.readplace.invalid/${"1".repeat(32)}`;
	const url = `https://${key}`;
	const source = userArticleItem({ url: key, userId: WORK_PARTITION });
	const changed = () => { throw new TransactionCanceledException({ message: "release claimed", $metadata: {},
		CancellationReasons: [{ Code: "ConditionalCheckFailed" }] }); };

	const copyExists = cancelledWith(PASSED, FAILED, FAILED);
	const releaseClaimed = cancelledWith(PASSED, PASSED, PASSED, FAILED);

	it.each([STORE_NOW, undefined])("a release claim refuses a canonical save even when its request timestamp is %s", async requestedAt => {
		const { client, commands } = createFakeClient({ TransactWriteCommand: { default: changed } });
		await expect(initStore(client).saveArticle({ userId: USER, url, requestedAt, savedAt: STORE_NOW, saveTrigger: "manual",
			metadata: { title: "Private", siteName: "", excerpt: "", wordCount: 1 }, estimatedReadTime: TWO_MINUTES, provenance })).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
		const condition = commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems?.[0]?.ConditionCheck;
		expect(condition?.Key).toEqual(canonicalRemovalKey(USER, key));
		expect(condition?.ConditionExpression).toContain("attribute_not_exists(privateReleaseClaim)");
	});
	it("checks the source and release claim atomically when filing a private upload", async () => {
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: source } } });
		const store = initStore(client);
		const params = { userId: USER, from: WORK, url, savedAt: STORE_NOW };
		expect(await store.assignSavedArticleToReadlist({ ...params, readlist: WORK })).toEqual({ outcome: "already-there" });
		expect(await store.assignSavedArticleToReadlist({ ...params, readlist: LATER })).toEqual({ outcome: "assigned" });
		const items = commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems;
		expect(items?.[0]?.ConditionCheck?.Key).toEqual({ userId: USER, url: "readplace:queue-def/later" });
		expect(items?.[0]?.ConditionCheck?.ConditionExpression).toBe(OPEN_CHECK);
		expect(items?.[1]?.ConditionCheck?.Key).toEqual({ userId: WORK_PARTITION, url: key });
		expect(items?.[3]?.ConditionCheck?.Key).toEqual(canonicalRemovalKey(USER, key));
	});
	it.each([
		{ write: copyExists, outcome: "already-there" },
		{ write: releaseClaimed, outcome: "not-in-source" },
		{ write: cancelledWith(FAILED, FAILED, FAILED), outcome: "readlist-gone" },
	])("reports $outcome for a private upload whose copy was refused", async ({ write, outcome }) => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: source } }, TransactWriteCommand: { default: write } });
		expect(await initStore(client).assignSavedArticleToReadlist({ userId: USER, from: WORK, readlist: LATER, url, savedAt: STORE_NOW })).toEqual({ outcome });
	});
	it("surfaces a private upload copy cancelled for a reason that is no failed condition", async () => {
		const throttled = () => { throw new TransactionCanceledException({ message: "throttled", $metadata: {}, CancellationReasons: [{ Code: "ThrottlingError" }] }); };
		const { client } = createFakeClient({ GetCommand: { default: { Item: source } }, TransactWriteCommand: { default: throttled } });
		await expect(initStore(client).assignSavedArticleToReadlist({ userId: USER, from: WORK, readlist: LATER, url, savedAt: STORE_NOW })).rejects.toThrow("throttled");
	});
	it.each(["source", "destination", "neither"])("a move racing release preserves the private row remaining at %s", async remaining => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [source] } },
			GetCommand: { default: input => input.Key?.userId === (remaining === "source" ? WORK_PARTITION : remaining === "destination" ? LATER_PARTITION : "") ? { Item: source } : {} },
			TransactWriteCommand: { default: remaining === "destination" ? copyExists : releaseClaimed },
		});
		const move = initStore(client).moveReadlistArticles({ userId: USER, from: WORK, to: LATER });
		if (remaining === "source") await expect(move).rejects.toThrow("Retry the readlist move");
		else expect(await move).toEqual({ outcome: "moved", moved: 0 });
		expect(commands.some(command => command.name === "DeleteCommand")).toBe(remaining === "destination");
	});
	it("keeps the original URL available to account erasure after its recovery and global article rows disappear", async () => {
		const { client } = createFakeClient({ QueryCommand: { default: input =>
			input.FilterExpression === "attribute_exists(privateReleaseUrl)" ? { Items: [{ privateReleaseUrl: url }] } : { Items: [] } } });
		expect(await initStore(client).listUserArticleUrls(USER)).toEqual([url]);
	});
});

function queueDefinitionItem(
	slug = "work",
	createdAt = "2026-01-01T00:00:00.000Z",
): Record<string, unknown> {
	return { userId: USER, url: `readplace:queue-def/${slug}`, queueSlug: slug, createdAt };
}

const norm = (path: string): string => `example.com/${path}`;
const full = (path: string): string => `https://example.com/${path}`;
const rid = (path: string): string => ReaderArticleHashId.from(full(path)).value;

function crossReadlistArticleItem(path: string): Record<string, unknown> {
	return articleItem({ url: norm(path), routeId: rid(path), originalUrl: full(path) });
}

describe("initDynamoDbSavedArticleStore findArticlesAcrossReadlists", () => {
	it("dedups a URL across All and a named readlist, ranks it by its latest date, and reads metadata only for the page", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [queueDefinitionItem("work")], Count: 1 },
					{
						Items: [
							userArticleItem({ url: norm("x"), savedAt: "2026-01-01T00:00:00.000Z" }),
							userArticleItem({ url: norm("y"), savedAt: "2026-02-01T00:00:00.000Z" }),
						],
						Count: 2,
					},
					{
						Items: [userArticleItem({ url: norm("x"), savedAt: "2026-03-01T00:00:00.000Z" })],
						Count: 1,
					},
				],
			},
			BatchGetCommand: {
				default: {
					Responses: { articles: [crossReadlistArticleItem("x"), crossReadlistArticleItem("y")] },
				},
			},
		});

		const result = await initStore(client).findArticlesAcrossReadlists({
			userId: USER,
			excludeContent: true,
			includeTotal: true,
		});

		const partitionQueries = queryCommands(commands).filter(
			(c) => c.input.ConsistentRead && c.input.KeyConditionExpression === "userId = :userId",
		);
		expect(partitionQueries.map((c) => c.input.ExpressionAttributeValues?.[":userId"])).toEqual([
			USER,
			WORK_PARTITION,
		]);
		expect(result.total).toBe(2);
		expect(result.articles.map((a) => a.url)).toEqual([full("x"), full("y")]);
		expect(result.articles[0].savedAt).toEqual(new Date("2026-03-01T00:00:00.000Z"));
		expect(batchGetKeys(commands).map((k) => k.url)).toEqual([norm("x"), norm("y")]);
	});

	it("filters by the All copy's status, sorts by read date ascending, and honours an explicit page size", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [queueDefinitionItem("work")], Count: 1 },
					{
						Items: [
							userArticleItem({ url: norm("x"), status: "read", readAt: "2026-04-01T00:00:00.000Z", savedAt: "2026-01-01T00:00:00.000Z" }),
							userArticleItem({ url: norm("y"), status: "read", readAt: "2026-05-01T00:00:00.000Z", savedAt: "2026-02-01T00:00:00.000Z" }),
						],
						Count: 2,
					},
					{
						Items: [
							userArticleItem({ url: norm("x"), status: "unread", savedAt: "2025-12-01T00:00:00.000Z" }),
						],
						Count: 1,
					},
				],
			},
			BatchGetCommand: {
				default: {
					Responses: { articles: [crossReadlistArticleItem("x"), crossReadlistArticleItem("y")] },
				},
			},
		});

		const result = await initStore(client).findArticlesAcrossReadlists({
			userId: USER,
			status: "read",
			sort: "readAt",
			order: "asc",
			page: 1,
			pageSize: 5,
		});

		expect(result.total).toBeUndefined();
		expect(result.articles.map((a) => a.url)).toEqual([full("x"), full("y")]);
	});

	it("breaks equal-date ties by article id", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{
						Items: [
							userArticleItem({ url: norm("bbb"), savedAt: "2026-01-01T00:00:00.000Z" }),
							userArticleItem({ url: norm("aaa"), savedAt: "2026-01-01T00:00:00.000Z" }),
						],
						Count: 2,
					},
				],
			},
			BatchGetCommand: {
				default: {
					Responses: { articles: [crossReadlistArticleItem("aaa"), crossReadlistArticleItem("bbb")] },
				},
			},
		});

		const result = await initStore(client).findArticlesAcrossReadlists({ userId: USER });

		const expected = [rid("aaa"), rid("bbb")].sort((a, b) => a.localeCompare(b));
		expect(result.articles.map((a) => a.id.value)).toEqual(expected);
	});

	it("returns an empty page without reading any article metadata when nothing is saved", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
				],
			},
		});

		const result = await initStore(client).findArticlesAcrossReadlists({
			userId: USER,
			includeTotal: true,
		});

		expect(result).toEqual({ articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 });
		expect(commands.some((c) => c.name === "BatchGetCommand")).toBe(false);
	});

	it("reads full article content and omits the total when neither is requested", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [userArticleItem({ url: norm("x"), savedAt: "2026-01-01T00:00:00.000Z" })], Count: 1 },
				],
			},
			BatchGetCommand: {
				default: { Responses: { articles: [crossReadlistArticleItem("x")] } },
			},
		});

		const result = await initStore(client).findArticlesAcrossReadlists({ userId: USER });

		const batch = commands.find((c) => c.name === "BatchGetCommand");
		expect(batch?.input.RequestItems?.articles.ProjectionExpression).toBeUndefined();
		expect(result.total).toBeUndefined();
		expect(result.articles.map((a) => a.url)).toEqual([full("x")]);
	});

	it("orders named readlists by creation date, then slug when the dates tie", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [
							queueDefinitionItem("later", "2026-02-01T00:00:00.000Z"),
							queueDefinitionItem("work", "2026-02-01T00:00:00.000Z"),
							queueDefinitionItem("alpha", "2026-01-01T00:00:00.000Z"),
						],
						Count: 3,
					},
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
					{ Items: [], Count: 0 },
				],
			},
		});

		await initStore(client).findArticlesAcrossReadlists({ userId: USER });

		const partitionQueries = queryCommands(commands).filter(
			(c) => c.input.ConsistentRead && c.input.KeyConditionExpression === "userId = :userId",
		);
		expect(partitionQueries.map((c) => c.input.ExpressionAttributeValues?.[":userId"])).toEqual([
			USER,
			`${USER}#queue/alpha`,
			LATER_PARTITION,
			WORK_PARTITION,
		]);
	});
});


describe("initDynamoDbSavedArticleStore readlist-scoped writes", () => {
	it("saveReadlistArticle keys the copy on the readlist partition and answers with the base user id", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				readlist: [{}, { Item: articleItem() }, { Item: userArticleItem({ userId: WORK_PARTITION }) }],
			},
		});

		const result = await initStore(client).saveReadlistArticle({
			userId: USER,
			readlist: WORK,
			url: URL,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
			estimatedReadTime: TWO_MINUTES,
			provenance,
			savedAt: OPERATION_SAVED_AT,
		});
		assert(result.outcome === "saved");
		const { saved } = result;

		const [open, row] = commands.find((c) => c.name === "TransactWriteCommand")?.input.TransactItems ?? [];
		expect(open?.ConditionCheck).toMatchObject({ Key: { userId: USER, url: "readplace:queue-def/work" }, ConditionExpression: OPEN_CHECK });
		expect(row?.Update?.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
		expect(row?.Update?.ConditionExpression).toBe(
			"(attribute_not_exists(savedAt) OR savedAt < :savedAt) AND attribute_not_exists(savedAt)",
		);
		expect(result).toMatchObject({ createdUserArticle: true, wroteUserArticle: true });
		expect(saved.userId).toBe(USER);
	});

	describe("a write into a named readlist", () => {
		const save = {
			userId: USER, readlist: WORK, url: URL, savedAt: OPERATION_SAVED_AT, provenance,
			metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 }, estimatedReadTime: TWO_MINUTES,
		};
		const held = { Item: userArticleItem({ userId: WORK_PARTITION }) };
		const assignment = { userId: USER, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: STORE_NOW };

		it("answers readlist-gone, reading nothing back, when the readlist closed before the save landed", async () => {
			const { client, commands } = createFakeClient({ TransactWriteCommand: { default: cancelledWith(FAILED, FAILED) } });
			expect(await initStore(client).saveReadlistArticle(save)).toEqual({ outcome: "readlist-gone" });
			expect(commands.filter((c) => c.name === "GetCommand")).toHaveLength(1);
		});

		it("sends a save again when another write holds the readlist's definition", async () => {
			const { client, commands } = createFakeClient({
				TransactWriteCommand: { readlist: [cancelledWith(CONFLICT, PASSED)] },
				GetCommand: { readlist: [{}, { Item: articleItem() }, held] },
			});
			expect(await initStore(client).saveReadlistArticle(save)).toMatchObject({ outcome: "saved", createdUserArticle: true });
			expect(commands.filter((c) => c.name === "TransactWriteCommand")).toHaveLength(2);
		});

		it("keeps the row a newer save already wrote", async () => {
			const { client } = createFakeClient({
				TransactWriteCommand: { default: cancelledWith(PASSED, { ...FAILED, Item: { savedAt: { S: STORE_NOW.toISOString() } } }) },
				GetCommand: { readlist: [held, { Item: articleItem() }, held] },
			});
			expect(await initStore(client).saveReadlistArticle(save)).toMatchObject({ outcome: "saved", createdUserArticle: false, wroteUserArticle: false });
		});

		it("reads the row again when it appeared between the read and the write, so it is not counted as created", async () => {
			const { client, commands } = createFakeClient({
				TransactWriteCommand: { readlist: [cancelledWith(PASSED, { ...FAILED, Item: { savedAt: { S: "2026-01-01T00:00:00.000Z" } } })] },
				GetCommand: { readlist: [{}, held, { Item: articleItem() }, held] },
			});
			expect(await initStore(client).saveReadlistArticle(save)).toMatchObject({ outcome: "saved", createdUserArticle: false, wroteUserArticle: true });
			const conditions = commands.filter((c) => c.name === "TransactWriteCommand").map((c) => c.input.TransactItems?.[1]?.Update?.ConditionExpression);
			expect(conditions.map((condition) => condition?.split(" AND ").at(-1))).toEqual(["attribute_not_exists(savedAt)", "attribute_exists(savedAt)"]);
		});

		it("gives up on a row that changes during every attempt", async () => {
			const { client } = createFakeClient({
				TransactWriteCommand: { default: cancelledWith(PASSED, { ...FAILED, Item: { savedAt: { S: "2026-01-01T00:00:00.000Z" } } }) },
			});
			await expect(initStore(client).saveReadlistArticle(save)).rejects.toThrow("changed during each save attempt");
		});

		it("refuses a private upload whose release was claimed, and surfaces any other cancellation", async () => {
			const upload = { ...save, url: `https://uploads.readplace.invalid/${"1".repeat(32)}` };
			const claimed = createFakeClient({ TransactWriteCommand: { default: cancelledWith(PASSED, PASSED, FAILED) } });
			await expect(initStore(claimed.client).saveReadlistArticle(upload)).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
			const throttled = createFakeClient({ TransactWriteCommand: { default: cancelledWith({ Code: "ThrottlingError" }) } });
			await expect(initStore(throttled.client).saveReadlistArticle(upload)).rejects.toBeInstanceOf(TransactionCanceledException);
		});

		it("copies an article only while its source holds it and the destination is open", async () => {
			const { client, commands } = createFakeClient({ GetCommand: { default: { Item: userArticleItem() } } });
			expect(await initStore(client).assignSavedArticleToReadlist(assignment)).toEqual({ outcome: "assigned" });
			const items = commands.find((c) => c.name === "TransactWriteCommand")?.input.TransactItems;
			expect(items).toHaveLength(3);
			expect(items?.[0]?.ConditionCheck).toMatchObject({ Key: { userId: USER, url: "readplace:queue-def/work" }, ConditionExpression: OPEN_CHECK });
			expect(items?.[1]?.ConditionCheck).toMatchObject({ Key: { userId: USER, url: RESOURCE_ID }, ConditionExpression: "attribute_exists(savedAt)" });
			expect(items?.[2]?.Put?.ConditionExpression).toBe("attribute_not_exists(savedAt)");
		});

		it.each([
			{ refusal: "the destination closed", codes: [FAILED, FAILED, FAILED], outcome: "readlist-gone" },
			{ refusal: "the source lost the article", codes: [PASSED, FAILED, PASSED], outcome: "not-in-source" },
		])("answers $outcome for a copy when $refusal", async ({ codes, outcome }) => {
			const { client } = createFakeClient({ GetCommand: { default: { Item: userArticleItem() } }, TransactWriteCommand: { default: cancelledWith(...codes) } });
			expect(await initStore(client).assignSavedArticleToReadlist(assignment)).toEqual({ outcome });
		});
	});

	describe("moveReadlistArticles into a named readlist", () => {
		const rowsNamed = (...urls: string[]) => urls.map((url) => userArticleItem({ userId: WORK_PARTITION, url }));
		const move = { userId: USER, from: WORK, to: LATER };
		const deleted = (commands: CapturedCommand[]) => commands.filter((c) => c.name === "DeleteCommand").map((c) => c.input.Key?.url);
		const putUrls = (command: CapturedCommand | undefined) =>
			(command?.input.TransactItems ?? []).flatMap((item) => (item.Put?.Item ? [item.Put.Item.url] : []));

		it("copies up to 49 articles under one check that the destination is open", async () => {
			const urls = Array.from({ length: 50 }, (_, n) => `example.com/${n}`);
			const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: rowsNamed(...urls) } } });
			expect(await initStore(client).moveReadlistArticles(move)).toEqual({ outcome: "moved", moved: 50 });
			const batches = commands.filter((c) => c.name === "TransactWriteCommand");
			expect(batches.map((batch) => batch.input.TransactItems?.length)).toEqual([99, 3]);
			for (const batch of batches) {
				expect(batch.input.TransactItems?.[0]?.ConditionCheck).toMatchObject({ Key: { userId: USER, url: "readplace:queue-def/later" }, ConditionExpression: OPEN_CHECK });
			}
			expect(deleted(commands)).toEqual(urls);
		});

		it("sends a batch again without the article the destination holds and the one the source lost", async () => {
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items: rowsNamed("example.com/held", "example.com/lost", "example.com/new") } },
				TransactWriteCommand: { readlist: [
					cancelledWith(CONFLICT, PASSED, PASSED, PASSED, PASSED, PASSED, PASSED),
					cancelledWith(PASSED, PASSED, FAILED, FAILED, PASSED, PASSED, PASSED),
				] },
			});
			expect(await initStore(client).moveReadlistArticles(move)).toEqual({ outcome: "moved", moved: 1 });
			expect(putUrls(commands.filter((c) => c.name === "TransactWriteCommand").at(-1))).toEqual(["example.com/new"]);
			expect(deleted(commands)).toEqual(["example.com/held", "example.com/new"]);
		});

		it("keeps the articles not yet moved when the destination closes between batches", async () => {
			const urls = Array.from({ length: 120 }, (_, n) => `example.com/${n}`);
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items: rowsNamed(...urls) } },
				TransactWriteCommand: { readlist: [{}, cancelledWith(FAILED)] },
			});
			expect(await initStore(client).moveReadlistArticles(move)).toEqual({ outcome: "readlist-gone", moved: 49 });
			expect(deleted(commands)).toEqual(urls.slice(0, 49));
		});

		it("moves unresolved links one at a time and stops when the destination closes", async () => {
			const bookmark = { submittedUrl: URL, attemptId: "attempt", status: "pending" };
			const Items = rowsNamed("private/one", "private/two", "private/three").map((row) => ({ ...row, bookmark }));
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items } },
				TransactWriteCommand: { readlist: [{}, cancelledWith(FAILED)] },
			});
			expect(await initStore(client).moveReadlistArticles(move)).toEqual({ outcome: "readlist-gone", moved: 1 });
			expect(commands.filter((c) => c.name === "TransactWriteCommand").map(putUrls)).toEqual([["private/one"], ["private/two"]]);
			expect(deleted(commands)).toEqual(["private/one"]);
		});
	});

	it("updateArticleStatusAcrossReadlists writes the addressed copy and every other copy of the same URL", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [articleItem()], Count: 1 },
					{ Items: [queueDefinitionItem()], Count: 1 },
				],
				default: { Items: [articleItem()], Count: 1 },
			},
			UpdateCommand: {
				default: {
					Attributes: userArticleItem({
						userId: WORK_PARTITION,
						status: "read",
						readAt: "2026-05-30T12:00:00.000Z",
					}),
				},
			},
			BatchGetCommand: {
				default: {
					Responses: { "user-articles": [{ userId: USER, url: RESOURCE_ID }, { userId: WORK_PARTITION, url: RESOURCE_ID }] },
				},
			},
		});

		const saved = await initStore(client).updateArticleStatusAcrossReadlists({
			id: ReaderArticleHashId.fromHash(ROUTE_ID),
			userId: USER,
			addressed: WORK,
			status: "read",
		});

		expect(
			commands.filter((c) => c.name === "UpdateCommand").map((c) => c.input.Key),
		).toEqual([
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
			{ userId: USER, url: RESOURCE_ID },
		]);
		expect(saved?.userId).toBe(USER);
		expect(saved?.status).toBe("read");
	});

	it("updateArticleStatusAcrossReadlists addressing the default readlist writes the base partition first", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [articleItem()], Count: 1 },
					{ Items: [queueDefinitionItem()], Count: 1 },
				],
				default: { Items: [articleItem()], Count: 1 },
			},
			UpdateCommand: { default: { Attributes: userArticleItem({ status: "read" }) } },
			BatchGetCommand: {
				default: {
					Responses: { "user-articles": [{ userId: USER, url: RESOURCE_ID }, { userId: WORK_PARTITION, url: RESOURCE_ID }] },
				},
			},
		});

		await initStore(client).updateArticleStatusAcrossReadlists({
			id: ReaderArticleHashId.fromHash(ROUTE_ID),
			userId: USER,
			addressed: DEFAULT_READLIST_SLUG,
			status: "unread",
		});

		expect(
			commands.filter((c) => c.name === "UpdateCommand").map((c) => c.input.Key),
		).toEqual([
			{ userId: USER, url: RESOURCE_ID },
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
		]);
	});

	it("updateArticleStatusAcrossReadlists writes nothing further when the addressed readlist does not hold the article", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			UpdateCommand: {
				default: () => {
					throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" });
				},
			},
		});

		const saved = await initStore(client).updateArticleStatusAcrossReadlists({
			id: ReaderArticleHashId.fromHash(ROUTE_ID),
			userId: USER,
			addressed: WORK,
			status: "read",
		});

		expect(saved).toBeNull();
		expect(commands.filter((c) => c.name === "UpdateCommand")).toHaveLength(1);
		expect(commands.filter((c) => c.name === "BatchGetCommand")).toHaveLength(0);
	});

	it("deleteReadlistArticle removes only the copy's row", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
		});

		expect(
			await initStore(client).deleteReadlistArticle({
				id: ReaderArticleHashId.fromHash(ROUTE_ID),
				userId: USER,
				readlist: WORK,
			}),
		).toBe(true);
		expect(commands.find((c) => c.name === "DeleteCommand")?.input.Key).toEqual({
			userId: WORK_PARTITION,
			url: RESOURCE_ID,
		});
	});

	it("markReadlistArticleViewed stamps the copy's row", async () => {
		const { client, commands } = createFakeClient();

		await initStore(client).markReadlistArticleViewed({
			userId: USER,
			readlist: WORK,
			url: URL,
			at: new Date("2026-05-30T12:00:00.000Z"),
		});

		const update = commands.find((c) => c.name === "UpdateCommand");
		expect(update?.input.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
		expect(update?.input.UpdateExpression).toBe("SET viewedAt = :viewedAt");
	});
});

describe("initDynamoDbSavedArticleStore readlist-scoped reads", () => {
	it("findReadlistArticles queries the readlist partition on the existing savedAt index", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				default: { Items: [userArticleItem({ userId: WORK_PARTITION })], Count: 1 },
			},
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});

		const result = await initStore(client).findReadlistArticles({
			userId: USER,
			readlist: WORK,
			pageSize: 20,
		});

		const query = queryCommands(commands)[0];
		expect(query?.input.IndexName).toBe("userId-savedAt-index");
		expect(query?.input.ExpressionAttributeValues?.[":userId"]).toBe(WORK_PARTITION);
		expect(result.articles.map((a) => a.userId)).toEqual([USER]);
	});

	it("countReadlistArticles counts the readlist partition", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [], Count: 4 } },
		});

		expect(await initStore(client).countReadlistArticles({ userId: USER, readlist: WORK })).toBe(4);
		expect(countQueries(commands)[0]?.input.ExpressionAttributeValues?.[":userId"]).toBe(
			WORK_PARTITION,
		);
	});

	it("findReadlistArticleById reads the copy's row and reports the base user id", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
			GetCommand: { default: { Item: userArticleItem({ userId: WORK_PARTITION }) } },
		});

		const found = await initStore(client).findReadlistArticleById({
			id: ReaderArticleHashId.fromHash(ROUTE_ID),
			userId: USER,
			readlist: WORK,
		});

		expect(commands.find((c) => c.name === "GetCommand")?.input.Key).toEqual({
			userId: WORK_PARTITION,
			url: RESOURCE_ID,
		});
		expect(found?.userId).toBe(USER);
	});

	it("findReadlistArticleById answers null when the readlist holds no copy of the article", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()], Count: 1 } },
		});

		expect(
			await initStore(client).findReadlistArticleById({
				id: ReaderArticleHashId.fromHash(ROUTE_ID),
				userId: USER,
				readlist: WORK,
			}),
		).toBeNull();
	});
});

describe("initDynamoDbSavedArticleStore cross-readlist bookkeeping", () => {
	it("assignSavedArticleToReadlist copies the default row's state into the readlist partition at the given savedAt", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: {
				default: {
					Item: userArticleItem({
						status: "read",
						readAt: "2026-06-01T08:00:00.000Z",
						provenance: { kind: "client", clientName: "chrome" },
					}),
				},
			},
		});

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			readlist: ReadlistSlugSchema.parse("work"),
			from: DEFAULT_READLIST_SLUG,
			url: URL,
			savedAt: new Date("2026-08-24T10:00:00.000Z"),
		});

		expect(result).toEqual({ outcome: "assigned" });
		const put = copyPut(commands);
		assert(put, "the copy must be written with a Put");
		expect(put.Item).toEqual({
			userId: WORK_PARTITION,
			url: RESOURCE_ID,
			status: "read",
			savedAt: "2026-08-24T10:00:00.000Z",
			readAt: "2026-06-01T08:00:00.000Z",
			provenance: { kind: "client", clientName: "chrome" },
		});
		expect(put.ConditionExpression).toContain("attribute_not_exists");
	});

	it("assignSavedArticleToReadlist writes no readAt or provenance the default row does not carry", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
		});

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			readlist: ReadlistSlugSchema.parse("work"),
			from: DEFAULT_READLIST_SLUG,
			url: URL,
			savedAt: new Date("2026-08-24T10:00:00.000Z"),
		});

		expect(result).toEqual({ outcome: "assigned" });
		const put = copyPut(commands);
		assert(put, "the copy must be written with a Put");
		expect(put.Item).toEqual({
			userId: WORK_PARTITION,
			url: RESOURCE_ID,
			status: "unread",
			savedAt: "2026-08-24T10:00:00.000Z",
		});
	});

	it("assignSavedArticleToReadlist writes nothing when the default row is gone", async () => {
		const { client, commands } = createFakeClient();

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			readlist: ReadlistSlugSchema.parse("work"),
			from: DEFAULT_READLIST_SLUG,
			url: URL,
			savedAt: new Date("2026-08-24T10:00:00.000Z"),
		});

		expect(result).toEqual({ outcome: "not-in-source" });
		expect(copyPut(commands)).toBeUndefined();
	});

	it("assignSavedArticleToReadlist surfaces a write failure that is not the copy already existing", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: {
				default: () => {
					throw new Error("throughput exceeded");
				},
			},
		});

		await expect(
			initStore(client).assignSavedArticleToReadlist({
				userId: USER,
				readlist: ReadlistSlugSchema.parse("work"),
				from: DEFAULT_READLIST_SLUG,
				url: URL,
				savedAt: new Date("2026-08-24T10:00:00.000Z"),
			}),
		).rejects.toThrow("throughput exceeded");
	});

	it("assignSavedArticleToReadlist reads the source readlist partition and files back into the default partition", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem({ userId: WORK_PARTITION }) } },
		});

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			readlist: DEFAULT_READLIST_SLUG,
			from: ReadlistSlugSchema.parse("work"),
			url: URL,
			savedAt: new Date("2026-08-24T10:00:00.000Z"),
		});

		expect(result).toEqual({ outcome: "assigned" });
		const get = commands.find((c) => c.name === "GetCommand");
		assert(get, "the source row must be read with a Get");
		expect(get.input.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
		const put = commands.find((c) => c.name === "TransactWriteCommand")?.input.TransactItems?.[0]?.Put;
		assert(put, "the copy must be written with a Put");
		expect(put.Item).toEqual({
			userId: USER,
			url: RESOURCE_ID,
			status: "unread",
			savedAt: "2026-08-24T10:00:00.000Z",
		});
	});

	it("assignSavedArticleToReadlist reports an already-filed article without rewriting it", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: { default: cancelledWith(PASSED, PASSED, FAILED) },
		});

		const result = await initStore(client).assignSavedArticleToReadlist({
			userId: USER,
			readlist: ReadlistSlugSchema.parse("work"),
			from: DEFAULT_READLIST_SLUG,
			url: URL,
			savedAt: new Date("2026-08-24T10:00:00.000Z"),
		});

		expect(result).toEqual({ outcome: "already-there" });
	});

	it("moveReadlistArticles hands each row to the destination partition carrying the state it had in the source", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				default: {
					Items: [
						userArticleItem({
							userId: WORK_PARTITION,
							status: "read",
							readAt: "2026-06-01T08:00:00.000Z",
							viewedAt: "2026-06-01T07:00:00.000Z",
							weeklyBookAt: "2026-05-31T06:00:00.000Z",
							provenance: { kind: "client", clientName: "chrome" },
						}),
					],
					Count: 1,
				},
			},
		});

		const result = await initStore(client).moveReadlistArticles({
			userId: USER,
			from: WORK,
			to: LATER,
		});

		expect(result).toEqual({ outcome: "moved", moved: 1 });
		const put = copyPut(commands);
		assert(put, "the row must be written into the destination partition");
		expect(put.Item).toEqual({
			userId: LATER_PARTITION,
			url: RESOURCE_ID,
			status: "read",
			savedAt: "2026-05-30T09:00:00.000Z",
			readAt: "2026-06-01T08:00:00.000Z",
			viewedAt: "2026-06-01T07:00:00.000Z",
			weeklyBookAt: "2026-05-31T06:00:00.000Z",
			provenance: { kind: "client", clientName: "chrome" },
		});
		expect(put.ConditionExpression).toContain("attribute_not_exists");
		const remove = commands.find((c) => c.name === "DeleteCommand");
		assert(remove, "the source row must be taken out of the readlist being emptied");
		expect(remove.input.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
	});

	it("moveReadlistArticles drains a row the destination already holds without counting it as moved", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				default: { Items: [userArticleItem({ userId: WORK_PARTITION })], Count: 1 },
			},
			TransactWriteCommand: { default: cancelledWith(PASSED, PASSED, FAILED) },
		});

		const result = await initStore(client).moveReadlistArticles({
			userId: USER,
			from: WORK,
			to: LATER,
		});

		expect(result).toEqual({ outcome: "moved", moved: 0 });
		const remove = commands.find((c) => c.name === "DeleteCommand");
		assert(remove, "the source row goes either way — the destination already holds the article");
		expect(remove.input.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
	});

	it("moveReadlistArticles files each article into the default readlist with no readlist to check", async () => {
		const rows = ["example.com/one", "example.com/two"].map((url) => userArticleItem({ userId: WORK_PARTITION, url }));
		const { client, commands } = createFakeClient({ QueryCommand: { readlist: [{ Items: rows }], default: { Items: [] } } });

		expect(await initStore(client).moveReadlistArticles({ userId: USER, from: WORK, to: DEFAULT_READLIST_SLUG })).toEqual({ outcome: "moved", moved: 2 });

		const copies = commands.filter((command) => command.name === "TransactWriteCommand").map((command) => command.input.TransactItems ?? []);
		expect(copies.map((items) => items.flatMap((item) => (item.Put?.Item ? [[item.Put.Item.userId, item.Put.Item.url]] : [])))).toEqual([
			[[USER, "example.com/one"]],
			[[USER, "example.com/two"]],
		]);
		expect(copies.flat().filter((item) => item.ConditionCheck?.Key?.url === "readplace:queue-def/default")).toEqual([]);
		expect(commands.filter((command) => command.name === "DeleteCommand").map((command) => command.input.Key)).toEqual([
			{ userId: WORK_PARTITION, url: "example.com/one" },
			{ userId: WORK_PARTITION, url: "example.com/two" },
		]);
	});

	it("moveReadlistArticles walks every page the source partition answers with", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{
						Items: [userArticleItem({ userId: WORK_PARTITION })],
						Count: 1,
						LastEvaluatedKey: { userId: WORK_PARTITION, url: RESOURCE_ID },
					},
					{
						Items: [
							userArticleItem({ userId: WORK_PARTITION, url: "example.com/second" }),
						],
						Count: 1,
					},
				],
			},
		});

		expect(
			await initStore(client).moveReadlistArticles({ userId: USER, from: WORK, to: LATER }),
		).toEqual({ outcome: "moved", moved: 2 });
		expect(commands.filter((c) => c.name === "DeleteCommand")).toHaveLength(2);
	});

	it("moveReadlistArticles surfaces a write failure that is not the destination already holding the row", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				default: { Items: [userArticleItem({ userId: WORK_PARTITION })], Count: 1 },
			},
			TransactWriteCommand: {
				default: () => {
					throw new Error("throughput exceeded");
				},
			},
		});

		await expect(
			initStore(client).moveReadlistArticles({ userId: USER, from: WORK, to: LATER }),
		).rejects.toThrow("throughput exceeded");
	});

	it("listUserSavesForUrl reads the default row and one key per readlist the user owns", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [queueDefinitionItem()], Count: 1 } },
			BatchGetCommand: {
				default: {
					Responses: { "user-articles": [{ userId: USER, url: RESOURCE_ID }, { userId: WORK_PARTITION, url: RESOURCE_ID }] },
				},
			},
		});

		const saves = await initStore(client).listUserSavesForUrl({ userId: USER, url: URL });

		expect(saves).toEqual([{}, { readlist: "work" }]);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		expect(batchGet?.input.RequestItems?.["user-articles"]?.Keys).toEqual([
			{ userId: USER, url: RESOURCE_ID },
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
		]);
	});

	it("listUserSavesForUrls groups one batched read back onto the URLs it was asked about", async () => {
		const otherUrl = "https://example.com/other";
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [queueDefinitionItem()], Count: 1 } },
			BatchGetCommand: {
				default: {
					Responses: {
						"user-articles": [
							{ userId: USER, url: RESOURCE_ID },
							{ userId: WORK_PARTITION, url: RESOURCE_ID },
						],
					},
				},
			},
		});

		const saves = await initStore(client).listUserSavesForUrls({
			userId: USER,
			urls: [URL, otherUrl],
		});

		expect(saves.get(URL)).toEqual([{}, { readlist: "work" }]);
		expect(saves.get(otherUrl)).toEqual([]);
		const batchGet = commands.find((c) => c.name === "BatchGetCommand");
		expect(batchGet?.input.RequestItems?.["user-articles"]?.Keys).toEqual([
			{ userId: USER, url: RESOURCE_ID },
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
			{ userId: USER, url: "example.com/other" },
			{ userId: WORK_PARTITION, url: "example.com/other" },
		]);
	});

	it("listUserSavesForUrls marks the All save of a picked URL as picked", async () => {
		const { client, commands } = createFakeClient({
			BatchGetCommand: {
				default: { Responses: { "user-articles": [
					{ userId: USER, url: RESOURCE_ID, personalPickedAt: "2026-11-20T00:00:00.000Z" },
					{ userId: WORK_PARTITION, url: RESOURCE_ID },
				] } },
			},
		});

		const saves = await initStore(client).listUserSavesForUrls({
			userId: USER,
			urls: [URL],
			readlists: [DEFAULT_READLIST_SLUG, WORK],
		});

		expect(saves.get(URL)).toEqual([{ picked: true }, { readlist: WORK }]);
		expect(commands[0].input.RequestItems?.["user-articles"]?.ProjectionExpression).toContain("personalPickedAt");
	});

	it("reads committed memberships consistently across batches and unprocessed-key retries", async () => {
		const urls = Array.from({ length: 51 }, (_, index) => `https://example.com/article-${index}`);
		const pendingKeys = [
			{ userId: USER, url: "example.com/article-0" },
			{ userId: WORK_PARTITION, url: "example.com/article-0" },
		];
		const { client, commands } = createFakeClient({
			BatchGetCommand: {
				readlist: [
					{ UnprocessedKeys: { "user-articles": { Keys: pendingKeys } } },
					{ Responses: { "user-articles": [
						{ userId: WORK_PARTITION, url: "example.com/article-50" },
					] } },
					{ Responses: { "user-articles": pendingKeys } },
				],
			},
		});

		const saves = await initStore(client).listUserSavesForUrls({
			userId: USER,
			urls,
			readlists: [DEFAULT_READLIST_SLUG, WORK],
		});

		expect(saves.get(urls[0])).toEqual([{}, { readlist: WORK }]);
		expect(saves.get(urls[50])).toEqual([{ readlist: WORK }]);
		expect(commands.map((command) => ({
			name: command.name,
			count: command.input.RequestItems?.["user-articles"]?.Keys?.length,
			consistentRead: command.input.RequestItems?.["user-articles"]?.ConsistentRead,
		}))).toEqual([
			{ name: "BatchGetCommand", count: 100, consistentRead: true },
			{ name: "BatchGetCommand", count: 2, consistentRead: true },
			{ name: "BatchGetCommand", count: 2, consistentRead: true },
		]);
		expect(commands[2].input.RequestItems?.["user-articles"]?.Keys).toEqual(pendingKeys);
	});

	it("uses supplied readlists for batched memberships without querying their definitions again", async () => {
		const { client, commands } = createFakeClient({
			BatchGetCommand: {
				default: { Responses: { "user-articles": [
					{ userId: USER, url: RESOURCE_ID },
					{ userId: WORK_PARTITION, url: RESOURCE_ID },
				] } },
			},
		});
		const saves = await initStore(client).listUserSavesForUrls({
			userId: USER,
			urls: [URL],
			readlists: [DEFAULT_READLIST_SLUG, WORK],
		});
		expect(saves.get(URL)).toEqual([{}, { readlist: WORK }]);
		expect(commands.map((command) => command.name)).toEqual(["BatchGetCommand"]);
		expect(commands[0].input.RequestItems?.["user-articles"]?.Keys).toEqual([
			{ userId: USER, url: RESOURCE_ID },
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
		]);
	});

	it("deleteAllUserArticles sweeps every readlist partition and removes the definition rows", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [userArticleItem({ url: "a" })], Count: 1 },
					{ Items: [queueDefinitionItem()], Count: 1 },
					{ Items: [userArticleItem({ userId: WORK_PARTITION, url: "b" })], Count: 1 },
				],
			},
		});

		await initStore(client).deleteAllUserArticles(USER);

		expect(commands.filter((c) => c.name === "DeleteCommand").map((d) => d.input.Key)).toEqual([
			{ userId: USER, url: "a" },
			{ userId: WORK_PARTITION, url: "b" },
			{ userId: USER, url: "readplace:queue-def/work" },
			{ userId: USER, url: `readplace:save-cursor/${USER}` },
			{ userId: USER, url: "readplace:queue-revision" },
			{ userId: USER, url: `readplace:saved-links-job/${USER}` },
		]);
	});

	it("listUserArticleUrls covers a URL the user only ever saved into a readlist", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [], Count: 0 },
					{ Items: [queueDefinitionItem()], Count: 1 },
					{ Items: [userArticleItem({ userId: WORK_PARTITION, url: "example.com/only" })], Count: 1 },
				],
			},
			BatchGetCommand: {
				default: { Responses: { articles: [{ originalUrl: "https://example.com/only" }] } },
			},
		});

		expect(await initStore(client).listUserArticleUrls(USER)).toEqual([
			"https://example.com/only",
		]);
		expect(batchGetKeys(commands)).toEqual([{ url: "example.com/only" }]);
	});
});

describe("initDynamoDbSavedArticleStore discovery", () => {
	const discovery = (input: Partial<Parameters<typeof resolveArticleDiscovery>[0]>) =>
		resolveArticleDiscovery({ time: [], saved: [], now: STORE_NOW, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, ...input });

	const savedUserRow = (slug: string, overrides: Record<string, unknown> = {}) =>
		userArticleItem({ url: `example.com/${slug}`, ...overrides });

	const savedArticleRow = (slug: string, overrides: Record<string, unknown> = {}) =>
		articleItem({
			url: `example.com/${slug}`,
			originalUrl: `https://example.com/${slug}`,
			title: `Title ${slug}`,
			content: undefined,
			...overrides,
		});

	it("reads every page of the sort index, keeping the status filter and the order, with no row limit", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: {
				readlist: [
					{ Items: [savedUserRow("a", { status: "read", readAt: "2026-05-30T10:00:00.000Z" })], LastEvaluatedKey: { url: "a" } },
					{ Items: [savedUserRow("b", { status: "read", readAt: "2026-05-30T11:00:00.000Z" })] },
				],
			},
			BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("b"), savedArticleRow("a")] } } },
		});

		const result = await initStore(client).findArticlesByUser({
			userId: USER,
			status: "read",
			sort: "readAt",
			order: "asc",
			discovery: discovery({ q: "title" }),
		});

		const queries = queryCommands(commands);
		expect(queries).toHaveLength(2);
		expect(queries[1]?.input.ExclusiveStartKey).toEqual({ url: "a" });
		expect(queries[0]?.input).toMatchObject({
			IndexName: "userId-readAt-index",
			FilterExpression: "#status = :status",
			ExpressionAttributeValues: { ":userId": USER, ":status": "read" },
			ScanIndexForward: true,
		});
		expect(queries[0]?.input.Limit).toBeUndefined();
		expect(result.articles.map((article) => article.url)).toEqual(["https://example.com/a", "https://example.com/b"]);
	});

	it("batch-gets every saved row without its body, and reads the summary and the article's words for a word search only", async () => {
		const timesProjectedFor = async (filter: Parameters<typeof discovery>[0]) => {
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b")] } },
				BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("a"), savedArticleRow("b")] } } },
			});
			await initStore(client).findArticlesByUser({ userId: USER, discovery: discovery(filter) });
			expect(batchGetKeys(commands)).toEqual([{ url: "example.com/a" }, { url: "example.com/b" }]);
			const batch = commands.find((c) => c.name === "BatchGetCommand");
			const projected = batch?.input.RequestItems?.articles.ProjectionExpression?.split(", ") ?? [];
			return ["url", "title", "ownerUserId", "summary", "summaryExcerpt", "summaryStatus", "searchWords", "searchWordsHash", "content"].map(
				(field) => projected.filter((name) => name === `#${field}`).length,
			);
		};

		expect(await timesProjectedFor({ q: "title" })).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0]);
		expect(await timesProjectedFor({ time: ["under-5"] })).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0]);
	});

	it("returns the requested page of the matches with their total and whether more follow", async () => {
		const { client } = createFakeClient({
			QueryCommand: {
				default: { Items: [savedUserRow("a"), savedUserRow("b"), savedUserRow("c"), savedUserRow("skipped")] },
			},
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							savedArticleRow("a"),
							savedArticleRow("b"),
							savedArticleRow("c"),
							savedArticleRow("skipped", { title: "Unrelated" }),
						],
					},
				},
			},
		});

		const result = await initStore(client).findArticlesByUser({
			userId: USER,
			page: 2,
			pageSize: 1,
			discovery: discovery({ q: "title" }),
		});

		expect(result).toMatchObject({ total: 3, hasMore: true, page: 2, pageSize: 1 });
		expect(result.articles.map((article) => article.metadata.title)).toEqual(["Title b"]);
	});

	it("leaves out a saved row whose article is missing from the global table", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("orphan"), savedUserRow("kept")] } },
			BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("kept")] } } },
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, discovery: discovery({ q: "title" }) });

		expect(result.articles.map((article) => article.metadata.title)).toEqual(["Title kept"]);
		expect(result.total).toBe(1);
	});

	it("searches only the readlist's own partition", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("a")] } },
			BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("a")] } } },
		});

		await initStore(client).findReadlistArticles({
			userId: USER,
			readlist: ReadlistSlugSchema.parse("work"),
			discovery: discovery({ q: "title" }),
		});

		expect(queryCommands(commands)[0]?.input.ExpressionAttributeValues).toEqual({ ":userId": `${USER}#queue/work` });
	});

	it("logs each discovery read as one JSON line with the rows read, the matches and the time it took", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b")] } },
			BatchGetCommand: {
				default: { Responses: { articles: [savedArticleRow("a"), savedArticleRow("b", { title: "Unrelated" })] } },
			},
		});
		const lines: unknown[] = [];
		const clock = [STORE_NOW, new Date("2026-05-30T12:00:00.000Z"), new Date("2026-05-30T12:00:00.025Z")];
		const store = initDynamoDbSavedArticleStore({
			client,
			tableName: "articles",
			userArticlesTableName: "user-articles",
			logger: Logger.from({ ...noopLogger, info: (...args) => lines.push(args[0]) }),
			now: () => {
				const instant = clock.shift();
				assert(instant, "the bookmark check takes one clock reading and discovery takes two");
				return instant;
			},
		});

		await store.findArticlesByUser({ userId: USER, discovery: discovery({ q: "title" }) });

		expect(lines).toHaveLength(1);
		expect(JSON.parse(String(lines[0]))).toEqual({
			event: "article-store.discovery",
			partitionRows: 2,
			queryPages: 1,
			matched: 1,
			textMatches: 0,
			fetchedShared: 2,
			durationMs: 25,
		});
	});

	it("counts text matches and lists none of them", async () => {
		const lines: unknown[] = [];
		const withWords = (slug: string, body: string) =>
			savedArticleRow(slug, {
				canonicalContentHash: "hash-of-the-body",
				searchWords: deflateSync(articleWords(body)),
				searchWordsHash: "hash-of-the-body",
			});
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b")] } },
			BatchGetCommand: {
				default: { Responses: { articles: [withWords("a", "Silt closed the harbour."), withWords("b", "Bread")] } },
			},
		});

		const result = await initStore(
			client,
			Logger.from({ ...noopLogger, info: (...args) => lines.push(args[0]) }),
		).findArticlesByUser({ userId: USER, discovery: discovery({ q: "harbour" }) });

		expect({ articles: result.articles, total: result.total }).toEqual({ articles: [], total: 0 });
		expect(JSON.parse(String(lines[0]))).toMatchObject({ matched: 0, textMatches: 1 });
	});

	it("counts the matches across the whole partition, capped at the count limit when one is given", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b"), savedUserRow("c")] } },
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [savedArticleRow("a"), savedArticleRow("b"), savedArticleRow("c", { title: "Unrelated" })],
					},
				},
			},
		});
		const store = initStore(client);

		const total = await store.countArticlesByUser({ userId: USER, status: "unread", discovery: discovery({ q: "title" }) });
		const capped = await store.countArticlesByUser({
			userId: USER,
			status: "unread",
			countLimit: 1,
			discovery: discovery({ q: "title" }),
		});

		expect([total, capped]).toEqual([2, 1]);
		expect(countQueries(commands)).toHaveLength(0);
	});

	it("keeps the paged read and the COUNT query for a query that carries no discovery", async () => {
		const { client, commands } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [userArticleItem()], Count: 1 }, { Items: [], Count: 1 }] },
			BatchGetCommand: { default: { Responses: { articles: [articleItem()] } } },
		});
		const store = initStore(client);

		await store.findArticlesByUser({ userId: USER, discovery: undefined });
		await store.countArticlesByUser({ userId: USER, discovery: undefined });

		const queries = queryCommands(commands);
		expect(queries[0]?.input.Limit).toBe(21);
		expect(queries[1]?.input.Select).toBe("COUNT");
	});

	it("one malformed summary column does not fail the search", async () => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b"), savedUserRow("c")] } },
			BatchGetCommand: {
				default: {
					Responses: {
						articles: [
							savedArticleRow("a", { title: "The harbour", summaryStatus: "ready", summary: 42 }),
							savedArticleRow("b", { summaryStatus: "ready", summary: "The town moved its harbour." }),
							savedArticleRow("c", { summaryStatus: "ready" }),
						],
					},
				},
			},
		});

		const result = await initStore(client).findArticlesByUser({ userId: USER, discovery: discovery({ q: "harbour" }) });

		expect(result.articles.map((article) => article.url)).toEqual(["https://example.com/a", "https://example.com/b"]);
	});

	describe("searched highlights, notes and summaries", () => {
		const articleRowOf = (slug: string, overrides: Record<string, unknown> = {}) =>
			savedArticleRow(slug, { routeId: ReaderArticleHashId.from(`https://example.com/${slug}`).value, ...overrides });

		const highlightItem = (slug: string, words: { exact: string; note?: string; orderKey?: number }) => {
			const highlightId = crypto.randomUUID();
			return {
				userId: USER,
				url: `${HIGHLIGHT_KEY_PREFIX}example.com/${slug}/${highlightId}`,
				highlightId,
				highlightOf: `example.com/${slug}`,
				prefix: "",
				suffix: "",
				start: 0,
				end: words.exact.length,
				anchoredContentHash: "hash",
				anchorState: "anchored",
				orderKey: 0,
				createdAt: STORE_NOW.toISOString(),
				updatedAt: STORE_NOW.toISOString(),
				anchorRevision: 0,
				...words,
			};
		};

		it("reads the reader's highlights once for a word search, and never for a time or date filter", async () => {
			const readsFor = async (filter: Parameters<typeof discovery>[0]) => {
				const { client, commands } = createFakeClient({
					QueryCommand: { default: { Items: [savedUserRow("a"), savedUserRow("b")] } },
					BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("a"), savedArticleRow("b")] } } },
				});
				await initStore(client).findArticlesByUser({ userId: USER, discovery: discovery(filter) });
				return highlightQueries(commands).map((query) => query.input.ExpressionAttributeValues);
			};

			expect(await readsFor({ q: "harbour" })).toEqual([{ ":userId": USER, ":prefix": HIGHLIGHT_KEY_PREFIX }]);
			expect(await readsFor({ time: ["under-5"] })).toEqual([]);
			expect(await readsFor({ saved: ["today"] })).toEqual([]);
		});

		it("returns the match of each row on the page, by article id", async () => {
			const { client } = createFakeClient({
				QueryCommand: {
					default: {
						Items: [savedUserRow("title"), savedUserRow("note"), savedUserRow("summary"), savedUserRow("description"), savedUserRow("quote")],
					},
				},
				BatchGetCommand: {
					default: {
						Responses: {
							articles: [
								articleRowOf("title", { title: "The harbour" }),
								articleRowOf("note"),
								articleRowOf("summary", { summaryStatus: "ready", summary: "The town moved its harbour." }),
								articleRowOf("description", { excerpt: "Silt closed the harbour." }),
								articleRowOf("quote"),
							],
						},
					},
				},
				Highlights: {
					default: {
						Items: [
							highlightItem("note", { exact: "a wall", note: "Ask Dad about the harbour" }),
							highlightItem("quote", { exact: "the harbour lamps" }),
						],
					},
				},
			});

			const result = await initStore(client).findArticlesByUser({
				userId: USER,
				pageSize: 4,
				discovery: discovery({ q: "harbour" }),
			});

			assert(result.searchMatches, "a word search says where its rows matched");
			expect(result.articles.map((article) => [article.url, result.searchMatches?.get(article.id.value)?.place])).toEqual([
				["https://example.com/title", undefined],
				["https://example.com/note", "note"],
				["https://example.com/summary", "summary"],
				["https://example.com/description", "description"],
			]);
			expect([result.total, result.searchMatches.get(ReaderArticleHashId.from("https://example.com/quote").value)]).toEqual([5, undefined]);
		});

		it("the port reads one article's highlights, and works for a pending bookmark with no shared row", async () => {
			const submittedUrl = "https://example.com/pending";
			const article = savedBookmarkFromRow(
				savedUserRow("pending", {
					url: bookmarkKey(USER, submittedUrl),
					bookmark: { submittedUrl, attemptId: SaveAttemptIdSchema.parse("attempt"), status: "pending" },
				}),
				USER,
			);
			const { client, commands } = createFakeClient({
				Highlights: {
					default: {
						Items: [
							highlightItem("pending", { exact: "the lamps", orderKey: 2 }),
							highlightItem("pending", { exact: "the harbour", note: "Ask Dad", orderKey: 1 }),
						],
					},
				},
			});

			const text = await initStore(client).findSearchableText({
				userId: USER,
				article,
				generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			});

			expect(text).toEqual({
				title: "Article from example.com",
				siteLabel: "example.com",
				destinationHost: "example.com",
				description: "",
				summary: undefined,
				highlights: [
					{ exact: "the harbour", note: "Ask Dad" },
					{ exact: "the lamps" },
				],
			});
			expect(commands.map((command) => command.name)).toEqual(["QueryCommand"]);
			expect(highlightQueries(commands)[0]?.input.ExpressionAttributeValues).toEqual({
				":userId": USER,
				":prefix": `${HIGHLIGHT_KEY_PREFIX}example.com/pending/`,
				":highlightOf": "example.com/pending",
			});
		});

		it("the port reads the article's summary and words from its row as it is now, in one read", async () => {
			const words = deflateSync(articleWords("Silt closed the harbour."));
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items: [savedUserRow("a")] } },
				BatchGetCommand: { default: { Responses: { articles: [articleRowOf("a")] } } },
				GetCommand: {
					default: { Item: { url: "example.com/a", summaryStatus: "ready", summary: "The town moved its harbour.", searchWords: words } },
				},
			});
			const store = initStore(client);
			const {
				articles: [article],
			} = await store.findArticlesByUser({ userId: USER });

			const text = await store.findSearchableText({
				userId: USER,
				article,
				generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			});

			expect({ summary: text.summary, words: text.words }).toEqual({
				summary: { status: "ready", summary: "The town moved its harbour." },
				words,
			});
			const reads = commands
				.filter((command) => command.name === "GetCommand" && command.input.TableName === "articles")
				.map(({ input: { Key, ConsistentRead, ProjectionExpression } }) => ({ Key, ConsistentRead, ProjectionExpression }));
			expect(reads).toEqual([
				{
					Key: { url: "example.com/a" },
					ConsistentRead: true,
					ProjectionExpression: [...ArticleSummaryRow.keyof().options, "searchWords", "searchWordsHash"]
						.map((field) => `#${field}`)
						.join(", "),
				},
			]);
		});
	});

	describe("one filtered pass", () => {
		const SENDER = "news@example.com";
		const fromSender = (slug: string, sender = SENDER) => savedUserRow(slug, { emailSenders: new Set([sender]) });
		const SENDER_FILTER = "(attribute_exists(emailSenders) OR provenance.#kind = :email)";

		it("filters a sender selection in the query, with no row limit", async () => {
			const { client, commands } = createFakeClient();

			await initStore(client).findArticlesByUser({ userId: USER, senders: "all" });

			expect(queryCommands(commands)[0]?.input).toMatchObject({
				IndexName: "userId-savedAt-index",
				FilterExpression: SENDER_FILTER,
				ExpressionAttributeNames: { "#kind": "kind" },
				ExpressionAttributeValues: { ":userId": USER, ":email": "email" },
			});
			expect(queryCommands(commands)[0]?.input.Limit).toBeUndefined();
		});

		it("joins the sender, the source and the status filters with AND", async () => {
			const { client, commands } = createFakeClient();

			await initStore(client).countArticlesByUser({ userId: USER, senders: [SENDER], managedOrigin: "bulk", status: "read" });

			expect(queryCommands(commands)[0]?.input).toMatchObject({
				FilterExpression: `(bulkSave = :flag OR provenance.#kind = :import) AND ${SENDER_FILTER} AND #status = :status`,
				ExpressionAttributeNames: { "#kind": "kind", "#status": "status" },
				ExpressionAttributeValues: { ":userId": USER, ":flag": true, ":import": "import", ":email": "email", ":status": "read" },
			});
			expect(countQueries(commands)).toHaveLength(0);
		});

		it("filters the sender selection inside a personal scope, whose key already fixes the status", async () => {
			const { client, commands } = createFakeClient();

			await initStore(client).findArticlesByUser({ userId: USER, personalScope: "picked", status: "unread", senders: "all" });

			expect(queryCommands(commands)[0]?.input).toMatchObject({
				IndexName: "personalScope-personalOrder-index",
				KeyConditionExpression: "personalScope = :scope",
				FilterExpression: SENDER_FILTER,
				ExpressionAttributeNames: { "#kind": "kind" },
				ExpressionAttributeValues: { ":scope": "abc123#picked#unread", ":email": "email" },
			});
		});

		it.each([
			{ managedOrigin: "bulk" as const, filter: "(bulkSave = :flag OR provenance.#kind = :import)", values: { ":flag": true, ":import": "import" } },
			{ managedOrigin: "unknown" as const, filter: "(unknownOrigin = :flag OR attribute_not_exists(provenance))", values: { ":flag": true } },
		])("filters the $managedOrigin source inside a personal scope", async ({ managedOrigin, filter, values }) => {
			const { client, commands } = createFakeClient();

			await initStore(client).findArticlesByUser({ userId: USER, personalScope: "picked", status: "read", managedOrigin });

			expect(queryCommands(commands)[0]?.input).toMatchObject({
				IndexName: "personalScope-personalOrder-index",
				KeyConditionExpression: "personalScope = :scope",
				FilterExpression: filter,
				ExpressionAttributeValues: { ":scope": "abc123#picked#read", ...values },
			});
		});

		it("serves the page and its total from one read of the partition, fetching shared rows for the page only", async () => {
			const { client, commands } = createFakeClient({
				QueryCommand: {
					readlist: [
						{ Items: [fromSender("a"), fromSender("b")], LastEvaluatedKey: { url: "b" } },
						{ Items: [fromSender("c")] },
					],
				},
				BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("b")] } } },
			});

			const result = await initStore(client).findArticlesByUser({ userId: USER, senders: "all", page: 2, pageSize: 1 });

			expect(queryCommands(commands)).toHaveLength(2);
			expect(batchGetKeys(commands)).toEqual([{ url: "example.com/b" }]);
			expect(result).toMatchObject({ total: 3, hasMore: true, page: 2, pageSize: 1 });
			expect(result.articles.map((article) => article.metadata.title)).toEqual(["Title b"]);
		});

		it("projects the page's shared rows to their metadata only when the query leaves out the content", async () => {
			const projections: unknown[] = [];
			for (const excludeContent of [true, false]) {
				const { client, commands } = createFakeClient({
					QueryCommand: { default: { Items: [fromSender("a")] } },
					BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("a")] } } },
				});
				await initStore(client).findArticlesByUser({ userId: USER, senders: "all", excludeContent });
				projections.push(commands.find((c) => c.name === "BatchGetCommand")?.input.RequestItems?.articles.ProjectionExpression);
			}

			expect(typeof projections[0]).toBe("string");
			expect(projections[1]).toBeUndefined();
		});

		it("fetches no shared row for a page past the last match", async () => {
			const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [fromSender("a")] } } });

			const result = await initStore(client).findArticlesByUser({ userId: USER, senders: "all", page: 2 });

			expect(result).toMatchObject({ articles: [], total: 1, hasMore: false });
			expect(commands.filter((c) => c.name === "BatchGetCommand")).toHaveLength(0);
		});

		it("keeps the rows a selected sender saved, read from the sender set or the email provenance", async () => {
			const { client } = createFakeClient({
				QueryCommand: {
					default: {
						Items: [
							fromSender("set"),
							savedUserRow("provenance", { provenance: { kind: "email", senderEmail: SENDER } }),
							fromSender("other", "other@example.com"),
							fromSender("blank", ""),
							savedUserRow("web", { provenance: { kind: "web" } }),
						],
					},
				},
			});
			const store = initStore(client);

			const named = await store.countArticlesByUser({ userId: USER, senders: [SENDER] });
			const all = await store.countArticlesByUser({ userId: USER, senders: "all", countLimit: 2 });
			const allUncapped = await store.countArticlesByUser({ userId: USER, senders: "all" });

			expect([named, all, allUncapped]).toEqual([2, 2, 3]);
		});

		it("narrows by saved date on the row alone, fetching no shared row", async () => {
			const { client, commands } = createFakeClient({
				QueryCommand: {
					default: { Items: [savedUserRow("today"), savedUserRow("old", { savedAt: "2026-01-01T00:00:00.000Z" })] },
				},
			});

			const total = await initStore(client).countArticlesByUser({ userId: USER, discovery: discovery({ saved: ["today"] }) });

			expect(total).toBe(1);
			expect(commands.filter((c) => c.name === "BatchGetCommand")).toHaveLength(0);
		});

		it("fetches shared rows only for the sender's rows when the query also searches the text", async () => {
			const { client, commands } = createFakeClient({
				QueryCommand: { default: { Items: [fromSender("a"), fromSender("other", "other@example.com")] } },
				BatchGetCommand: { default: { Responses: { articles: [savedArticleRow("a")] } } },
			});

			const result = await initStore(client).findArticlesByUser({ userId: USER, senders: [SENDER], discovery: discovery({ q: "title" }) });

			expect(batchGetKeys(commands)).toEqual([{ url: "example.com/a" }]);
			expect(result.total).toBe(1);
		});

		it("logs a pass that fetched no shared row with zero fetched", async () => {
			const lines: unknown[] = [];
			const { client } = createFakeClient({ QueryCommand: { default: { Items: [fromSender("a"), savedUserRow("b")] } } });

			await initStore(client, Logger.from({ ...noopLogger, info: (...args) => lines.push(args[0]) })).findArticlesByUser({
				userId: USER,
				senders: "all",
			});

			expect(JSON.parse(String(lines[0]))).toEqual({
				event: "article-store.discovery",
				partitionRows: 2,
				queryPages: 1,
				matched: 1,
				textMatches: 0,
				fetchedShared: 0,
				durationMs: 0,
			});
		});
	});
});

describe("initDynamoDbSavedArticleStore saves as requested", () => {
	const REQUESTED_AT = new Date("2026-11-03T10:00:00Z");
	const conditionFailed = () => {
		throw new ConditionalCheckFailedException({ $metadata: {}, message: "condition" });
	};
	const saveParams = {
		userId: USER,
		url: URL,
		metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
		estimatedReadTime: TWO_MINUTES,
		provenance,
		savedAt: OPERATION_SAVED_AT,
		saveTrigger: "manual" as const,
		requestedAt: REQUESTED_AT,
	};
	const userArticlesUpdates = (commands: CapturedCommand[]) =>
		commands.flatMap(c => c.name === "UpdateCommand" && c.input.TableName === "user-articles" ? [{ input: c.input }] : (c.input.TransactItems ?? []).flatMap(item => item.Update ? [{ input: item.Update }] : []));
	const articlesUpdates = (commands: CapturedCommand[]) =>
		commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "articles");

	it("binds requestedAt with milliseconds", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{}, { Item: articleItem() }, { Item: userArticleItem() }] },
		});

		await initStore(client).saveArticleAsRequested(saveParams);

		const [upsert] = articlesUpdates(commands);
		expect(upsert?.input.ExpressionAttributeValues?.[":requestedAt"]).toBe("2026-11-03T10:00:00.000Z");
		expect(upsert?.input.ConditionExpression).toContain("purgedAt < :requestedAt");
		const [userRow] = userArticlesUpdates(commands);
		expect(userRow?.input.ExpressionAttributeValues?.[":requestedAt"]).toBe("2026-11-03T10:00:00.000Z");
	});

	it.each(["bulk", "picked", "capture"] as const)("checks an immediate %s save against its originating time", async source => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{}, ...(source === "picked" ? [{}] : []), { Item: articleItem() }, { Item: userArticleItem() }] },
		});
		const { requestedAt, ...params } = saveParams;
		const store = initStore(client);
		const save = source === "capture" ? store.saveArticleKeepingPosition : store.saveArticle;
		await save({
			...params,
			...(source === "picked" ? { personalPick: { requestedAt: requestedAt.toISOString(), attemptId: SaveAttemptIdSchema.parse("intent") } }
				: { requestedAt, ...(source === "bulk" ? { bulkSave: true as const } : {}) }),
		});
		const [write] = userArticlesUpdates(commands);
		expect(write?.input.ConditionExpression).toContain(source === "capture" ? "attribute_not_exists(savedAt)" : "readAt < :requestedAt");
		const marker = commands.find(command => command.name === "TransactWriteCommand")?.input.TransactItems?.[0]?.ConditionCheck;
		expect(marker?.ExpressionAttributeValues?.[":origin"]).toBe(requestedAt.toISOString());
	});

	it("does not write the user row when the purge condition fails", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailed },
		});

		await expect(initStore(client).saveArticleAsRequested(saveParams)).rejects.toBeInstanceOf(
			ArticlePurgedAfterRequest,
		);

		expect(articlesUpdates(commands)).toHaveLength(2);
		expect(userArticlesUpdates(commands)).toHaveLength(0);
	});

	it("bumps a live article and writes the user row", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { readlist: [conditionFailed, {}, {}] },
			GetCommand: { readlist: [{}, { Item: articleItem() }, { Item: userArticleItem() }] },
		});

		const result = await initStore(client).saveArticleAsRequested(saveParams);

		const [, bump] = articlesUpdates(commands);
		expect(bump?.input.UpdateExpression).toBe("SET savedAt = :savedAt");
		expect(bump?.input.ConditionExpression).toContain("attribute_not_exists(purgedAt)");
		expect(bump?.input.ExpressionAttributeValues?.[":savedAt"]).toBe(STORE_NOW.toISOString());
		const [userRow] = userArticlesUpdates(commands);
		expect(userRow?.input.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(userRow?.input.ConditionExpression).toContain("savedAt < :requestedAt");
		expect(userRow?.input.ConditionExpression).toContain("readAt < :requestedAt");
		expect(result.wroteUserArticle).toBe(true);
		expect(result.createdUserArticle).toBe(true);
	});

	it("reports a lost user-row condition", async () => {
		const { client } = createFakeClient({
			TransactWriteCommand: { default: () => { throw new TransactionCanceledException({ $metadata: {}, message: "stale", CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed", Item: { savedAt: { S: OPERATION_SAVED_AT.toISOString() } } }] }); } },
			GetCommand: { readlist: [{ Item: userArticleItem() }, { Item: articleItem() }, { Item: userArticleItem() }] },
		});

		const result = await initStore(client).saveArticleAsRequested(saveParams);

		expect(result.wroteUserArticle).toBe(false);
		expect(result.createdUserArticle).toBe(false);
		expect(result.saved.url).toBe(URL);
	});

	it("rethrows a bump failure that is not a lost condition", async () => {
		const { client } = createFakeClient({
			UpdateCommand: {
				readlist: [
					conditionFailed,
					() => {
						throw new Error("throttled");
					},
				],
			},
		});

		await expect(initStore(client).saveArticleAsRequested(saveParams)).rejects.toThrow("throttled");
	});

	it("leaves the existing saveArticle conditions unchanged", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{ Item: articleItem() }, { Item: userArticleItem() }] },
		});

		const { requestedAt: _requestedAt, ...onTime } = saveParams;
		await initStore(client).saveArticle(onTime);

		const [upsert] = articlesUpdates(commands);
		expect(upsert?.input.ConditionExpression).toContain("attribute_exists(purgedAt)");
		const [userRow] = userArticlesUpdates(commands);
		expect(userRow?.input.ConditionExpression).toBe("attribute_not_exists(savedAt) OR savedAt < :savedAt");
	});

	it("fences the readlist partition", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{}, { Item: articleItem() }, { Item: userArticleItem({ userId: WORK_PARTITION }) }] },
		});

		const result = await initStore(client).saveReadlistArticleAsRequested({ ...saveParams, readlist: WORK });
		assert(result.outcome === "saved");
		const { saved } = result;

		const [open, row] = commands.find((c) => c.name === "TransactWriteCommand")?.input.TransactItems ?? [];
		expect(open?.ConditionCheck).toMatchObject({ Key: { userId: USER, url: "readplace:queue-def/work" }, ConditionExpression: OPEN_CHECK });
		expect(row?.Update?.Key).toEqual({ userId: WORK_PARTITION, url: RESOURCE_ID });
		expect(row?.Update?.ConditionExpression).toContain("savedAt < :requestedAt");
		expect(row?.Update?.ExpressionAttributeValues?.[":requestedAt"]).toBe("2026-11-03T10:00:00.000Z");
		expect(saved.userId).toBe(USER);
	});
});

describe("initDynamoDbSavedArticleStore readlist filing", () => {
	const WORK = ReadlistSlugSchema.parse("work");
	const REQUESTED_AT = new Date("2026-11-03T10:00:00Z");
	const SAVED_AT = new Date("2026-11-03T10:05:00.123Z");
	const filing = (overrides: Partial<Parameters<ReturnType<typeof initStore>["fileIntoLiveReadlist"]>[0]> = {}) => ({
		userId: USER,
		readlist: WORK,
		url: URL,
		savedAt: SAVED_AT,
		provenance,
		requestedAt: REQUESTED_AT,
		landsAs: { status: "unread" as const },
		...overrides,
	});
	const cancelled = (codes: (string | undefined)[] | undefined) => () => {
		throw new TransactionCanceledException({
			message: "cancelled",
			$metadata: {},
			CancellationReasons: codes?.map((Code) => ({ Code })),
		});
	};
	const TransactItems = z.array(
		z.object({
			ConditionCheck: z
				.object({
					Key: z.record(z.string(), z.unknown()),
					ConditionExpression: z.string(),
					ExpressionAttributeNames: z.record(z.string(), z.string()),
					ExpressionAttributeValues: z.record(z.string(), z.unknown()).optional(),
				})
				.optional(),
			Update: z
				.object({
					Key: z.record(z.string(), z.unknown()),
					UpdateExpression: z.string(),
					ConditionExpression: z.string(),
					ExpressionAttributeValues: z.record(z.string(), z.unknown()),
				})
				.optional(),
		}),
	);
	const itemsOf = (commands: CapturedCommand[]) => {
		const transaction = commands.find((c) => c.name === "TransactWriteCommand");
		assert(transaction, "the store must have sent a TransactWriteCommand");
		return TransactItems.parse(z.object({ TransactItems: z.unknown() }).parse(transaction.input).TransactItems);
	};

	it("checks the definition, then the All row and its removal marker, then writes the readlist row, and bumps the global savedAt", async () => {
		const { client, commands } = createFakeClient();

		const result = await initStore(client).fileIntoLiveReadlist(filing());

		expect(result).toEqual({ outcome: "filed" });
		const [definition, allRow, readlistRow] = itemsOf(commands);
		expect(definition?.ConditionCheck?.Key).toEqual({ userId: USER, url: "readplace:queue-def/work" });
		expect(definition?.ConditionCheck?.ConditionExpression).toBe(OPEN_CHECK);
		expect(allRow?.ConditionCheck?.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(allRow?.ConditionCheck?.ConditionExpression).toContain("attribute_exists(savedAt)");
		expect(allRow?.ConditionCheck?.ConditionExpression).toContain("#removedAt <= :requestedAt");
		expect(allRow?.ConditionCheck?.ExpressionAttributeNames).toEqual({ "#removedAt": "readlistRemovedAt#work" });
		expect(readlistRow?.Update?.Key).toEqual({ userId: `${USER}#queue/work`, url: RESOURCE_ID });
		expect(readlistRow?.Update?.ConditionExpression).toBe("attribute_not_exists(savedAt) OR savedAt < :savedAt");
		expect(readlistRow?.Update?.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread)",
		);
		expect(readlistRow?.Update?.ExpressionAttributeValues).toEqual({
			":savedAt": SAVED_AT.toISOString(),
			":provenance": provenance,
			":unread": "unread",
		});
		const bump = commands.find((c) => c.name === "UpdateCommand");
		expect(bump?.input.Key).toEqual({ url: RESOURCE_ID });
		expect(bump?.input.ExpressionAttributeValues).toEqual({ ":savedAt": STORE_NOW.toISOString() });
	});

	it("binds the request time as a whole-second instant, the format the removal marker is written in", async () => {
		const { client, commands } = createFakeClient();

		await initStore(client).fileIntoLiveReadlist(filing({ requestedAt: new Date("2026-11-03T10:00:00.900Z") }));

		expect(itemsOf(commands)[1]?.ConditionCheck?.ExpressionAttributeValues).toEqual({
			":requestedAt": "2026-11-03T10:00:00Z",
		});
	});

	it("keeps an existing suggestion attribution and sends the new one only through if_not_exists", async () => {
		const suggestionAttribution = { campaignId: "hn-starter-v1", snapshotAt: STORE_NOW.toISOString(), hnItemId: 1, rank: 1 };
		const { client, commands } = createFakeClient();

		await initStore(client).fileIntoLiveReadlist(filing({ suggestionAttribution }));

		const update = itemsOf(commands)[2]?.Update;
		expect(update?.UpdateExpression).toContain("suggestionAttribution = if_not_exists(suggestionAttribution, :attribution)");
		expect(update?.ExpressionAttributeValues[":attribution"]).toEqual(suggestionAttribution);
	});

	it("lands a row read with the All row's readAt only where no readlist row exists", async () => {
		const readAt = new Date("2026-11-03T10:02:00.456Z");
		const { client, commands } = createFakeClient();

		await initStore(client).fileIntoLiveReadlist(filing({ landsAs: { status: "read", readAt } }));

		const update = itemsOf(commands)[2]?.Update;
		expect(update?.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = :read, readAt = :readAt",
		);
		expect(update?.ConditionExpression).toBe("attribute_not_exists(savedAt)");
		expect(update?.ExpressionAttributeValues).toEqual({
			":savedAt": SAVED_AT.toISOString(),
			":provenance": provenance,
			":read": "read",
			":readAt": readAt.toISOString(),
		});
	});

	it.each([
		["the readlist definition", ["ConditionalCheckFailed", "None", "None"], "readlist-gone"],
		["the definition and the All row together", ["ConditionalCheckFailed", "ConditionalCheckFailed", "None"], "readlist-gone"],
		["the readlist row, to a newer write", ["None", "None", "ConditionalCheckFailed"], "newer-row-won"],
	])("answers from a failed check on %s without reading the All row", async (_name, codes, outcome) => {
		const { client, commands } = createFakeClient({ TransactWriteCommand: { default: cancelled(codes) } });

		expect(await initStore(client).fileIntoLiveReadlist(filing())).toEqual({ outcome });
		expect(commands.map((c) => c.name)).toEqual(["TransactWriteCommand"]);
	});

	it("answers newer-row-won when a row appeared since the read, under the read variant", async () => {
		const { client } = createFakeClient({
			TransactWriteCommand: { default: cancelled(["None", "None", "ConditionalCheckFailed"]) },
		});

		const result = await initStore(client).fileIntoLiveReadlist(
			filing({ landsAs: { status: "read", readAt: new Date("2026-11-03T10:02:00Z") } }),
		);

		expect(result).toEqual({ outcome: "newer-row-won" });
	});

	it.each([
		["the All row alone", ["None", "ConditionalCheckFailed", "None"]],
		["the All row and the readlist row together", ["None", "ConditionalCheckFailed", "ConditionalCheckFailed"]],
	])("reads the All row consistently after a failed check on %s", async (_name, codes) => {
		const gone = createFakeClient({ TransactWriteCommand: { default: cancelled(codes) } });
		const removed = createFakeClient({
			TransactWriteCommand: { default: cancelled(codes) },
			GetCommand: { default: { Item: userArticleItem() } },
		});

		expect(await initStore(gone.client).fileIntoLiveReadlist(filing())).toEqual({ outcome: "not-in-all" });
		expect(await initStore(removed.client).fileIntoLiveReadlist(filing())).toEqual({ outcome: "removed-after-request" });
		const read = removed.commands.find((c) => c.name === "GetCommand");
		expect(read?.input.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(read?.input.ConsistentRead).toBe(true);
	});

	it.each([
		["a transaction conflict alone", ["TransactionConflict", "None", "None"]],
		["a transaction conflict beside a failed condition", ["TransactionConflict", "None", "ConditionalCheckFailed"]],
		["a cancellation naming no reasons", undefined],
	])("rethrows %s so SQS retries against settled rows", async (_name, codes) => {
		const { client } = createFakeClient({ TransactWriteCommand: { default: cancelled(codes) } });

		await expect(initStore(client).fileIntoLiveReadlist(filing())).rejects.toBeInstanceOf(TransactionCanceledException);
	});

	it("rethrows a failure that is not a cancellation", async () => {
		const { client } = createFakeClient({
			TransactWriteCommand: {
				default: () => {
					throw new Error("throttled");
				},
			},
		});

		await expect(initStore(client).fileIntoLiveReadlist(filing())).rejects.toThrow("throttled");
	});

	it("reads the readlist row consistently, and answers undefined when there is none", async () => {
		const present = createFakeClient({
			GetCommand: { default: { Item: userArticleItem({ status: "read", readAt: "2026-11-03T10:02:00.000Z" }) } },
		});
		const absent = createFakeClient();

		expect(await initStore(present.client).findReadlistFiling({ userId: USER, readlist: WORK, url: URL })).toEqual({
			savedAt: new Date("2026-05-30T09:00:00.000Z"),
			status: "read",
			readAt: new Date("2026-11-03T10:02:00.000Z"),
		});
		expect(present.commands[0]?.input.Key).toEqual({ userId: `${USER}#queue/work`, url: RESOURCE_ID });
		expect(present.commands[0]?.input.ConsistentRead).toBe(true);
		expect(await initStore(absent.client).findReadlistFiling({ userId: USER, readlist: WORK, url: URL })).toBeUndefined();
	});

	it("records the removal marker before deleting a single removal, resolving the article once", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [articleItem()] } } });

		const deleted = await initStore(client).deleteReadlistArticle({ id: ReaderArticleHashId.from(URL), userId: USER, readlist: WORK });

		expect(deleted).toBe(true);
		expect(commands.map((c) => c.name)).toEqual(["QueryCommand", "UpdateCommand", "DeleteCommand"]);
		expect(commands[0]?.input.IndexName).toBe("routeId-index");
		expect(commands[1]?.input.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(commands[1]?.input.ExpressionAttributeNames).toEqual({ "#removedAt": "readlistRemovedAt#work" });
		expect(commands[2]?.input.Key).toEqual({ userId: `${USER}#queue/work`, url: RESOURCE_ID });
	});

	it("writes no marker for a single removal of an unknown article", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [] } } });

		const deleted = await initStore(client).deleteReadlistArticle({ id: ReaderArticleHashId.from(URL), userId: USER, readlist: WORK });

		expect(deleted).toBe(false);
		expect(commands.map((c) => c.name)).toEqual(["QueryCommand", "GetCommand", "GetCommand"]);
	});

	it("reports a missing article and a concurrently removed filing during purge", async () => {
		const { client } = createFakeClient({
			QueryCommand: { readlist: [{ Items: [] }, { Items: [articleItem()] }] },
			DeleteCommand: { default: () => { throw new ConditionalCheckFailedException({ $metadata: {}, message: "gone" }); } },
		});
		const store = initStore(client);
		const filing = { id: ReaderArticleHashId.from(URL), userId: USER, readlist: WORK };
		expect(await store.purgeReadlistArticle(filing)).toBe(false);
		expect(await store.purgeReadlistArticle(filing)).toBe(false);
	});

	it("purges a readlist row with no removal marker", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Items: [articleItem()] } } });

		const deleted = await initStore(client).purgeReadlistArticle({ id: ReaderArticleHashId.from(URL), userId: USER, readlist: WORK });

		expect(deleted).toBe(true);
		expect(commands.map((c) => c.name)).toEqual(["QueryCommand", "DeleteCommand"]);
		expect(commands[1]?.input.Key).toEqual({ userId: `${USER}#queue/work`, url: RESOURCE_ID });
	});
});

describe("initDynamoDbSavedArticleStore hand-picked marker", () => {
	const PROTECTED =
		"(attribute_exists(savedAt) AND (attribute_exists(personalPickedAt) OR attribute_exists(handPickedAt) OR attribute_not_exists(provenance) OR provenance.#kind IN (:keptKind0, :keptKind1, :keptKind2, :keptKind3, :keptKind4)))";
	const emailProvenance: SaveProvenance = { kind: "email", senderEmail: "news@example.com" };
	const saveWith = (saveTrigger: "manual" | "automatic") => ({
		userId: USER,
		url: URL,
		metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
		estimatedReadTime: TWO_MINUTES,
		provenance: emailProvenance,
		savedAt: OPERATION_SAVED_AT,
		saveTrigger,
	});
	const userRowUpdates = (commands: CapturedCommand[]) =>
		commands.filter((c) => c.name === "UpdateCommand" && c.input.TableName === "user-articles" && c.input.UpdateExpression !== "ADD emailSenders :sender");
	const readBack = { readlist: [{ Item: articleItem() }, { Item: userArticleItem() }] };
	const protectedRow = { userId: { S: USER }, provenance: { M: { kind: { S: "web" } } } };
	const conditionFailedOn = (
		failing: (input: CapturedCommand["input"]) => boolean,
		oldItem?: ConstructorParameters<typeof ConditionalCheckFailedException>[0]["Item"],
	) => (input: CapturedCommand["input"]) => {
		if (input.TableName === "user-articles" && failing(input)) {
			throw new ConditionalCheckFailedException({ $metadata: {}, message: "condition", Item: oldItem });
		}
		return input.TableName === "user-articles" ? { Attributes: userArticleItem() } : {};
	};

	it("records bulk origin without adding personal membership", async () => {
		const { client, commands } = createFakeClient({ GetCommand: { readlist: [{ Item: articleItem() }, { Item: userArticleItem({ bulkSave: true }) }] } });
		const { saved } = await initStore(client).saveArticle({ ...saveWith("manual"), bulkSave: true });
		expect(saved.bulkSave).toBe(true);
		expect(saved.personalPickedAt).toBeUndefined();
		expect(userRowUpdates(commands)[0]?.input.ExpressionAttributeValues?.[":bulk"]).toBe(true);
	});

	it("records the originating personal choice on an individual canonical save", async () => {
		const personalPick = { requestedAt: STORE_NOW.toISOString(), attemptId: SaveAttemptIdSchema.parse("request") };
		const { client, commands } = createFakeClient({ GetCommand: { readlist: [{}, { Item: userArticleItem() }, { Item: articleItem() }, { Item: userArticleItem({ personalPickedAt: personalPick.requestedAt }) }] } });
		const { saved } = await initStore(client).saveArticle({ ...saveWith("manual"), personalPick });
		expect(saved.personalPickedAt).toEqual(STORE_NOW);
		expect(commands.filter(command => command.name === "TransactWriteCommand")).toHaveLength(2);
	});

	it("stamps handPickedAt once on a manual save, in a single write that sets provenance", async () => {
		const { client, commands } = createFakeClient({ GetCommand: readBack });

		await initStore(client).saveArticle(saveWith("manual"));

		const updates = userRowUpdates(commands);
		expect(updates).toHaveLength(1);
		expect(updates[0]?.input.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread), handPickedAt = if_not_exists(handPickedAt, :savedAt)",
		);
		expect(updates[0]?.input.ConditionExpression).toBe("attribute_not_exists(savedAt) OR savedAt < :savedAt");
		expect(updates[0]?.input.ExpressionAttributeNames).toEqual({ "#status": "status" });
	});

	it("restamps provenance on an automatic save when the row is not protected, without marking it hand-picked", async () => {
		const { client, commands } = createFakeClient({ GetCommand: readBack });

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticle(saveWith("automatic"));

		const updates = userRowUpdates(commands);
		expect(updates).toHaveLength(1);
		expect(updates[0]?.input.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread)",
		);
		expect(updates[0]?.input.ConditionExpression).toBe(
			`(attribute_not_exists(savedAt) OR savedAt < :savedAt) AND NOT ${PROTECTED}`,
		);
		expect(updates[0]?.input.ExpressionAttributeNames).toEqual({ "#status": "status", "#kind": "kind" });
		expect(updates[0]?.input.ExpressionAttributeValues).toMatchObject({
			":provenance": emailProvenance,
			":keptKind0": "web",
			":keptKind1": "client",
			":keptKind2": "import",
			":keptKind3": "upload",
			":keptKind4": "mcp",
		});
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: true, wroteUserArticle: true });
	});

	it("keeps a protected row's provenance on an automatic save, writing only when the row still exists", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn((input) => input.ConditionExpression?.includes("AND NOT") === true, protectedRow) },
			GetCommand: readBack,
		});

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticle(saveWith("automatic"));

		const updates = userRowUpdates(commands);
		expect(updates).toHaveLength(2);
		expect(updates[1]?.input.UpdateExpression).toBe("SET savedAt = :savedAt, #status = if_not_exists(#status, :unread)");
		expect(updates[1]?.input.ConditionExpression).toBe(
			`(attribute_not_exists(savedAt) OR savedAt < :savedAt) AND attribute_exists(savedAt) AND ${PROTECTED}`,
		);
		expect(updates[1]?.input.ExpressionAttributeValues?.[":provenance"]).toBeUndefined();
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: false, wroteUserArticle: true });
	});

	it("reports no write when an automatic save onto a protected row loses both conditions", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn(() => true, protectedRow) },
			GetCommand: readBack,
		});

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticle(saveWith("automatic"));

		expect(userRowUpdates(commands)).toHaveLength(2);
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: false, wroteUserArticle: false });
	});

	it.each([
		["an unprotected row the save lost to", { userId: { S: USER }, provenance: { M: { kind: { S: "email" } } } }],
		["no row", undefined],
	])("skips the second automatic attempt when the first failed on %s", async (_case, oldItem) => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn(() => true, oldItem) },
			GetCommand: readBack,
		});

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticle(saveWith("automatic"));

		const updates = userRowUpdates(commands);
		expect(updates).toHaveLength(1);
		expect(updates[0]?.input.ReturnValuesOnConditionCheckFailure).toBe("ALL_OLD");
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: false, wroteUserArticle: false });
	});

	it.each([
		["a hand-picked row", { userId: { S: USER }, handPickedAt: { S: "2026-01-01T00:00:00.000Z" }, provenance: { M: { kind: { S: "email" } } } }],
		["a row saved before provenance", { userId: { S: USER } }],
	])("tries the second automatic attempt when the first failed on %s", async (_case, oldItem) => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn(() => true, oldItem) },
			GetCommand: readBack,
		});

		await initStore(client).saveArticle(saveWith("automatic"));

		expect(userRowUpdates(commands)).toHaveLength(2);
	});

	it("checks removal and freshness again when an automatic save preserves protected provenance", async () => {
		const { client, commands } = createFakeClient({
			TransactWriteCommand: { readlist: [() => {
				throw new TransactionCanceledException({ $metadata: {}, message: "protected", CancellationReasons: [
					{ Code: "None" }, { Code: "ConditionalCheckFailed", Item: protectedRow },
				] });
			}] },
			GetCommand: { readlist: [{ Item: userArticleItem() }, { Item: userArticleItem() }, ...readBack.readlist] },
		});
		await initStore(client).saveArticleAsRequested({ ...saveWith("automatic"), requestedAt: OPERATION_SAVED_AT });
		const transactions = commands.filter(command => command.name === "TransactWriteCommand");
		expect(transactions).toHaveLength(2);
		for (const { input } of transactions) {
			expect(input.TransactItems?.[0]?.ConditionCheck?.ExpressionAttributeValues?.[":origin"]).toBe(OPERATION_SAVED_AT.toISOString());
			expect(input.TransactItems?.[1]?.Update?.ConditionExpression).toContain("readAt < :requestedAt");
		}
		expect(transactions[1]?.input.TransactItems?.[1]?.Update?.UpdateExpression).toBe("SET savedAt = :savedAt, #status = if_not_exists(#status, :unread)");
	});

	it("leaves a readlist row's save as a single write that sets provenance and never marks it", async () => {
		const { client, commands } = createFakeClient({ GetCommand: { readlist: [{}, ...readBack.readlist] } });
		const { saveTrigger: _saveTrigger, ...params } = saveWith("manual");

		await initStore(client).saveReadlistArticle({ ...params, readlist: ReadlistSlugSchema.parse("work") });

		expect(userRowUpdates(commands)).toEqual([]);
		const writes = commands.filter((c) => c.name === "TransactWriteCommand");
		expect(writes).toHaveLength(1);
		expect(writes[0]?.input.TransactItems?.[1]?.Update?.UpdateExpression).toBe(
			"SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread)",
		);
	});

	it("stamps handPickedAt on an existing row when a manual keeping-position save loses its condition", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn((input) => input.ReturnValues === "ALL_OLD") },
			GetCommand: readBack,
		});

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticleKeepingPosition(saveWith("manual"));

		expect(createdUserArticle).toBe(false);
		expect(wroteUserArticle).toBe(false);
		const updates = userRowUpdates(commands);
		expect(updates).toHaveLength(2);
		expect(updates[1]?.input.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(updates[1]?.input.UpdateExpression).toBe("SET handPickedAt = if_not_exists(handPickedAt, :at)");
		expect(updates[1]?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(updates[1]?.input.ExpressionAttributeValues).toEqual({ ":at": OPERATION_SAVED_AT.toISOString() });
	});

	it("tolerates a row deleted before a lost manual save's stamp", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn(() => true) },
			GetCommand: readBack,
		});

		const { createdUserArticle, wroteUserArticle } = await initStore(client).saveArticleKeepingPosition(saveWith("manual"));

		expect(createdUserArticle).toBe(false);
		expect(wroteUserArticle).toBe(false);
		expect(userRowUpdates(commands)).toHaveLength(2);
	});

	it("stamps nothing when an automatic keeping-position save meets an existing row", async () => {
		const { client, commands } = createFakeClient({
			UpdateCommand: { default: conditionFailedOn(() => true) },
			GetCommand: readBack,
		});

		await initStore(client).saveArticleKeepingPosition(saveWith("automatic"));

		const expressions = userRowUpdates(commands).map((c) => c.input.UpdateExpression);
		expect(expressions).not.toContain("SET handPickedAt = if_not_exists(handPickedAt, :at)");
	});

	it("issues exactly one user-row update when a manual keeping-position save creates the row", async () => {
		const { client, commands } = createFakeClient({ GetCommand: readBack });

		await initStore(client).saveArticleKeepingPosition(saveWith("manual"));

		expect(userRowUpdates(commands)).toHaveLength(1);
	});
});

describe("countSmartReadlistArticles", () => {
	const work = ReadlistSlugSchema.parse("work");
	const later = ReadlistSlugSchema.parse("later");
	const urls = Array.from({ length: 12 }, (_, i) => ({ url: `example.com/${i}` }));
	const cursor = { userId: "abc123#queue/work", url: "cursor" };
	it("follows filtered and duplicate pages, projecting stored keys from live memberships", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { readlist: [
			{ Items: [], LastEvaluatedKey: cursor }, { Items: urls.slice(0, 5) },
			{ Items: urls.slice(0, 5), LastEvaluatedKey: cursor }, { Items: urls.slice(5, 9) },
		] } });
		expect(await initStore(client).countSmartReadlistArticles({ userId: USER, readlists: [work, later] })).toBe(9);
		expect(commands).toHaveLength(4);
		for (const [index, { input }] of commands.entries()) {
			expect(input).toMatchObject({
				ConsistentRead: true, Limit: 100, ProjectionExpression: "#url",
				FilterExpression: "attribute_exists(savedAt)", ExclusiveStartKey: index % 2 === 1 ? cursor : undefined,
				ExpressionAttributeValues: { ":partition": `${USER}#queue/${index < 2 ? work : later}` },
			});
			expect(input.IndexName).toBeUndefined();
		}
	});

	it.each(["stable", "purpose removed", "membership removed"] as const)(
		"checks the contributing purposes and ten memberships together when %s", async (scenario) => {
			let firstPurpose: string | undefined = "Team practices";
			const { client, commands } = createFakeClient({
				QueryCommand: { readlist: [
					{ Items: urls.slice(0, 5) },
					() => {
						if (scenario === "purpose removed") firstPurpose = undefined;
						return { Items: urls.slice(5), LastEvaluatedKey: cursor };
					},
				] },
				TransactGetCommand: { default: () => ({ Responses: [
					...urls.slice(0, 10).map((_, i) => ({
						Item: i === 0 && scenario === "membership removed" ? undefined : { savedAt: STORE_NOW.toISOString() },
					})),
					{ Item: { queuePurpose: firstPurpose } }, { Item: { queuePurpose: "Later reading" } },
				] }) },
			});
			const count = initStore(client).countSmartReadlistArticles({ userId: USER, readlists: [work, later, ReadlistSlugSchema.parse("unused")] });
			if (scenario === "stable") expect(await count).toBe(10);
			else await expect(count).rejects.toThrow("changed during counting");
			expect(commands.map(({ name }) => name)).toEqual(["QueryCommand", "QueryCommand", "TransactGetCommand"]);
			expect(commands[2].input).toEqual({ TransactItems: [
				...urls.slice(0, 10).map(({ url }, i) => ({ Get: {
					TableName: "user-articles", Key: { userId: `${USER}#queue/${i < 5 ? work : later}`, url }, ProjectionExpression: "savedAt",
				} })),
				...[work, later].map((slug) => ({ Get: {
					TableName: "user-articles", Key: { userId: USER, url: `readplace:queue-def/${slug}` }, ProjectionExpression: "queuePurpose",
				} })),
			] });
		},
	);
});

describe("personal readlist pagination", () => {
	it.each(["bulk", "unknown"] as const)("applies the %s source to counts and to the current tab before taking a page", async managedOrigin => {
		const { client, commands } = createFakeClient();
		const store = initStore(client);
		await store.countArticlesByUser({ userId: USER, managedOrigin });
		await store.findArticlesByUser({ userId: USER, managedOrigin, status: "read", sort: "readAt", pageSize: 10 });
		const originFilter = managedOrigin === "bulk" ? "(bulkSave = :flag OR provenance.#kind = :import)" : "(unknownOrigin = :flag OR attribute_not_exists(provenance))";
		expect(queryCommands(commands)[0].input.FilterExpression).toBe(originFilter);
		expect(queryCommands(commands)[0].input.ExpressionAttributeNames).toEqual(managedOrigin === "bulk" ? { "#kind": "kind" } : undefined);
		expect(queryCommands(commands)[1].input).toMatchObject({ IndexName: "userId-readAt-index", FilterExpression: `${originFilter} AND #status = :status`,
			ExpressionAttributeValues: { ":userId": USER, ":flag": true, ":status": "read" } });
	});

	it("stops the older-saves existence check at the first matching row", async () => {
		const { client, commands } = createFakeClient({ QueryCommand: { default: { Count: 1, LastEvaluatedKey: { url: RESOURCE_ID } } } });
		expect(await initStore(client).countArticlesByUser({ userId: USER, personalScope: "uncertain", status: "unread", countLimit: 1 })).toBe(1);
		expect(queryCommands(commands)).toHaveLength(1);
		expect(queryCommands(commands)[0].input).toMatchObject({ Limit: 1, Select: "COUNT" });
	});

	it("uses the sparse account and status key for both counts and pages", async () => {
		const { client, commands } = createFakeClient();
		const store = initStore(client);
		const query = { userId: USER, personalScope: "picked", status: "unread" } as const;
		await store.findArticlesByUser({ ...query, includeTotal: true, pageSize: 10 });
		await store.countArticlesByUser(query);
		expect(queryCommands(commands)).toHaveLength(3);
		for (const command of queryCommands(commands)) {
			expect(command.input).toMatchObject({
				IndexName: "personalScope-personalOrder-index",
				KeyConditionExpression: "personalScope = :scope",
				ExpressionAttributeValues: { ":scope": "abc123#picked#unread" },
			});
			expect(command.input.FilterExpression).toBeUndefined();
		}
	});
});

describe("canonical personal membership", () => {
	const request = { requestedAt: STORE_NOW.toISOString(), attemptId: SaveAttemptIdSchema.parse("attempt") };
	const input = { userId: USER, url: URL, picked: true, request };
	it.each([
		{ scope: "picked", from: "unread" as const, to: "read" as const, pickedAt: "2026-04-08T00:00:00.000Z" },
		{ scope: "picked", from: "read" as const, to: "unread" as const, pickedAt: "2026-04-08T00:00:00.000Z" },
		{ scope: "uncertain", from: "read" as const, to: "unread" as const, pickedAt: undefined },
	])("moves a $scope row from $from to $to in the same write as its status", async ({ scope, from, to, pickedAt }) => {
		const source = userArticleItem({
			status: from, personalScope: `${USER}#${scope}#${from}`, personalPickedAt: pickedAt,
			personalDecision: pickedAt ? request.requestedAt : undefined,
		});
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()] } },
			GetCommand: { default: { Item: source } },
			UpdateCommand: { readlist: [() => {
				throw new ConditionalCheckFailedException({ $metadata: {}, message: "classified" });
			}, { Attributes: { ...source, status: to, personalScope: `${USER}#${scope}#${to}` } }] },
		});
		const id = ReaderArticleHashId.fromHash(ROUTE_ID);
		const updated = await initStore(client).updateArticleStatus(id, USER, to);
		expect(updated?.status).toBe(to);
		expect(updated?.personalReviewPending).toBe(scope === "uncertain" ? true : undefined);
		const write = commands.at(-1)?.input;
		const at = to === "read" ? STORE_NOW.toISOString() : pickedAt ?? source.savedAt;
		expect(write?.ExpressionAttributeValues).toMatchObject({ ":scope": `${USER}#${scope}#${to}`, ":order": `${at}#${ROUTE_ID}` });
		expect(write?.ConditionExpression).toContain("personalScope = :previous");
	});

	it("refuses a delayed queued save when its removal record wins the transaction", async () => {
		const { client } = createFakeClient({
			TransactWriteCommand: { default: () => { throw new TransactionCanceledException({
				$metadata: {}, message: "removed", CancellationReasons: [{ Code: "ConditionalCheckFailed" }, { Code: "None" }],
			}); } },
		});
		await expect(initStore(client).saveArticleAsRequested({
			userId: USER, url: URL, requestedAt: STORE_NOW, savedAt: STORE_NOW,
			estimatedReadTime: TWO_MINUTES, metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 },
			provenance, saveTrigger: "automatic",
		})).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
	});

	it("preserves the existing time when a read article has no recorded read time", async () => {
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: userArticleItem({ status: "read" }) } } });
		await initStore(client).changePersonalPick(input);
		expect(commands.at(-1)?.input.TransactItems?.[1]?.Update?.ExpressionAttributeValues?.[":order"]).toBe(`${userArticleItem().savedAt}#${ROUTE_ID}`);
	});

	it.each([
		new Error("network down"),
		new TransactionCanceledException({ $metadata: {}, message: "throttled" }),
		new TransactionCanceledException({ $metadata: {}, message: "throttled", CancellationReasons: [{ Code: "None" }, { Code: "ThrottlingError" }] }),
	])("propagates a storage failure without acknowledging membership or the queued save", async failure => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: { default: () => { throw failure; } },
		});
		const store = initStore(client);
		await expect(store.changePersonalPick(input)).rejects.toBe(failure);
		await expect(store.saveArticleAsRequested({
			userId: USER, url: URL, requestedAt: STORE_NOW, savedAt: STORE_NOW, estimatedReadTime: TWO_MINUTES,
			metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 }, provenance, saveTrigger: "automatic",
		})).rejects.toBe(failure);
	});

	it("bounds retries when the active row changes on every write", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: { default: () => { throw new TransactionCanceledException({
				$metadata: {}, message: "changed", CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
			}); } },
		});
		const store = initStore(client);
		await expect(store.changePersonalPick(input)).rejects.toThrow("kept changing");
		await expect(store.saveArticleAsRequested({
			userId: USER, url: URL, requestedAt: STORE_NOW, savedAt: STORE_NOW, estimatedReadTime: TWO_MINUTES,
			metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 }, provenance, saveTrigger: "automatic",
		})).rejects.toThrow("changed during each attempt");
	});

	it.each([undefined, `${USER}#picked#unread`])("bounds status retries when a concurrent change invalidates every write (%s)", async personalScope => {
		const { client } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()] } },
			UpdateCommand: { default: () => { throw new ConditionalCheckFailedException({ $metadata: {}, message: "changed" }); } },
			GetCommand: { default: { Item: userArticleItem({ personalScope, personalPickedAt: personalScope ? STORE_NOW.toISOString() : undefined }) } },
		});
		await expect(initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read")).rejects.toThrow("kept changing");
	});

	it("preserves read time on a repeated mark-as-read in Hand Picked", async () => {
		const readAt = "2025-01-01T00:00:00.000Z";
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()] } },
			UpdateCommand: { default: () => { throw new ConditionalCheckFailedException({ $metadata: {}, message: "classified" }); } },
			GetCommand: { default: { Item: userArticleItem({ status: "read", readAt, personalScope: `${USER}#picked#read` }) } },
		});
		expect((await initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "read"))?.readAt).toEqual(new Date(readAt));
		expect(commands.filter(command => command.name === "UpdateCommand")).toHaveLength(1);
	});

	it.each([undefined, 3])("keeps a later reader change when a resurface observes revision %s", async statusRevision => {
		const readAt = "2026-01-02T00:00:00.000Z";
		const savedAt = "2026-01-01T00:00:00.000Z";
		const { client, commands } = createFakeClient({
			QueryCommand: { default: { Items: [articleItem()] } },
			UpdateCommand: { default: () => { throw new ConditionalCheckFailedException({ $metadata: {}, message: "changed" }); } },
			GetCommand: { default: { Item: userArticleItem({ status: "read", savedAt, readAt, statusRevision: 4 }) } },
		});
		const result = await initStore(client).updateArticleStatus(ReaderArticleHashId.fromHash(ROUTE_ID), USER, "unread", {
			savedAt: new Date(savedAt), readAt: statusRevision === undefined ? undefined : new Date(readAt), statusRevision,
		});
		expect(result?.readAt).toEqual(new Date(readAt));
		const writes = commands.filter(command => command.name === "UpdateCommand");
		expect(writes).toHaveLength(1);
		expect(writes[0]?.input.ConditionExpression).toContain("savedAt = :expectedSaved");
		expect(writes[0]?.input.ConditionExpression).toContain(statusRevision === undefined ? "attribute_not_exists(statusRevision)" : "statusRevision = :expectedRevision");
	});

	it("requires an active save and ignores a superseded request", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { readlist: [{}, { Item: userArticleItem({ personalDecision: "2099" }) }] },
		});
		const store = initStore(client);
		expect(await store.changePersonalPick(input)).toBe("missing");
		expect(await store.changePersonalPick(input)).toBe("superseded");
		expect(commands.every(command => command.name === "GetCommand")).toBe(true);
	});
	it.each(["read", "unread"] as const)("indexes an existing %s article without changing its status", async status => {
		const readAt = "2026-04-01T00:00:00.000Z";
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem({ status, ...(status === "read" ? { readAt } : {}) }) } },
		});
		const store = initStore(client);
		expect(await store.changePersonalPick(input)).toBe("updated");
		const items = commands.at(-1)?.input.TransactItems;
		expect(items?.[0]?.Update?.Key).toEqual(canonicalRemovalKey(USER, RESOURCE_ID));
		expect(items?.[1]?.Update?.ExpressionAttributeValues).toMatchObject({
			":scope": `${USER}#picked#${status}`,
			":order": `${status === "read" ? readAt : request.requestedAt}#${ReaderArticleHashId.from(URL).value}`,
			":picked": request.requestedAt,
		});
		expect(items?.[1]?.Update?.UpdateExpression).not.toContain("#status");
	});
	it("rechecks a concurrent change before clearing personal membership", async () => {
		const row = userArticleItem({ personalPickedAt: STORE_NOW.toISOString(), personalDecision: "2020" });
		const { client, commands } = createFakeClient({
			GetCommand: { default: { Item: row } },
			TransactWriteCommand: { readlist: [() => { throw new TransactionCanceledException({
				$metadata: {}, message: "changed", CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
			}); }] },
		});
		expect(await initStore(client).changePersonalPick({ ...input, picked: false })).toBe("updated");
		expect(commands.filter(command => command.name === "GetCommand" && command.input.Key?.url === RESOURCE_ID)).toHaveLength(2);
		expect(commands.at(-1)?.input.TransactItems?.[1]?.Update?.UpdateExpression).toContain("REMOVE personalPickedAt, personalScope, personalOrder");
	});
	it("treats a later removal as superseding the pick after a row has been re-created", async () => {
		const { client } = createFakeClient({
			GetCommand: { default: { Item: userArticleItem() } },
			TransactWriteCommand: { default: () => { throw new TransactionCanceledException({
				$metadata: {}, message: "removed", CancellationReasons: [{ Code: "ConditionalCheckFailed" }, { Code: "None" }],
			}); } },
		});
		expect(await initStore(client).changePersonalPick(input)).toBe("superseded");
	});
});

describe("canonical source membership", () => {
	const pilot = { Item: { audience: USER, revision: "via-v1" } };
	const save = { userId: USER, url: URL, provenance, saveTrigger: "manual" as const, savedAt: OPERATION_SAVED_AT,
		metadata: { title: "", siteName: "", excerpt: "", wordCount: 1 }, estimatedReadTime: TWO_MINUTES };
	const request = { requestedAt: STORE_NOW.toISOString(), attemptId: SaveAttemptIdSchema.parse("tap") };
	const pickedRow = userArticleItem({ personalPickedAt: STORE_NOW.toISOString(), personalScope: `${USER}#picked#read`,
		status: "read", readAt: STORE_NOW.toISOString(), personalUnreadOrderAt: OPERATION_SAVED_AT.toISOString() });
	const cancelled = (index: number, Code = "ConditionalCheckFailed", Item?: Record<string, { S: string }>) => () => {
		throw new TransactionCanceledException({ $metadata: {}, message: "concurrent", CancellationReasons:
			Array.from({ length: 3 }, (_, i) => i === index ? { Code, Item } : { Code: "None" }) });
	};
	function setup(input: { prior?: Record<string, unknown>; marker?: Record<string, unknown>; rollout?: CommandResponse;
		writes?: { readlist?: CommandResponse[]; default?: CommandResponse }; reads?: CommandResponse[] } = {}) {
		const f = createFakeClient({
			Rollout: { default: input.rollout ?? pilot }, DecisionMarker: { default: { Item: input.marker } },
			GetCommand: { readlist: input.reads, default: query => ({ Item: query.TableName === "articles" ? articleItem() : input.prior ?? userArticleItem() }) },
			TransactWriteCommand: input.writes,
		});
		return { ...f, store: initStore(f.client) };
	}
	it.each([
		{ old: {}, source: provenance, expectedOrder: OPERATION_SAVED_AT.toISOString(), created: true },
		{ old: { Item: userArticleItem({ provenance, personalScope: `${USER}#uncertain#unread` }) }, source: { kind: "import" as const },
			expectedOrder: String(userArticleItem().savedAt), created: false },
		{ old: { Item: userArticleItem({ status: "read", readAt: STORE_NOW.toISOString(), provenance }) }, source: provenance,
			expectedOrder: STORE_NOW.toISOString(), created: false },
	])("writes the resulting membership and previous source fence together", async ({ old, source, expectedOrder, created }) => {
		const { store, commands } = setup({ reads: [old] });
		const result = await store.saveArticle({ ...save, provenance: source });
		const tx = commands.find(c => c.name === "TransactWriteCommand")?.input.TransactItems;
		expect(result.createdUserArticle).toBe(created);
		expect(tx?.[1]?.Update?.ExpressionAttributeValues).toMatchObject({ ":personalInferenceRevision": "via-v1", ":personalOrder": `${expectedOrder}#${ROUTE_ID}` });
		expect(tx?.[1]?.Update?.ConditionExpression).toContain("#priorprovenance");
		expect(tx?.[2]?.ConditionCheck?.Key?.userId).toBe("readplace:hand-picked-rollout");
	});
	it.each([true, false])("retains a durable explicit decision when the canonical row is recreated", async picked => {
		const { store, commands } = setup({ rollout: {}, marker: { personalDecision: "choice", personalDecisionPicked: picked }, reads: [{}] });
		await store.saveArticle(save);
		const values = commands.find(c => c.name === "TransactWriteCommand")?.input.TransactItems?.[1]?.Update?.ExpressionAttributeValues;
		expect(values?.[":personalDecision"]).toBe("choice");
		expect(values?.[":personalPickedAt"]).toBe(picked ? STORE_NOW.toISOString() : undefined);
		expect(values?.[":personalInferenceRevision"]).toBeUndefined();
	});
	it("keeps a protected source and uses that source on the second automatic write", async () => {
		const prior = userArticleItem({ provenance });
		const { store, commands } = setup({ prior, writes: { readlist: [() => {
			throw new TransactionCanceledException({ $metadata: {}, message: "protected", CancellationReasons: [{ Code: "None" },
				{ Code: "ConditionalCheckFailed", Item: { provenance: { M: { kind: { S: "client" } } } } }] });
		}] } });
		await store.saveArticle({ ...save, provenance: { kind: "import" }, saveTrigger: "automatic" });
		const tx = commands.filter(c => c.name === "TransactWriteCommand").at(-1)?.input.TransactItems;
		expect(tx?.[1]?.Update?.UpdateExpression).not.toContain("provenance = :provenance");
		expect(tx?.[1]?.Update?.ExpressionAttributeValues?.[":personalInferenceRevision"]).toBe("via-v1");
	});
	it.each([cancelled(0), cancelled(2), cancelled(1, "TransactionConflict")])("decides again on a racing marker, rollout or transaction", async fail => {
		const { store, commands } = setup({ writes: { readlist: [fail] } });
		await store.saveArticle(save);
		expect(commands.filter(c => c.name === "TransactWriteCommand")).toHaveLength(2);
	});
	it("retries only a changed row after losing the canonical condition", async () => {
		const { store, commands } = setup({ reads: [{}, { Item: userArticleItem() }], writes: { readlist: [cancelled(1)] } });
		await store.saveArticle(save);
		expect(commands.filter(c => c.name === "TransactWriteCommand")).toHaveLength(2);
	});
	it.each([{}, pilot])("includes the daily counter once on creation and skips it on a re-save with rollout %j", async rollout => {
		const dailySaveCharge = { rule: { limit: 2, windowSeconds: 86_400 }, windowStartSeconds: 86_400, retryAfterSeconds: 3600 };
		const { store, commands } = setup({ rollout, reads: [{}] });
		await store.saveArticle({ ...save, dailySaveCharge });
		await store.saveArticle({ ...save, dailySaveCharge });
		const transactions = commands.filter(command => command.name === "TransactWriteCommand");
		expect(transactions.map(command => command.input.TransactItems?.filter(item => item.Update?.TableName === "rate-limits").length)).toEqual([1, 0]);
	});
	it("stops after repeated changes", async () => {
		await expect(setup({ writes: { default: cancelled(2) } }).store.saveArticle(save)).rejects.toThrow("during each save");
	});
	it.each([new Error("offline"), new TransactionCanceledException({ $metadata: {}, message: "capacity" })])("propagates unrelated storage failures", async error => {
		await expect(setup({ writes: { default: () => { throw error; } } }).store.saveArticle(save)).rejects.toBe(error);
	});
	it.each([
		{ url: URL, item: { removedAt: { S: STORE_NOW.toISOString() } } },
		{ url: "https://uploads.readplace.invalid/abc", item: { privateReleaseClaim: { S: "deleting" } } },
	])("refuses a queued request after deletion or private release", async ({ url, item }) => {
		await expect(setup({ writes: { default: cancelled(0, "ConditionalCheckFailed", item.removedAt ? { removedAt: item.removedAt } : { privateReleaseClaim: item.privateReleaseClaim }) } }).store.saveArticle({ ...save, url, requestedAt: STORE_NOW })).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
	});
	it("reads the latest marker, including when the row has gone, and falls back to a legacy row", async () => {
		for (const [marker, prior, expected] of [
			[{ personalDecision: "removed", personalDecisionPicked: false }, {}, "removed"],
			[{}, { personalDecision: "legacy" }, "legacy"], [{}, {}, null],
		] as const) {
			const { store } = setup({ marker, prior: userArticleItem(prior) });
			expect(await store.readPersonalDecision({ userId: USER, url: URL })).toBe(expected);
		}
	});
	it.each([
		{ marker: undefined, expected: null },
		{ marker: { personalDecision: "removed", personalDecisionPicked: false }, expected: "removed" },
	])("checks the private bookmark and hashed decision marker for a 1,025-byte key, returning $expected", async ({ marker, expected }) => {
		const key = "example.com/".padEnd(1025, "a");
		const { store, commands } = setup({ marker });

		expect(await store.readPersonalDecision({ userId: USER, url: `https://${key}` })).toBe(expected);
		expect(commands.map(command => command.input.Key)).toEqual([{ userId: USER, url: bookmarkKey(USER, `https://${key}`) }, canonicalRemovalKey(USER, key)]);
	});
	it("still reads a legacy decision when the normalized key is exactly 1,024 bytes", async () => {
		const key = "example.com/".padEnd(1024, "a");
		const { store, commands } = setup({ prior: userArticleItem({ url: key, personalDecision: "legacy" }) });

		expect(await store.readPersonalDecision({ userId: USER, url: `https://${key}` })).toBe("legacy");
		expect(commands.at(-1)?.input).toMatchObject({ Key: { userId: USER, url: key }, ConsistentRead: true });
	});
	it("adopts an inferred pick without moving the unread position", async () => {
		const { store, commands } = setup({ prior: { ...pickedRow, status: "unread" } });
		expect(await store.changePersonalPick({ userId: USER, url: URL, picked: true, request })).toBe("updated");
		const update = commands.at(-1)?.input.TransactItems?.[1]?.Update;
		expect(update?.UpdateExpression).toContain("REMOVE personalInferenceRevision");
		expect(update?.ExpressionAttributeValues?.[":order"]).toBe(`${OPERATION_SAVED_AT.toISOString()}#${ROUTE_ID}`);
	});
	it.each([
		{ rollout: pilot, explicit: false },
		{ rollout: {}, explicit: true },
	])("assigns bulk saves to the active revision while preserving legacy first picks", async ({ rollout, explicit }) => {
		const { store, commands } = setup({ rollout });
		await store.saveArticle({ ...save, bulkSave: true, personalPick: request });
		const updates = commands.flatMap(c => c.input.TransactItems ?? []);
		expect(updates.some(item => item.Update?.UpdateExpression?.includes("personalDecisionPicked = :on"))).toBe(explicit);
	});
	it.each([
		{ prior: userArticleItem(), current: true },
		{ prior: userArticleItem({ savedAt: "2099" }), current: false },
		{ prior: userArticleItem({ readAt: "2099" }), current: false },
		{ prior: userArticleItem({ readAt: "2020" }), current: true },
	])("applies an observed keep-position gesture only while its save and read are current", async ({ prior, current }) => {
		const { store, commands } = setup({ rollout: {}, prior, writes: { readlist: [cancelled(1, "ConditionalCheckFailed", { savedAt: { S: String(prior.savedAt) } })] } });
		await store.saveArticleKeepingPosition({ ...save, personalPick: { ...request, observedDecision: null } });
		const txs = commands.filter(c => c.name === "TransactWriteCommand");
		expect(txs.length).toBe(current ? 2 : 1);
	});
	it("preserves a newer marker while applying the accepted content write", async () => {
		const prior = { ...pickedRow, provenance, personalDecision: "newer" };
		const marker = { personalDecision: "newer", personalDecisionPicked: true };
		const { store, commands } = setup({ prior, marker });
		await store.saveArticle(save);
		const values = commands.find(c => c.name === "TransactWriteCommand")?.input.TransactItems?.[1]?.Update?.ExpressionAttributeValues;
		expect(values?.[":nullType"]).toBeUndefined();
		expect(await store.changePersonalPick({ userId: USER, url: URL, picked: false,
			request: { ...request, observedDecision: "newer" } })).toBe("updated");
	});
	it("retries a transient conflict on an explicit gesture", async () => {
		expect(await setup({ writes: { readlist: [cancelled(0, "TransactionConflict")] } }).store.changePersonalPick({
			userId: USER, url: URL, picked: true, request })).toBe("updated");
	});
	it.each([
		{ index: 0, expected: true },
		{ index: 1, expected: false },
	])("keeps a legacy decision across deletion and re-evaluates concurrent writes", async ({ index, expected }) => {
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: userArticleItem({ personalDecision: "choice" }) } },
			QueryCommand: { default: { Items: [articleItem()] } }, TransactWriteCommand: { readlist: [cancelled(index)] } });
		expect(await initStore(client).deleteArticle(ReaderArticleHashId.from(URL), USER)).toBe(expected);
		const values = commands.find(c => c.name === "TransactWriteCommand")?.input.TransactItems?.[1]?.Update?.ExpressionAttributeValues;
		expect(values).toMatchObject({ ":choice": "choice", ":on": false });
	});
	it("bounds retries on concurrent deletions", async () => {
		const { client } = createFakeClient({ GetCommand: { default: { Item: userArticleItem() } }, QueryCommand: { default: { Items: [articleItem()] } },
			TransactWriteCommand: { default: cancelled(0) } });
		await expect(initStore(client).deleteArticle(ReaderArticleHashId.from(URL), USER)).rejects.toThrow("each delete attempt");
	});
	it.each([
		{ destination: userArticleItem(), source: userArticleItem(), writes: 1, result: "already-there" },
		{ destination: undefined, source: undefined, writes: 1, result: "not-in-source" },
		{ destination: { userId: USER, url: RESOURCE_ID, bookmarkTarget: "example.com/elsewhere" }, source: undefined, writes: 1, result: "not-in-source" },
		{ destination: undefined, source: userArticleItem(), writes: 8, result: "unstable" },
	])("does not overwrite a concurrently recreated article during a move", async ({ destination, source, writes, result }) => {
		let first = true;
		const { client, commands } = createFakeClient({ TransactWriteCommand: { default: cancelled(0) },
			GetCommand: { default: query => {
				if (first) { first = false; return { Item: userArticleItem() }; }
				return { Item: query.Key?.userId === USER ? destination : source };
			} } });
		const moved = initStore(client).assignSavedArticleToReadlist({ from: ReadlistSlugSchema.parse("work"), readlist: DEFAULT_READLIST_SLUG, url: URL, userId: USER, savedAt: STORE_NOW });
		if (result === "unstable") await expect(moved).rejects.toThrow("changed during the move");
		else expect(await moved).toEqual({ outcome: result });
		expect(commands.filter(c => c.name === "TransactWriteCommand")).toHaveLength(writes);
	});
	it("includes the canonical decision in both filing lookup forms", async () => {
		const { client } = createFakeClient({ BatchGetCommand: { default: { Responses: { "user-articles": [userArticleItem({ personalDecision: "removed" })] } } } });
		const store = initStore(client);
		expect(await store.listUserSavesForUrl({ userId: USER, url: URL })).toEqual([{ personalDecision: "removed" }]);
		expect((await store.listUserSavesForUrls({ userId: USER, urls: [URL], readlists: [DEFAULT_READLIST_SLUG] })).get(URL)).toEqual([{ personalDecision: "removed" }]);
	});

	it.each([undefined, null])("preserves rollout ownership unless a later save observed the current decision", async observedDecision => {
		const prior = { ...pickedRow, personalInferenceRevision: "via-v1" };
		const { store, commands } = setup({ prior });
		await store.saveArticle({ ...save, personalPick: { ...request, observedDecision } });
		const claimed = commands.some(c => c.input.TransactItems?.some(write => write.Update?.UpdateExpression?.includes("REMOVE personalInferenceRevision")));
		expect(claimed).toBe(observedDecision === null);
	});

	it.each([
		{ source: provenance, savedAt: "2001", personalInferenceRevision: undefined, applies: true },
		{ source: { kind: "import" }, savedAt: "2001", personalInferenceRevision: undefined, applies: false },
		{ source: provenance, savedAt: "2099", personalInferenceRevision: undefined, applies: false },
		{ source: provenance, savedAt: "2001", personalInferenceRevision: "v1", applies: false },
	])("a later read preserves an earlier explicit tap only against its qualifying stored save", async ({ source, savedAt, personalInferenceRevision, applies }) => {
		const prior = userArticleItem({ savedAt, provenance: source, personalInferenceRevision, status: "read", readAt: "2099-01-01T00:00:00.000Z" });
		const { store, commands } = setup({ rollout: {}, prior, writes: { readlist: [cancelled(1, "ConditionalCheckFailed", { savedAt: { S: savedAt } })] } });
		await store.saveArticle({ ...save, personalPick: request });
		const txs = commands.filter(c => c.name === "TransactWriteCommand");
		expect(txs).toHaveLength(applies ? 2 : 1);
		if (applies) expect(txs[1]?.input.TransactItems?.[1]?.Update?.ConditionExpression).toContain("provenance = :storedSource");
	});

});

describe("initDynamoDbSavedArticleStore newsletter senders", () => {
	const WORK = ReadlistSlugSchema.parse("work");
	const SENDER = "news@example.com";
	const emailProvenance: SaveProvenance = { kind: "email", senderEmail: SENDER };
	const save = (overrides: { provenance?: SaveProvenance } = {}) => ({
		userId: USER,
		url: URL,
		metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 250 },
		estimatedReadTime: TWO_MINUTES,
		provenance: emailProvenance,
		savedAt: OPERATION_SAVED_AT,
		saveTrigger: "manual" as const,
		...overrides,
	});
	const senderStamps = (commands: CapturedCommand[]) =>
		commands.filter((c) => c.name === "UpdateCommand" && c.input.UpdateExpression === "ADD emailSenders :sender");
	const readBack = (userRow: Record<string, unknown> = userArticleItem()) => ({
		GetCommand: { readlist: [{ Item: articleItem() }, { Item: userRow }] },
	});

	it("adds the sender to the row an email save targeted, conditional on the row existing", async () => {
		const { client, commands } = createFakeClient(readBack());

		await initStore(client).saveArticle(save());

		const stamps = senderStamps(commands);
		expect(stamps).toHaveLength(1);
		expect(stamps[0]?.input.TableName).toBe("user-articles");
		expect(stamps[0]?.input.Key).toEqual({ userId: USER, url: RESOURCE_ID });
		expect(stamps[0]?.input.ConditionExpression).toBe("attribute_exists(savedAt)");
		expect(stamps[0]?.input.ExpressionAttributeValues).toEqual({ ":sender": new Set([SENDER]) });
	});

	it("adds the sender after an email save whose own write lost its condition", async () => {
		const { client, commands } = createFakeClient({
			...readBack(),
			UpdateCommand: {
				default: (input) => {
					if (input.TableName === "user-articles" && input.UpdateExpression?.startsWith("SET savedAt")) {
						throw new ConditionalCheckFailedException({ $metadata: {}, message: "newer row" });
					}
					return {};
				},
			},
		});

		const { wroteUserArticle } = await initStore(client).saveArticleKeepingPosition(save());

		expect(wroteUserArticle).toBe(false);
		expect(senderStamps(commands).map((c) => c.input.Key)).toEqual([{ userId: USER, url: RESOURCE_ID }]);
	});

	it("adds the sender to the readlist row an email readlist save targeted", async () => {
		const { client, commands } = createFakeClient({
			GetCommand: { default: (input) => ({ Item: input.TableName === "articles" ? articleItem() : userArticleItem() }) },
		});
		const { saveTrigger: _saveTrigger, ...params } = save();

		await initStore(client).saveReadlistArticle({ ...params, readlist: WORK });

		expect(senderStamps(commands).map((c) => c.input.Key)).toEqual([{ userId: WORK_PARTITION, url: RESOURCE_ID }]);
	});

	it.each([
		["a non-email save", { kind: "client", clientName: "chrome" } satisfies SaveProvenance],
		["an email save with no sender", { kind: "email", senderEmail: "" } satisfies SaveProvenance],
	])("adds no sender for %s", async (_name, provenance) => {
		const { client, commands } = createFakeClient(readBack());

		await initStore(client).saveArticle(save({ provenance }));

		expect(senderStamps(commands)).toEqual([]);
	});

	it("reads the senders as a sorted array", async () => {
		const { client } = createFakeClient(readBack(userArticleItem({ emailSenders: new Set(["z@example.com", "a@example.com"]) })));

		const { saved } = await initStore(client).saveArticle(save());

		expect(saved.emailSenders).toEqual(["a@example.com", "z@example.com"]);
	});

	it.each([
		["absent", userArticleItem()],
		["empty", userArticleItem({ emailSenders: new Set() })],
	])("leaves the senders out when the row's set is %s", async (_name, userRow) => {
		const { client } = createFakeClient(readBack(userRow));

		const { saved } = await initStore(client).saveArticle(save());

		expect("emailSenders" in saved).toBe(false);
	});

	it("records a sender on the All row only for the default readlist", async () => {
		const { client, commands } = createFakeClient();

		await initStore(client).recordEmailSender({ userId: USER, url: URL, readlist: DEFAULT_READLIST_SLUG, senderEmail: SENDER });

		expect(commands.map((c) => [c.name, c.input.Key, c.input.UpdateExpression, c.input.ConditionExpression, c.input.ExpressionAttributeValues])).toEqual([
			["UpdateCommand", { userId: USER, url: RESOURCE_ID }, "ADD emailSenders :sender", "attribute_exists(savedAt)", { ":sender": new Set([SENDER]) }],
		]);
	});

	it("records a sender on the All row and the readlist copy", async () => {
		const { client, commands } = createFakeClient();

		await initStore(client).recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });

		expect(senderStamps(commands).map((c) => c.input.Key)).toEqual([
			{ userId: USER, url: RESOURCE_ID },
			{ userId: WORK_PARTITION, url: RESOURCE_ID },
		]);
	});

	it("records nothing for an empty sender", async () => {
		const { client, commands } = createFakeClient();

		await initStore(client).recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: "" });

		expect(commands).toEqual([]);
	});

	it("treats a missing row as nothing to record", async () => {
		const { client } = createFakeClient({
			UpdateCommand: { default: () => { throw new ConditionalCheckFailedException({ $metadata: {}, message: "no row" }); } },
		});

		await initStore(client).recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });
	});

	const filing = {
		userId: USER,
		readlist: WORK,
		url: URL,
		savedAt: OPERATION_SAVED_AT,
		provenance: emailProvenance,
		requestedAt: OPERATION_SAVED_AT,
		landsAs: { status: "unread" as const },
	};
	const cancelled = (codes: string[]) => () => {
		throw new TransactionCanceledException({ message: "cancelled", $metadata: {}, CancellationReasons: codes.map((Code) => ({ Code })) });
	};

	it("adds the sender to the readlist row an email filing landed, before bumping the global row", async () => {
		const { client, commands } = createFakeClient();

		expect(await initStore(client).fileIntoLiveReadlist(filing)).toEqual({ outcome: "filed" });

		const updates = commands.filter((c) => c.name === "UpdateCommand");
		expect(updates.map((c) => [c.input.TableName, c.input.Key])).toEqual([
			["user-articles", { userId: WORK_PARTITION, url: RESOURCE_ID }],
			["articles", { url: RESOURCE_ID }],
		]);
		expect(updates[0]?.input.UpdateExpression).toBe("ADD emailSenders :sender");
	});

	it("adds the sender to the readlist row a newer write already holds", async () => {
		const { client, commands } = createFakeClient({ TransactWriteCommand: { default: cancelled(["None", "None", "ConditionalCheckFailed"]) } });

		expect(await initStore(client).fileIntoLiveReadlist(filing)).toEqual({ outcome: "newer-row-won" });

		expect(senderStamps(commands).map((c) => c.input.Key)).toEqual([{ userId: WORK_PARTITION, url: RESOURCE_ID }]);
	});

	it.each([
		["a filing whose readlist is gone", { TransactWriteCommand: { default: cancelled(["ConditionalCheckFailed", "None", "None"]) } }, filing],
		["a non-email filing", {}, { ...filing, provenance: { kind: "client", clientName: "chrome" } satisfies SaveProvenance }],
	])("adds no sender for %s", async (_name, responses, params) => {
		const { client, commands } = createFakeClient(responses);

		await initStore(client).fileIntoLiveReadlist(params);

		expect(senderStamps(commands)).toEqual([]);
	});

	const assignment = { userId: USER, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: OPERATION_SAVED_AT };
	const putConflict = { TransactWriteCommand: { default: cancelledWith(PASSED, PASSED, FAILED) } };

	it("carries the source row's senders onto a new readlist copy", async () => {
		const senders = new Set([SENDER, "other@example.com"]);
		const { client, commands } = createFakeClient({ GetCommand: { default: { Item: userArticleItem({ emailSenders: senders }) } } });

		expect(await initStore(client).assignSavedArticleToReadlist(assignment)).toEqual({ outcome: "assigned" });

		const put = copyPut(commands);
		assert(put, "the copy must be written with a Put");
		expect(put.Item?.emailSenders).toEqual(senders);
		expect(senderStamps(commands)).toEqual([]);
	});

	it("merges the source row's senders into a readlist copy that already exists", async () => {
		const senders = new Set([SENDER]);
		const { client, commands } = createFakeClient({ ...putConflict, GetCommand: { default: { Item: userArticleItem({ emailSenders: senders }) } } });

		expect(await initStore(client).assignSavedArticleToReadlist(assignment)).toEqual({ outcome: "already-there" });

		const stamps = senderStamps(commands);
		expect(stamps.map((c) => [c.input.Key, c.input.ConditionExpression, c.input.ExpressionAttributeValues])).toEqual([
			[{ userId: WORK_PARTITION, url: RESOURCE_ID }, "attribute_exists(savedAt)", { ":sender": senders }],
		]);
	});

	it("merges nothing into an existing copy when the source row has no senders", async () => {
		const { client, commands } = createFakeClient({ ...putConflict, GetCommand: { default: { Item: userArticleItem() } } });

		expect(await initStore(client).assignSavedArticleToReadlist(assignment)).toEqual({ outcome: "already-there" });

		expect(senderStamps(commands)).toEqual([]);
	});
});
