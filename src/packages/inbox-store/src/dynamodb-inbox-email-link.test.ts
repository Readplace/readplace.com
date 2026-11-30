import assert from "node:assert/strict";
import {
	EmailLinkOrdinalSchema,
	LinkSweepIdSchema,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
} from "@packages/domain/inbox";
import { ReadlistPurposeVersionSchema, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
} from "@packages/storage-client";
import { initDynamoDbInboxEmailLink } from "./dynamodb-inbox-email-link";

type SendFn = DynamoDBDocumentClient["send"];

function createFakeClient(
	impl: (input: unknown) => unknown,
): Partial<DynamoDBDocumentClient> {
	return {
		send: (async (input: unknown) => impl(input)) as unknown as SendFn,
	};
}

interface RecordedCommand {
	name: string;
	input: Record<string, unknown>;
}

/** Records commands by SDK class name and replays a sequence of query pages,
 * each carrying its rows and the LastEvaluatedKey that drives the next page
 * (omitted on the final page). Queries past the last page replay it. */
function createPaginatedClient(
	pages: {
		rows: Record<string, unknown>[];
		lastEvaluatedKey?: Record<string, unknown>;
	}[],
): { client: DynamoDBDocumentClient; commands: RecordedCommand[] } {
	const commands: RecordedCommand[] = [];
	let queryCount = 0;
	const client = {
		send: (async (command: {
			constructor: { name: string };
			input: Record<string, unknown>;
		}) => {
			const name = command.constructor.name;
			commands.push({ name, input: command.input });
			if (name === "QueryCommand") {
				const page = pages[Math.min(queryCount, pages.length - 1)];
				queryCount += 1;
				return {
					Items: page.rows,
					Count: page.rows.length,
					LastEvaluatedKey: page.lastEvaluatedKey,
				};
			}
			return {};
		}) as SendFn,
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

function linkRow(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		userLinkGroup: GROUP,
		ordinal: "0000",
		userId: USER,
		receivedAtMessageId: RAM,
		url: "https://a.test",
		status: "pending",
		...overrides,
	};
}

interface CapturedCommand {
	input: {
		Item?: Record<string, unknown>;
		Key?: Record<string, unknown>;
		KeyConditionExpression?: string;
		ConditionExpression?: string;
		UpdateExpression?: string;
		ScanIndexForward?: boolean;
		ConsistentRead?: boolean;
		ExpressionAttributeValues?: Record<string, unknown>;
		ExpressionAttributeNames?: Record<string, string>;
	};
}

const TABLE = "test-inbox-email-links";
const USER = UserIdSchema.parse("user-1");
const RAM = "2026-06-23T00:00:00.000Z#<m-1@example.com>";
const GROUP = `${USER}#${RAM}`;
const ORDINAL = EmailLinkOrdinalSchema.parse("0003");
const WORK = ReadlistSlugSchema.parse("a1b2c3d4");

function conditionalCheckFailed(): ConditionalCheckFailedException {
	return new ConditionalCheckFailedException({
		$metadata: {},
		message: "exists",
	});
}

function store(impl: (input: unknown) => unknown) {
	return initDynamoDbInboxEmailLink({
		client: createFakeClient(impl) as DynamoDBDocumentClient,
		tableName: TABLE,
	});
}

describe("initDynamoDbInboxEmailLink", () => {
	describe("putLink", () => {
		it("conditionally puts a pending row keyed for idempotency, omitting preview fields", async () => {
			let captured: CapturedCommand | undefined;
			const result = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				url: "https://example.com/post",
				resolvedUrl: undefined,
				status: "pending",
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				failureReason: undefined,
				skipReason: undefined,
				anchorText: undefined,
			});

			expect(result).toBe("stored");
			expect(captured?.input.ConditionExpression).toBe(
				"attribute_not_exists(ordinal)",
			);
			expect(captured?.input.Item?.userLinkGroup).toBe(GROUP);
			expect(captured?.input.Item?.ordinal).toBe("0003");
			expect(captured?.input.Item?.url).toBe("https://example.com/post");
			expect(captured?.input.Item?.status).toBe("pending");
			expect(captured?.input.Item).not.toHaveProperty("title");
		});

		it("puts a skipped row carrying its skip reason", async () => {
			let captured: CapturedCommand | undefined;
			const result = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				url: "https://news.example.com/unsub?token=send-1",
				resolvedUrl: undefined,
				status: "skipped",
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				failureReason: undefined,
				skipReason: "list-unsubscribe",
				anchorText: undefined,
			});

			expect(result).toBe("stored");
			expect(captured?.input.Item?.status).toBe("skipped");
			expect(captured?.input.Item?.skipReason).toBe("list-unsubscribe");
		});

		it("writes the link's anchor text when it has one", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				url: "https://example.com/post",
				resolvedUrl: undefined,
				status: "pending",
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				failureReason: undefined,
				skipReason: undefined,
				anchorText: "Ship small PRs",
			});

			expect(captured?.input.Item?.anchorText).toBe("Ship small PRs");
		});

		it("writes no anchor text column when the link has none", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				url: "https://example.com/post",
				resolvedUrl: undefined,
				status: "pending",
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				failureReason: undefined,
				skipReason: undefined,
				anchorText: undefined,
			});

			expect(captured?.input.Item).not.toHaveProperty("anchorText");
		});

		it("returns duplicate when the conditional put fails on an existing row", async () => {
			const result = await store(() => {
				throw conditionalCheckFailed();
			}).putLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				url: "https://example.com/post",
				resolvedUrl: undefined,
				status: "pending",
				title: undefined,
				excerpt: undefined,
				siteName: undefined,
				imageUrl: undefined,
				failureReason: undefined,
				skipReason: undefined,
				anchorText: undefined,
			});

			expect(result).toBe("duplicate");
		});

		it("rethrows errors that are not conditional-check failures", async () => {
			await expect(
				store(() => {
					throw new Error("throttled");
				}).putLink({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					url: "https://example.com/post",
					resolvedUrl: undefined,
					status: "pending",
					title: undefined,
					excerpt: undefined,
					siteName: undefined,
					imageUrl: undefined,
					failureReason: undefined,
					skipReason: undefined,
					anchorText: undefined,
				}),
			).rejects.toThrow("throttled");
		});
	});

	describe("setLinkOutcome", () => {
		it("sets the crawled preview fields including a lead image", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).setLinkOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				outcome: {
					status: "crawled",
					title: "T",
					excerpt: "E",
					siteName: "S",
					imageUrl: "https://cdn.test/x.jpg",
					resolvedUrl: "https://destination.test/the-actual-article",
				},
			});

			expect(captured?.input.Key).toEqual({
				userLinkGroup: GROUP,
				ordinal: "0003",
			});
			expect(captured?.input.ConditionExpression).toBe(
				"attribute_exists(ordinal) AND attribute_not_exists(attemptGeneration)",
			);
			expect(captured?.input.UpdateExpression).toContain(
				"#imageUrl = :imageUrl",
			);
			expect(captured?.input.UpdateExpression).toContain(
				"#resolvedUrl = :resolvedUrl",
			);
			expect(captured?.input.UpdateExpression).toContain(
				"REMOVE #failureReason",
			);
			expect(captured?.input.ExpressionAttributeValues?.[":status"]).toBe(
				"crawled",
			);
			expect(captured?.input.ExpressionAttributeValues?.[":imageUrl"]).toBe(
				"https://cdn.test/x.jpg",
			);
			expect(captured?.input.ExpressionAttributeValues?.[":resolvedUrl"]).toBe(
				"https://destination.test/the-actual-article",
			);
		});

		it("removes the image attribute when a crawl yields no lead image", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).setLinkOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				outcome: {
					status: "crawled",
					title: "T",
					excerpt: "E",
					siteName: "S",
					imageUrl: undefined,
					resolvedUrl: undefined,
				},
			});

			expect(captured?.input.UpdateExpression).toContain(
				"REMOVE #failureReason, #skipReason, #imageUrl, #resolvedUrl",
			);
			expect(captured?.input.ExpressionAttributeValues).not.toHaveProperty(
				":imageUrl",
			);
			expect(captured?.input.ExpressionAttributeValues).not.toHaveProperty(
				":resolvedUrl",
			);
		});

		it("sets the failure reason and removes preview fields on a failed outcome", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).setLinkOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				outcome: { status: "failed", failureReason: "unsafe-url", resolvedUrl: undefined },
			});

			expect(captured?.input.ConditionExpression).toBe(
				"attribute_exists(ordinal) AND attribute_not_exists(attemptGeneration)",
			);
			expect(captured?.input.UpdateExpression).toBe(
				"SET #status = :status, #failureReason = :failureReason REMOVE #title, #excerpt, #siteName, #imageUrl, #skipReason, #resolvedUrl",
			);
			expect(captured?.input.ExpressionAttributeValues).toEqual({
				":status": "failed",
				":failureReason": "unsafe-url",
			});
		});

		it("keeps the destination a failed preview reached after a tracker redirect", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).setLinkOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				outcome: {
					status: "failed",
					failureReason: "blocked",
					resolvedUrl: "https://www.telegraph.test/news/the-actual-article",
				},
			});

			expect(captured?.input.ConditionExpression).toBe(
				"attribute_exists(ordinal) AND attribute_not_exists(attemptGeneration)",
			);
			expect(captured?.input.UpdateExpression).toBe(
				"SET #status = :status, #failureReason = :failureReason, #resolvedUrl = :resolvedUrl REMOVE #title, #excerpt, #siteName, #imageUrl, #skipReason",
			);
			expect(captured?.input.ExpressionAttributeValues).toEqual({
				":status": "failed",
				":failureReason": "blocked",
				":resolvedUrl": "https://www.telegraph.test/news/the-actual-article",
			});
		});
	});

	describe("failPendingLink", () => {
		it("guards the failure write on the row still being pending", async () => {
			let captured: CapturedCommand | undefined;

			const result = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).failPendingLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				failureReason: "preview-retries-exhausted",
			});

			expect(result).toBe("failed");
			expect(captured?.input.Key).toEqual({
				userLinkGroup: GROUP,
				ordinal: ORDINAL,
			});
			expect(captured?.input.ConditionExpression).toBe(
				"attribute_exists(ordinal) AND #status = :pending AND attribute_not_exists(attemptGeneration)",
			);
			expect(captured?.input.UpdateExpression).toBe(
				"SET #status = :status, #failureReason = :failureReason REMOVE #title, #excerpt, #siteName, #imageUrl, #resolvedUrl, #skipReason",
			);
			expect(captured?.input.ExpressionAttributeValues).toEqual({
				":status": "failed",
				":failureReason": "preview-retries-exhausted",
				":pending": "pending",
			});
		});

		it("reports already-terminal when the row is no longer pending", async () => {
			const result = await store(() => {
				throw conditionalCheckFailed();
			}).failPendingLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
				failureReason: "preview-retries-exhausted",
			});

			expect(result).toBe("already-terminal");
		});

		it("rethrows errors that are not conditional-check failures", async () => {
			await expect(
				store(() => {
					throw new Error("throttled");
				}).failPendingLink({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					failureReason: "preview-retries-exhausted",
				}),
			).rejects.toThrow("throttled");
		});
	});

	describe("rescueSkippedLink", () => {
		it("moves the link to pending only while it is skipped", async () => {
			let captured: CapturedCommand | undefined;

			const result = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).rescueSkippedLink({ userId: USER, receivedAtMessageId: RAM, ordinal: ORDINAL });

			expect(result).toBe("rescued");
			expect(captured?.input).toEqual({
				TableName: TABLE,
				Key: { userLinkGroup: GROUP, ordinal: ORDINAL },
				ConditionExpression: "#status = :skipped",
				UpdateExpression: "SET #status = :pending REMOVE #skipReason",
				ExpressionAttributeNames: { "#status": "status", "#skipReason": "skipReason" },
				ExpressionAttributeValues: { ":skipped": "skipped", ":pending": "pending" },
			});
		});

		it("reports not-skipped when the link already left the skipped state", async () => {
			const result = await store(() => {
				throw conditionalCheckFailed();
			}).rescueSkippedLink({ userId: USER, receivedAtMessageId: RAM, ordinal: ORDINAL });

			expect(result).toBe("not-skipped");
		});
	});

	describe("addEligibleArticle", () => {
		it("adds one to the eligible count only on a meta row with selected readlists", async () => {
			let captured: CapturedCommand | undefined;

			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).addEligibleArticle({ userId: USER, receivedAtMessageId: RAM });

			expect(captured?.input).toEqual({
				TableName: TABLE,
				Key: { userLinkGroup: GROUP, ordinal: "meta" },
				ConditionExpression: "attribute_exists(selectedReadlists)",
				UpdateExpression: "ADD eligibleArticleCount :one",
				ExpressionAttributeValues: { ":one": 1 },
			});
		});

		it("does nothing when the email has no selected readlists", async () => {
			await expect(
				store(() => {
					throw conditionalCheckFailed();
				}).addEligibleArticle({ userId: USER, receivedAtMessageId: RAM }),
			).resolves.toBeUndefined();
		});
	});

	describe("mergeReadlistOutcomeFit", () => {
		const kept = { ordinal: EmailLinkOrdinalSchema.parse("0000"), verdict: "keep" as const, reason: "On topic" };
		const entry = { ordinal: ORDINAL, verdict: "drop" as const, reason: "Off topic" };
		const outcomeRow = (readlistOutcome: Record<string, unknown>) => ({
			userLinkGroup: GROUP,
			ordinal: `readlist#${WORK}`,
			userId: USER,
			receivedAtMessageId: RAM,
			readlistOutcome,
		});
		const filtered = { readlist: WORK, readlistLabel: "Work", decision: "filtered", fit: [kept] };

		function storeReading(row: Record<string, unknown> | undefined, onUpdate: (cmd: CapturedCommand) => unknown = () => ({})) {
			const commands: CapturedCommand[] = [];
			const merge = store((cmd) => {
				commands.push(cmd as CapturedCommand);
				if (commands.length === 1) return { Item: row };
				return onUpdate(cmd as CapturedCommand);
			});
			return { merge, commands };
		}

		it("appends the entry while the decision and its size are unchanged", async () => {
			const { merge, commands } = storeReading(outcomeRow(filtered));

			const result = await merge.mergeReadlistOutcomeFit({ userId: USER, receivedAtMessageId: RAM, readlist: WORK, entry });

			expect(result).toBe("merged");
			expect(commands[0]?.input).toEqual({
				TableName: TABLE,
				Key: { userLinkGroup: GROUP, ordinal: `readlist#${WORK}` },
				ConsistentRead: true,
			});
			expect(commands[1]?.input).toEqual({
				TableName: TABLE,
				Key: { userLinkGroup: GROUP, ordinal: `readlist#${WORK}` },
				ConditionExpression: "readlistOutcome.decision = :filtered AND size(readlistOutcome.fit) = :size",
				UpdateExpression: "SET readlistOutcome.fit = list_append(readlistOutcome.fit, :entry)",
				ExpressionAttributeValues: { ":filtered": "filtered", ":size": 1, ":entry": [entry] },
			});
		});

		it("updates the reserved outcome row for the continuation", async () => {
			const { merge, commands } = storeReading(outcomeRow({ ...filtered, startIndex: 300 }));
			expect(await merge.mergeReadlistOutcomeFit({
				userId: USER, receivedAtMessageId: RAM, readlist: WORK, entry, startIndex: 300,
			})).toBe("merged");
			expect(commands.map(({ input }) => input.Key?.ordinal)).toEqual([`readlist#${WORK}#300`, `readlist#${WORK}#300`]);
		});

		it("keeps an existing entry for the same link", async () => {
			const { merge, commands } = storeReading(outcomeRow({ ...filtered, fit: [kept, { ...entry, verdict: "keep" }] }));

			expect(
				await merge.mergeReadlistOutcomeFit({ userId: USER, receivedAtMessageId: RAM, readlist: WORK, entry }),
			).toBe("already-decided");
			expect(commands).toHaveLength(1);
		});

		it("reports not-filtered for a missing or non-filtered decision", async () => {
			expect(
				await storeReading(undefined).merge.mergeReadlistOutcomeFit({ userId: USER, receivedAtMessageId: RAM, readlist: WORK, entry }),
			).toBe("not-filtered");
			expect(
				await storeReading(outcomeRow({ ...filtered, decision: "failed", fit: [] })).merge.mergeReadlistOutcomeFit({
					userId: USER,
					receivedAtMessageId: RAM,
					readlist: WORK,
					entry,
				}),
			).toBe("not-filtered");
		});

		it("throws when the decision changed between the read and the write", async () => {
			const { merge } = storeReading(outcomeRow(filtered), () => {
				throw conditionalCheckFailed();
			});

			await expect(
				merge.mergeReadlistOutcomeFit({ userId: USER, receivedAtMessageId: RAM, readlist: WORK, entry }),
			).rejects.toThrow(ConditionalCheckFailedException);
		});
	});

	describe("putLinksMeta", () => {
		it("upserts the truncated meta item under the reserved sort key", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLinksMeta({
				userId: USER,
				receivedAtMessageId: RAM,
				meta: {
					truncated: true,
					extractionFailed: false,
				},
			});

			expect(captured?.input.Key).toEqual({
				userLinkGroup: GROUP,
				ordinal: "meta",
			});
			expect(captured?.input.UpdateExpression).toContain(
				"truncated = :truncated",
			);
			expect(captured?.input.UpdateExpression).toContain(
				"extractionFailed = :extractionFailed",
			);
			expect(captured?.input.UpdateExpression).toContain("userId = :userId");
			expect(captured?.input.UpdateExpression).toContain(
				"receivedAtMessageId = :receivedAtMessageId",
			);
			expect(captured?.input.ExpressionAttributeValues).toEqual({
				":userId": USER,
				":receivedAtMessageId": RAM,
				":truncated": true,
				":extractionFailed": false,
			});
		});

		it("writes the barrier unconditionally so a later success overwrites a give-up marker", async () => {
			let captured: CapturedCommand | undefined;
			await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).putLinksMeta({
				userId: USER,
				receivedAtMessageId: RAM,
				meta: {
					truncated: false,
					extractionFailed: false,
				},
			});

			expect(captured?.input.ConditionExpression).toBeUndefined();
		});

	});

	it("advances an extraction window once and marks its dispatch independently", async () => {
		const { client, commands } = createPaginatedClient([{ rows: [] }]);
		const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });
		const key = { userId: USER, receivedAtMessageId: RAM };
		await store.putLinksMeta({ ...key, meta: {
			truncated: true, extractionFailed: false, eligibleArticleCount: 299, extractionWindow: { start: 0, end: 300 },
		} });
		await store.putLinksMeta({ ...key, meta: {
			truncated: false, extractionFailed: false, eligibleArticleCount: 1, extractionWindow: { start: 300, end: 301 },
		} });
		await store.markWindowDispatched({ ...key, end: 301 });
		expect(commands[0].input.ConditionExpression).toBe("attribute_not_exists(extractionWindow)");
		expect(commands[1].input.ConditionExpression).toBe("extractionWindow.#end = :start");
		expect(commands[1].input.UpdateExpression).toContain("eligibleArticleCount + :eligible");
		expect(commands[2].input.ConditionExpression).toBe("extractionWindow.#end = :end");
	});

	it("reads the extraction window and its outcomes across query pages", async () => {
		const { client, commands } = createPaginatedClient([
			{ rows: [linkRow()], lastEvaluatedKey: { ordinal: "0000" } },
			{ rows: [{ userLinkGroup: GROUP, ordinal: "meta", userId: USER, receivedAtMessageId: RAM,
				truncated: false, extractionWindow: { start: 300, end: 301 }, dispatchedThrough: 301,
				selectedReadlists: [{ readlist: WORK, label: "Work", qualification: "preferences" }],
			}] },
		]);
		const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });
		const { meta } = await store.listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(meta).toMatchObject({ extractionWindow: { start: 300, end: 301 }, dispatchedThrough: 301 });
		expect(meta?.selectedReadlists?.[0]?.qualification).toBe("preferences");
		expect(commands[1].input.ExclusiveStartKey).toEqual({ ordinal: "0000" });
	});

	describe("markLinksExtractionFailed", () => {
		it("writes the give-up barrier only when no barrier exists yet", async () => {
			let captured: CapturedCommand | undefined;
			const result = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {};
			}).markLinksExtractionFailed({ userId: USER, receivedAtMessageId: RAM });

			expect(result).toBe("stored");
			expect(captured?.input.ConditionExpression).toContain(
				"attribute_not_exists(ordinal)",
			);
			expect(captured?.input.Item?.ordinal).toBe("meta");
			expect(captured?.input.Item?.extractionFailed).toBe(true);
			expect(captured?.input.Item?.truncated).toBe(false);
		});

		it("reports superseded when a completed extraction already wrote its barrier", async () => {
			const result = await store(() => {
				throw new ConditionalCheckFailedException({
					message: "exists",
					$metadata: {},
				});
			}).markLinksExtractionFailed({ userId: USER, receivedAtMessageId: RAM });

			expect(result).toBe("superseded");
		});

		it("rethrows a failure that is not the barrier-already-present condition", async () => {
			await expect(
				store(() => {
					throw new Error("dynamo unavailable");
				}).markLinksExtractionFailed({
					userId: USER,
					receivedAtMessageId: RAM,
				}),
			).rejects.toThrow("dynamo unavailable");
		});
	});

	describe("listLinksByEmail", () => {
		it("reads back a link's anchor text", async () => {
			const { links } = await store(() => ({
				Items: [linkRow({ anchorText: "Ship small PRs" })],
			})).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });

			expect(links[0]?.anchorText).toBe("Ship small PRs");
		});

		it("reads the current Gmail selection barrier after a successful extraction replaces a failed attempt", async () => {
			const current = { userLinkGroup: GROUP, ordinal: "meta", userId: USER, receivedAtMessageId: RAM, truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 1, savesHeld: false };
			const stale = { userLinkGroup: GROUP, ordinal: "meta", userId: USER, receivedAtMessageId: RAM, truncated: false, extractionFailed: true };
			const { links, meta } = await store((command) => {
				const captured = command as CapturedCommand;
				return { Items: [linkRow(), captured.input.ConsistentRead ? current : stale] };
			}).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
			expect(links).toHaveLength(1);
			expect(meta?.extractionFailed).toBe(false);
			expect(meta?.selectedReadlists).toEqual([{ readlist: WORK, label: "Work" }]);
		});

		it("queries the partition ascending and splits the meta item out of the links", async () => {
			let captured: CapturedCommand | undefined;
			const { links, meta } = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {
					Items: [
						{
							userLinkGroup: GROUP,
							ordinal: "0000",
							userId: USER,
							receivedAtMessageId: RAM,
							url: "https://a.test",
							resolvedUrl: "https://destination.test/a",
							status: "crawled",
							title: "A",
							excerpt: "ae",
							siteName: "A site",
							imageUrl: "https://cdn.test/a.jpg",
						},
						{
							userLinkGroup: GROUP,
							ordinal: "0001",
							userId: USER,
							receivedAtMessageId: RAM,
							url: "https://b.test",
							status: "pending",
						},
						{
							userLinkGroup: GROUP,
							ordinal: "meta",
							userId: USER,
							receivedAtMessageId: RAM,
							truncated: true,
						},
					],
					Count: 3,
				};
			}).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });

			expect(captured?.input.KeyConditionExpression).toBe(
				"userLinkGroup = :pk",
			);
			expect(captured?.input.ExpressionAttributeValues?.[":pk"]).toBe(GROUP);
			expect(captured?.input.ScanIndexForward).toBe(true);
			expect(links.map((l) => l.ordinal)).toEqual(["0000", "0001"]);
			expect(links[0].title).toBe("A");
			expect(links[0].resolvedUrl).toBe("https://destination.test/a");
			expect(links[1].status).toBe("pending");
			expect(links[1].resolvedUrl).toBeUndefined();
			// A row written before the give-up marker existed carries no such column;
			// its absence means the extraction that wrote it succeeded.
			expect(meta).toEqual({
				truncated: true,
				extractionFailed: false,
			});
		});

		it("reads a give-up barrier back as a failed extraction", async () => {
			const { meta } = await store(() => ({
				Items: [
					{
						userLinkGroup: GROUP,
						ordinal: "meta",
						userId: USER,
						receivedAtMessageId: RAM,
						truncated: false,
						extractionFailed: true,
					},
				],
				Count: 1,
			})).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });

			expect(meta).toEqual({
				truncated: false,
				extractionFailed: true,
			});
		});

		it("reads a skipped row back with its skip reason", async () => {
			const { links } = await store(() => ({
				Items: [
					{
						userLinkGroup: GROUP,
						ordinal: "0000",
						userId: USER,
						receivedAtMessageId: RAM,
						url: "https://news.example.com/unsub",
						status: "skipped",
						skipReason: "list-unsubscribe",
					},
				],
				Count: 1,
			})).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });

			expect(links.map((l) => [l.status, l.skipReason])).toEqual([
				["skipped", "list-unsubscribe"],
			]);
		});

		it("returns no meta when the partition holds only link rows", async () => {
			const { links, meta } = await store(() => ({
				Items: [
					{
						userLinkGroup: GROUP,
						ordinal: "0000",
						userId: USER,
						receivedAtMessageId: RAM,
						url: "https://a.test",
						status: "pending",
					},
				],
				Count: 1,
			})).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });

			expect(links).toHaveLength(1);
			expect(meta).toBeUndefined();
		});
	});

	describe("getLink", () => {
		it("gets a single link by its composite key", async () => {
			let captured: CapturedCommand | undefined;
			const found = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {
					Item: {
						userLinkGroup: GROUP,
						ordinal: "0003",
						userId: USER,
						receivedAtMessageId: RAM,
						url: "https://example.com/post",
						status: "crawled",
						title: "Title",
						excerpt: "Excerpt",
						siteName: "Site",
					},
				};
			}).getLink({ userId: USER, receivedAtMessageId: RAM, ordinal: ORDINAL });

			expect(captured?.input.Key).toEqual({
				userLinkGroup: GROUP,
				ordinal: "0003",
			});
			assert(found, "expected the link to be returned");
			expect(found.title).toBe("Title");
			expect(found.imageUrl).toBeUndefined();
		});

		it("returns undefined for an unknown link", async () => {
			const found = await store(() => ({})).getLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
			});

			expect(found).toBeUndefined();
		});
	});

	describe("findLinksMeta", () => {
		it("gets the email's meta item by its reserved sort key", async () => {
			let captured: CapturedCommand | undefined;
			const meta = await store((cmd) => {
				captured = cmd as CapturedCommand;
				return {
					Item: {
						userLinkGroup: GROUP,
						ordinal: "meta",
						userId: USER,
						receivedAtMessageId: RAM,
						truncated: false,
						savesHeld: false,
					},
				};
			}).findLinksMeta({ userId: USER, receivedAtMessageId: RAM });

			expect(captured?.input.Key).toEqual({ userLinkGroup: GROUP, ordinal: "meta" });
			expect(meta).toEqual({ truncated: false, extractionFailed: false, savesHeld: false });
		});

		it("returns undefined when extraction never wrote a meta item", async () => {
			const meta = await store(() => ({})).findLinksMeta({ userId: USER, receivedAtMessageId: RAM });

			expect(meta).toBeUndefined();
		});
	});

	describe("deleteAllLinksByUserId for one email", () => {
		it("queries the email's partition and deletes every link row and the meta row", async () => {
			const { client, commands } = createPaginatedClient([
				{
					rows: [
						linkRow({ ordinal: "0000" }),
						linkRow({ ordinal: "0001", url: "https://b.test" }),
						{
							userLinkGroup: GROUP,
							ordinal: "meta",
							userId: USER,
							receivedAtMessageId: RAM,
							truncated: true,
						},
					],
				},
			]);
			const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			await store.deleteAllLinksByUserId(USER, [RAM]);

			const query = commands.find((c) => c.name === "QueryCommand");
			expect(query?.input.KeyConditionExpression).toBe("userLinkGroup = :g");
			expect(query?.input.ExpressionAttributeValues).toEqual({ ":g": GROUP });
			const deletes = commands.filter((c) => c.name === "DeleteCommand");
			expect(deletes.map((c) => c.input.Key)).toEqual([
				{ userLinkGroup: GROUP, ordinal: "0000" },
				{ userLinkGroup: GROUP, ordinal: "0001" },
				{ userLinkGroup: GROUP, ordinal: "meta" },
			]);
		});

		it("paginates the partition, feeding each page's key back as ExclusiveStartKey", async () => {
			const { client, commands } = createPaginatedClient([
				{
					rows: [linkRow({ ordinal: "0000" })],
					lastEvaluatedKey: { userLinkGroup: GROUP, ordinal: "0000" },
				},
				{ rows: [linkRow({ ordinal: "0001" })] },
			]);
			const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			await store.deleteAllLinksByUserId(USER, [RAM]);

			const queries = commands.filter((c) => c.name === "QueryCommand");
			expect(queries).toHaveLength(2);
			expect(queries[1]?.input.ExclusiveStartKey).toEqual({
				userLinkGroup: GROUP,
				ordinal: "0000",
			});
			expect(commands.filter((c) => c.name === "DeleteCommand")).toHaveLength(
				2,
			);
		});
	});

	describe("deleteAllLinksByUserId", () => {
		it("deletes the links of every provided email id", async () => {
			const ramA = "2026-06-23T00:00:00.000Z#<a@x>";
			const ramB = "2026-06-24T00:00:00.000Z#<b@x>";
			const { client, commands } = createPaginatedClient([
				{ rows: [linkRow({ ordinal: "0000" })] },
			]);
			const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			await store.deleteAllLinksByUserId(USER, [ramA, ramB]);

			const queries = commands.filter((c) => c.name === "QueryCommand");
			expect(queries.map((q) => q.input.ExpressionAttributeValues)).toEqual([
				{ ":g": `${USER}#${ramA}` },
				{ ":g": `${USER}#${ramB}` },
			]);
			// One page (hence one delete) replayed per email id.
			expect(commands.filter((c) => c.name === "DeleteCommand")).toHaveLength(
				2,
			);
		});

		it("issues no query or delete when the id list is empty", async () => {
			const { client, commands } = createPaginatedClient([{ rows: [] }]);
			const store = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			await store.deleteAllLinksByUserId(USER, []);

			expect(commands).toHaveLength(0);
		});
	});
});

describe("Gmail readlist outcomes", () => {
	const outcome = {
		readlist: WORK,
		readlistLabel: "Work",
		decision: "filtered" as const,
		fit: [
			{ ordinal: ORDINAL, verdict: "drop" as const, reason: "Outside this list" },
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), verdict: "unsure" as const, reason: "Could go either way" },
		],
		purposeVersion: ReadlistPurposeVersionSchema.parse("0123456789ab"),
		engine: "deepseek-flash",
		model: "deepseek-v4-flash",
	};
	it("conditionally inserts a reserved result row and retains the first terminal outcome", async () => {
		let captured: CapturedCommand | undefined;
		const result = await store((command) => {
			captured = command as CapturedCommand;
			return {};
		}).putReadlistOutcome({ userId: USER, receivedAtMessageId: RAM, outcome });
		expect(result).toBe("stored");
		expect(captured?.input).toEqual({
			TableName: TABLE,
			Item: {
				userLinkGroup: GROUP,
				ordinal: `readlist#${WORK}`,
				userId: USER,
				receivedAtMessageId: RAM,
				readlistOutcome: outcome,
			},
			ConditionExpression:
				"attribute_not_exists(ordinal) OR readlistOutcome.decision = :failed",
			ExpressionAttributeValues: { ":failed": "failed" },
		});
		expect(
			await store(() => {
				throw new ConditionalCheckFailedException({
					message: "duplicate",
					$metadata: {},
				});
			}).putReadlistOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				outcome,
			}),
		).toBe("duplicate");
		await expect(
			store(() => {
				throw new Error("unavailable");
			}).putReadlistOutcome({
				userId: USER,
				receivedAtMessageId: RAM,
				outcome,
			}),
		).rejects.toThrow("unavailable");
	});
	it("stores a continuation in its own outcome row", async () => {
		const { client, commands } = createPaginatedClient([{ rows: [] }]);
		const linkStore = initDynamoDbInboxEmailLink({ client, tableName: TABLE });
		const result = await linkStore.putReadlistOutcome({ userId: USER, receivedAtMessageId: RAM, outcome: { ...outcome, startIndex: 300 } });
		expect(result).toBe("stored");
		expect(commands[0].input.Item).toMatchObject({ ordinal: `readlist#${WORK}#300` });
	});

	it("writes no purpose version, engine or model key when the outcome has none", async () => {
		let captured: CapturedCommand | undefined;
		await store((command) => {
			captured = command as CapturedCommand;
			return {};
		}).putReadlistOutcome({
			userId: USER,
			receivedAtMessageId: RAM,
			outcome: {
				readlist: WORK,
				readlistLabel: "Work",
				decision: "no-purpose",
				fit: [],
				purposeVersion: undefined,
				engine: undefined,
				model: undefined,
			},
		});
		expect(captured?.input.Item).toStrictEqual({
			userLinkGroup: GROUP,
			ordinal: `readlist#${WORK}`,
			userId: USER,
			receivedAtMessageId: RAM,
			readlistOutcome: {
				readlist: WORK,
				readlistLabel: "Work",
				decision: "no-purpose",
				fit: [],
			},
		});
	});
	it("loads result rows beside links and the preserved destination snapshot", async () => {
		const { client } = createPaginatedClient([
			{
				rows: [
					linkRow(),
					{
						userLinkGroup: GROUP,
						ordinal: "meta",
						userId: USER,
						receivedAtMessageId: RAM,
						truncated: false,
						extractionFailed: false,
						selectedReadlists: [{ readlist: WORK, label: "Work" }],
					},
					{
						userLinkGroup: GROUP,
						ordinal: `readlist#${WORK}`,
						userId: USER,
						receivedAtMessageId: RAM,
						readlistOutcome: outcome,
					},
				],
			},
		]);
		const result = await initDynamoDbInboxEmailLink({
			client,
			tableName: TABLE,
		}).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM });
		expect(result.links.map(({ ordinal }) => ordinal)).toEqual(["0000"]);
		expect(result.meta).toEqual({
			truncated: false,
			extractionFailed: false,
			selectedReadlists: [{ readlist: WORK, label: "Work" }],
			readlistOutcomes: [outcome],
		});
	});
	it("persists the first extraction snapshot without overwriting it on retry", async () => {
		let captured: CapturedCommand | undefined;
		await store((command) => {
			captured = command as CapturedCommand;
			return {};
		}).putLinksMeta({
			userId: USER,
			receivedAtMessageId: RAM,
			meta: {
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [{ readlist: WORK, label: "Work" }],
			},
		});
		expect(captured?.input.UpdateExpression).toBe(
			"SET userId = :userId, receivedAtMessageId = :receivedAtMessageId, truncated = :truncated, extractionFailed = :extractionFailed, selectedReadlists = if_not_exists(selectedReadlists, :selectedReadlists)",
		);
		expect(
			captured?.input.ExpressionAttributeValues?.[":selectedReadlists"],
		).toEqual([{ readlist: WORK, label: "Work" }]);
	});
	it("deletes result rows together with email links during account cleanup", async () => {
		const { client, commands } = createPaginatedClient([
			{
				rows: [
					{
						userLinkGroup: GROUP,
						ordinal: `readlist#${WORK}`,
						userId: USER,
						receivedAtMessageId: RAM,
						readlistOutcome: outcome,
					},
				],
			},
		]);
		await initDynamoDbInboxEmailLink({
			client,
			tableName: TABLE,
		}).deleteAllLinksByUserId(USER, [RAM]);
		expect(
			commands
				.filter(({ name }) => name === "DeleteCommand")
				.map(({ input }) => input.Key),
		).toEqual([{ userLinkGroup: GROUP, ordinal: `readlist#${WORK}` }]);
	});
});

it("preserves Gmail eligibility and held-save state on the extraction barrier", async () => {
	let captured: CapturedCommand | undefined;
	await store((command) => { captured = command as CapturedCommand; return {}; }).putLinksMeta({ userId: USER, receivedAtMessageId: RAM, meta: { truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 0, savesHeld: true } });
	expect(captured?.input.UpdateExpression).toContain("eligibleArticleCount = if_not_exists(eligibleArticleCount, :eligible)");
	expect(captured?.input.UpdateExpression).toContain("savesHeld = if_not_exists(savesHeld, :savesHeld)");
	expect(captured?.input.ExpressionAttributeValues?.[":eligible"]).toBe(0);
	expect(captured?.input.ExpressionAttributeValues?.[":savesHeld"]).toBe(true);
	const { client } = createPaginatedClient([{ rows: [{ userLinkGroup: GROUP, ordinal: "meta", userId: USER, receivedAtMessageId: RAM, truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 0, savesHeld: true }] }]);
	expect((await initDynamoDbInboxEmailLink({ client, tableName: TABLE }).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual({ truncated: false, extractionFailed: false, selectedReadlists: [{ readlist: WORK, label: "Work" }], eligibleArticleCount: 0, savesHeld: true, readlistOutcomes: [] });
});

it("writes where a Gmail issue went once, so a redelivery cannot rewrite it", async () => {
	let captured: CapturedCommand | undefined;
	const issueSave = { readlists: [{ readlist: WORK, label: "Work" }], held: false };
	await store((command) => { captured = command as CapturedCommand; return {}; }).putLinksMeta({ userId: USER, receivedAtMessageId: RAM, meta: { truncated: false, extractionFailed: false, issueSave } });
	expect(captured?.input.UpdateExpression).toBe(
		"SET userId = :userId, receivedAtMessageId = :receivedAtMessageId, truncated = :truncated, extractionFailed = :extractionFailed, issueSave = if_not_exists(issueSave, :issueSave)",
	);
	expect(captured?.input.ExpressionAttributeValues?.[":issueSave"]).toEqual(issueSave);
});

it("loads where a Gmail issue went from the extraction barrier", async () => {
	const issueSave = { readlists: [{ readlist: WORK, label: "Work" }], held: true };
	const { client } = createPaginatedClient([{ rows: [{ userLinkGroup: GROUP, ordinal: "meta", userId: USER, receivedAtMessageId: RAM, truncated: false, extractionFailed: false, issueSave }] }]);
	expect((await initDynamoDbInboxEmailLink({ client, tableName: TABLE }).listLinksByEmail({ userId: USER, receivedAtMessageId: RAM })).meta).toEqual({ truncated: false, extractionFailed: false, issueSave });
});

describe("demand preview attempts", () => {
	const ATTEMPT_ID = PreviewAttemptIdSchema.parse("6f1c2b8e-3a4d-4e5f-9a0b-1c2d3e4f5a6b");
	const SWEEP_ID = LinkSweepIdSchema.parse("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
	const generation = (value: number) => PreviewAttemptGenerationSchema.parse(value);
	const attemptColumns = {
		attemptGeneration: 1,
		attemptId: ATTEMPT_ID,
		attemptSweepId: SWEEP_ID,
		attemptState: "settled",
		attemptClaimedAt: "2026-11-29T00:00:00.000Z",
		attemptLeaseUntil: "2026-11-29T03:00:00.000Z",
		attemptSettledAt: "2026-11-29T00:05:00.000Z",
		attemptOutcome: "blocked",
	};

	function capturing(respond: () => unknown = () => ({})) {
		const captured: CapturedCommand[] = [];
		const links = store((cmd) => {
			captured.push(cmd as CapturedCommand);
			return respond();
		});
		return { links, captured };
	}

	const failingCondition = () => {
		throw conditionalCheckFailed();
	};

	describe("reading the attempt columns", () => {
		it("reads a row written before demand attempts existed as having no attempt", async () => {
			const found = await store(() => ({ Item: linkRow({ status: "failed", failureReason: "blocked" }) })).getLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
			});

			expect(found?.previewAttempt).toBeUndefined();
			expect(found?.status).toBe("failed");
		});

		it("reads a settled attempt back from its columns", async () => {
			const found = await store(() => ({ Item: linkRow({ status: "failed", ...attemptColumns }) })).getLink({
				userId: USER,
				receivedAtMessageId: RAM,
				ordinal: ORDINAL,
			});

			expect(found?.previewAttempt).toEqual({
				generation: 1,
				attemptId: ATTEMPT_ID,
				sweepId: SWEEP_ID,
				state: "settled",
				claimedAt: "2026-11-29T00:00:00.000Z",
				leaseUntil: "2026-11-29T03:00:00.000Z",
				settledAt: "2026-11-29T00:05:00.000Z",
				outcome: "blocked",
			});
		});

		it("refuses an attempt generation without the rest of its attempt", async () => {
			await expect(
				store(() => ({ Item: linkRow({ attemptGeneration: 1 }) })).getLink({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
				}),
			).rejects.toThrow("preview attempt missing id");
		});
	});

	describe("setLinkOutcome fence", () => {
		it("reports stored when the import generation still holds the row", async () => {
			const { links } = capturing();

			expect(
				await links.setLinkOutcome({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					outcome: { status: "crawled", title: "T", excerpt: "E", siteName: "S", imageUrl: undefined, resolvedUrl: undefined },
				}),
			).toBe("stored");
			expect(
				await links.setLinkOutcome({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					outcome: { status: "failed", failureReason: "blocked", resolvedUrl: undefined },
				}),
			).toBe("stored");
		});

		it("reports superseded when a demand attempt took the row or the row is gone", async () => {
			const links = store(failingCondition);

			expect(
				await links.setLinkOutcome({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					outcome: { status: "crawled", title: "T", excerpt: "E", siteName: "S", imageUrl: undefined, resolvedUrl: undefined },
				}),
			).toBe("superseded");
			expect(
				await links.setLinkOutcome({
					userId: USER,
					receivedAtMessageId: RAM,
					ordinal: ORDINAL,
					outcome: { status: "failed", failureReason: "blocked", resolvedUrl: undefined },
				}),
			).toBe("superseded");
		});
	});

	describe("listLinksPage", () => {
		it("queries the first page of link rows only, probing one row past the limit", async () => {
			const { client, commands } = createPaginatedClient([{ rows: [linkRow(), linkRow({ ordinal: "0001" })] }]);
			const links = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			const page = await links.listLinksPage({ userId: USER, receivedAtMessageId: RAM, after: undefined, limit: 2 });

			expect(page.links.map((link) => link.ordinal)).toEqual(["0000", "0001"]);
			expect(page.next).toBeUndefined();
			expect(commands[0].input).toMatchObject({
				ConsistentRead: true,
				KeyConditionExpression: "userLinkGroup = :pk AND ordinal < :meta",
				ExpressionAttributeValues: { ":pk": GROUP, ":meta": "meta" },
				ScanIndexForward: true,
				Limit: 3,
			});
			expect(commands[0].input.ExclusiveStartKey).toBeUndefined();
		});

		it("starts after the cursor and names the last returned ordinal when more rows remain", async () => {
			const { client, commands } = createPaginatedClient([
				{
					rows: [linkRow({ ordinal: "0004" }), linkRow({ ordinal: "0005" })],
					lastEvaluatedKey: { userLinkGroup: GROUP, ordinal: "0005" },
				},
			]);
			const links = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			const page = await links.listLinksPage({ userId: USER, receivedAtMessageId: RAM, after: ORDINAL, limit: 1 });

			expect(page.links.map((link) => link.ordinal)).toEqual(["0004"]);
			expect(page.next).toBe("0004");
			expect(commands[0].input.ExclusiveStartKey).toEqual({ userLinkGroup: GROUP, ordinal: "0003" });
		});

		it("names the last returned ordinal when DynamoDB stops a page short of the limit", async () => {
			const { client } = createPaginatedClient([
				{ rows: [linkRow({ ordinal: "0004" })], lastEvaluatedKey: { userLinkGroup: GROUP, ordinal: "0004" } },
			]);
			const links = initDynamoDbInboxEmailLink({ client, tableName: TABLE });

			const page = await links.listLinksPage({ userId: USER, receivedAtMessageId: RAM, after: ORDINAL, limit: 25 });

			expect(page).toMatchObject({ next: "0004" });
			expect(page.links).toHaveLength(1);
		});
	});

	describe("claimLinkPreviewAttempt", () => {
		const claim = {
			userId: USER,
			receivedAtMessageId: RAM,
			ordinal: ORDINAL,
			expectedStatus: "failed" as const,
			sweepId: SWEEP_ID,
			attemptId: ATTEMPT_ID,
			claimedAt: "2026-11-29T00:00:00.000Z",
			leaseUntil: "2026-11-29T03:00:00.000Z",
			cooldownCutoff: "2026-11-28T00:00:00.000Z",
		};

		it("claims a row still on the import generation as generation one", async () => {
			const { links, captured } = capturing();

			const result = await links.claimLinkPreviewAttempt({ ...claim, expectedGeneration: generation(0) });

			expect(result).toEqual({ kind: "claimed", generation: 1 });
			expect(captured[0].input.Key).toEqual({ userLinkGroup: GROUP, ordinal: ORDINAL });
			expect(captured[0].input.ConditionExpression).toContain("attribute_exists(ordinal)");
			expect(captured[0].input.ConditionExpression).toContain("#status = :expectedStatus");
			expect(captured[0].input.ConditionExpression).toContain("attribute_not_exists(attemptGeneration)");
			expect(captured[0].input.ConditionExpression).toContain("attemptState = :inFlight AND attemptLeaseUntil < :claimedAt");
			expect(captured[0].input.ConditionExpression).toContain("attemptState = :settled AND attemptSettledAt < :cooldownCutoff");
			expect(captured[0].input.UpdateExpression).toContain("SET attemptGeneration = :generation");
			expect(captured[0].input.UpdateExpression).toContain("attemptState = :inFlight");
			expect(captured[0].input.UpdateExpression).toContain("REMOVE attemptSettledAt, attemptOutcome");
			expect(captured[0].input.ExpressionAttributeValues).toMatchObject({
				":expectedStatus": "failed",
				":generation": 1,
				":attemptId": ATTEMPT_ID,
				":sweepId": SWEEP_ID,
				":claimedAt": claim.claimedAt,
				":leaseUntil": claim.leaseUntil,
				":cooldownCutoff": claim.cooldownCutoff,
			});
			expect(captured[0].input.ExpressionAttributeValues).not.toHaveProperty(":expectedGeneration");
		});

		it("claims the next generation over an earlier demand attempt", async () => {
			const { links, captured } = capturing();

			const result = await links.claimLinkPreviewAttempt({ ...claim, expectedGeneration: generation(2) });

			expect(result).toEqual({ kind: "claimed", generation: 3 });
			expect(captured[0].input.ConditionExpression).toContain("attemptGeneration = :expectedGeneration");
			expect(captured[0].input.ConditionExpression).not.toContain("attribute_not_exists(attemptGeneration)");
			expect(captured[0].input.ExpressionAttributeValues).toMatchObject({ ":expectedGeneration": 2, ":generation": 3 });
		});

		it("reports lost when another claim, a live lease, the cooldown or a deleted row fails the condition", async () => {
			expect(await store(failingCondition).claimLinkPreviewAttempt({ ...claim, expectedGeneration: generation(0) })).toEqual({
				kind: "lost",
			});
		});
	});

	describe("startLinkPreviewAttempt", () => {
		const attempt = { userId: USER, receivedAtMessageId: RAM, ordinal: ORDINAL, generation: generation(1), attemptId: ATTEMPT_ID };

		it("starts the in-flight attempt for one message, letting only that message's redelivery start it again", async () => {
			const { links, captured } = capturing();

			const result = await links.startLinkPreviewAttempt({ attempt, messageId: "msg-1", startedAt: "2026-11-29T00:01:00.000Z" });

			expect(result).toBe("started");
			expect(captured[0].input.ConditionExpression).toContain("attemptId = :attemptId AND attemptState = :inFlight");
			expect(captured[0].input.ConditionExpression).toContain("attribute_not_exists(attemptStartedBy) OR attemptStartedBy = :messageId");
			expect(captured[0].input.ExpressionAttributeValues).toMatchObject({ ":generation": 1, ":messageId": "msg-1" });
		});

		it("reports taken when another message started it, or the attempt moved on", async () => {
			expect(await store(failingCondition).startLinkPreviewAttempt({ attempt, messageId: "msg-2", startedAt: "2026-11-29T00:01:00.000Z" })).toBe("taken");
		});
	});

	describe("settleLinkPreviewAttempt", () => {
		const attempt = { userId: USER, receivedAtMessageId: RAM, ordinal: ORDINAL, generation: generation(1), attemptId: ATTEMPT_ID };
		const settledAt = "2026-11-29T00:05:00.000Z";

		it("stores the preview a resolved attempt fetched, fenced on its own in-flight attempt", async () => {
			const { links, captured } = capturing();

			const result = await links.settleLinkPreviewAttempt({
				attempt,
				settledAt,
				result: {
					kind: "resolved",
					destination: "https://publisher.test/story",
					metadata: { title: "T", excerpt: "E", siteName: "S", imageUrl: "https://cdn.test/x.jpg" },
				},
			});

			expect(result).toBe("settled");
			expect(captured[0].input.ConditionExpression).toBe(
				"attribute_exists(ordinal) AND attemptGeneration = :generation AND attemptId = :attemptId AND attemptState = :inFlight",
			);
			expect(captured[0].input.UpdateExpression).toContain("attemptState = :settled, attemptSettledAt = :settledAt, attemptOutcome = :outcome");
			expect(captured[0].input.UpdateExpression).toContain("#resolvedUrl = :resolvedUrl");
			expect(captured[0].input.UpdateExpression).toContain("#status = :crawled");
			expect(captured[0].input.UpdateExpression).toContain("#imageUrl = :imageUrl");
			expect(captured[0].input.UpdateExpression).toContain("REMOVE #failureReason");
			expect(captured[0].input.ExpressionAttributeNames).toMatchObject({
				"#resolvedUrl": "resolvedUrl",
				"#status": "status",
				"#title": "title",
				"#imageUrl": "imageUrl",
				"#failureReason": "failureReason",
			});
			expect(captured[0].input.ExpressionAttributeValues).toMatchObject({
				":generation": 1,
				":attemptId": ATTEMPT_ID,
				":settledAt": settledAt,
				":outcome": "resolved",
				":resolvedUrl": "https://publisher.test/story",
				":crawled": "crawled",
				":title": "T",
				":imageUrl": "https://cdn.test/x.jpg",
			});
		});

		it("removes the image of a resolved preview that has none and keeps the destination unset", async () => {
			const { links, captured } = capturing();

			await links.settleLinkPreviewAttempt({
				attempt,
				settledAt,
				result: { kind: "resolved", destination: undefined, metadata: { title: "T", excerpt: "E", siteName: "S", imageUrl: undefined } },
			});

			expect(captured[0].input.UpdateExpression).toContain("REMOVE #failureReason, #imageUrl");
			expect(captured[0].input.UpdateExpression).not.toContain("#resolvedUrl");
			expect(captured[0].input.ExpressionAttributeValues).not.toHaveProperty(":imageUrl");
		});

		it("records only the destination of a resolved attempt with no preview", async () => {
			const { links, captured } = capturing();

			await links.settleLinkPreviewAttempt({
				attempt,
				settledAt,
				result: { kind: "resolved", destination: "https://publisher.test/story", metadata: undefined },
			});

			expect(captured[0].input.UpdateExpression).toBe(
				"SET attemptState = :settled, attemptSettledAt = :settledAt, attemptOutcome = :outcome, #resolvedUrl = :resolvedUrl",
			);
			expect(captured[0].input.ExpressionAttributeNames).toEqual({ "#resolvedUrl": "resolvedUrl" });
		});

		it("records an unavailable outcome without touching the status, preview or destination", async () => {
			const { links, captured } = capturing();

			await links.settleLinkPreviewAttempt({ attempt, settledAt, result: { kind: "unavailable", outcome: "blocked" } });

			expect(captured[0].input.UpdateExpression).toBe(
				"SET attemptState = :settled, attemptSettledAt = :settledAt, attemptOutcome = :outcome",
			);
			expect(captured[0].input.ExpressionAttributeNames).toBeUndefined();
			expect(captured[0].input.ExpressionAttributeValues).toMatchObject({ ":outcome": "blocked" });
		});

		it("reports superseded when a newer attempt or a deleted row fails the fence", async () => {
			expect(
				await store(failingCondition).settleLinkPreviewAttempt({ attempt, settledAt, result: { kind: "unavailable", outcome: "blocked" } }),
			).toBe("superseded");
		});
	});
});
