import { UserIdSchema } from "../user/user.schema";
import { bookmarkId, bookmarkKeyForId, bookmarkKey } from "./saved-bookmark";

it("makes a bounded owner-only handle for a tracker too long for a DynamoDB key", () => {
	const url = `https://link.mail.beehiiv.com/ss/c/u001.${"a".repeat(3000)}`;
	const userId = UserIdSchema.parse("a");
	const key = bookmarkKey(userId, url);
	expect(key).toMatch(/^readplace:bookmark\/[0-9a-f]{32}$/);
	expect(key).toBe(bookmarkKeyForId(bookmarkId(userId, url)));
	expect(key).not.toBe(bookmarkKey(UserIdSchema.parse("b"), url));
});
