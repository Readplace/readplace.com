import assert from "node:assert/strict";
import { canonicalRemovalKey, readlistPartitionValue } from "@packages/article-store";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { bookmarkKey, type SavedBookmark, SaveAttemptIdSchema } from "@packages/domain/article";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import { type DynamoDBDocumentClient, TransactionCanceledException } from "@packages/storage-client";
import { initHeldHighlights } from "./held-highlights";

type Marker = { userId: string; url: string; highlightsHeldUntil?: number; highlightsHeldUrl?: string; removedAt?: string };
type UnresolvedLink = { userId: UserId; url: string; bookmark: SavedBookmark; savedAt?: string };
type Command = {
	constructor: { name: string };
	input: {
		Key?: { userId: string; url: string };
		ConsistentRead?: boolean;
		IndexName?: string;
		ExclusiveStartKey?: { page: number };
		KeyConditionExpression?: string;
		FilterExpression?: string;
		ExpressionAttributeValues?: Record<string, unknown>;
		TransactItems?: { Update: { Key: { userId: string }; UpdateExpression: string; ConditionExpression: string; ExpressionAttributeValues: Record<string, unknown> } }[];
	};
};

const articleUrl = "https://example.org/story?id=7";
const articleKey = "example.org/story?id=7";
const reader = UserIdSchema.parse("reader");
const otherReader = UserIdSchema.parse("other-reader");
const weekend = ReadlistSlugSchema.parse("weekend");
const now = new Date("2026-12-31T00:00:00.000Z");
const today = now.getTime() / 1000;
const DAY = 86400;
const trackerLink = { submittedUrl: "https://link.mail.beehiiv.com/ss/c/story", attemptId: SaveAttemptIdSchema.parse("tracker") };
const linkKey = bookmarkKey(reader, trackerLink.submittedUrl);
const submissionKey = `readplace:submission/${trackerLink.attemptId}`;
const removedAt = new Date(now.getTime() - 30 * DAY * 1000).toISOString();
const beforeRemoval = new Date(now.getTime() - 31 * DAY * 1000).toISOString();
const afterRemoval = new Date(now.getTime() - 29 * DAY * 1000).toISOString();
const marker = canonicalRemovalKey(reader, articleKey).url;

function heldFor(userId: UserId, highlightsHeldUntil: number): Marker {
	return { userId, url: marker, highlightsHeldUntil, highlightsHeldUrl: articleUrl };
}

function unresolvedLink(link: Pick<SavedBookmark, "status" | "recovery"> & { userId?: UserId; savedAt?: string }): UnresolvedLink {
	const { userId = reader, savedAt, ...state } = link;
	return { userId, url: linkKey, savedAt, bookmark: { ...trackerLink, ...state } };
}

function release(input: {
	markers: Marker[];
	unresolvedPages?: UnresolvedLink[][];
	linkCopy?: { savedAt: string };
	submission?: { requestedAt?: string };
	saveReads?: { readlist?: typeof weekend }[][];
	onSavesRead?: (rows: Map<string, Marker>) => void;
}) {
	const rows = new Map(input.markers.map((row) => [row.userId, row]));
	const saveReads = [...(input.saveReads ?? [])];
	const deleted: { userId: UserId; url: string }[] = [];
	const lookedUp: { userId: UserId; url: string }[] = [];
	const send = async (command: Command) => {
		const { input: request } = command;
		if (command.constructor.name === "QueryCommand") {
			if (request.IndexName === undefined) {
				assert.equal(request.KeyConditionExpression, "userId = :userId AND begins_with(#url, :bookmarks)");
				assert.equal(request.FilterExpression, "attribute_exists(bookmark)");
				assert.equal(request.ExpressionAttributeValues?.[":bookmarks"], "readplace:bookmark/");
				assert.equal(request.ConsistentRead, true);
				const pages = input.unresolvedPages ?? [];
				const page = request.ExclusiveStartKey?.page ?? 0;
				return {
					Items: (pages[page] ?? []).filter((row) => row.userId === request.ExpressionAttributeValues?.[":userId"]),
					...(page + 1 < pages.length ? { LastEvaluatedKey: { page: page + 1 } } : {}),
				};
			}
			return { Items: [...rows.values()].filter((row) => row.url === request.ExpressionAttributeValues?.[":marker"]) };
		}
		if (command.constructor.name === "GetCommand") {
			assert(request.Key);
			assert.equal(request.ConsistentRead, true);
			if (request.Key.url === submissionKey) {
				assert.equal(request.Key.userId, reader);
				return { Item: input.submission && { submission: JSON.stringify(input.submission) } };
			}
			if (request.Key.url === linkKey) {
				assert.equal(request.Key.userId, readlistPartitionValue({ userId: reader, readlist: weekend }));
				return { Item: input.linkCopy };
			}
			return { Item: rows.get(request.Key.userId) };
		}
		assert.equal(command.constructor.name, "TransactWriteCommand");
		assert(request.TransactItems);
		const [{ Update: update }] = request.TransactItems;
		assert.equal(update.UpdateExpression, "REMOVE highlightsHeldUntil, highlightsHeldUrl");
		assert.equal(update.ConditionExpression, "highlightsHeldUntil = :deadline");
		const row = rows.get(update.Key.userId);
		assert(row);
		if (row.highlightsHeldUntil !== update.ExpressionAttributeValues[":deadline"]) {
			throw new TransactionCanceledException({ message: "refused", $metadata: {}, CancellationReasons: [{ Code: "ConditionalCheckFailed" }] });
		}
		rows.set(update.Key.userId, { userId: row.userId, url: row.url });
		return {};
	};
	const client: Partial<DynamoDBDocumentClient> = { send: send as DynamoDBDocumentClient["send"] };
	const { releaseExpired } = initHeldHighlights({
		client: client as DynamoDBDocumentClient,
		tableName: "user-articles",
		listUserSavesForUrl: async (article) => {
			if (article.url === trackerLink.submittedUrl) return input.linkCopy ? [{}, { readlist: weekend }] : [{}];
			lookedUp.push(article);
			const found = saveReads.shift() ?? [];
			input.onSavesRead?.(rows);
			return found;
		},
		deleteArticleHighlights: async (article) => {
			deleted.push(article);
		},
		now: () => now,
	});
	return { releaseExpired: () => releaseExpired(marker), rows, deleted, lookedUp };
}

describe("initHeldHighlights", () => {
	it("deletes the highlights of an article no readlist holds once its date has passed, and clears the hold", async () => {
		const { releaseExpired, rows, deleted, lookedUp } = release({ markers: [heldFor(reader, today)] });

		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: articleKey }]);
		assert.deepEqual(lookedUp, [{ userId: reader, url: articleUrl }, { userId: reader, url: articleUrl }]);
		assert.deepEqual(rows.get(reader), { userId: reader, url: marker });
	});

	it("keeps the highlights and the hold while the date is still ahead", async () => {
		const { releaseExpired, rows, deleted } = release({ markers: [heldFor(reader, today + 1)] });

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), heldFor(reader, today + 1));
	});

	it("keeps the highlights of an article that is saved again, and clears the hold", async () => {
		const { releaseExpired, rows, deleted } = release({ markers: [heldFor(reader, today - DAY)], saveReads: [[{}]] });

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), { userId: reader, url: marker });
	});

	it("keeps the highlights when only the second read finds the copy that was moving between readlists", async () => {
		const { releaseExpired, rows, deleted } = release({
			markers: [heldFor(reader, today - DAY)],
			saveReads: [[], [{ readlist: weekend }]],
		});

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), { userId: reader, url: marker });
	});

	it("keeps the highlights and the new date when a later removal moves the date before the delete", async () => {
		const { releaseExpired, rows, deleted } = release({
			markers: [heldFor(reader, today - DAY)],
			onSavesRead: (current) => current.set(reader, heldFor(reader, today + 30 * DAY)),
		});

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), heldFor(reader, today + 30 * DAY));
	});

	it("deletes only for the reader whose own date has passed when two readers removed the same article", async () => {
		const { releaseExpired, rows, deleted } = release({
			markers: [heldFor(otherReader, today + DAY), heldFor(reader, today - DAY)],
		});

		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: articleKey }]);
		assert.deepEqual(rows.get(otherReader), heldFor(otherReader, today + DAY));
	});

	it.each<{ state: string; bookmark: Pick<SavedBookmark, "status" | "recovery"> }>([
		{ state: "is still resolving", bookmark: { status: "pending" } },
		{ state: "ran out of retries but has not been looked up again", bookmark: { status: "exhausted" } },
		{ state: "is in its last lookup", bookmark: { status: "exhausted", recovery: { count: 2, claimedAt: now.toISOString() } } },
	])("keeps the highlights and the hold while a link the reader saved $state and the article was never removed from All", async ({ bookmark }) => {
		const { releaseExpired, rows, deleted } = release({
			markers: [heldFor(reader, today)],
			unresolvedPages: [[unresolvedLink({ ...bookmark, savedAt: beforeRemoval })]],
		});

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), heldFor(reader, today));
	});

	it("deletes the highlights when the only unresolved link belongs to another reader", async () => {
		const { releaseExpired, deleted } = release({
			markers: [heldFor(reader, today)],
			unresolvedPages: [[unresolvedLink({ userId: otherReader, status: "pending" })]],
		});

		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: articleKey }]);
	});

	it.each<{ state: string; link: UnresolvedLink; linkCopy?: { savedAt: string }; submission?: { requestedAt?: string } }>([
		{ state: "saved after the removal", link: unresolvedLink({ status: "exhausted", savedAt: afterRemoval }) },
		{ state: "with no saved date", link: unresolvedLink({ status: "exhausted" }) },
		{ state: "filed into a named readlist after the removal", link: unresolvedLink({ status: "exhausted", savedAt: beforeRemoval }), linkCopy: { savedAt: afterRemoval } },
		{ state: "asked for again after the removal while keeping its position", link: unresolvedLink({ status: "pending", savedAt: beforeRemoval }), submission: { requestedAt: afterRemoval } },
		{ state: "still resolving with no stored request", link: unresolvedLink({ status: "pending", savedAt: beforeRemoval }) },
		{ state: "still resolving with no request date", link: unresolvedLink({ status: "pending", savedAt: beforeRemoval }), submission: {} },
	])("keeps the highlights and the hold for a link $state", async ({ link, linkCopy, submission }) => {
		const held = { ...heldFor(reader, today), removedAt };
		const { releaseExpired, rows, deleted } = release({ markers: [held], unresolvedPages: [[link]], linkCopy, submission });

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(rows.get(reader), held);
	});

	it.each<{ state: string; link: UnresolvedLink; submission?: { requestedAt: string } }>([
		{ state: "ran out of retries", link: unresolvedLink({ status: "exhausted", savedAt: beforeRemoval }) },
		{ state: "is still resolving", link: unresolvedLink({ status: "pending", savedAt: beforeRemoval }), submission: { requestedAt: beforeRemoval } },
	])("deletes the highlights when every request for a link that $state is older than the removal, because it cannot bring the article back", async ({ link, submission }) => {
		const { releaseExpired, deleted } = release({
			markers: [{ ...heldFor(reader, today), removedAt }],
			unresolvedPages: [[link]],
			linkCopy: { savedAt: beforeRemoval },
			submission,
		});

		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: articleKey }]);
	});

	it("keeps the highlights when only the first page of links holds one that may bring the article back", async () => {
		const { releaseExpired, deleted } = release({
			markers: [{ ...heldFor(reader, today), removedAt }],
			unresolvedPages: [[unresolvedLink({ status: "exhausted", savedAt: afterRemoval })], [unresolvedLink({ status: "exhausted", savedAt: beforeRemoval })]],
		});

		await releaseExpired();

		assert.deepEqual(deleted, []);
	});

	it("deletes the highlights of an uploaded file whatever links are unresolved, because no link leads to an upload", async () => {
		const upload = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const { releaseExpired, deleted } = release({
			markers: [{ ...heldFor(reader, today), highlightsHeldUrl: upload }],
			unresolvedPages: [[unresolvedLink({ status: "pending" })]],
		});

		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: "uploads.readplace.invalid/0123456789abcdef0123456789abcdef" }]);
	});

	it("skips a removal that held no highlights", async () => {
		const { releaseExpired, deleted, lookedUp } = release({ markers: [{ userId: reader, url: marker }] });

		await releaseExpired();

		assert.deepEqual(deleted, []);
		assert.deepEqual(lookedUp, []);
	});

	it("deletes once when the same release is delivered again", async () => {
		const { releaseExpired, deleted } = release({ markers: [heldFor(reader, today)] });

		await releaseExpired();
		await releaseExpired();

		assert.deepEqual(deleted, [{ userId: reader, url: articleKey }]);
	});
});
