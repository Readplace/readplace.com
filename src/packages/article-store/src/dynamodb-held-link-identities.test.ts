import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initDynamoDbHeldLinkIdentities } from "./dynamodb-held-link-identities";

type Item = Record<string, unknown>;

const ARTICLES = "articles";
const READER = UserIdSchema.parse("reader-1");
const OTHER_READER = UserIdSchema.parse("reader-2");

function createFakeArticles(rows: Item[], options: { unprocessedOnFirstRead?: string[] } = {}) {
	const reads: string[][] = [];
	let unprocessed = options.unprocessedOnFirstRead ?? [];
	const send = async (command: { input: Item }) => {
		const request = Object(command.input.RequestItems)[ARTICLES];
		const keys: string[] = request.Keys.map((key: Item) => String(key.url));
		assert.equal(new Set(keys).size, keys.length, "BatchGetItem refuses duplicate keys");
		reads.push(keys);
		const held = keys.filter((key) => unprocessed.includes(key));
		unprocessed = [];
		return {
			Responses: { [ARTICLES]: rows.filter((row) => keys.includes(String(row.url)) && !held.includes(String(row.url))) },
			...(held.length === 0 ? {} : { UnprocessedKeys: { [ARTICLES]: { Keys: held.map((url) => ({ url })) } } }),
		};
	};
	const { findHeldLinkIdentities } = initDynamoDbHeldLinkIdentities({
		client: { send } as unknown as DynamoDBDocumentClient,
		articlesTableName: ARTICLES,
	});
	return { findHeldLinkIdentities, reads };
}

function article(url: string, originalUrl: string, overrides: Item = {}): Item {
	return { url, originalUrl, crawlStatus: "ready", ...overrides };
}

function legacyAlias(url: string, aliasTargetUrl: string): Item {
	return { url, rowKind: "alias", aliasTargetUrl, aliasCreatedAt: "2026-10-01T00:00:00.000Z" };
}

describe("findHeldLinkIdentities", () => {
	it("answers an ordinary article with its recorded original URL", async () => {
		const { findHeldLinkIdentities } = createFakeArticles([article("a.com/1", "https://a.com/1?utm=x")]);

		const found = await findHeldLinkIdentities({ userId: READER, storedKeys: ["a.com/1"] });

		assert.deepEqual([...found], [["a.com/1", { kind: "recorded", originalUrl: "https://a.com/1?utm=x" }]]);
	});

	it("prefers an alias's recorded aliasOriginalUrl over following its target", async () => {
		const { findHeldLinkIdentities, reads } = createFakeArticles([
			{ ...legacyAlias("#alias-sha256-v1:abc", "https://b.com/canonical"), aliasOriginalUrl: "https://a.com/long" },
		]);

		const found = await findHeldLinkIdentities({ userId: READER, storedKeys: ["#alias-sha256-v1:abc"] });

		assert.deepEqual([...found], [["#alias-sha256-v1:abc", { kind: "recorded", originalUrl: "https://a.com/long" }]]);
		assert.equal(reads.length, 1);
	});

	it("resolves legacy aliases across hosts to their verified canonical, reading each key once", async () => {
		const { findHeldLinkIdentities, reads } = createFakeArticles([
			legacyAlias("news.a.com/story", "https://b.com/story"),
			legacyAlias("a.com/story", "https://b.com/story"),
			article("b.com/story", "https://b.com/story"),
		]);

		const found = await findHeldLinkIdentities({
			userId: READER,
			storedKeys: ["news.a.com/story", "a.com/story", "news.a.com/story"],
		});

		assert.deepEqual(
			[...found],
			[
				["news.a.com/story", { kind: "canonical-alias", canonicalUrl: "https://b.com/story" }],
				["a.com/story", { kind: "canonical-alias", canonicalUrl: "https://b.com/story" }],
			],
		);
		assert.deepEqual(reads, [["news.a.com/story", "a.com/story"], ["b.com/story"]]);
	});

	it("resolves converging three-hop chains through a hashed intermediate alias", async () => {
		const longTarget = `https://long.example/${"a".repeat(2100)}`;
		const hashedKey = `#alias-sha256-v1:${createHash("sha256").update(`long.example/${"a".repeat(2100)}`).digest("hex")}`;
		const { findHeldLinkIdentities, reads } = createFakeArticles([
			legacyAlias("a.com/short", longTarget),
			legacyAlias("news.a.com/short", longTarget),
			{ ...legacyAlias(hashedKey, "https://b.com/hop"), aliasOriginalUrl: longTarget },
			legacyAlias("b.com/hop", "https://b.com/post"),
			article("b.com/post", "https://b.com/post"),
		]);

		const found = await findHeldLinkIdentities({
			userId: READER,
			storedKeys: ["a.com/short", "news.a.com/short"],
		});

		assert.deepEqual(Object.fromEntries(found), {
			"a.com/short": { kind: "canonical-alias", canonicalUrl: "https://b.com/post" },
			"news.a.com/short": { kind: "canonical-alias", canonicalUrl: "https://b.com/post" },
		});
		assert.deepEqual(reads, [["a.com/short", "news.a.com/short"], [hashedKey], ["b.com/hop"], ["b.com/post"]]);
	});

	it("reports a chain that needs a fourth hop before fetching that hop", async () => {
		const { findHeldLinkIdentities, reads } = createFakeArticles([
			legacyAlias("a.com/start", "https://b.com/one"),
			legacyAlias("b.com/one", "https://b.com/two"),
			legacyAlias("b.com/two", "https://b.com/three"),
			legacyAlias("b.com/three", "https://b.com/post"),
			article("b.com/post", "https://b.com/post"),
		]);

		const found = await findHeldLinkIdentities({ userId: READER, storedKeys: ["a.com/start"] });

		assert.deepEqual([...found], [["a.com/start", { kind: "unresolved", gap: "alias-depth-exceeded" }]]);
		assert.deepEqual(reads, [["a.com/start"], ["b.com/one"], ["b.com/two"], ["b.com/three"]]);
	});

	it("retries unprocessed keys and reassembles the answer against the held keys", async () => {
		const { findHeldLinkIdentities, reads } = createFakeArticles(
			[article("a.com/1", "https://a.com/1"), article("a.com/2", "https://a.com/2")],
			{ unprocessedOnFirstRead: ["a.com/2"] },
		);

		const found = await findHeldLinkIdentities({ userId: READER, storedKeys: ["a.com/1", "a.com/2"] });

		assert.deepEqual(
			[...found],
			[
				["a.com/1", { kind: "recorded", originalUrl: "https://a.com/1" }],
				["a.com/2", { kind: "recorded", originalUrl: "https://a.com/2" }],
			],
		);
		assert.deepEqual(reads, [["a.com/1", "a.com/2"], ["a.com/2"]]);
	});

	it("names the gap for every identity it cannot verify", async () => {
		const { findHeldLinkIdentities } = createFakeArticles([
			{ url: "a.com/no-original" },
			{ url: "a.com/no-target", rowKind: "alias" },
			legacyAlias("a.com/gone-target", "https://gone.com/x"),
			legacyAlias("a.com/missing-intermediate-pointer", "https://hop.com/x"),
			{ url: "hop.com/x", rowKind: "alias" },
			legacyAlias("a.com/cycle", "https://hop.com/loop"),
			legacyAlias("hop.com/loop", "https://a.com/cycle"),
			legacyAlias("a.com/mismatch", "https://b.com/m"),
			article("b.com/m", "https://elsewhere.com/m"),
			legacyAlias("a.com/no-canonical-original", "https://b.com/n"),
			{ url: "b.com/n" },
		]);

		const found = await findHeldLinkIdentities({
			userId: READER,
			storedKeys: [
				"a.com/missing",
				"a.com/no-original",
				"a.com/no-target",
				"a.com/gone-target",
				"a.com/missing-intermediate-pointer",
				"a.com/cycle",
				"a.com/mismatch",
				"a.com/no-canonical-original",
			],
		});

		assert.deepEqual(Object.fromEntries(found), {
			"a.com/missing": { kind: "unresolved", gap: "missing" },
			"a.com/no-original": { kind: "unresolved", gap: "no-original-url" },
			"a.com/no-target": { kind: "unresolved", gap: "missing-target" },
			"a.com/gone-target": { kind: "unresolved", gap: "missing-target" },
			"a.com/missing-intermediate-pointer": { kind: "unresolved", gap: "missing-target" },
			"a.com/cycle": { kind: "unresolved", gap: "alias-cycle" },
			"a.com/mismatch": { kind: "unresolved", gap: "unverified-target" },
			"a.com/no-canonical-original": { kind: "unresolved", gap: "unverified-target" },
		});
	});

	it("resolves a private upload only for the reader who owns it", async () => {
		const { findHeldLinkIdentities } = createFakeArticles([
			legacyAlias("a.com/mine", "https://b.com/mine"),
			legacyAlias("b.com/mine", "https://uploads.readplace.invalid/mine"),
			article("uploads.readplace.invalid/mine", "https://uploads.readplace.invalid/mine", { ownerUserId: READER }),
			legacyAlias("a.com/theirs", "https://b.com/theirs"),
			legacyAlias("b.com/theirs", "https://uploads.readplace.invalid/theirs"),
			article("uploads.readplace.invalid/theirs", "https://uploads.readplace.invalid/theirs", { ownerUserId: OTHER_READER }),
		]);

		const found = await findHeldLinkIdentities({ userId: READER, storedKeys: ["a.com/mine", "a.com/theirs"] });

		assert.deepEqual(Object.fromEntries(found), {
			"a.com/mine": { kind: "canonical-alias", canonicalUrl: "https://uploads.readplace.invalid/mine" },
			"a.com/theirs": { kind: "unresolved", gap: "not-owned" },
		});
	});

	it("reads nothing when there are no keys", async () => {
		const { findHeldLinkIdentities, reads } = createFakeArticles([]);

		assert.equal((await findHeldLinkIdentities({ userId: READER, storedKeys: [] })).size, 0);
		assert.equal(reads.length, 0);
	});
});
