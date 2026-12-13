import assert from "node:assert/strict";
import { BULK_ARTICLE_JOB_PREFIX } from "@packages/article-store";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initExportBulkArticles } from "./selection-store";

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
