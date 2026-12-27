import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { mintPrivateItemUrl, UploadIdSchema } from "@packages/media-contracts";
import { isEpubArticle } from "./epub-article";

const ISSUE_URL = emailIssueArticleUrl({
	userId: UserIdSchema.parse("reader"),
	receivedAtMessageId: "2026-12-20T00:00:00.000Z#message",
});
const UPLOAD_URL = mintPrivateItemUrl(UploadIdSchema.parse("a".repeat(32)));

describe("isEpubArticle", () => {
	it.each([
		["a web article", { url: "https://example.com/post" }, true],
		["an uploaded book", { url: UPLOAD_URL, media: { kind: "book" as const } }, true],
		["a purged article", { url: "https://example.com/post", purgedAt: new Date("2026-12-20T00:00:00.000Z") }, false],
		["a newsletter issue", { url: ISSUE_URL }, false],
		["uploaded audio", { url: UPLOAD_URL, media: { kind: "audio" as const } }, false],
	])("answers for %s", (_name, article, expected) => {
		expect(isEpubArticle(article)).toBe(expected);
	});
});
