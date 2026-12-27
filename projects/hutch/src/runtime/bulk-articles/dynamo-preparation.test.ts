import assert from "node:assert/strict";
import { readlistPartitionValue } from "@packages/article-store";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, type GeneratedContentAccess, generatedContentAccessFor, MinutesSchema, personalReadlistPartition, ReaderArticleHashId, type SavedArticle, searchableTextOf } from "@packages/domain/article";
import { HAND_PICKED_SCOPE, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { destinationUrl, siteLabel } from "../web/test-helpers/article-fixtures";
import { initBulkPreparation } from "./dynamo-preparation";
import { newSelection, type BulkSelection, type SelectionSpec } from "./selection";

type Input = Record<string, unknown>;
type Page = { Items: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> };

const user = UserIdSchema.parse("reader");
const work = ReadlistSlugSchema.parse("work");
const now = new Date("2026-12-01T00:00:00.000Z");
const savedAt = "2026-11-10T00:00:00.000Z";
const sender = "daily@example.org";
const other = "other@example.org";

function article(key: string, extra: Partial<SavedArticle> = {}): SavedArticle {
	const url = `https://${key}`;
	return {
		id: ReaderArticleHashId.fromResourceUniqueId(key), userId: user, url, destinationUrl: destinationUrl(url),
		metadata: { title: key, siteName: siteLabel("Example"), excerpt: "", wordCount: 100 },
		servedBody: { kind: "legacy" }, estimatedReadTime: MinutesSchema.parse(5), status: "unread", savedAt: new Date(savedAt), ...extra,
	};
}

function row(key: string, extra: Record<string, unknown> = {}) {
	return { userId: user, url: key, savedAt, status: "unread", ...extra };
}

function fromSender(key: string) {
	return row(key, { emailSenders: new Set([sender]) });
}

function keyOf(key: string) {
	return { userId: user, url: key, savedAt };
}

function job(spec: Partial<SelectionSpec> = {}, cursor?: unknown): BulkSelection {
	const selection = newSelection(user, {
		source: "sender", senders: "all", status: "unread", page: 1, order: "desc", extent: "all", action: { kind: "read" }, ...spec,
	}, now);
	return cursor === undefined ? selection : { ...selection, cursor: JSON.stringify(cursor) };
}

function budget(rowsAllowed: number) {
	let calls = 0;
	return () => (calls++ < rowsAllowed ? 60_000 : 0);
}

function plenty() {
	return 60_000;
}

function harness(input: { pages: Page[]; articles: SavedArticle[]; readlistArticles?: SavedArticle[] }) {
	const queries: Input[] = [];
	const lookups: string[] = [];
	const readlistLookups: string[] = [];
	const textReads: [string, GeneratedContentAccess][] = [];
	const client = {
		send: (async (command: { constructor: { name: string }; input: Input }) => {
			assert.equal(command.constructor.name, "QueryCommand");
			queries.push(command.input);
			return input.pages[queries.length - 1] ?? { Items: [] };
		}) as DynamoDBDocumentClient["send"],
	};
	const articles = new Map(input.articles.map(saved => [saved.id.value, saved]));
	const readlistArticles = new Map((input.readlistArticles ?? []).map(saved => [saved.id.value, saved]));
	const prepare = initBulkPreparation({
		client: client as typeof client & DynamoDBDocumentClient, saves: "user-articles",
		findArticleById: async id => {
			lookups.push(id.value);
			return articles.get(id.value) ?? null;
		},
		findReadlistArticleById: async ({ id }) => {
			readlistLookups.push(id.value);
			return readlistArticles.get(id.value) ?? null;
		},
		findSearchableText: async ({ article: saved, generatedContent }) => {
			textReads.push([saved.id.value, generatedContent]);
			return searchableTextOf({ article: saved, highlights: [], summary: undefined, words: undefined });
		},
	});
	return { prepare, queries, lookups, readlistLookups, textReads };
}

function idOf(key: string) {
	return ReaderArticleHashId.fromResourceUniqueId(key).value;
}

function urls(result: { targets: { url: string }[] }) {
	return result.targets.map(target => target.url);
}

describe("initBulkPreparation", () => {
	it("prepares an all-senders job from one filtered page of the save index", async () => {
		const { prepare, queries } = harness({
			pages: [{ Items: [fromSender("example.org/a"), row("example.org/b", { provenance: { kind: "email", senderEmail: other } })] }],
			articles: [article("example.org/a"), article("example.org/b")],
		});

		const result = await prepare(job(), plenty);

		assert.equal(queries.length, 1);
		const query = queries[0];
		assert(query);
		assert.equal(query.IndexName, "userId-savedAt-index");
		assert.equal(query.KeyConditionExpression, "userId = :user AND savedAt <= :cutoff");
		assert.equal(query.FilterExpression, "(attribute_exists(emailSenders) OR provenance.#kind = :email) AND #status = :status");
		assert.deepEqual(query.ExpressionAttributeNames, { "#kind": "kind", "#status": "status" });
		assert.deepEqual(query.ExpressionAttributeValues, { ":user": user, ":cutoff": now.toISOString(), ":email": "email", ":status": "unread" });
		assert.equal(query.Limit, 256);
		assert.equal(query.ExclusiveStartKey, undefined);
		assert.deepEqual(urls(result), ["https://example.org/a", "https://example.org/b"]);
	});

	it("selects a named sender's rows by provenance or recorded senders and never looks up another sender's row", async () => {
		const { prepare, lookups } = harness({
			pages: [{ Items: [
				row("example.org/provenance", { provenance: { kind: "email", senderEmail: sender } }),
				row("example.org/recorded", { emailSenders: new Set([sender]) }),
				row("example.org/other", { emailSenders: new Set([other]), provenance: { kind: "email", senderEmail: other } }),
			] }],
			articles: [article("example.org/provenance"), article("example.org/recorded"), article("example.org/other")],
		});

		const result = await prepare(job({ senders: [sender] }), plenty);

		assert.deepEqual(urls(result), ["https://example.org/provenance", "https://example.org/recorded"]);
		assert.deepEqual(lookups, [idOf("example.org/provenance"), idOf("example.org/recorded")]);
	});

	it("continues onto the next page and stops at 32 targets with the last consumed row as cursor", async () => {
		const first = Array.from({ length: 20 }, (_, i) => `example.org/first-${i}`);
		const second = Array.from({ length: 20 }, (_, i) => `example.org/second-${i}`);
		const boundary = keyOf("example.org/first-19");
		const { prepare, queries, lookups } = harness({
			pages: [{ Items: first.map(fromSender), LastEvaluatedKey: boundary }, { Items: second.map(fromSender) }],
			articles: [...first, ...second].map(key => article(key)),
		});

		const result = await prepare(job(), plenty);

		assert.equal(queries.length, 2);
		assert.deepEqual(queries[1]?.ExclusiveStartKey, boundary);
		assert.equal(result.targets.length, 32);
		assert.deepEqual(result.next && JSON.parse(result.next), { key: keyOf("example.org/second-11") });
		assert.equal(lookups.length, 32);
		assert(!lookups.includes(idOf("example.org/second-12")));
	});

	it("returns no cursor once the index is exhausted", async () => {
		const { prepare, queries } = harness({
			pages: [{ Items: [fromSender("example.org/a")], LastEvaluatedKey: keyOf("example.org/a") }, { Items: [fromSender("example.org/b")] }],
			articles: [article("example.org/a"), article("example.org/b")],
		});

		const result = await prepare(job(), plenty);

		assert.equal(queries.length, 2);
		assert.deepEqual(urls(result), ["https://example.org/a", "https://example.org/b"]);
		assert.equal(result.next, undefined);
	});

	it("stops mid-scan when time runs short with the last consumed row as cursor", async () => {
		const { prepare, lookups } = harness({
			pages: [{ Items: [fromSender("example.org/a"), fromSender("example.org/b"), fromSender("example.org/c")] }],
			articles: [article("example.org/a"), article("example.org/b"), article("example.org/c")],
		});

		const result = await prepare(job(), budget(2));

		assert.deepEqual(urls(result), ["https://example.org/a", "https://example.org/b"]);
		assert.deepEqual(result.next && JSON.parse(result.next), { key: keyOf("example.org/b") });
		assert.equal(lookups.length, 2);
	});

	it("asks for more time when it runs short before the first row", async () => {
		const { prepare } = harness({ pages: [{ Items: [fromSender("example.org/a")] }], articles: [article("example.org/a")] });

		await assert.rejects(prepare(job(), budget(0)), { message: "bulk preparation needs more time" });
	});

	it("stops at a page boundary with no row consumed using that page's key as cursor", async () => {
		const boundary = keyOf("example.org/filtered");
		const { prepare, queries } = harness({ pages: [{ Items: [], LastEvaluatedKey: boundary }], articles: [] });

		const result = await prepare(job(), budget(0));

		assert.equal(queries.length, 1);
		assert.deepEqual(result.targets, []);
		assert.deepEqual(result.next && JSON.parse(result.next), { key: boundary });
	});

	it("restarts from the top on a stale inbox cursor and resumes from a save-row cursor", async () => {
		const stale = harness({ pages: [{ Items: [] }], articles: [] });
		await stale.prepare(job({}, { key: { userId: user, receivedAtMessageId: "2026-11-01#m1" }, issue: "issue-1", link: "3" }), plenty);
		assert.equal(stale.queries[0]?.ExclusiveStartKey, undefined);

		const resumed = harness({ pages: [{ Items: [] }], articles: [] });
		await resumed.prepare(job({}, { key: keyOf("example.org/a") }), plenty);
		assert.deepEqual(resumed.queries[0]?.ExclusiveStartKey, keyOf("example.org/a"));
	});

	it("reads a named readlist's partition and marks a target picked when its All row is picked", async () => {
		const partition = readlistPartitionValue({ userId: user, readlist: work });
		const { prepare, queries, readlistLookups } = harness({
			pages: [{ Items: [
				{ ...fromSender("example.org/a"), userId: partition },
				{ ...fromSender("example.org/b"), userId: partition },
			] }],
			readlistArticles: [article("example.org/a"), article("example.org/b")],
			articles: [article("example.org/a", { personalPickedAt: new Date("2026-11-20T00:00:00.000Z") }), article("example.org/b")],
		});

		const result = await prepare(job({ origin: { slug: work, label: "Work" } }), plenty);

		const values = queries[0]?.ExpressionAttributeValues;
		assert(values && typeof values === "object");
		assert.equal(Reflect.get(values, ":user"), partition);
		assert.deepEqual(readlistLookups, [idOf("example.org/a"), idOf("example.org/b")]);
		assert.deepEqual(result.targets.map(target => ({ url: target.url, picked: target.picked })), [
			{ url: "https://example.org/a", picked: true },
			{ url: "https://example.org/b", picked: undefined },
		]);
	});

	it("selects only a sender's rows picked before the job inside Hand Picked", async () => {
		const { prepare, queries } = harness({
			pages: [{ Items: [fromSender("example.org/early"), fromSender("example.org/late"), fromSender("example.org/unpicked")] }],
			articles: [
				article("example.org/early", { personalPickedAt: new Date("2026-11-20T00:00:00.000Z") }),
				article("example.org/late", { personalPickedAt: new Date("2026-12-02T00:00:00.000Z") }),
				article("example.org/unpicked"),
			],
		});

		const result = await prepare(job({ origin: { slug: HAND_PICKED_SCOPE, label: "Hand Picked" } }), plenty);

		assert.equal(queries[0]?.IndexName, "userId-savedAt-index");
		assert.deepEqual(urls(result), ["https://example.org/early"]);
		assert.equal(result.targets[0]?.picked, true);
	});

	it("reads the Hand Picked index for an all-source job and selects only rows picked before it", async () => {
		const scope = personalReadlistPartition(user, "picked", "unread");
		const { prepare, queries } = harness({
			pages: [{ Items: [
				row("example.org/early", { personalScope: scope, personalOrder: "2026-11-20T00:00:00.000Z#early" }),
				row("example.org/late", { personalScope: scope, personalOrder: "2026-12-02T00:00:00.000Z#late" }),
			] }],
			articles: [
				article("example.org/early", { personalPickedAt: new Date("2026-11-20T00:00:00.000Z") }),
				article("example.org/late", { personalPickedAt: new Date("2026-12-02T00:00:00.000Z") }),
			],
		});

		const result = await prepare(job({ source: "all", senders: undefined, origin: { slug: HAND_PICKED_SCOPE, label: "Hand Picked" } }), plenty);

		const query = queries[0];
		assert(query);
		assert.equal(query.IndexName, "personalScope-personalOrder-index");
		assert.deepEqual(query.ExpressionAttributeValues, { ":scope": scope, ":cutoff": `${now.toISOString()}#\uffff` });
		assert.deepEqual(urls(result), ["https://example.org/early"]);
		assert.equal(result.targets[0]?.picked, true);
	});

	it("reads an article's searchable text only when words were typed and every other condition passed, with the reader's own access", async () => {
		const withheld = generatedContentAccessFor({ viewerCountry: "CN", storefront: undefined });
		const items = [row("example.org/harbour"), row("example.org/lamps"), row("example.org/read-harbour")];
		const articles = [
			article("example.org/harbour"),
			article("example.org/lamps"),
			article("example.org/read-harbour", { status: "read" }),
		];
		const search = async (discovery: SelectionSpec["discovery"]) => {
			const { prepare, textReads } = harness({ pages: [{ Items: items }], articles });
			const result = await prepare(job({ source: "all", senders: undefined, discovery }), plenty);
			return { urls: urls(result), textReads };
		};

		assert.deepEqual(await search({ q: "harbour", time: [], saved: [], generatedContent: withheld }), {
			urls: ["https://example.org/harbour"],
			textReads: [[idOf("example.org/harbour"), withheld], [idOf("example.org/lamps"), withheld]],
		});
		assert.deepEqual(await search({ time: ["5-10"], saved: [], generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }), {
			urls: ["https://example.org/harbour", "https://example.org/lamps"],
			textReads: [],
		});
	});

	it("makes one unfiltered query per step for another source and returns the page's key as cursor", async () => {
		const boundary = keyOf("example.org/b");
		const { prepare, queries } = harness({
			pages: [{ Items: [row("example.org/a"), row("example.org/b")], LastEvaluatedKey: boundary }, { Items: [row("example.org/c")] }],
			articles: [article("example.org/a"), article("example.org/b"), article("example.org/c")],
		});

		const result = await prepare(job({ source: "all", senders: undefined }), plenty);

		assert.equal(queries.length, 1);
		const query = queries[0];
		assert(query);
		assert.equal(query.Limit, 32);
		assert.equal(query.FilterExpression, undefined);
		assert.equal(query.ExpressionAttributeNames, undefined);
		assert.deepEqual(query.ExpressionAttributeValues, { ":user": user, ":cutoff": now.toISOString() });
		assert.deepEqual(urls(result), ["https://example.org/a", "https://example.org/b"]);
		assert.deepEqual(result.next && JSON.parse(result.next), { key: boundary });
	});
});
