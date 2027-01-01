import assert from "node:assert/strict";
import { readlistPartitionValue } from "@packages/article-store";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";
import { initBulkExecution } from "./dynamo-execution";
import { articleVersion, newSelection, targetKey } from "./selection";

type Input = Record<string, unknown> & { Key?: Record<string, unknown> };
const TransactItems = z.array(z.object({
	Put: z.object({ Item: z.record(z.string(), z.unknown()) }).optional(),
	ConditionCheck: z.object({ Key: z.record(z.string(), z.unknown()), ExpressionAttributeNames: z.record(z.string(), z.string()).optional(),
		ExpressionAttributeValues: z.record(z.string(), z.unknown()).optional() }).optional(),
}));

const user = UserIdSchema.parse("reader");
const destination = ReadlistSlugSchema.parse("work");
const now = new Date("2026-12-01T00:00:00.000Z");
const key = "example.org/a";
const provenance = { kind: "email", senderEmail: "daily@example.org" };

function fileJob() {
	return { ...newSelection(user, {
		source: "all", status: "unread", page: 1, order: "desc", extent: "all",
		action: { kind: "file", destination, label: "Work", createdAt: "2026-11-01T00:00:00.000Z" },
	}, now), state: "running" as const, selected: 1 };
}

function fakeClient(row: Record<string, unknown>, ledger: Record<string, unknown>) {
	const commands: { name: string; input: Input }[] = [];
	const client = {
		send: (async (command: { constructor: { name: string }; input: Input }) => {
			const name = command.constructor.name;
			commands.push({ name, input: command.input });
			if (name === "QueryCommand") return { Items: [ledger] };
			if (name === "GetCommand") return { Item: command.input.Key?.url === key ? row : { ...ledger, outcome: "completed" } };
			return {};
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, commands };
}

async function runFile(extra: Record<string, unknown>) {
	const job = fileJob();
	const row = { userId: user, url: key, savedAt: "2026-11-10T00:00:00.000Z", status: "unread", provenance, ...extra };
	const ledger = { ...targetKey(job, key), target: { key, url: `https://${key}`, version: articleVersion({ savedAt: row.savedAt, status: row.status, provenance }) },
		outcome: "pending", expiresAt: Math.floor(now.getTime() / 1000) + 3600 };
	const { client, commands } = fakeClient(row, ledger);
	const execute = initBulkExecution({
		client, userArticlesTable: "user-articles", articlesTable: "articles", usersTable: "users",
		findUserById: async () => ({ userId: user, email: "reader@example.org", emailVerified: true, displayName: undefined, signupOAuthClientId: null,
			activationThresholdReachedAt: undefined, keepOfferDismissedAt: undefined, earlyIntentionalSaves: 0, ageLockedAt: undefined, kindleAddress: undefined }),
		listUserSavesForUrl: async () => [], listArticleHighlights: async () => [], deleteReadingPlace: async () => {}, listReadlistDefinitions: async () => [], publishEvent: async () => {}, now: () => now,
		schedulePrivateRelease: async () => {},
	});
	await execute(job, () => 60_000);
	const transactions = commands.filter(command => command.name === "TransactWriteCommand").map(command => TransactItems.parse(command.input.TransactItems));
	const items = transactions.find(transaction => transaction.length > 2);
	assert(items, "the file action must send its transaction");
	return items;
}

describe("bulk execution of a newsletter-saved row", () => {
	it("files the row's newsletter senders onto the new readlist copy and fences on the same set", async () => {
		const senders = new Set(["daily@example.org", "weekly@example.org"]);
		const items = await runFile({ emailSenders: senders });
		const copy = items.find(item => item.Put?.Item.userId === readlistPartitionValue({ userId: user, readlist: destination }));
		assert(copy?.Put);
		assert.deepEqual(copy.Put.Item, { userId: readlistPartitionValue({ userId: user, readlist: destination }), url: key, savedAt: now.toISOString(),
			status: "unread", provenance, emailSenders: senders });
		const check = items.find(item => item.ConditionCheck?.Key && JSON.stringify(item.ConditionCheck.Key) === JSON.stringify({ userId: user, url: key }));
		assert(check?.ConditionCheck);
		const { ExpressionAttributeNames: names, ExpressionAttributeValues: values } = check.ConditionCheck;
		assert(names && values);
		const fenced = Object.entries(names).find(([, field]) => field === "emailSenders");
		assert(fenced, "the row's set must be part of the fence");
		assert.deepEqual(values[fenced[0].replace("#", ":")], senders);
	});

	it("leaves the set off the new copy when the row has none", async () => {
		const items = await runFile({});
		const copy = items.find(item => item.Put?.Item.userId === readlistPartitionValue({ userId: user, readlist: destination }));
		assert(copy?.Put);
		assert.equal("emailSenders" in copy.Put.Item, false);
	});
});
