import assert from "node:assert/strict";
import { SavedLinksJobIdSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { initDynamoDbRemovedLinks } from "./dynamodb-removed-links";

type Item = Record<string, unknown>;
type Sent = { name: string; input: Item };
type Reply = (input: Item) => unknown;

const TABLE = "user-articles";
const ARTICLES = "articles";
const READER = UserIdSchema.parse("reader-1");
const HOLD = `${READER}#removed`;
const JOB = SavedLinksJobIdSchema.parse("2026-11-20T10:00:00.000Z-job");
const CUTOFF = new Date("2026-12-01T00:00:00.000Z");
const NOW = new Date("2026-12-02T00:00:00.000Z");
const STORED_KEY = "example.com/post";
const HELD_KEY = "readplace:removed/job/abc";

function createScriptedClient(script: Record<string, Reply[]>) {
	const sent: Sent[] = [];
	const send = async (command: { constructor: { name: string }; input: Item }) => {
		const name = command.constructor.name;
		sent.push({ name, input: command.input });
		if (name === "GetCommand" && Object(command.input.Key).userId === "readplace:hand-picked-rollout") {
			return script.rollout?.shift()?.(command.input) ?? {};
		}
		if (name === "GetCommand" && String(Object(command.input.Key).url).startsWith("readplace:removed-article/")) return {};
		const reply = script[name]?.shift();
		assert(reply, `no scripted reply left for ${name}`);
		return reply(command.input);
	};
	const removedLinks = initDynamoDbRemovedLinks({
		client: { send } as unknown as DynamoDBDocumentClient,
		userArticlesTableName: TABLE,
		articlesTableName: ARTICLES,
	});
	return { removedLinks, sent };
}

function emailLink(overrides: Item = {}): Item {
	return {
		userId: READER,
		url: STORED_KEY,
		status: "unread",
		savedAt: "2026-11-20T00:00:00.000Z",
		provenance: { kind: "email", senderEmail: "dan@tldr.tech" },
		title: "A post",
		...overrides,
	};
}

function heldRow(overrides: Item = {}): Item {
	return {
		...emailLink(),
		userId: HOLD,
		url: HELD_KEY,
		removedUrl: STORED_KEY,
		removedByJobId: JOB,
		removedAt: "2026-11-30T00:00:00.000Z",
		expiresAt: Math.floor(new Date("2026-12-30T00:00:00.000Z").getTime() / 1000),
		...overrides,
	};
}

const found = (item: Item | undefined): Reply => () => ({ Item: item });
const written: Reply = () => ({});
const cancelled =
	(...codes: string[]): Reply =>
	() => {
		throw new TransactionCanceledException({
			$metadata: {},
			message: "transaction cancelled",
			CancellationReasons: codes.map((Code) => ({ Code })),
		});
	};

const WORK = ReadlistSlugSchema.parse("work");
const LATER = ReadlistSlugSchema.parse("later");

const moveParams = { userId: READER, jobId: JOB, storedKey: STORED_KEY, cutoff: CUTOFF, senders: { kind: "all" as const }, readlists: [], kind: "link" as const, now: NOW };

function readlistCopy(readlist: string): Item {
	return { ...emailLink(), userId: `${READER}#queue/${readlist}` };
}

const batchFound =
	(...items: Item[]): Reply =>
	() => ({ Responses: { [TABLE]: items } });

function transactItems(sent: Sent[]): Item[] {
	const transaction = sent.find((s) => s.name === "TransactWriteCommand");
	assert(transaction);
	return Object(transaction.input).TransactItems;
}

describe("moveNewsletterLinkToHold", () => {
	it("copies every attribute into the holding partition and deletes the All row under the selection's conditions", async () => {
		const { removedLinks, sent } = createScriptedClient({ GetCommand: [found(emailLink())], TransactWriteCommand: [written] });

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });

		assert.equal(sent[0].input.ConsistentRead, true);
		const [put, remove] = transactItems(sent);
		const heldItem = Object(put).Put.Item;
		assert.equal(heldItem.userId, HOLD);
		assert.match(heldItem.url, /^readplace:removed\/2026-11-20T10:00:00.000Z-job\//);
		assert.equal(heldItem.title, "A post");
		assert.equal(heldItem.removedUrl, STORED_KEY);
		assert.equal(heldItem.removedByJobId, JOB);
		assert.equal(heldItem.removedAt, NOW.toISOString());
		assert.equal(heldItem.expiresAt, Math.floor(new Date("2027-01-01T00:00:00.000Z").getTime() / 1000));
		const deletion = Object(remove).Delete;
		assert.deepEqual(deletion.Key, { userId: READER, url: STORED_KEY });
		assert.match(deletion.ConditionExpression, /savedAt = :readSavedAt AND savedAt <= :cutoff AND #status = :unread/);
		assert.doesNotMatch(deletion.ConditionExpression, /viewedAt|lastSummaryOpenedAt|handPickedAt|personalPickedAt/);
		assert.equal(heldItem.heldReadlistRows, undefined);
		assert.equal(deletion.ExpressionAttributeValues[":readSavedAt"], "2026-11-20T00:00:00.000Z");
		assert.equal(deletion.ExpressionAttributeValues[":cutoff"], CUTOFF.toISOString());
	});

	it("removes the uncertain row from the listing index while preserving its position for restore", async () => {
		const personalScope = `${READER}#uncertain#unread`;
		const personalOrder = "2026-11-20T00:00:00.000Z#article";
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(emailLink({ personalScope, personalOrder }))], TransactWriteCommand: [written],
		});
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		const held = Object(transactItems(sent)[0]).Put.Item;
		assert.equal(held.personalScope, undefined);
		assert.equal(held.personalOrder, undefined);
		assert.equal(held.heldPersonalScope, personalScope);
		assert.equal(held.heldPersonalOrder, personalOrder);
	});

	it("checks the previously observed membership decision before holding an unpicked link", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(emailLink({ personalDecision: "previous" }))], TransactWriteCommand: [written],
		});
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		const deletion = Object(transactItems(sent)[1]).Delete;
		assert.match(deletion.ConditionExpression, /personalDecision = :decision/);
		assert.equal(deletion.ExpressionAttributeValues[":decision"], "previous");
	});

	it("holds a newsletter link the reader opened or added to Hand Picked", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [
				found(emailLink({ personalPickedAt: NOW.toISOString(), handPickedAt: NOW.toISOString() })),
				found(emailLink({ viewedAt: NOW.toISOString(), lastSummaryOpenedAt: NOW.toISOString() })),
			],
			TransactWriteCommand: [written, written],
		});
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
	});

	it("holds the link's copy in each readlist it was filed in and deletes it with the All row", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(emailLink())],
			BatchGetCommand: [batchFound(readlistCopy("work"))],
			TransactWriteCommand: [written],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold({ ...moveParams, readlists: [WORK, LATER] }), { outcome: "held" });

		const batch = sent.find((s) => s.name === "BatchGetCommand");
		assert(batch);
		assert.deepEqual(Object(batch.input).RequestItems[TABLE].Keys, [
			{ userId: `${READER}#queue/work`, url: STORED_KEY },
			{ userId: `${READER}#queue/later`, url: STORED_KEY },
		]);
		assert.equal(Object(batch.input).RequestItems[TABLE].ConsistentRead, true);
		const items = transactItems(sent);
		assert.equal(items.length, 4);
		assert.deepEqual(Object(items[0]).Put.Item.heldReadlistRows, [readlistCopy("work")]);
		assert.deepEqual(Object(items[3]).Delete, { TableName: TABLE, Key: { userId: `${READER}#queue/work`, url: STORED_KEY } });
	});

	it("does not select an absent row or one from a sender the reader did not choose", async () => {
		const { removedLinks, sent } = createScriptedClient({ GetCommand: [found(undefined), found(emailLink())] });

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "not-selected" });
		const chosen = { ...moveParams, senders: { kind: "chosen" as const, senderEmails: ["other@news.com"] } };
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(chosen), { outcome: "not-selected" });
		assert.equal(sent.length, 2);
	});

	it("holds an issue row only when asked to hold an issue", async () => {
		const issueKey = "inbox/reader-1/2026-11-20T00%3A00%3A00.000Z%23%3Cm%40x%3E";
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(emailLink({ url: issueKey })), found(emailLink({ url: issueKey }))],
			TransactWriteCommand: [written],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold({ ...moveParams, storedKey: issueKey }), { outcome: "not-selected" });
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold({ ...moveParams, storedKey: issueKey, kind: "issue" }), { outcome: "held" });
	});

	it("skips an unreadable row without writing", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(emailLink({ savedAt: 42 }))],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "skipped", reason: "unreadable" });
		assert.equal(sent.length, 1);
	});

	it("holds a link restored before the cutoff and skips one restored since", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [
				found(emailLink({ restoredAt: "2026-11-25T00:00:00.000Z" })),
				found(emailLink({ restoredAt: CUTOFF.toISOString() })),
			],
			TransactWriteCommand: [written],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "skipped", reason: "changed" });
	});

	it("reports a row that changed between the read and the delete as changed", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(emailLink()), found(emailLink({ savedAt: "2026-11-21T00:00:00.000Z" }))],
			TransactWriteCommand: [cancelled("None", "ConditionalCheckFailed")],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "skipped", reason: "changed" });
	});

	it("reports what the re-read row now is when it no longer qualifies", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(emailLink()), found(emailLink({ status: "read" }))],
			TransactWriteCommand: [cancelled("None", "ConditionalCheckFailed")],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "skipped", reason: "read" });
	});

	it("retries a transaction conflict and holds once it goes through", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(emailLink())],
			TransactWriteCommand: [cancelled("TransactionConflict", "None"), cancelled("None", "ThrottlingError"), written],
		});

		assert.deepEqual(await removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		assert.equal(sent.filter((s) => s.name === "TransactWriteCommand").length, 3);
	});

	it("throws after five conflicted attempts", async () => {
		const conflict = cancelled("TransactionConflict", "None");
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(emailLink())],
			TransactWriteCommand: [conflict, conflict, conflict, conflict, conflict],
		});

		await assert.rejects(removedLinks.moveNewsletterLinkToHold(moveParams), TransactionCanceledException);
	});

	it("throws a cancellation that is not retried, and any other failure", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(emailLink()), found(emailLink())],
			TransactWriteCommand: [
				cancelled("ValidationError", "None"),
				() => {
					throw new Error("network down");
				},
			],
		});

		await assert.rejects(removedLinks.moveNewsletterLinkToHold(moveParams), TransactionCanceledException);
		await assert.rejects(removedLinks.moveNewsletterLinkToHold(moveParams), /network down/);
	});
});

describe("restoreHeldLink", () => {
	const restoreParams = { userId: READER, heldKey: HELD_KEY, now: NOW };
	const destination = "destination.example.com/article";
	const alias = { rowKind: "alias", aliasTargetUrl: `https://${destination}` };

	it("is gone when the held row no longer exists", async () => {
		const { removedLinks } = createScriptedClient({ GetCommand: [found(undefined)] });

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "gone" });
	});

	it("leaves a link held when its shared article is absent or purged", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow()), found(undefined), found(heldRow()), found({ purgedAt: "2026-12-01T00:00:00.000Z" })],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "unrestorable" });
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "unrestorable" });
		assert.equal(sent[1].input.TableName, ARTICLES);
		assert.deepEqual(sent[1].input.Key, { url: STORED_KEY });
		assert.equal(sent.some((s) => s.name === "TransactWriteCommand"), false);
	});

	it("keeps the newsletter senders through a hold and its restore", async () => {
		const senders = new Set(["alpha@example.com", "dan@tldr.tech"]);
		const holding = createScriptedClient({ GetCommand: [found(emailLink({ emailSenders: senders }))], TransactWriteCommand: [written] });
		assert.deepEqual(await holding.removedLinks.moveNewsletterLinkToHold(moveParams), { outcome: "held" });
		const heldItem = Object(transactItems(holding.sent)[0]).Put.Item;
		assert.deepEqual(heldItem.emailSenders, senders);

		const restoring = createScriptedClient({ GetCommand: [found({ ...heldItem, removedByJobId: JOB }), found({})], TransactWriteCommand: [written] });
		assert.deepEqual(await restoring.removedLinks.restoreHeldLink({ ...restoreParams, heldKey: heldItem.url }), { outcome: "restored", storedKey: STORED_KEY });
		assert.deepEqual(Object(transactItems(restoring.sent)[0]).Put.Item.emailSenders, senders);
	});

	it("puts the row back into All without the hold fields and marks when it was restored", async () => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow()), found({})],
			TransactWriteCommand: [written],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		const [put, remove] = transactItems(sent);
		assert.deepEqual(Object(put).Put.Item, { ...emailLink(), restoredAt: NOW.toISOString() });
		assert.equal(Object(put).Put.ConditionExpression, "attribute_not_exists(#url)");
		assert.deepEqual(Object(remove).Delete.Key, { userId: HOLD, url: HELD_KEY });
	});

	it("restores an alias and its readlist copies under the destination key, preserving existing destination copies", async () => {
		const copies = [readlistCopy("work"), readlistCopy("later")];
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow({ heldReadlistRows: copies })), found(alias), found({})],
			TransactWriteCommand: [cancelled("None", "None", "None", "None", "ConditionalCheckFailed"), written],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: destination });
		assert.deepEqual(sent[2].input.Key, { url: destination });
		const items = transactItems(sent);
		assert.deepEqual(Object(items[0]).Put.Item, { ...emailLink(), url: destination, restoredAt: NOW.toISOString() });
		assert.match(Object(items[2]).ConditionCheck.ConditionExpression, /removedAt <= :at/);
		assert.match(Object(items[3]).ConditionCheck.ConditionExpression, /removedAt = :at/);
		assert.notDeepEqual(Object(items[2]).ConditionCheck.Key, Object(items[3]).ConditionCheck.Key);
		assert.deepEqual(Object(items[4]).Put.Item, { ...copies[0], url: destination });
		assert.equal(Object(items[4]).Put.ConditionExpression, "attribute_not_exists(#url)");
		const retry = Object(sent.filter((command) => command.name === "TransactWriteCommand")[1].input).TransactItems;
		assert.deepEqual(retry[4].Put.Item, { ...copies[1], url: destination });
	});

	it.each([undefined, { purgedAt: CUTOFF.toISOString() }, alias])("leaves an alias held when its destination has no restorable article (%j)", async (target) => {
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow()), found(alias), found(target)],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "unrestorable" });
		assert.equal(sent.some((command) => command.name === "TransactWriteCommand"), false);
	});

	it("leaves an alias held when the destination removal fence or existing save prevents restore", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(heldRow()), found(alias), found({}), found(heldRow()), found(alias), found({})],
			TransactWriteCommand: [cancelled("None", "None", "ConditionalCheckFailed"), cancelled("ConditionalCheckFailed")],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "unrestorable" });
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "already-in-all" });
	});

	it("retries a restore against the retired revision when the rollout changes during the transaction", async () => {
		const held = heldRow({ personalInferenceRevision: "pilot", personalPickedAt: CUTOFF.toISOString() });
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(held), found({}), found(held), found({})],
			rollout: [found({ revision: "pilot", audience: READER }), found(undefined)],
			TransactWriteCommand: [cancelled("None", "None", "None", "ConditionalCheckFailed"), written],
		});
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		const writes = sent.filter(command => command.name === "TransactWriteCommand");
		assert.equal(Object(writes[0].input).TransactItems[0].Put.Item.personalInferenceRevision, "pilot");
		assert.deepEqual(Object(writes[1].input).TransactItems[0].Put.Item, { ...emailLink(), restoredAt: NOW.toISOString() });
	});

	it("puts each held readlist copy back behind a check that its readlist is still open", async () => {
		const copies = [readlistCopy("work"), readlistCopy("later")];
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow({ heldReadlistRows: copies })), found({})],
			TransactWriteCommand: [written],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		const items = transactItems(sent);
		assert.equal(Object(items[0]).Put.Item.heldReadlistRows, undefined);
		assert.deepEqual(Object(items[3]).Put.Item, copies[0]);
		assert.deepEqual(Object(items[4]).ConditionCheck.Key, { userId: READER, url: "readplace:queue-def/work" });
		assert.equal(Object(items[4]).ConditionCheck.ConditionExpression, "attribute_exists(#url) AND attribute_not_exists(deletingAt)");
		assert.deepEqual(Object(items[5]).Put.Item, copies[1]);
		assert.deepEqual(Object(items[6]).ConditionCheck.Key, { userId: READER, url: "readplace:queue-def/later" });
	});

	it("drops a readlist the reader deleted since the removal and restores the rest", async () => {
		const copies = [readlistCopy("work"), readlistCopy("later")];
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow({ heldReadlistRows: copies })), found({})],
			TransactWriteCommand: [cancelled("None", "None", "None", "None", "ConditionalCheckFailed", "None", "None"), written],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		const retried = Object(sent.filter((s) => s.name === "TransactWriteCommand")[1].input).TransactItems;
		assert.equal(retried.length, 5);
		assert.deepEqual(retried[3].Put.Item, copies[1]);
	});

	it("restores only to All a link held before readlist copies were held", async () => {
		const { removedLinks, sent } = createScriptedClient({ GetCommand: [found(heldRow()), found({})], TransactWriteCommand: [written] });

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		assert.equal(transactItems(sent).length, 3);
	});

	it("returns a restored uncertain link to its original review position", async () => {
		const scope = `${READER}#uncertain#unread`;
		const order = "2026-11-20T00:00:00.000Z#article";
		const { removedLinks, sent } = createScriptedClient({
			GetCommand: [found(heldRow({ heldPersonalScope: scope, heldPersonalOrder: order })), found({})],
			TransactWriteCommand: [written],
		});
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "restored", storedKey: STORED_KEY });
		assert.deepEqual(Object(transactItems(sent)[0]).Put.Item, { ...emailLink(), personalScope: scope, personalOrder: order, restoredAt: NOW.toISOString() });
	});

	it("skips an expired hold and a hold superseded by a later removal", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(heldRow({ expiresAt: NOW.getTime() / 1000 })), found(heldRow()), found({})],
			TransactWriteCommand: [cancelled("None", "None", "ConditionalCheckFailed")],
		});
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "gone" });
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "unrestorable" });
	});

	it("is already in All when the reader saved the link again, and gone when another restore took it", async () => {
		const { removedLinks } = createScriptedClient({
			GetCommand: [found(heldRow()), found({}), found(heldRow()), found({})],
			TransactWriteCommand: [cancelled("ConditionalCheckFailed", "None"), cancelled("None", "ConditionalCheckFailed")],
		});

		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "already-in-all" });
		assert.deepEqual(await removedLinks.restoreHeldLink(restoreParams), { outcome: "gone" });
	});
});

describe("reading held links", () => {
	const expired = heldRow({ url: "readplace:removed/old/abc", expiresAt: Math.floor(NOW.getTime() / 1000) });

	it("pages the holding partition and leaves out links past their expiry", async () => {
		const { removedLinks, sent } = createScriptedClient({ QueryCommand: [() => ({ Items: [heldRow(), expired] })] });
		const pages: unknown[] = [];

		await removedLinks.forEachHeldLinkPage({ userId: READER, now: NOW, onPage: async (links) => void pages.push(links) });

		assert.equal(sent[0].input.TableName, TABLE);
		assert.equal(sent[0].input.IndexName, undefined);
		assert.deepEqual(Object(sent[0].input.ExpressionAttributeValues)[":userId"], HOLD);
		assert.deepEqual(pages, [
			[
				{
					heldKey: HELD_KEY,
					storedKey: STORED_KEY,
					jobId: JOB,
					removedAt: new Date("2026-11-30T00:00:00.000Z"),
					expiresAt: new Date("2026-12-30T00:00:00.000Z"),
					senderEmail: "dan@tldr.tech",
				},
			],
		]);
	});

	it("has held links only when the newest one is still live", async () => {
		const { removedLinks, sent } = createScriptedClient({
			QueryCommand: [() => ({ Items: [heldRow()] }), () => ({ Items: [expired] }), () => ({ Items: [] })],
		});

		assert.equal(await removedLinks.hasHeldLinks({ userId: READER, now: NOW }), true);
		assert.equal(await removedLinks.hasHeldLinks({ userId: READER, now: NOW }), false);
		assert.equal(await removedLinks.hasHeldLinks({ userId: READER, now: NOW }), false);
		assert.equal(sent[0].input.ScanIndexForward, false);
		assert.equal(sent[0].input.Limit, 1);
	});

	it("finds the live held copy of a stored key", async () => {
		const { removedLinks, sent } = createScriptedClient({
			QueryCommand: [() => ({ Items: [expired, heldRow()] }), () => ({ Items: [expired] })],
		});

		const link = await removedLinks.findHeldLink({ userId: READER, storedKey: STORED_KEY, now: NOW });
		assert.equal(link?.heldKey, HELD_KEY);
		assert.equal(await removedLinks.findHeldLink({ userId: READER, storedKey: STORED_KEY, now: NOW }), undefined);
		assert.equal(sent[0].input.FilterExpression, "#removedUrl = :storedKey");
		assert.equal(Object(sent[0].input.ExpressionAttributeNames)["#removedUrl"], "removedUrl");
		assert.equal(Object(sent[0].input.ExpressionAttributeValues)[":storedKey"], STORED_KEY);
	});
});
