import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initFindHeldLinkIdentities } from "./held-link-identity";

type Item = Record<string, unknown>;

const ARTICLES = "articles";

function createFakeArticles(rows: Item[], options: { unprocessedOnFirstRead?: readonly string[] } = {}) {
	const requestedKeys: string[][] = [];
	let unprocessed = options.unprocessedOnFirstRead ?? [];
	const send = async (command: { input: { RequestItems: Record<string, { Keys: { url: string }[] }> } }) => {
		const keys = command.input.RequestItems[ARTICLES].Keys.map((key) => key.url);
		requestedKeys.push(keys);
		const deferred = keys.filter((key) => unprocessed.includes(key));
		unprocessed = [];
		return {
			Responses: { [ARTICLES]: rows.filter((row) => keys.includes(String(row.url)) && !deferred.includes(String(row.url))) },
			...(deferred.length === 0 ? {} : { UnprocessedKeys: { [ARTICLES]: { Keys: deferred.map((url) => ({ url })) } } }),
		};
	};
	const findHeldLinkIdentities = initFindHeldLinkIdentities({
		client: { send } as unknown as DynamoDBDocumentClient,
		articlesTableName: ARTICLES,
	});
	return { findHeldLinkIdentities, requestedKeys };
}

function alias(url: string, fields: Item): Item {
	return { url, rowKind: "alias", aliasCreatedAt: "2026-06-01T00:00:00.000Z", ...fields };
}

describe("initFindHeldLinkIdentities", () => {
	it("keeps an ordinary row's recorded original URL and reads each key once", async () => {
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles([
			{ url: "a.com/1", originalUrl: "https://a.com/1?ref=feed" },
		]);

		const found = await findHeldLinkIdentities({ storedKeys: ["a.com/1", "a.com/1"] });

		assert.deepEqual([...found], [["a.com/1", { kind: "recorded", originalUrl: "https://a.com/1?ref=feed" }]]);
		assert.deepEqual(requestedKeys, [["a.com/1"]]);
	});

	it("prefers an alias's recorded original URL over its target", async () => {
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles([
			alias("#alias-sha256-v1:abc", { aliasTargetUrl: "https://b.com/post", aliasOriginalUrl: "https://a.com/long" }),
		]);

		const found = await findHeldLinkIdentities({ storedKeys: ["#alias-sha256-v1:abc"] });

		assert.deepEqual(found.get("#alias-sha256-v1:abc"), { kind: "recorded", originalUrl: "https://a.com/long" });
		assert.equal(requestedKeys.length, 1);
	});

	it("resolves a legacy alias across hosts to its canonical article's original URL", async () => {
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles([
			alias("news.a.com/story", { aliasTargetUrl: "https://www.b.com/story?utm_source=x" }),
			alias("news.a.com/story-copy", { aliasTargetUrl: "https://www.b.com/story" }),
			{ url: "www.b.com/story", originalUrl: "https://www.b.com/story" },
		]);

		const found = await findHeldLinkIdentities({ storedKeys: ["news.a.com/story", "news.a.com/story-copy"] });

		assert.deepEqual([...found], [
			["news.a.com/story", { kind: "canonical-alias", originalUrl: "https://www.b.com/story" }],
			["news.a.com/story-copy", { kind: "canonical-alias", originalUrl: "https://www.b.com/story" }],
		]);
		assert.deepEqual(requestedKeys, [["news.a.com/story", "news.a.com/story-copy"], ["www.b.com/story"]]);
	});

	it("follows a target whose normalized key is too long to store to its hashed identity row", async () => {
		const targetUrl = `https://b.com/${"x".repeat(2100)}`;
		const hashedKey = `#alias-sha256-v1:${createHash("sha256").update(ArticleResourceUniqueId.parse(targetUrl).value).digest("hex")}`;
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles([
			alias("a.com/short", { aliasTargetUrl: targetUrl }),
			{ url: hashedKey, originalUrl: targetUrl },
		]);

		const found = await findHeldLinkIdentities({ storedKeys: ["a.com/short"] });

		assert.deepEqual(found.get("a.com/short"), { kind: "canonical-alias", originalUrl: targetUrl });
		assert.deepEqual(requestedKeys[1], [hashedKey]);
	});

	it("follows a chain of aliases to the article at its end", async () => {
		const { findHeldLinkIdentities } = createFakeArticles([
			alias("a.com/1", { aliasTargetUrl: "https://b.com/1" }),
			alias("b.com/1", { aliasTargetUrl: "https://c.com/1", aliasOriginalUrl: "https://b.com/ignored" }),
			{ url: "c.com/1", originalUrl: "https://c.com/1" },
		]);

		const found = await findHeldLinkIdentities({ storedKeys: ["a.com/1"] });

		assert.deepEqual(found.get("a.com/1"), { kind: "canonical-alias", originalUrl: "https://c.com/1" });
	});

	it("retries keys a batch read left unprocessed", async () => {
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles(
			[
				{ url: "a.com/1", originalUrl: "https://a.com/1" },
				{ url: "a.com/2", originalUrl: "https://a.com/2" },
			],
			{ unprocessedOnFirstRead: ["a.com/2"] },
		);

		const found = await findHeldLinkIdentities({ storedKeys: ["a.com/1", "a.com/2"] });

		assert.deepEqual(found.get("a.com/2"), { kind: "recorded", originalUrl: "https://a.com/2" });
		assert.deepEqual(requestedKeys, [["a.com/1", "a.com/2"], ["a.com/2"]]);
	});

	it("reports each identity it cannot resolve with the reason", async () => {
		const { findHeldLinkIdentities } = createFakeArticles([
			{ url: "a.com/no-original" },
			alias("a.com/no-target-field", {}),
			alias("a.com/gone-target", { aliasTargetUrl: "https://b.com/gone" }),
			alias("a.com/moved-target", { aliasTargetUrl: "https://b.com/moved" }),
			{ url: "b.com/moved", originalUrl: "https://b.com/elsewhere" },
			alias("a.com/target-no-original", { aliasTargetUrl: "https://b.com/bare" }),
			{ url: "b.com/bare" },
			alias("a.com/target-alias-no-target", { aliasTargetUrl: "https://b.com/half" }),
			alias("b.com/half", {}),
			alias("a.com/loop", { aliasTargetUrl: "https://b.com/loop" }),
			alias("b.com/loop", { aliasTargetUrl: "https://a.com/loop" }),
			alias("a.com/self", { aliasTargetUrl: "https://a.com/self" }),
			...["a", "b", "c", "d", "e", "f"].map((host, index, hosts) =>
				alias(`${host}.com/chain`, { aliasTargetUrl: `https://${hosts[index + 1] ?? "z"}.com/chain` }),
			),
			{ url: "z.com/chain", originalUrl: "https://z.com/chain" },
		]);

		const found = await findHeldLinkIdentities({
			storedKeys: [
				"a.com/missing",
				"a.com/no-original",
				"a.com/no-target-field",
				"a.com/gone-target",
				"a.com/moved-target",
				"a.com/target-no-original",
				"a.com/target-alias-no-target",
				"a.com/loop",
				"a.com/self",
				"a.com/chain",
			],
		});

		assert.deepEqual(Object.fromEntries(found), {
			"a.com/missing": { kind: "unresolved", reason: "missing-row" },
			"a.com/no-original": { kind: "unresolved", reason: "missing-original" },
			"a.com/no-target-field": { kind: "unresolved", reason: "missing-target" },
			"a.com/gone-target": { kind: "unresolved", reason: "missing-target" },
			"a.com/moved-target": { kind: "unresolved", reason: "unverified-target" },
			"a.com/target-no-original": { kind: "unresolved", reason: "missing-original" },
			"a.com/target-alias-no-target": { kind: "unresolved", reason: "missing-target" },
			"a.com/loop": { kind: "unresolved", reason: "alias-cycle" },
			"a.com/self": { kind: "unresolved", reason: "alias-cycle" },
			"a.com/chain": { kind: "unresolved", reason: "alias-chain-too-long" },
		});
	});

	it("reads nothing when there are no keys", async () => {
		const { findHeldLinkIdentities, requestedKeys } = createFakeArticles([]);

		assert.equal((await findHeldLinkIdentities({ storedKeys: [] })).size, 0);
		assert.equal(requestedKeys.length, 0);
	});
});
