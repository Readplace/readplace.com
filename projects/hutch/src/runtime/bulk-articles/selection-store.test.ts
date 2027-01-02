import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { BULK_ARTICLE_JOB_PREFIX } from "@packages/article-store";
import { UserIdSchema } from "@packages/domain/user";
import { type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { z } from "zod";
import { initDynamoBulkSelections, initExportBulkArticles } from "./selection-store";

function fakeQueryClient(items: Record<string, unknown>[]) {
	const client = { send: (async () => ({ Items: items })) as DynamoDBDocumentClient["send"] };
	return client as typeof client & DynamoDBDocumentClient;
}

describe("bulk ledger export", () => {
	const user = UserIdSchema.parse("reader");
	const now = new Date("2026-12-01T00:00:00.000Z");

	it("prints a recovery image's newsletter senders as a sorted array", async () => {
		const client = fakeQueryClient([{ url: `${BULK_ARTICLE_JOB_PREFIX}job-1/target/abc`, outcome: "completed", target: { url: "https://example.org/a" },
			recovery: { url: "example.org/a", status: "unread", emailSenders: new Set(["weekly@example.org", "daily@example.org"]) } }]);
		const records = await initExportBulkArticles(client, "user-articles")(user, now);
		assert.equal(JSON.stringify(records), JSON.stringify([{ jobId: "job-1", target: { url: "https://example.org/a" }, outcome: "completed",
			recovery: { url: "example.org/a", status: "unread", emailSenders: ["daily@example.org", "weekly@example.org"] } }]));
	});

	it("exports a record without a recovery image unchanged", async () => {
		const client = fakeQueryClient([{ url: `${BULK_ARTICLE_JOB_PREFIX}job-1`, outcome: "completed" }]);
		assert.deepEqual(await initExportBulkArticles(client, "user-articles")(user, now), [{ jobId: "job-1", outcome: "completed" }]);
	});
});

describe("a stored bulk job that failed", () => {
	const user = UserIdSchema.parse("reader");
	const id = "6f9619ff-8b86-4d01-b42d-00c04fc964ff";
	const stored = {
		userId: user, id, createdAt: "2026-12-26T00:00:00.000Z", expiresAt: 9_999_999_999, generation: 1,
		state: "running", selected: 3, completed: 1, skipped: 0, failed: 0, restoredCount: 0, restorable: 0,
		spec: { discovery: { q: "harbour", time: [], saved: [] }, source: "all", status: "unread", extent: "all", page: 1, order: "desc", action: { kind: "read" } },
	};
	const TransactWrite = z.object({ TransactItems: z.tuple([z.object({ Put: z.object({
		Item: z.object({ selection: z.looseObject({}) }),
		ConditionExpression: z.string(),
		ExpressionAttributeNames: z.record(z.string(), z.string()),
		ExpressionAttributeValues: z.record(z.string(), z.unknown()),
	}) })]) });

	function tableHolding(selection: Record<string, unknown>) {
		const row: { selection: Record<string, unknown> } = { selection };
		const client = { send: (async ({ input }: { input: unknown }) => {
			const written = TransactWrite.safeParse(input);
			if (!written.success) return { Item: row };
			const { Item, ConditionExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values } = written.data.TransactItems[0].Put;
			const holds = ConditionExpression.split(" AND ").every(clause => {
				const [path, value] = clause.split(" = ");
				const [, field] = path.split(".");
				const held = field === undefined ? row.selection : row.selection[names[field] ?? field];
				return isDeepStrictEqual(held, values[value]);
			});
			if (!holds) throw new TransactionCanceledException({ message: "refused", $metadata: {}, CancellationReasons: [{ Code: "ConditionalCheckFailed" }] });
			row.selection = Item.selection;
			return {};
		}) as DynamoDBDocumentClient["send"] };
		return { row, store: initDynamoBulkSelections(client as typeof client & DynamoDBDocumentClient, "user-articles") };
	}

	it("can be marked and retried when it was stored before a search named the reader's access", async () => {
		const { row, store } = tableHolding(stored);
		const read = async () => {
			const job = await store.get(user, id);
			assert(job, "the job is stored");
			return job;
		};

		assert.equal(await store.fail(await read()), true);
		assert.deepEqual([row.selection.state, row.selection.failedState, row.selection.failed], ["failed", "running", 2]);
		assert.equal(await store.retry(await read()), true);
		assert.deepEqual([row.selection.state, row.selection.failed], ["running", 0]);
	});

	it.each([
		{ settled: "an article it finished", change: { completed: 2 } },
		{ settled: "an article it skipped", change: { skipped: 1 } },
		{ settled: "an article it put back", change: { restorable: 1 } },
		{ settled: "a later step", change: { generation: 2 } },
		{ settled: "its end", change: { state: "completed" } },
	])("is not marked over $settled in the meantime", async ({ change }) => {
		const { row, store } = tableHolding(stored);
		const job = await store.get(user, id);
		assert(job, "the job is stored");
		row.selection = { ...stored, ...change };

		assert.equal(await store.fail(job), false);
		assert.deepEqual(row.selection, { ...stored, ...change });
	});
});
