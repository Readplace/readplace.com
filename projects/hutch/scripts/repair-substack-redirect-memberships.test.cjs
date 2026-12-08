const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { initCanonicalAliasStore } = require("@packages/article-store");
const { ArticleResourceUniqueId } = require("@packages/article-resource-unique-id");
const { initReplaySaveIdentity, initResolveCanonicalIdentity } = require("@packages/save-article");
const { TransactWriteCommand } = require("@packages/storage-client");
const { repair } = require("./repair-substack-redirect-memberships.cjs");

const storage = createRequire(resolve(__dirname, "../../../src/packages/storage-client/package.json"));
const { UpdateCommand } = storage("@aws-sdk/lib-dynamodb");

const owner = "synthetic-owner";
const partitions = [owner, owner + "#queue/work"];
const tracker = "https://substack.com/redirect/2/synthetic-redirect";
const unseen = "https://substack.com/redirect/2/unresolved";
const destination = "https://newsletter.pragmaticengineer.com/p/article?token=synthetic-subscriber";
const audio = destination + "&play_audio=true";
const issue = "https://news.example/weekly-issue";
const key = (url) => ArticleResourceUniqueId.parse(url).value;
const membershipKey = (partition, url) => ({ userId: partition, url: key(url) });

module.exports = async function exerciseSubstackRepair({ client, articles, saves, put, get, remove }) {
	for (const url of [tracker, destination, audio, issue, unseen]) {
		await put(articles, {url: key(url), crawlStatus: "ready", originalUrl: url, ...(url === tracker ? {displayUrl: destination + "&r=synthetic"} : {})});
	}
	const saveRow = (partition, url) => ({
		...membershipKey(partition, url), status: "unread", provenance: {kind: "email", senderEmail: "news@example.invalid"},
		savedAt: url === tracker ? "2026-11-30T00:01:00.000Z" : "2026-11-30T00:00:00.000Z",
	});
	for (const partition of partitions) {
		for (const url of [tracker, destination, audio, issue, unseen]) await put(saves, saveRow(partition, url));
	}
	const deps = {client, articles, saves};
	const manifest = (result) => new Map(result.eligible.map(({id, revision}) => [id, revision]));
	const preview = await repair(deps);
	assert.equal(preview.eligible.length, 2);
	assert(!JSON.stringify(preview).includes("synthetic-subscriber"));

	const highlight = {
		userId: owner, url: "readplace:highlight/" + key(tracker) + "/3e084166-9904-43f4-9f7d-49f548605dd2", highlightOf: key(tracker),
		highlightId: "3e084166-9904-43f4-9f7d-49f548605dd2", exact: "example", prefix: "", suffix: "", start: 0, end: 7, anchoredContentHash: "sha256",
		anchorState: "anchored", orderKey: 0, createdAt: "2026-11-30T00:00:00.000Z", updatedAt: "2026-11-30T00:00:00.000Z", anchorRevision: 0,
	};
	await put(saves, highlight);
	const blocked = await repair({...deps, reviewed: manifest(preview)});
	assert.deepEqual(blocked.skipped.map(({reason}) => reason), ["highlights", "highlights"]);
	await remove(saves, { userId: owner, url: highlight.url });

	let raced = false;
	const racedClient = {send: async (command) => {
		if (command instanceof TransactWriteCommand && !raced) {
			raced = true;
			await client.send(new UpdateCommand({
				TableName: saves, Key: command.input.TransactItems[2].ConditionCheck.Key,
				UpdateExpression: "SET statusRevision = :updated", ExpressionAttributeValues: {":updated": 1},
			}));
		}
		return client.send(command);
	}};
	const partiallyApplied = await repair({...deps, client: racedClient, reviewed: manifest(preview)});
	assert.equal(partiallyApplied.removed.length, 1);
	assert.deepEqual(partiallyApplied.skipped.map(({reason}) => reason), ["concurrent-change"]);
	const remaining = await repair(deps);
	assert.equal(remaining.eligible.length, 1);
	assert.equal((await repair({...deps, reviewed: manifest(remaining)})).removed.length, 1);
	assert.equal((await repair(deps)).eligible.length, 0);
	for (const partition of partitions) {
		assert.equal(await get(saves, membershipKey(partition, tracker)), undefined);
		for (const url of [destination, audio, issue, unseen]) {
			const row = await get(saves, membershipKey(partition, url));
			assert.equal(row.status, "unread");
			assert.equal(row.savedAt, saveRow(partition, url).savedAt);
		}
	}
	const {findIdentityRow} = initCanonicalAliasStore({client, tableName: articles});
	assert.equal(await initResolveCanonicalIdentity({findIdentityRow})(tracker), tracker);
	assert.equal((await initReplaySaveIdentity({findIdentityRow})(tracker)).url, destination);
	await remove(saves, membershipKey(owner, destination));
	await put(saves, {...saveRow(owner, destination), restoredAt: "2026-12-01T00:00:00.000Z"});
	assert.equal(await get(saves, membershipKey(owner, tracker)), undefined);
	assert.equal((await repair(deps)).eligible.length, 0);
};
