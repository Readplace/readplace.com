import assert from "node:assert/strict";
import { UserIdSchema } from "../user/user.schema";
import { SaveAttemptIdSchema } from "./article.schema";
import { bookmarkId, bookmarkKeyForId, bookmarkKey, MAX_BOOKMARK_RECOVERIES, nextBookmarkRecovery, type SavedBookmark } from "./saved-bookmark";

it("makes a bounded owner-only handle for a tracker too long for a DynamoDB key", () => {
	const url = `https://link.mail.beehiiv.com/ss/c/u001.${"a".repeat(3000)}`;
	const userId = UserIdSchema.parse("a");
	const key = bookmarkKey(userId, url);
	expect(key).toMatch(/^readplace:bookmark\/[0-9a-f]{32}$/);
	expect(key).toBe(bookmarkKeyForId(bookmarkId(userId, url)));
	expect(key).not.toBe(bookmarkKey(UserIdSchema.parse("b"), url));
});

describe("recovery of an exhausted bookmark", () => {
	const attemptId = SaveAttemptIdSchema.parse("attempt");
	const savedAt = new Date("2026-12-01T00:00:00.000Z");
	const exhausted: SavedBookmark = { submittedUrl: "https://link.mail.beehiiv.com/ss/c/x", attemptId, status: "exhausted" };
	const at = (hours: number) => new Date(savedAt.getTime() + hours * 60 * 60 * 1000);

	it("allows a first lookup 24 hours after the save and a second 24 hours after the first", () => {
		expect(nextBookmarkRecovery({ bookmark: exhausted, savedAt, now: at(23.9) })).toBeUndefined();
		const first = nextBookmarkRecovery({ bookmark: exhausted, savedAt, now: at(24) });
		expect(first).toEqual({ count: 1, claimedAt: at(24).toISOString() });
		assert(first);
		const once = { ...exhausted, recovery: first };
		expect(nextBookmarkRecovery({ bookmark: once, savedAt, now: at(47) })).toBeUndefined();
		expect(nextBookmarkRecovery({ bookmark: once, savedAt, now: at(48) })).toEqual({ count: 2, claimedAt: at(48).toISOString() });
	});

	it("stops after two additional lookups and never retries a pending bookmark", () => {
		const spent = { ...exhausted, recovery: { count: MAX_BOOKMARK_RECOVERIES, claimedAt: savedAt.toISOString() } };
		expect(nextBookmarkRecovery({ bookmark: spent, savedAt, now: at(24 * 365) })).toBeUndefined();
		expect(nextBookmarkRecovery({ bookmark: { ...exhausted, status: "pending" }, savedAt, now: at(48) })).toBeUndefined();
	});
});
