const assert = require("node:assert/strict");
const { inspectOwner, applyReviewedOwner, rollbackOwner, articleKeyDigest, beginPilot, expandPilot, retireRevision, reconcileOwner, manifestDigest } = require("./hand-picked-reconciliation.cjs");
const { initDynamoDbSavedArticleStore } = require("@packages/article-store");
const { Logger, noopLogger } = require("@packages/logger");
const { newSaveAttemptId, ReaderArticleHashId, personalReadlistOrder, personalReadlistPartition } = require("@packages/domain/article");

module.exports = async function exerciseHandPicked({ client, saves, users, articles, put, get, now }) {
	const owner = "historical-owner", revision = "via-v1", email = "pilot@example.invalid";
	const deps = { client, owner, email, revision, saves, users, articles };
	const savedAt = "2026-08-01T00:00:00.000Z", readAt = "2026-08-03T00:00:00.000Z";
	const key = i => ({ userId: owner, url: "synthetic.invalid/" + i });
	const expected = [];
	await put(users, { email, userId: owner });
	for (let offset = 0; offset < 927; offset += 20) {
		await Promise.all(Array.from({ length: Math.min(20, 927 - offset) }, async (_, j) => {
			const i = offset + j;
			const row = { ...key(i), savedAt, status: i === 900 || i === 901 ? "read" : "unread" };
			if (row.status === "read") row.readAt = readAt;
			if (i < 170) row.provenance = { kind: "client", clientName: i < 166 ? "chrome" : "iphone" };
			else if (i < 845) row.provenance = { kind: "email", senderEmail: "newsletter@example.invalid" };
			if (i < 2) Object.assign(row, { personalPickedAt: savedAt, personalScope: personalReadlistPartition(owner, "picked", row.status),
				personalOrder: personalReadlistOrder(savedAt, ReaderArticleHashId.fromResourceUniqueId(row.url)) });
			if (i === 3) row.bulkSave = true;
			expected.push({ key: articleKeyDigest(row.url), status: row.status, picked: i < 170 });
			await put(saves, row);
			await put(articles, { url: row.url, content: "synthetic body" });
		}));
	}
	expected.sort((a, b) => a.key.localeCompare(b.key));
	const reviewed = { owner, revision, entries: expected };
	const other = { ...key(2), userId: "another-owner", savedAt, status: "unread", provenance: { kind: "import" } };
	await put(saves, other);
	await put(saves, { ...other, userId: owner + "#queue/named", provenance: { kind: "web" } });
	const baseline = await inspectOwner(deps);
	assert.deepEqual(baseline.manifest, reviewed);
	assert.equal(baseline.additions.length, 168);
	await assert.rejects(applyReviewedOwner(deps, reviewed, now), { name: "TransactionCanceledException" });
	await beginPilot(deps);
	await assert.rejects(expandPilot(deps, manifestDigest(reviewed)), { name: "TransactionCanceledException" });
	await assert.rejects(applyReviewedOwner(deps, { ...reviewed, entries: expected.slice(1) }, now), /reviewed manifest/);
	assert.deepEqual(await reconcileOwner(deps, reviewed), { articleWrites: 168, replayWrites: 0 });
	assert.deepEqual(await applyReviewedOwner(deps, reviewed, now), { articleWrites: 0, replayWrites: 0 });
	assert.deepEqual(await get(saves, { userId: other.userId, url: other.url }), other);
	const admitted = await get(saves, key(3));
	assert.equal(admitted.savedAt, savedAt);
	assert.equal(admitted.personalUnreadOrderAt, savedAt);
	assert(admitted.personalPickedAt > admitted.savedAt);
	assert.equal((await get(articles, { url: key(3).url })).content, "synthetic body");
	await assert.rejects(rollbackOwner(deps), { name: "TransactionCanceledException" });
	const savedStore = initDynamoDbSavedArticleStore({ client, tableName: articles, userArticlesTableName: saves, logger: Logger.from(noopLogger), now });
	const choose = (i, picked, observedDecision) => savedStore.changePersonalPick({
		userId: owner, url: "https://" + key(i).url, picked,
		request: { requestedAt: now().toISOString(), attemptId: newSaveAttemptId(), observedDecision },
	});
	assert.equal(await choose(3, true, null), "updated");
	const adopted = await get(saves, key(3));
	assert.equal(adopted.personalInferenceRevision, undefined);
	assert.equal(await choose(4, false, null), "updated");
	const removed = await get(saves, key(4));
	assert.equal(await choose(4, true, null), "superseded");
	assert.equal(await choose(4, true, undefined), "superseded");
	const read = { ...await get(saves, key(5)), status: "read", readAt, personalScope: personalReadlistPartition(owner, "picked", "read"),
		personalOrder: personalReadlistOrder(readAt, ReaderArticleHashId.fromResourceUniqueId(key(5).url)) };
	await put(saves, read);
	await expandPilot(deps, manifestDigest(reviewed));
	const otherDeps = { ...deps, owner: other.userId, email: "second@example.invalid" };
	await put(users, { email: otherDeps.email, userId: other.userId });
	const otherRead = { ...other, status: "read", provenance: { kind: "web" } };
	await put(saves, otherRead);
	const otherReview = (await inspectOwner(otherDeps)).manifest;
	const racingClient = { send: async command => {
		if (command.input.TransactItems) {
			await put(users, { email: otherDeps.email, userId: other.userId, ageLockedAt: readAt });
		}
		return client.send(command);
	} };
	await assert.rejects(applyReviewedOwner({ ...otherDeps, client: racingClient }, otherReview), { name: "TransactionCanceledException" });
	assert.deepEqual(await get(saves, { userId: other.userId, url: other.url }), otherRead);
	await put(users, { email: otherDeps.email, userId: other.userId });
	const changedSource = { ...otherRead, provenance: { kind: "import" } };
	const sourceChange = { send: async command => {
		if (command.input.TransactItems) await put(saves, changedSource);
		return client.send(command);
	} };
	await assert.rejects(applyReviewedOwner({ ...otherDeps, client: sourceChange }, otherReview), { name: "TransactionCanceledException" });
	assert.deepEqual(await get(saves, { userId: other.userId, url: other.url }), changedSource);
	await assert.rejects(applyReviewedOwner(otherDeps, otherReview), /reviewed manifest/);
	await put(saves, otherRead);
	assert.deepEqual(await applyReviewedOwner(otherDeps, otherReview, now), { articleWrites: 1, replayWrites: 0 });
	const otherPicked = await get(saves, { userId: other.userId, url: other.url });
	assert.equal(otherPicked.personalOrder, personalReadlistOrder(savedAt, ReaderArticleHashId.fromResourceUniqueId(other.url)));
	await retireRevision(deps);
	await put(users, { email: otherDeps.email, userId: other.userId, ageLockedAt: readAt });
	await put(articles, { url: other.url, purgedAt: readAt });
	assert.deepEqual(await rollbackOwner(otherDeps), { articleWrites: 1 });
	assert.deepEqual(await get(saves, { userId: other.userId, url: other.url }), otherRead);
	assert.deepEqual(await get(articles, { url: other.url }), { url: other.url, purgedAt: readAt });
	await assert.rejects(beginPilot(deps), { name: "TransactionCanceledException" });
	assert.deepEqual(await rollbackOwner(deps), { articleWrites: 166 });
	assert.deepEqual(await rollbackOwner(deps), { articleWrites: 0 });
	assert.deepEqual(await get(saves, key(3)), adopted);
	assert.deepEqual(await get(saves, key(4)), removed);
	assert.equal((await get(saves, key(5))).readAt, readAt);
	assert.equal((await get(saves, key(0))).personalPickedAt, savedAt);
};
