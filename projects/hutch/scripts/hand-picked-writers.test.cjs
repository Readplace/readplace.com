const assert = require("node:assert/strict");
const { initDynamoDbSavedArticleStore, handPickedRolloutKey, canonicalRemovalKey } = require("@packages/article-store");
const { Logger, noopLogger } = require("@packages/logger");

module.exports = async function exerciseHandPickedWriters({ client, saves, articles, put, get, now, remove }) {
	const userId = "writer-owner";
	const url = "https://writer.invalid/item";
	const key = { userId, url: "writer.invalid/item" };
	const revision = "via-writer-test";
	const storeFor = writer => initDynamoDbSavedArticleStore({ client: writer, tableName: articles, userArticlesTableName: saves, logger: Logger.from(noopLogger), now });
	const store = storeFor(client);
	const save = { userId, url, metadata: { title: "", siteName: "", wordCount: 1, excerpt: "" }, estimatedReadTime: 1,
		provenance: { kind: "web" }, saveTrigger: "automatic" };
	const original = now();
	await put(saves, { ...handPickedRolloutKey, revision, audience: userId });
	await store.saveArticle({ ...save, savedAt: original, bulkSave: true, personalPick: { requestedAt: original.toISOString(), attemptId: "bulk" } });
	const admitted = await get(saves, key);
	assert.equal(admitted.personalInferenceRevision, revision);
	assert.equal(admitted.personalUnreadOrderAt, original.toISOString());
	assert(admitted.personalPickedAt > original.toISOString());
	const removePick = async observedDecision => store.changePersonalPick({ userId, url, picked: false,
		request: { observedDecision, attemptId: "remove", requestedAt: now().toISOString() } });
	assert.equal(await removePick(null), "updated");
	await store.saveArticle({ ...save, savedAt: now() });
	const removal = await store.readPersonalDecision({ userId, url });
	await remove(saves, key);
	await store.saveArticle({ ...save, savedAt: now(), personalPick: { attemptId: "ambiguous", requestedAt: now().toISOString() } });
	const recreated = await get(saves, key);
	assert.equal(recreated.personalDecision, removal);
	assert.equal(recreated.personalPickedAt, undefined);
	assert.equal(await store.changePersonalPick({ userId, url, picked: true, request: {
		attemptId: "new-add", requestedAt: now().toISOString(), observedDecision: removal } }), "updated");
	const deliberate = await get(saves, key);
	assert.equal(deliberate.personalInferenceRevision, undefined);
	assert(deliberate.personalPickedAt);
	const historical = { ...key, savedAt: original.toISOString(), status: "read", readAt: original.toISOString(), provenance: { kind: "client", clientName: "iphone" } };
	await remove(saves, canonicalRemovalKey(userId, key.url));
	await put(saves, historical);
	await store.saveArticle({ ...save, provenance: { kind: "import" }, saveTrigger: "manual", savedAt: now() });
	const changed = await get(saves, key);
	assert.equal(changed.provenance.kind, "import");
	assert.equal(changed.personalInferenceRevision, revision);
	assert(changed.personalOrder.startsWith(historical.readAt + "#"));
	assert.equal(changed.personalUnreadOrderAt, historical.savedAt);
	await put(saves, { ...historical, provenance: { kind: "import" } });
	await store.saveArticle({ ...save, savedAt: original, personalPick: { requestedAt: original.toISOString(), attemptId: "stale" } });
	assert.equal((await get(saves, key)).personalPickedAt, undefined);
	await put(saves, historical);
	let raced = false;
	const racing = storeFor({ send: async command => {
		if (!raced && command.input.TransactItems?.some(write => write.ConditionCheck?.Key?.userId === handPickedRolloutKey.userId)) {
			raced = true;
			assert.equal(await removePick(null), "updated");
		}
		return client.send(command);
	} });
	await racing.saveArticle({ ...save, savedAt: now(), provenance: { kind: "import" }, saveTrigger: "manual" });
	assert(raced);
	const lost = await get(saves, key);
	assert.equal(lost.personalPickedAt, undefined);
	assert.equal(lost.provenance.kind, "import");
	assert.equal(lost.personalDecision, await store.readPersonalDecision({ userId, url }));
	await remove(saves, handPickedRolloutKey);
};
