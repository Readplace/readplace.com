import assert from "node:assert/strict";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
} from "@packages/storage-client";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { initDynamoDbArticleCrawl } from "./dynamodb-article-crawl";

type SendFn = DynamoDBDocumentClient["send"];
type RefusedItem = ConstructorParameters<typeof ConditionalCheckFailedException>[0]["Item"];

function createFakeClient(
	impl: (input: unknown) => unknown,
): Partial<DynamoDBDocumentClient> {
	return {
		send: (async (input: unknown) => impl(input)) as unknown as SendFn,
	};
}

function clientReturning(
	item: Record<string, unknown> | undefined,
): DynamoDBDocumentClient {
	return createFakeClient(() => ({ Item: item })) as DynamoDBDocumentClient;
}

const TABLE = "test-table";
const URL = "https://example.com/article";
const FROZEN_NOW = new Date("2026-07-17T10:00:00.000Z");
const now = () => FROZEN_NOW;

describe("initDynamoDbArticleCrawl", () => {
	describe("findArticleCrawlStatuses (batch)", () => {
		interface BatchRequest {
			Keys: { url: string }[];
			ProjectionExpression?: string;
			ExpressionAttributeNames?: Record<string, string>;
		}
		interface Captured {
			commands: { input: { RequestItems?: Record<string, BatchRequest> } }[];
		}

		function batchClient(
			rows: Record<string, unknown>[],
			captured: Captured,
		): DynamoDBDocumentClient {
			return createFakeClient((input) => {
				const command = input as Captured["commands"][number];
				captured.commands.push(command);
				const tableName = Object.keys(command.input.RequestItems ?? {})[0] ?? TABLE;
				return { Responses: { [tableName]: rows }, UnprocessedKeys: {} };
			}) as DynamoDBDocumentClient;
		}

		function requestFor(captured: Captured): BatchRequest {
			const req = captured.commands[0]?.input.RequestItems?.[TABLE];
			assert(req, "a BatchGet must have been issued against the table");
			return req;
		}

		it("issues one BatchGet with normalized, deduped keys and a projection that excludes content", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient([{ url: "example.com/a", crawlStatus: "ready" }], captured);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses([
				"https://example.com/a",
				"https://example.com/a#heading",
			]);

			expect(captured.commands).toHaveLength(1);
			const req = requestFor(captured);
			expect(req.Keys).toEqual([{ url: "example.com/a" }]);
			const projectedNames = Object.values(req.ExpressionAttributeNames ?? {});
			expect(projectedNames).not.toContain("content");
			expect(projectedNames).toEqual(
				expect.arrayContaining(["url", "crawlStatus", "crawlStage"]),
			);
			expect(req.ProjectionExpression).not.toContain("content");
			expect(map.get("https://example.com/a")).toEqual({ status: "ready" });
			expect(map.get("https://example.com/a#heading")).toEqual({ status: "ready" });
		});

		it("keys every input url, mapping a missing row to undefined", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient([{ url: "example.com/present", crawlStatus: "ready" }], captured);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses([
				"https://example.com/present",
				"https://example.com/absent",
			]);

			expect(map.has("https://example.com/absent")).toBe(true);
			expect(map.get("https://example.com/absent")).toBeUndefined();
			expect(map.get("https://example.com/present")).toEqual({ status: "ready" });
		});

		it("carries the resolution-on-view claim stamp through the batch read", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient(
				[{ url: "example.com/a", crawlStatus: "failed", crawlFailureReason: "parse-error", crawlOutcomeRevision: 2, resolutionOnViewClaimedAt: "2026-11-05T11:00:00.000Z" }],
				captured,
			);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses(["https://example.com/a"]);

			expect(map.get("https://example.com/a")).toEqual({
				status: "failed",
				reason: "parse-error",
				outcomeRevision: 2,
				resolutionOnViewClaimedAt: "2026-11-05T11:00:00.000Z",
			});
		});

		it("degrades only the poisoned row (unknown status enum), mapping its siblings", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient(
				[
					{ url: "example.com/good", crawlStatus: "ready" },
					{ url: "example.com/poison", crawlStatus: "not-a-real-status" },
				],
				captured,
			);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses([
				"https://example.com/good",
				"https://example.com/poison",
			]);

			expect(map.get("https://example.com/poison")).toBeUndefined();
			expect(map.get("https://example.com/good")).toEqual({ status: "ready" });
		});

		it("degrades a row that trips a mapper assert (failed without a reason) without throwing the batch", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient(
				[
					{ url: "example.com/ok", crawlStatus: "ready" },
					{ url: "example.com/broken", crawlStatus: "failed" },
				],
				captured,
			);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses([
				"https://example.com/ok",
				"https://example.com/broken",
			]);

			expect(map.get("https://example.com/broken")).toBeUndefined();
			expect(map.get("https://example.com/ok")).toEqual({ status: "ready" });
		});

		it("maps an unparseable input url to undefined and never sends its key", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient([{ url: "example.com/valid", crawlStatus: "pending" }], captured);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses(["https://example.com/valid", "not a url"]);

			expect(map.has("not a url")).toBe(true);
			expect(map.get("not a url")).toBeUndefined();
			expect(map.get("https://example.com/valid")).toEqual({ status: "pending", startedAt: "1970-01-01T00:00:00.000Z" });
			expect(requestFor(captured).Keys).toEqual([{ url: "example.com/valid" }]);
		});

		it("sends no request for empty input", async () => {
			const captured: Captured = { commands: [] };
			const client = batchClient([], captured);
			const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({ client, tableName: TABLE, now });

			const map = await findArticleCrawlStatuses([]);

			expect(map.size).toBe(0);
			expect(captured.commands).toHaveLength(0);
		});
	});

	describe("findArticleCrawlStatus", () => {
		it("returns undefined when no row exists", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning(undefined),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toBeUndefined();
		});

		it("returns undefined for a legacy row that has no crawlStatus attribute", async () => {
			// Legacy rows pre-date the crawl state machine. The crawlStatus column
			// is absent on rows whose content was migrated to S3, and we can't tell
			// from the row alone whether the body exists. Return undefined and let
			// the caller (which can read S3) decide ready vs unavailable.
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({ url: URL }),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toBeUndefined();
		});

		it("returns pending started at the epoch when the row predates the pending timestamps", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({ url: URL, crawlStatus: "pending" }),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "pending", startedAt: "1970-01-01T00:00:00.000Z" });
		});

		it("anchors a pending crawl on crawlStartedAt so a re-save does not restart the estimate", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "pending",
					crawlStartedAt: "2026-11-05T10:00:00.000Z",
					crawlPendingSince: "2026-11-05T10:00:30.000Z",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" });
		});

		it("anchors a pending crawl on crawlPendingSince when a forced recrawl removed crawlStartedAt", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "pending",
					crawlPendingSince: "2026-11-05T10:00:30.000Z",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "pending", startedAt: "2026-11-05T10:00:30.000Z" });
		});

		it("returns pending with stage when crawlStage is recorded", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "pending",
					crawlStage: "crawl-parsed",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "pending", startedAt: "1970-01-01T00:00:00.000Z", stage: "crawl-parsed" });
		});

		it("returns pending with parts when crawlPartCurrent and crawlPartTotal are recorded", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "pending",
					crawlStage: "comprehensive-extracting",
					crawlPartCurrent: 17,
					crawlPartTotal: 150,
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({
				status: "pending",
				startedAt: "1970-01-01T00:00:00.000Z",
				stage: "comprehensive-extracting",
				parts: { current: 17, total: 150 },
			});
		});

		it("omits parts when only one of crawlPartCurrent / crawlPartTotal is present", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "pending",
					crawlStage: "comprehensive-extracting",
					crawlPartCurrent: 17,
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({
				status: "pending",
				startedAt: "1970-01-01T00:00:00.000Z",
				stage: "comprehensive-extracting",
			});
		});

		it("does not surface parts on terminal ready rows", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "ready",
					crawlPartCurrent: 4,
					crawlPartTotal: 4,
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "ready" });
		});

		it("returns ready when crawlStatus=ready", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({ url: URL, crawlStatus: "ready" }),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "ready" });
		});

		it("returns failed with reason when crawlStatus=failed", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "failed",
					crawlFailureReason: "connect timeout",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "failed", reason: "connect timeout", outcomeRevision: 0 });
		});

		it("returns the row's crawl outcome revision with a failed crawl", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "failed",
					crawlFailureReason: "connect timeout",
					crawlOutcomeRevision: 7,
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({ status: "failed", reason: "connect timeout", outcomeRevision: 7 });
		});

		it("carries the resolution-on-view claim stamp of a failed row", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "failed",
					crawlFailureReason: "connect timeout",
					crawlOutcomeRevision: 3,
					resolutionOnViewClaimedAt: "2026-11-05T11:00:00.000Z",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({
				status: "failed",
				reason: "connect timeout",
				outcomeRevision: 3,
				resolutionOnViewClaimedAt: "2026-11-05T11:00:00.000Z",
			});
		});

		it("returns unsupported with reason when crawlStatus=unsupported", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({
					url: URL,
					crawlStatus: "unsupported",
					crawlUnsupportedReason: "non-html content type: application/pdf",
				}),
				tableName: TABLE,
				now,
			});

			const result = await findArticleCrawlStatus(URL);

			expect(result).toEqual({
				status: "unsupported",
				reason: "non-html content type: application/pdf",
			});
		});

		it("throws when crawlStatus=failed is persisted without a crawlFailureReason", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({ url: URL, crawlStatus: "failed" }),
				tableName: TABLE,
				now,
			});

			await expect(findArticleCrawlStatus(URL)).rejects.toThrow("crawlFailureReason");
		});

		it("throws when crawlStatus=unsupported is persisted without a crawlUnsupportedReason", async () => {
			const { findArticleCrawlStatus } = initDynamoDbArticleCrawl({
				client: clientReturning({ url: URL, crawlStatus: "unsupported" }),
				tableName: TABLE,
				now,
			});

			await expect(findArticleCrawlStatus(URL)).rejects.toThrow("crawlUnsupportedReason");
		});
	});

	describe("markCrawlPending", () => {
		it("issues an UpdateItem that sets crawlStatus=pending and stamps crawlPendingSince so the stuck-articles canary's age gate anchors on when this crawl began, with a guard against ready rows", async () => {
			let received: unknown;
			const client = createFakeClient((input) => {
				received = input;
				return {};
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await expect(markCrawlPending({ url: URL, measured: false, meteredLegs: "run" })).resolves.toEqual({ kind: "marked" });

			const command = received as {
				input: {
					UpdateExpression?: string;
					ConditionExpression?: string;
					ExpressionAttributeValues?: Record<string, unknown>;
				};
			};
			expect(command.input.UpdateExpression).toBe(
				"SET crawlStatus = :pending, crawlPendingSince = :pendingSince, fullCrawlRequestedAt = :pendingSince REMOVE meteredLegsDeferredSince",
			);
			expect(command.input.ConditionExpression).toBe(
				"attribute_not_exists(crawlStatus) OR crawlStatus <> :ready",
			);
			expect(command.input.ExpressionAttributeValues?.[":pending"]).toBe(
				"pending",
			);
			expect(command.input.ExpressionAttributeValues?.[":pendingSince"]).toBe(
				FROZEN_NOW.toISOString(),
			);
			expect(command.input.ExpressionAttributeValues?.[":ready"]).toBe("ready");
		});

		it("also records crawlStartedAt once, keeping the first value, when the save is measured", async () => {
			let received: unknown;
			const client = createFakeClient((input) => {
				received = input;
				return {};
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await markCrawlPending({ url: URL, measured: true, meteredLegs: "run" });

			const command = received as {
				input: {
					UpdateExpression?: string;
					ConditionExpression?: string;
					ExpressionAttributeValues?: Record<string, unknown>;
				};
			};
			expect(command.input.UpdateExpression).toBe(
				"SET crawlStatus = :pending, crawlPendingSince = :pendingSince, crawlStartedAt = if_not_exists(crawlStartedAt, :pendingSince), fullCrawlRequestedAt = :pendingSince REMOVE meteredLegsDeferredSince",
			);
			expect(command.input.ConditionExpression).toBe(
				"attribute_not_exists(crawlStatus) OR crawlStatus <> :ready",
			);
			expect(command.input.ExpressionAttributeValues?.[":pendingSince"]).toBe(
				FROZEN_NOW.toISOString(),
			);
		});

		it("stamps meteredLegsDeferredSince once on a deferred save, and only on a row that is new, failed or unsupported", async () => {
			let received: unknown;
			const client = createFakeClient((input) => {
				received = input;
				return {};
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await expect(markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" })).resolves.toEqual({ kind: "marked" });

			const command = received as {
				input: {
					UpdateExpression?: string;
					ConditionExpression?: string;
					ExpressionAttributeValues?: Record<string, unknown>;
				};
			};
			expect(command.input.UpdateExpression).toBe(
				"SET crawlStatus = :pending, crawlPendingSince = :pendingSince, meteredLegsDeferredSince = if_not_exists(meteredLegsDeferredSince, :pendingSince) REMOVE fullCrawlRequestedAt",
			);
			expect(command.input.ConditionExpression).toBe(
				"attribute_not_exists(crawlStatus) OR crawlStatus IN (:failed, :unsupported)",
			);
			expect(command.input.ExpressionAttributeValues).toEqual({
				":pending": "pending",
				":pendingSince": FROZEN_NOW.toISOString(),
				":failed": "failed",
				":unsupported": "unsupported",
			});
		});

		it("keeps the first crawlStartedAt on a measured deferred save", async () => {
			let received: unknown;
			const client = createFakeClient((input) => {
				received = input;
				return {};
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await markCrawlPending({ url: URL, measured: true, meteredLegs: "deferred" });

			const command = received as { input: { UpdateExpression?: string } };
			expect(command.input.UpdateExpression).toBe(
				"SET crawlStatus = :pending, crawlPendingSince = :pendingSince, crawlStartedAt = if_not_exists(crawlStartedAt, :pendingSince), meteredLegsDeferredSince = if_not_exists(meteredLegsDeferredSince, :pendingSince) REMOVE fullCrawlRequestedAt",
			);
		});

		it.each<{ row: string; item: RefusedItem; mark: unknown }>([
			{
				row: "a pending row with the marker",
				item: { crawlStatus: { S: "pending" }, meteredLegsDeferredSince: { S: FROZEN_NOW.toISOString() } },
				mark: { kind: "refused", crawlStatus: "pending", carriedMarker: true },
			},
			{
				row: "a pending row without the marker",
				item: { crawlStatus: { S: "pending" } },
				mark: { kind: "refused", crawlStatus: "pending", carriedMarker: false },
			},
			{
				row: "a ready row without the marker",
				item: { crawlStatus: { S: "ready" } },
				mark: { kind: "refused", crawlStatus: "ready", carriedMarker: false },
			},
		])("leaves $row alone on a deferred save and reports the refusal from the row it read", async ({ item, mark }) => {
			const calls: unknown[] = [];
			const client = createFakeClient((input) => {
				calls.push(input);
				throw new ConditionalCheckFailedException({
					$metadata: {},
					message: "condition failed",
					Item: item,
				});
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await expect(markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" })).resolves.toEqual(mark);
			expect(calls).toHaveLength(1);
			expect(calls[0]).toMatchObject({ input: { ReturnValuesOnConditionCheckFailure: "ALL_OLD" } });
		});

		it("keeps a ready row ready on a run save and clears its parked marker with an unconditional REMOVE", async () => {
			const calls: unknown[] = [];
			const client = createFakeClient((input) => {
				calls.push(input);
				if (calls.length === 1) {
					throw new ConditionalCheckFailedException({
						$metadata: {},
						message: "condition failed",
						Item: { crawlStatus: { S: "ready" }, meteredLegsDeferredSince: { S: FROZEN_NOW.toISOString() } },
					});
				}
				return {};
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await expect(markCrawlPending({ url: URL, measured: false, meteredLegs: "run" })).resolves.toEqual({
				kind: "refused",
				crawlStatus: "ready",
				carriedMarker: true,
			});

			expect(calls).toHaveLength(2);
			expect(calls[0]).toMatchObject({ input: { ReturnValuesOnConditionCheckFailure: "ALL_OLD" } });
			expect(calls[1]).toMatchObject({
				input: {
					TableName: TABLE,
					Key: { url: "example.com/article" },
					UpdateExpression: "REMOVE meteredLegsDeferredSince",
				},
			});
		});

		it("rethrows non-ConditionalCheck errors", async () => {
			const client = createFakeClient(() => {
				throw new Error("throttled");
			});
			const { markCrawlPending } = initDynamoDbArticleCrawl({
				client: client as DynamoDBDocumentClient,
				tableName: TABLE,
				now,
			});

			await expect(markCrawlPending({ url: URL, measured: false, meteredLegs: "run" })).rejects.toThrow("throttled");
		});
	});

	describe("an operator recrawl", () => {
		const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
		type Update = { input: { UpdateExpression: string; ConditionExpression: string; ExpressionAttributeNames?: Record<string, string>; ExpressionAttributeValues: Record<string, unknown> } };
		const refuse = (): never => {
			throw new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });
		};

		function crawlStoreOver(respond: (update: Update, call: number) => unknown) {
			const updates: Update[] = [];
			const client = createFakeClient((input) => {
				const update = input as Update;
				updates.push(update);
				return respond(update, updates.length);
			});
			return { updates, ...initDynamoDbArticleCrawl({ client: client as DynamoDBDocumentClient, tableName: TABLE, now }) };
		}

		it("records the attempt, requests a full crawl and resets the metering ledger without touching a ready row's crawl status", async () => {
			const { updates, startOperatorRecrawl } = crawlStoreOver(() => ({}));

			await startOperatorRecrawl({ url: URL, attemptId: ATTEMPT });

			expect(updates).toHaveLength(1);
			expect(updates[0]?.input.ConditionExpression).toBe("crawlStatus = :ready");
			expect(updates[0]?.input.UpdateExpression).toBe(
				"SET operatorRecrawlAttemptId = :attemptId, operatorRecrawlRequestedAt = :requestedAt, operatorRecrawlOutcome = :pending, fullCrawlRequestedAt = :requestedAt REMOVE operatorRecrawlComparison, operatorRecrawlFailureReason, operatorRecrawlSettledAt, #ledgerResidential, #ledgerResidentialOnView, #ledgerUnlockerFetch, #ledgerUnlockerRender, #ledgerComprehensive, #ledgerContentJudge, meteredLegsDeferredSince",
			);
			expect(updates[0]?.input.ExpressionAttributeNames).toEqual({
				"#ledgerResidential": "ledger_render-residential-per-gb",
				"#ledgerResidentialOnView": "ledger_render-residential-on-view",
				"#ledgerUnlockerFetch": "ledger_render-web-unlocker-fetch",
				"#ledgerUnlockerRender": "ledger_render-web-unlocker-render",
				"#ledgerComprehensive": "ledger_comprehensive",
				"#ledgerContentJudge": "ledger_content-judge",
			});
			expect(updates[0]?.input.ExpressionAttributeValues).toEqual({
				":attemptId": ATTEMPT,
				":requestedAt": FROZEN_NOW.toISOString(),
				":pending": "pending",
				":ready": "ready",
			});
		});

		it("moves a row that is not ready back to pending, stamps crawlPendingSince and clears its failure reason", async () => {
			const { updates, startOperatorRecrawl } = crawlStoreOver((_update, call) => (call === 1 ? refuse() : {}));

			await startOperatorRecrawl({ url: URL, attemptId: ATTEMPT });

			expect(updates).toHaveLength(2);
			expect(updates[1]?.input.ConditionExpression).toBe("attribute_not_exists(crawlStatus) OR crawlStatus <> :ready");
			expect(updates[1]?.input.UpdateExpression).toBe(
				"SET crawlStatus = :pending, crawlPendingSince = :requestedAt, operatorRecrawlAttemptId = :attemptId, operatorRecrawlRequestedAt = :requestedAt, operatorRecrawlOutcome = :pending, fullCrawlRequestedAt = :requestedAt REMOVE crawlFailureReason, crawlUnsupportedReason, crawlStartedAt, operatorRecrawlComparison, operatorRecrawlFailureReason, operatorRecrawlSettledAt, #ledgerResidential, #ledgerResidentialOnView, #ledgerUnlockerFetch, #ledgerUnlockerRender, #ledgerComprehensive, #ledgerContentJudge, meteredLegsDeferredSince",
			);
		});

		it("keeps the row ready when a commit lands between the two writes", async () => {
			const { updates, startOperatorRecrawl } = crawlStoreOver((_update, call) => (call < 3 ? refuse() : {}));

			await startOperatorRecrawl({ url: URL, attemptId: ATTEMPT });

			expect(updates.map((update) => update.input.ConditionExpression)).toEqual([
				"crawlStatus = :ready",
				"attribute_not_exists(crawlStatus) OR crawlStatus <> :ready",
				"crawlStatus = :ready",
			]);
		});

		it("fails loudly when the crawl status changed under every write", async () => {
			const { startOperatorRecrawl } = crawlStoreOver(refuse);

			await expect(startOperatorRecrawl({ url: URL, attemptId: ATTEMPT })).rejects.toThrow("changed under every attempt to start an operator recrawl");
		});

		it("propagates a DynamoDB error that is not a refused condition", async () => {
			const { startOperatorRecrawl } = crawlStoreOver(() => {
				throw new Error("throttled");
			});

			await expect(startOperatorRecrawl({ url: URL, attemptId: ATTEMPT })).rejects.toThrow("throttled");
		});

		it("reads the latest attempt with a consistent read", async () => {
			let received: unknown;
			const client = createFakeClient((input) => {
				received = input;
				return { Item: { url: "example.com/article", operatorRecrawlAttemptId: ATTEMPT, operatorRecrawlRequestedAt: "2026-07-17T09:00:00.000Z", operatorRecrawlOutcome: "failed", operatorRecrawlFailureReason: JSON.stringify({ kind: "not-found", httpStatus: 404 }), operatorRecrawlSettledAt: "2026-07-17T09:01:00.000Z" } };
			});
			const { findOperatorRecrawl } = initDynamoDbArticleCrawl({ client: client as DynamoDBDocumentClient, tableName: TABLE, now });

			expect(await findOperatorRecrawl(URL)).toEqual({
				attemptId: ATTEMPT,
				requestedAt: "2026-07-17T09:00:00.000Z",
				outcome: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: "2026-07-17T09:01:00.000Z" },
			});
			expect((received as { input: { ConsistentRead?: boolean } }).input.ConsistentRead).toBe(true);
		});

		it("finds no attempt on a row no operator has recrawled, or on a missing row", async () => {
			const recrawled = initDynamoDbArticleCrawl({ client: clientReturning({ url: "example.com/article" }), tableName: TABLE, now });
			const missing = initDynamoDbArticleCrawl({ client: clientReturning(undefined), tableName: TABLE, now });

			expect(await recrawled.findOperatorRecrawl(URL)).toBeUndefined();
			expect(await missing.findOperatorRecrawl(URL)).toBeUndefined();
		});

		it("settles a dispatch failure only on the attempt that is still pending", async () => {
			const { updates, failOperatorRecrawlDispatch } = crawlStoreOver(() => ({}));

			await failOperatorRecrawlDispatch({ url: URL, attemptId: ATTEMPT });

			expect(updates[0]?.input.UpdateExpression).toBe("SET operatorRecrawlOutcome = :outcome, operatorRecrawlSettledAt = :settledAt");
			expect(updates[0]?.input.ConditionExpression).toBe("operatorRecrawlAttemptId = :attemptId AND operatorRecrawlOutcome = :pending");
			expect(updates[0]?.input.ExpressionAttributeValues).toEqual({
				":outcome": "dispatch-failed",
				":settledAt": FROZEN_NOW.toISOString(),
				":attemptId": ATTEMPT,
				":pending": "pending",
			});
		});

		it("leaves a superseded or already settled attempt as it is when its dispatch failure arrives", async () => {
			const { failOperatorRecrawlDispatch } = crawlStoreOver(refuse);

			await expect(failOperatorRecrawlDispatch({ url: URL, attemptId: ATTEMPT })).resolves.toBeUndefined();
		});
	});
});
