const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { canonicalRemovalKey, handPickedRolloutKey, handPickedRolloutCheck } = require("@packages/article-store");
const { ReaderArticleHashId, personalReadlistOrder, personalReadlistPartition, qualifiesForHandPicked } = require("@packages/domain/article");
const { createRequire } = require("node:module");
const path = require("node:path");
const sdk = createRequire(path.resolve(__dirname, "../../../src/packages/storage-client/package.json"));
const { GetCommand, QueryCommand, TransactWriteCommand } = sdk("@aws-sdk/lib-dynamodb");

const fencedFields = ["savedAt", "restoredAt", "status", "readAt", "statusRevision", "provenance", "personalDecision",
	"personalPickedAt", "personalScope", "personalOrder", "personalInferenceRevision", "personalUnreadOrderAt", "personalPreviouslyUncertain"];

function fence(row) {
	const expressions = [], names = {}, values = {};
	for (const [i, field] of fencedFields.entries()) {
		const name = "#f" + i, value = ":f" + i;
		names[name] = field;
		if (row[field] === undefined) expressions.push(`attribute_not_exists(${name})`);
		else {
			expressions.push(name + " = " + value);
			values[value] = row[field];
		}
	}
	return { ConditionExpression: expressions.join(" AND "), ExpressionAttributeNames: names, ExpressionAttributeValues: values };
}

function articleKeyDigest(key) {
	return createHash("sha256").update(key).digest("hex");
}

async function* query(client, input) {
	let cursor;
	do {
		const page = await client.send(new QueryCommand({ ...input, ExclusiveStartKey: cursor }));
		yield* page.Items;
		cursor = page.LastEvaluatedKey;
	} while (cursor);
}

async function inspectOwner({ client, saves, owner, revision }) {
	const entries = [], additions = [], owned = [];
	const input = { TableName: saves, KeyConditionExpression: "userId = :owner", ExpressionAttributeValues: { ":owner": owner },
		ConsistentRead: true, ProjectionExpression: ["#url", ...fencedFields.map((_, i) => "#f" + i)].join(", "),
		ExpressionAttributeNames: { "#url": "url", ...fence({}).ExpressionAttributeNames } };
	for await (const row of query(client, input)) {
		if (row.url.startsWith("readplace:") || !row.savedAt || !["read", "unread"].includes(row.status)) continue;
		let picked = !!row.personalPickedAt;
		if (picked && row.personalInferenceRevision === revision) owned.push(row);
		if (!picked && !row.personalDecision && qualifiesForHandPicked(row.provenance)) {
			const marker = await client.send(new GetCommand({ TableName: saves, Key: canonicalRemovalKey(owner, row.url),
				ConsistentRead: true, ProjectionExpression: "personalDecision" }));
			if (!marker.Item?.personalDecision) {
				additions.push(row);
				picked = true;
			}
		}
		entries.push({ key: articleKeyDigest(row.url), status: row.status, picked });
	}
	entries.sort((a, b) => a.key.localeCompare(b.key));
	return { manifest: { owner, revision, entries }, additions, owned };
}

function sameManifest(actual, reviewed) {
	if (actual.owner !== reviewed.owner || actual.revision !== reviewed.revision || actual.entries.length !== reviewed.entries.length ||
		actual.entries.some((entry, i) => {
			const expected = reviewed.entries[i];
			return entry.key !== expected.key || entry.status !== expected.status || entry.picked !== expected.picked;
		})) throw new Error("Canonical article keys, read status or membership differ from the reviewed manifest. Reconcile activity before proceeding.");
}

async function changeRow({ client, saves, users, articles, email, owner, revision }, row, rollback, now) {
	const update = fence(row);
	const id = ReaderArticleHashId.fromResourceUniqueId(row.url);
	const order = personalReadlistOrder(row.status === "read" ? row.readAt ?? row.savedAt : row.savedAt, id);
	const previousUncertain = row.personalScope === personalReadlistPartition(owner, "uncertain", row.status);
	const restoreUncertain = rollback && row.personalPreviouslyUncertain;
	const attributes = ["personalPickedAt", "personalInferenceRevision", "personalUnreadOrderAt", "personalPreviouslyUncertain"];
	const values = update.ExpressionAttributeValues;
	if (rollback) {
		if (restoreUncertain) {
			values[":scope"] = personalReadlistPartition(owner, "uncertain", row.status);
			values[":order"] = order;
		} else attributes.push("personalScope", "personalOrder");
		update.UpdateExpression = (restoreUncertain ? "SET personalScope = :scope, personalOrder = :order " : "") + "REMOVE " + attributes.join(", ");
	} else {
		Object.assign(values, { ":at": now().toISOString(), ":rev": revision, ":saved": row.savedAt,
			":scope": personalReadlistPartition(owner, "picked", row.status), ":order": order });
		update.UpdateExpression = "SET personalPickedAt = :at, personalInferenceRevision = :rev, personalUnreadOrderAt = :saved, personalScope = :scope, personalOrder = :order";
		if (previousUncertain) {
			update.UpdateExpression += ", personalPreviouslyUncertain = :yes";
			values[":yes"] = true;
		}
	}
	const admissionChecks = rollback ? [
		{ ConditionCheck: { TableName: saves, Key: handPickedRolloutKey,
			ConditionExpression: "attribute_not_exists(#rev) OR #rev <> :rev", ExpressionAttributeNames: { "#rev": "revision" }, ExpressionAttributeValues: { ":rev": revision } } },
	] : [
		handPickedRolloutCheck(saves, owner, revision),
		{ ConditionCheck: { TableName: users, Key: { email }, ...activeAccount(owner) } },
		{ ConditionCheck: { TableName: articles, Key: { url: row.url }, ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(purgedAt)", ExpressionAttributeNames: { "#url": "url" } } },
	];
	const transactions = [
		...admissionChecks,
		{ ConditionCheck: { TableName: saves, Key: canonicalRemovalKey(owner, row.url), ConditionExpression: "attribute_not_exists(personalDecision) OR attribute_type(personalDecision, :nullType)", ExpressionAttributeValues: { ":nullType": "NULL" } } },
		{ Update: { TableName: saves, Key: { userId: owner, url: row.url }, ...update } },
	];
	await client.send(new TransactWriteCommand({ TransactItems: transactions }));
}

async function verifyIndex({ client, saves, owner }, manifest) {
	const expected = manifest.entries.filter(e => e.picked).map(e => e.status + "/" + e.key).sort();
	for (let attempt = 0; attempt < 30; attempt++) {
		const actual = [];
		for (const status of ["read", "unread"]) {
			const input = { TableName: saves, IndexName: "personalScope-personalOrder-index", KeyConditionExpression: "personalScope = :scope",
				ExpressionAttributeValues: { ":scope": personalReadlistPartition(owner, "picked", status) }, ProjectionExpression: "#url", ExpressionAttributeNames: { "#url": "url" } };
			for await (const row of query(client, input)) actual.push(status + "/" + articleKeyDigest(row.url));
		}
		if (actual.sort().length === expected.length && actual.every((key, i) => key === expected[i])) return;
		await delay(1000);
	}
	throw new Error("Hand Picked index differs from the reviewed keys.");
}

async function applyReviewedOwner(deps, reviewed, now = () => new Date()) {
	const before = await inspectOwner(deps);
	sameManifest(before.manifest, reviewed);
	for (const row of before.additions) await changeRow(deps, row, false, now);
	const replay = await inspectOwner(deps);
	sameManifest(replay.manifest, reviewed);
	if (replay.additions.length) throw new Error("Replay still has article writes pending.");
	await verifyIndex(deps, reviewed);
	return { articleWrites: before.additions.length, replayWrites: 0 };
}

async function rollbackOwner(deps) {
	const { owned } = await inspectOwner(deps);
	for (const row of owned) await changeRow(deps, row, true);
	return { articleWrites: owned.length };
}

function manifestDigest(manifest) {
	return createHash("sha256").update(JSON.stringify(manifest.entries)).digest("hex");
}

function activeAccount(owner) {
	return {
		ConditionExpression: "userId = :owner AND attribute_not_exists(deletedAt) AND attribute_not_exists(ageLockedAt)",
		ExpressionAttributeValues: { ":owner": owner },
	};
}

async function beginPilot({ client, saves, users, email, owner, revision }) {
	if (!owner || owner === "all" || !revision) throw new Error("Pilot requires one verified owner and a fresh revision.");
	await client.send(new TransactWriteCommand({ TransactItems: [
		{ ConditionCheck: { TableName: users, Key: { email }, ...activeAccount(owner) } },
		{ Put: { TableName: saves, Item: { userId: handPickedRolloutKey.userId, url: "readplace:rollout/revision/" + revision }, ConditionExpression: "attribute_not_exists(userId)" } },
		{ Put: { TableName: saves, Item: { ...handPickedRolloutKey, revision, audience: owner }, ConditionExpression: "attribute_not_exists(userId)" } },
	] }));
}

async function reconcileOwner(deps, reviewed) {
	const result = await applyReviewedOwner(deps, reviewed);
	const digest = manifestDigest(reviewed);
	const account = activeAccount(deps.owner);
	await deps.client.send(new TransactWriteCommand({ TransactItems: [
		handPickedRolloutCheck(deps.saves, deps.owner, deps.revision),
		{ Update: { TableName: deps.users, Key: { email: deps.email }, ConditionExpression: account.ConditionExpression,
			UpdateExpression: "SET handPickedRecovery = :checkpoint",
			ExpressionAttributeValues: { ...account.ExpressionAttributeValues, ":checkpoint": { revision: deps.revision, digest } } } },
	] }));
	return result;
}

async function expandPilot({ client, saves, users, email, owner, revision }, reviewedDigest) {
	const account = activeAccount(owner);
	await client.send(new TransactWriteCommand({ TransactItems: [
		{ ConditionCheck: { TableName: users, Key: { email }, ConditionExpression: account.ConditionExpression + " AND handPickedRecovery = :checkpoint",
			ExpressionAttributeValues: { ...account.ExpressionAttributeValues, ":checkpoint": { revision, digest: reviewedDigest } } } },
		{ Update: { TableName: saves, Key: handPickedRolloutKey, UpdateExpression: "SET #audience = :all", ConditionExpression: "#audience = :owner AND #rev = :rev",
			ExpressionAttributeNames: { "#audience": "audience", "#rev": "revision" }, ExpressionAttributeValues: { ":owner": owner, ":rev": revision, ":all": "all" } } },
	] }));
}

async function retireRevision({ client, saves, revision }) {
	await client.send(new TransactWriteCommand({ TransactItems: [
		{ Delete: { TableName: saves, Key: handPickedRolloutKey, ConditionExpression: "#rev = :rev",
			ExpressionAttributeNames: { "#rev": "revision" }, ExpressionAttributeValues: { ":rev": revision } } },
	] }));
}

module.exports = { inspectOwner, applyReviewedOwner, rollbackOwner, articleKeyDigest, manifestDigest, beginPilot, reconcileOwner, expandPilot, retireRevision };
