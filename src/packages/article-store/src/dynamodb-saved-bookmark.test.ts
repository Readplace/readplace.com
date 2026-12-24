import assert from "node:assert/strict";
import { bookmarkKey, calculateReadTime, SaveAttemptIdSchema, type SavedBookmark } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { ArticlePurgedAfterRequest, type SaveArticleParams } from "@packages/provider-contracts/article-store";
import { ConditionalCheckFailedException, createDynamoDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { z } from "zod";
import { initClaimSavedBookmarkRecovery, initExhaustSavedBookmark, initSavedBookmarkStore } from "./dynamodb-saved-bookmark";
import { savedBookmarkFromRow } from "./dynamodb-saved-article-store";
import { canonicalRemovalKey, readlistDefinitionKey } from "./user-readlist-partition";
import { readlistRemovedAtAttribute } from "./readlist-removal-marker";

const userId = UserIdSchema.parse("reader");
const submittedUrl = "https://link.mail.beehiiv.com/ss/c/u001.saved";
const url = "https://publisher.example/story";
const target = "publisher.example/story";
const attemptId = SaveAttemptIdSchema.parse("attempt");
const bookmark: SavedBookmark = { submittedUrl, attemptId, status: "pending" };
const savedAt = new Date("2026-12-15T00:00:00.000Z");
const earlier = "2026-12-14T00:00:00.000Z";
const later = "2026-12-16T00:00:00.000Z";
const key = bookmarkKey(userId, submittedUrl);
const list = ReadlistSlugSchema.parse("news");
const named = `${userId}#queue/${list}`;
const openDefinition = { userId, url: readlistDefinitionKey(list), queueSlug: list };
const submission = { url: submittedUrl, userId, saveAttemptId: attemptId, bookmarkCommitted: true, readlist: DEFAULT_READLIST_SLUG,
	saveTrigger: "manual", provenance: { kind: "web" }, requestedAt: savedAt.toISOString() } as const;
const params: SaveArticleParams = {
	userId, url: submittedUrl, savedAt, saveTrigger: "manual", provenance: { kind: "web" }, bookmark, submission,
	estimatedReadTime: calculateReadTime(0), metadata: { title: "Story", siteName: "Publisher", wordCount: 0, excerpt: "" },
};
const resolve: SaveArticleParams = { ...params, url, bookmark: undefined, submission: undefined, resolvingBookmark: bookmark, requestedAt: savedAt };
const pending = { userId, url: key, bookmark, savedAt: savedAt.toISOString(), status: "unread", provenance: params.provenance };
const destination = { userId, url: target, savedAt: earlier, readAt: earlier, status: "read", provenance: { kind: "web" } };
const Row = z.looseObject({ url: z.string(), userId: z.string() });
const Command = z.object({ input: z.object({ Key: Row.optional(), ReturnValues: z.string().optional(), TransactItems: z.array(z.object({
	Put: z.object({ Item: Row }).optional(), Delete: z.object({ Key: Row }).optional(),
})).optional() }) });

function harness(initial: z.infer<typeof Row>[] = [], opts: { failures?: Error[]; conditionFailed?: boolean } = {}) {
	const data = new Map(initial.map(item => [JSON.stringify([item.userId, item.url]), item]));
	const item = (url: string, owner: string = userId) => data.get(JSON.stringify([owner, url]));
	const send = jest.fn(async (command: object) => {
		const { input } = Command.parse(command);
		if (command.constructor.name === "QueryCommand") return { Items: [{ queueSlug: list, createdAt: earlier }] };
		if (command.constructor.name === "UpdateCommand") {
			if (opts.conditionFailed) throw new ConditionalCheckFailedException({ $metadata: {}, message: "stale" });
			return input.ReturnValues === "ALL_OLD" && input.Key ? { Attributes: item(input.Key.url, input.Key.userId) } : {};
		}
		if (input.Key) return { Item: item(input.Key.url, input.Key.userId) };
		const failure = opts.failures?.shift();
		if (failure) throw failure;
		assert(input.TransactItems);
		for (const change of input.TransactItems) {
			const row = change.Put?.Item ?? change.Delete?.Key;
			if (!row) continue;
			const id = JSON.stringify([row.userId, row.url]);
			if (change.Put) data.set(id, row);
			else data.delete(id);
		}
		return {};
	});
	const client = Object.assign(createDynamoDocumentClient(), { send });
	const store = initSavedBookmarkStore({
		client, userArticlesTableName: "saves", rateLimitsTableName: "rate-limits", now: () => savedAt, hydrate: savedBookmarkFromRow,
		readResolved: async (_input, createdUserArticle) => ({
			saved: savedBookmarkFromRow(pending, userId), createdUserArticle, wroteUserArticle: false, notFiledInto: [],
		}),
	});
	return {
		...store, item, send,
		exhaust: initExhaustSavedBookmark({ client, userArticlesTableName: "saves" }),
		claim: initClaimSavedBookmarkRecovery({ client, userArticlesTableName: "saves" }),
	};
}

describe("durable bookmark writes", () => {
	it("commits owner, filing and recoverable work once and leaves them visible after exhaustion", async () => {
		const h = harness([openDefinition]);
		const save = { ...params, readlists: [list, list], bulkSave: true as const, personalPick: { requestedAt: savedAt.toISOString(), attemptId } };
		const first = await h.save(save, bookmark, false);
		expect(first).toMatchObject({ dispatchStored: true, createdUserArticle: true, saved: { bookmark, url: submittedUrl, personalPickedAt: savedAt } });
		expect(h.item(key, named)).toMatchObject({ bookmark });
		expect(h.item("readplace:submission/attempt")?.submission).toBe(JSON.stringify(submission));
		expect((await h.save(save, bookmark, false)).wroteUserArticle).toBe(false);
		expect(h.send.mock.calls.filter(([command]) => command.constructor.name === "TransactWriteCommand")).toHaveLength(1);
		const exhausted: SavedBookmark = { ...bookmark, status: "exhausted" };
		await h.save({ ...params, submission: undefined, bookmark: exhausted }, exhausted, false);
		expect(h.item(key)).toMatchObject({ bookmark: exhausted });
		expect(h.item(key, named)).toMatchObject({ bookmark: exhausted });
		expect(h.item("readplace:submission/attempt")).toBeUndefined();
	});

	it("merges a manually re-saved destination into unread at the original position and preserves both handles", async () => {
		const h = harness([destination, pending, { ...pending, userId: named }]);
		await h.save(resolve, bookmark, false);
		expect(h.item(key)).toMatchObject({ bookmarkTarget: target, resolvedAttempt: attemptId, submittedUrl });
		expect(h.item(target)).toMatchObject({ status: "unread", savedAt: savedAt.toISOString() });
		expect(h.item(target)?.readAt).toBeUndefined();
		expect(h.item(target)?.bookmark).toBeUndefined();
		expect(h.item(target, named)).toMatchObject({ status: "unread" });
		expect((await h.save(resolve, bookmark, false)).createdUserArticle).toBe(false);
		expect((await h.save(params, bookmark, false)).wroteUserArticle).toBe(false);
		expect(h.item(key)?.bookmarkTarget).toBe(target);
	});

	it("applies a read or unpick that occurred on the pending card and preserves sender attribution", async () => {
		const h = harness([{ ...pending, status: "read", readAt: later, statusRevision: 1, personalDecision: later, emailSenders: new Set(["one"]) },
			{ ...destination, personalPickedAt: earlier, personalDecision: earlier, emailSenders: new Set(["two"]) }]);
		await h.save(resolve, bookmark, false);
		expect(h.item(target)).toMatchObject({ status: "read", readAt: later, personalDecision: later, emailSenders: new Set(["one", "two"]) });
		expect(h.item(target)?.personalPickedAt).toBeUndefined();
	});

	it("keeps newer reader actions on the destination including a named readlist removal", async () => {
		const h = harness([{ ...pending, personalDecision: earlier, personalPickedAt: earlier }, { ...pending, userId: named },
			{ ...destination, readAt: later, personalDecision: later, [readlistRemovedAtAttribute(list)]: later }]);
		await h.save(resolve, bookmark, false);
		expect(h.item(target)).toMatchObject({ status: "read", readAt: later, personalDecision: later });
		expect(h.item(target)?.personalPickedAt).toBeUndefined();
		expect(h.item(target, named)).toBeUndefined();
	});

	it("carries a new pick to its canonical position while automatic saves preserve read status", async () => {
		const h = harness([{ ...pending, personalDecision: later, personalPickedAt: earlier }, destination]);
		await h.save({ ...resolve, saveTrigger: "automatic" }, bookmark, false);
		expect(h.item(target)).toMatchObject({ status: "read", personalPickedAt: earlier, personalDecision: later, personalScope: "reader#picked#read" });
	});

	it("does not carry an old resolved target into a new private membership", async () => {
		const alias = { userId, url: key, bookmarkTarget: target, resolvedAttempt: "prior" };
		const h = harness([openDefinition, alias, { ...alias, userId: named }]);
		await h.save({ ...params, readlists: [list] }, bookmark, false);
		expect(h.item(key, named)?.bookmarkTarget).toBeUndefined();
		expect(h.item(key)?.bookmarkTarget).toBeUndefined();
	});

	it("keeps a protected manual source, position and senders on a repeated automatic save", async () => {
		const h = harness([{ ...pending, savedAt: earlier, bookmark: { ...bookmark, attemptId: "old" }, emailSenders: new Set(["old"]) }]);
		await h.save({ ...params, saveTrigger: "automatic", provenance: { kind: "email", senderEmail: "new" } }, bookmark, true);
		expect(h.item(key)).toMatchObject({ savedAt: earlier, provenance: params.provenance, emailSenders: new Set(["old", "new"]) });
	});

	it("refuses removed, superseded and already deleted targets without creating another card", async () => {
		for (const initial of [[], [pending, { ...canonicalRemovalKey(userId, target), removedAt: later }],
			[{ ...pending, bookmark: { ...bookmark, attemptId: "new" } }], [{ userId, url: key, bookmarkTarget: target, resolvedAttempt: attemptId }]]) {
			const h = harness(initial);
			await expect(h.save(resolve, bookmark, false)).rejects.toThrow(ArticlePurgedAfterRequest);
			expect(h.item(target)).toBeUndefined();
		}
	});

	it("re-reads a raced membership and propagates storage failures", async () => {
		const conflict = (Code: string) => new TransactionCanceledException({ $metadata: {}, message: "conflict", CancellationReasons: [{ Code }] });
		const h = harness([], { failures: [conflict("TransactionConflict"), conflict("ConditionalCheckFailed")] });
		expect((await h.save(params, bookmark, false)).createdUserArticle).toBe(true);
		for (const failures of [[new Error("lost")], [conflict("ValidationError")], Array(5).fill(conflict("TransactionConflict"))]) {
			await expect(harness([], { failures }).save(params, bookmark, false)).rejects.toThrow();
		}
	});

	it.each([
		{ readlist: "being deleted", definition: [{ ...openDefinition, deletingAt: later }] },
		{ readlist: "already deleted", definition: [] },
	])("a save that names a readlist $readlist is written to \"All\" and says which readlist it left out", async ({ definition }) => {
		const h = harness(definition);
		const save = { ...params, readlists: [DEFAULT_READLIST_SLUG, list] };
		expect(await h.save(save, bookmark, false)).toMatchObject({ createdUserArticle: true, notFiledInto: [list] });
		expect(h.item(key)).toMatchObject({ bookmark });
		expect(h.item(key, named)).toBeUndefined();
		expect(await h.save(save, bookmark, false)).toMatchObject({ createdUserArticle: false, notFiledInto: [list] });
	});

	it("names no readlist as left out once a repeated save finds its copy, before and after the link resolves", async () => {
		const h = harness([openDefinition]);
		const save = { ...params, readlists: [list] };
		expect((await h.save(save, bookmark, false)).notFiledInto).toEqual([]);
		expect((await h.save(save, bookmark, false)).notFiledInto).toEqual([]);
		await h.save(resolve, bookmark, false);
		expect((await h.save(save, bookmark, false)).notFiledInto).toEqual([]);
	});

	it("checks in the save's own transaction that each named readlist is still open", async () => {
		const h = harness([openDefinition]);
		await h.save({ ...params, readlists: [list] }, bookmark, false);
		const write = h.send.mock.calls.map(([command]) => command).find((command) => command.constructor.name === "TransactWriteCommand");
		expect(write).toMatchObject({ input: { TransactItems: expect.arrayContaining([{ ConditionCheck: expect.objectContaining({
			Key: { userId, url: readlistDefinitionKey(list) },
			ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(deletingAt)",
		}) }]) } });
	});

	it("saves the link in \"All\", charged once, when the named readlist stays busy for five attempts", async () => {
		const conflict = new TransactionCanceledException({ $metadata: {}, message: "conflict", CancellationReasons: [{ Code: "TransactionConflict" }] });
		const h = harness([openDefinition], { failures: Array(5).fill(conflict) });
		const dailySaveCharge = { rule: { limit: 2, windowSeconds: 86400 }, windowStartSeconds: 86400, retryAfterSeconds: 1000 };
		expect(await h.save({ ...params, readlists: [list], dailySaveCharge }, bookmark, false)).toMatchObject({ createdUserArticle: true, notFiledInto: [list] });
		expect(h.item(key)).toMatchObject({ bookmark });
		expect(h.item(key, named)).toBeUndefined();
		const writes = h.send.mock.calls.filter(([command]) => command.constructor.name === "TransactWriteCommand");
		expect(writes).toHaveLength(6);
		const { input } = z.object({ input: z.unknown() }).parse(writes[5][0]);
		expect(JSON.stringify(input).match(/daily-saves#/g)).toHaveLength(1);
	});

	it.each([true, false])("only exhausts the matching generation from a dead letter (superseded %p)", async conditionFailed => {
		const h = harness([], { conditionFailed });
		expect(await h.exhaust({ userId, url: submittedUrl, attemptId })).toBe(!conditionFailed);
	});
});

it("preserves the first newsletter sender through resolution without an existing destination", async () => {
	const h = harness();
	const provenance = { kind: "email", senderEmail: "author@example.org" } as const;
	await h.save({ ...params, provenance, saveTrigger: "automatic" }, bookmark, false);
	await h.save({ ...resolve, provenance, saveTrigger: "automatic" }, bookmark, false);
	expect(h.item(target)?.emailSenders).toEqual(new Set([provenance.senderEmail]));
});

it("applies a later pick while keeping a previously chosen position", async () => {
	const h = harness([{ ...pending, bookmark: { ...bookmark, attemptId: "old" }, savedAt: earlier, personalPickedAt: earlier,
		personalUnreadOrderAt: earlier, personalDecision: earlier }]);
	const attached = await h.save({ ...params, personalPick: { requestedAt: savedAt.toISOString(), attemptId } }, bookmark, true);
	expect(attached.wroteUserArticle).toBe(false);
	expect(h.item(key)).toMatchObject({ personalPickedAt: earlier, personalUnreadOrderAt: earlier });
});

describe("recovery of an exhausted bookmark", () => {
	const exhausted: SavedBookmark = { ...bookmark, status: "exhausted" };
	const recovery = { count: 1, claimedAt: later };
	const updates = (h: ReturnType<typeof harness>) =>
		h.send.mock.calls.filter(([command]) => command.constructor.name === "UpdateCommand").map(([command]) => z.object({ input: z.looseObject({}) }).parse(command).input);

	it("claims the owner row only while it still holds the exhausted attempt it was read with, then copies the claim to each list", async () => {
		const h = harness([{ ...pending, bookmark: exhausted }]);
		expect(await h.claim({ userId, bookmark: exhausted, next: recovery })).toBe("automatic");
		expect(updates(h)).toMatchObject([
			{
				Key: { userId, url: key },
				ConditionExpression: "bookmark.attemptId = :attempt AND bookmark.#state = :exhausted AND attribute_not_exists(bookmark.recovery)",
				UpdateExpression: "SET bookmark.recovery = :next",
				ExpressionAttributeValues: { ":attempt": attemptId, ":exhausted": "exhausted", ":next": recovery },
				ReturnValues: "ALL_OLD",
			},
			{ Key: { userId: named, url: key }, ConditionExpression: "bookmark.attemptId = :attempt", ExpressionAttributeValues: { ":next": recovery } },
		]);
	});

	it("names the previous claim for a second lookup and refuses when another visit claimed first", async () => {
		const h = harness([], { conditionFailed: true });
		const second = { count: 2, claimedAt: "2026-12-17T00:00:00.000Z" };
		expect(await h.claim({ userId, bookmark: { ...exhausted, recovery }, next: second })).toBeUndefined();
		expect(updates(h)).toMatchObject([{
			ConditionExpression: "bookmark.attemptId = :attempt AND bookmark.#state = :exhausted AND bookmark.recovery.claimedAt = :seen",
			ExpressionAttributeValues: { ":seen": later, ":next": second },
		}]);
	});

	it("answers with a manual trigger for a card the reader saved by hand, so its recovery re-saves like the first attempt", async () => {
		const h = harness([{ ...pending, bookmark: exhausted, handPickedAt: savedAt.toISOString() }]);
		expect(await h.claim({ userId, bookmark: exhausted, next: recovery })).toBe("manual");
	});

	it("moves an already-read destination back to unread when a manual card's recovery resolves onto it", async () => {
		const claimed = { ...exhausted, recovery };
		const h = harness([destination, { ...pending, bookmark: claimed, handPickedAt: savedAt.toISOString() }]);
		const saveTrigger = await h.claim({ userId, bookmark: claimed, next: { count: 2, claimedAt: later } });
		assert(saveTrigger);
		await h.save({ ...resolve, saveTrigger, resolvingBookmark: claimed }, claimed, false);
		expect(h.item(target)).toMatchObject({ status: "unread", savedAt: savedAt.toISOString() });
	});

	it("keeps the lookup count when the recovery attempt is exhausted again", async () => {
		const claimed = { ...exhausted, recovery };
		const h = harness([{ ...pending, bookmark: claimed }, { ...pending, userId: named, bookmark: claimed }]);
		await h.save({ ...params, submission: undefined, bookmark: exhausted }, exhausted, false);
		expect(h.item(key)).toMatchObject({ bookmark: claimed });
		expect(h.item(key, named)).toMatchObject({ bookmark: claimed });
	});
});
