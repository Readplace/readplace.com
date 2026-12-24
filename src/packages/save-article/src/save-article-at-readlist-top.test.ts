import assert from "node:assert/strict";
import { ReaderArticleHashIdSchema, SaveAttemptIdSchema, articleDestinationUrl, articleDisplayMetadata, ANONYMOUS_VIEWER, validateSaveableUrl, type SaveableUrl } from "@packages/domain/article";
import { MinutesSchema } from "@packages/domain/article";
import type { SaveProvenance, SavedArticle } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { initSaveArticleAtReadlistTop } from "./save-article-at-readlist-top";

function saveable(value: string): SaveableUrl {
	const result = validateSaveableUrl(value);
	assert(result.status === "SUCCESS");
	return result.url;
}

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const articleId = ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef");
const exampleUrl = saveable("https://example.com/post");
const destination = articleDestinationUrl({ url: exampleUrl, displayUrl: undefined });
const provenance: SaveProvenance = { kind: "web" };
const saveAttemptId = SaveAttemptIdSchema.parse("save-attempt");
const freshness = { action: "skip" as const, identity: { status: "resolved" as const, url: exampleUrl, originalUrl: exampleUrl } };
const allocatedInstant = new Date("2026-08-04T00:00:00.123Z");

const saved: SavedArticle = {
	id: articleId,
	userId,
	url: exampleUrl,
	destinationUrl: destination,
	metadata: articleDisplayMetadata({ url: exampleUrl, destinationUrl: destination, title: "Post", siteName: "Example", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined }),
	servedBody: { kind: "legacy" },
	estimatedReadTime: MinutesSchema.parse(0),
	status: "unread",
	savedAt: allocatedInstant,
};

describe("initSaveArticleAtReadlistTop", () => {
	it("allocates one readlist position for the caller's user and stamps the save with it", async () => {
		const calls: string[] = [];
		const receivedSaves: unknown[] = [];
		const saveArticleAtReadlistTop = initSaveArticleAtReadlistTop({
			allocateSavedAt: async ({ userId: allocateFor }) => {
				calls.push(`allocate:${allocateFor}`);
				return allocatedInstant;
			},
			saveArticleFromUrl: async (params) => {
				calls.push("save");
				receivedSaves.push(params);
				return { saved, canonicalUrl: exampleUrl, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [], resurfacedFromRead: false, meteredLegs: "run", crawlPending: { kind: "not-attempted" } };
			},
		});

		const result = await saveArticleAtReadlistTop({
			userId,
			url: exampleUrl,
			freshness,
			provenance, saveTrigger: "automatic", saveAttemptId,
		});

		expect(calls).toEqual([`allocate:${userId}`, "save"]);
		expect(receivedSaves).toEqual([
			{
				userId,
				url: exampleUrl,
				freshness,
				provenance, saveTrigger: "automatic", saveAttemptId,
				savedAt: allocatedInstant,
			},
		]);
		expect(result).toEqual({ saved, canonicalUrl: exampleUrl, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [], resurfacedFromRead: false, meteredLegs: "run", crawlPending: { kind: "not-attempted" } });
	});

	it("never reaches the save when the position allocation fails", async () => {
		const receivedSaves: unknown[] = [];
		const saveArticleAtReadlistTop = initSaveArticleAtReadlistTop({
			allocateSavedAt: async () => {
				throw new Error("cursor write throttled");
			},
			saveArticleFromUrl: async (params) => {
				receivedSaves.push(params);
				return { saved, canonicalUrl: exampleUrl, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [], resurfacedFromRead: false, meteredLegs: "run", crawlPending: { kind: "not-attempted" } };
			},
		});

		await expect(
			saveArticleAtReadlistTop({ userId, url: exampleUrl, freshness, provenance, saveTrigger: "manual", saveAttemptId }),
		).rejects.toThrow("cursor write throttled");
		expect(receivedSaves).toEqual([]);
	});
});
