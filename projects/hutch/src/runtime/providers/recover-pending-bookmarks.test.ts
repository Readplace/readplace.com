import assert from "node:assert/strict";
import {
	ANONYMOUS_VIEWER, MinutesSchema, SaveAttemptIdSchema, articleDestinationUrl,
	articleDisplayMetadata, bookmarkId, type SavedArticle, type SaveTrigger,
} from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { noopLogger } from "@packages/logger";
import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { z } from "zod";
import { initRecoverPendingBookmarks } from "./recover-pending-bookmarks";

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const other = UserIdSchema.parse("00000000000000000000000000000002");
const readlist = DEFAULT_READLIST_SLUG;
const start = "2026-12-01T00:00:00.000Z";
const deadline = "2026-12-01T00:24:00.000Z";

function pending(attempt = "attempt") {
	const url = `https://link.mail.beehiiv.com/ss/c/${attempt}`;
	const destinationUrl = articleDestinationUrl({ url, displayUrl: undefined });
	const saveAttemptId = SaveAttemptIdSchema.parse(attempt);
	const detail = { userId, url, readlist, saveAttemptId, provenance: { kind: "web" }, saveTrigger: "manual", bookmarkCommitted: true };
	const article: SavedArticle = {
		id: bookmarkId(userId, url), userId, url, destinationUrl,
		metadata: articleDisplayMetadata({ url, destinationUrl, title: "", siteName: "", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined }),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(0),
		status: "unread", savedAt: new Date(start),
		bookmark: { status: "pending", submittedUrl: url, attemptId: saveAttemptId },
	};
	const row = { userId, url: `readplace:submission/${attempt}`, submission: JSON.stringify(detail), attemptedAt: start };
	return { detail, article, row };
}

const { detail, article, row } = pending();

function setup(options: {
	articles?: SavedArticle[];
	rows?: unknown[];
	now?: string;
	fail?: "lookup" | "publish" | "claimed";
	claimBookmarkRecovery?: jest.Mock;
} = {}) {
	const articles = options.articles ?? [article];
	const page = async () => ({ articles, page: 1, pageSize: 20, hasMore: false });
	const one = async () => articles[0] ?? null;
	const requests: unknown[] = [];
	const client: Pick<DynamoDBDocumentClient, "send"> = {
		send: async command => {
			const { input } = z.object({ input: z.looseObject({}) }).parse(command);
			requests.push(input);
			if ("RequestItems" in input) {
				if (options.fail === "lookup") throw new Error("unavailable");
				return { Responses: { saves: options.rows ?? [row] } };
			}
			if (options.fail === "claimed") throw new ConditionalCheckFailedException({ $metadata: {}, message: "claimed" });
			return {};
		},
	};
	const error = jest.fn();
	const info = jest.fn();
	const claimBookmarkRecovery = options.claimBookmarkRecovery ?? jest.fn(async (): Promise<SaveTrigger | undefined> => "automatic");
	const { published, publishEvent } = initRecordingPublishEvent();
	const reads = initRecoverPendingBookmarks({
		store: {
			findArticleById: one, findReadlistArticleById: one,
			findArticlesByUser: page, findReadlistArticles: page, findArticlesAcrossReadlists: page,
		},
		client, tableName: "saves", logger: { ...noopLogger, error, info }, claimBookmarkRecovery,
		now: () => new Date(options.now ?? deadline),
		publishEvent: options.fail === "publish" ? async () => { throw new Error(detail.url); } : publishEvent,
	});
	return { reads, published, requests, error, info, claimBookmarkRecovery };
}

describe("recovery of a committed bookmark", () => {
	it("republishes the original submission only after claiming the next 24 minutes", async () => {
		const { reads, requests, published } = setup();
		expect((await reads.findArticlesByUser({ userId })).articles).toEqual([article]);
		expect(requests).toMatchObject([
			{ RequestItems: { saves: { Keys: [{ userId, url: row.url }], ConsistentRead: true } } },
			{
				Key: { userId, url: row.url },
				ConditionExpression: "submission = :submission AND attemptedAt <= :before",
				UpdateExpression: "SET attemptedAt = :now",
				ExpressionAttributeValues: { ":submission": row.submission, ":before": start, ":now": deadline },
			},
		]);
		expect(published).toEqual([{ detailType: "SubmitLinkCommand", detail }]);
	});

	it("leaves the normal retry window and unrelated cards alone", async () => {
		const fresh = setup({ now: "2026-12-01T00:23:59.999Z" });
		await fresh.reads.findReadlistArticles({ userId, readlist });
		expect(fresh.requests).toEqual([]);
		const unrelated = setup({ articles: [{ ...article, userId: other }, { ...article, bookmark: undefined }] });
		await unrelated.reads.findArticlesAcrossReadlists({ userId });
		expect(unrelated.requests).toEqual([]);
		const missing = setup({ articles: [] });
		expect(await missing.reads.findArticleById(article.id, userId)).toBeNull();
		expect(missing.requests).toEqual([]);
	});

	it("skips a recent retry even when the card is older", async () => {
		const { reads, requests, published } = setup({ rows: [{ ...row, attemptedAt: deadline }] });
		await reads.findReadlistArticleById({ id: article.id, userId, readlist });
		expect(requests).toHaveLength(1);
		expect(published).toEqual([]);
	});

	it("does not replay when another reader wins the claim", async () => {
		const { reads, published, error } = setup({ fail: "claimed" });
		expect(await reads.findArticleById(article.id, userId)).toEqual(article);
		expect(published).toEqual([]);
		expect(error.mock.calls).toEqual([]);
	});

	it.each([
		{ ...row, userId: other },
		{ ...row, submission: JSON.stringify({ ...detail, userId: other }) },
		{ ...row, submission: JSON.stringify({ ...detail, saveAttemptId: "different" }) },
		{ ...row, submission: JSON.stringify({ ...detail, url: "https://other.example" }) },
		{ ...row, submission: JSON.stringify({ ...detail, bookmarkCommitted: undefined }) },
		{ ...row, submission: JSON.stringify({ url: detail.url, saveAttemptId: detail.saveAttemptId }) },
	])("rejects mismatched or uncommitted submissions (case %#)", async badRow => {
		const { reads, requests, error, published } = setup({ rows: [badRow] });
		await reads.findArticlesByUser({ userId });
		expect(requests).toHaveLength(1);
		expect(published).toEqual([]);
		expect(error).toHaveBeenCalledWith("Failed to recover pending bookmark", { key: row.url });
	});

	it.each(["lookup", "publish"] as const)("keeps the card visible on %s failure without logging personal links", async fail => {
		const { reads, error } = setup({ fail });
		expect(await reads.findArticleById(article.id, userId)).toEqual(article);
		expect(error).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(error.mock.calls).includes(detail.url)).toBe(false);
	});

	it("limits recovery to three submissions per page", async () => {
		const items = ["one", "two", "three", "four"].map(pending);
		const { reads, published } = setup({ articles: items.map(item => item.article), rows: items.map(item => item.row) });
		await reads.findArticlesAcrossReadlists({ userId });
		expect(published).toHaveLength(3);
	});
});

describe("recovery of an exhausted bookmark on a visit", () => {
	const day = 24 * 60 * 60 * 1000;
	const exhausted = (attempt: string, overrides: Partial<SavedArticle> = {}): SavedArticle => {
		const { article: card } = pending(attempt);
		assert(card.bookmark);
		return { ...card, provenance: { kind: "email", senderEmail: "news@example.com" }, bookmark: { ...card.bookmark, status: "exhausted" }, ...overrides };
	};
	const afterADay = new Date(new Date(start).getTime() + day).toISOString();

	it("claims one exhausted card a day after it was saved and resubmits it once, without newsletter side effects", async () => {
		const card = exhausted("first");
		const { reads, published, requests, claimBookmarkRecovery, info } = setup({ articles: [card, exhausted("second")], now: afterADay });
		expect((await reads.findArticlesByUser({ userId })).articles).toHaveLength(2);
		expect(requests).toEqual([]);
		expect(claimBookmarkRecovery).toHaveBeenCalledTimes(1);
		expect(claimBookmarkRecovery).toHaveBeenCalledWith({ userId, bookmark: card.bookmark, next: { count: 1, claimedAt: afterADay } });
		expect(published).toEqual([{ detailType: "SubmitLinkCommand", detail: {
			url: card.url, userId, saveAttemptId: SaveAttemptIdSchema.parse("first"), provenance: card.provenance, readlist,
			saveTrigger: "automatic", requestedAt: start, bookmarkCommitted: true, recovery: true,
		} }]);
		expect(JSON.stringify(info.mock.calls).includes(card.url)).toBe(false);
	});

	it("resubmits a card the reader saved by hand as a manual save", async () => {
		const card = exhausted("by-hand");
		const { reads, published } = setup({ articles: [card], now: afterADay, claimBookmarkRecovery: jest.fn(async (): Promise<SaveTrigger | undefined> => "manual") });
		await reads.findArticlesByUser({ userId });
		expect(published).toEqual([{ detailType: "SubmitLinkCommand", detail: {
			url: card.url, userId, saveAttemptId: SaveAttemptIdSchema.parse("by-hand"), provenance: card.provenance, readlist,
			saveTrigger: "manual", requestedAt: start, bookmarkCommitted: true, recovery: true,
		} }]);
	});

	it("leaves a card alone before its next lookup is due, after two lookups, for another reader or without provenance", async () => {
		const spent = exhausted("spent");
		assert(spent.bookmark);
		const { reads, claimBookmarkRecovery, published } = setup({
			now: afterADay,
			articles: [
				exhausted("fresh", { savedAt: new Date(afterADay) }),
				{ ...spent, bookmark: { ...spent.bookmark, recovery: { count: 2, claimedAt: start } } },
				exhausted("other", { userId: other }),
				exhausted("legacy", { provenance: undefined }),
			],
		});
		await reads.findArticleById(spent.id, userId);
		await reads.findArticlesAcrossReadlists({ userId });
		expect(claimBookmarkRecovery).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});

	it("does not resubmit when a concurrent visit already claimed the lookup", async () => {
		const { reads, published } = setup({ articles: [exhausted("raced")], now: afterADay, claimBookmarkRecovery: jest.fn(async () => undefined) });
		await reads.findReadlistArticleById({ id: article.id, userId, readlist });
		expect(published).toEqual([]);
	});

	it("keeps the card readable when the claim fails and logs no personal link", async () => {
		const card = exhausted("broken");
		const { reads, error } = setup({ articles: [card], now: afterADay, claimBookmarkRecovery: jest.fn(async () => { throw new Error(card.url); }) });
		expect(await reads.findArticleById(card.id, userId)).toEqual(card);
		expect(error).toHaveBeenCalledWith("Failed to recover exhausted bookmark", { attemptId: "broken" });
		expect(JSON.stringify(error.mock.calls).includes(card.url)).toBe(false);
	});
});
