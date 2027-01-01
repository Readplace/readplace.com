import { MinutesSchema, ReaderArticleHashId, articleDestinationUrl, articleDisplayMetadata, ANONYMOUS_VIEWER } from "@packages/domain/article";
import type { SavedArticle } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import {
	bindArticleStoreToReadlist,
	initDeleteArticleHighlightsUnlessSavedElsewhere,
	initDeleteReadingPlaceUnlessSavedElsewhere,
	initPublishLinkDequeuedUnlessSavedElsewhere,
} from "./readlist-bound-article-store";

const USER = "user-a" as UserId;
const WORK = ReadlistSlugSchema.parse("work");
const URL = "https://example.com/article";
const DESTINATION = articleDestinationUrl({ url: URL, displayUrl: undefined });
const ARTICLE_ID = ReaderArticleHashId.from(URL);
const ONE_MINUTE = MinutesSchema.parse(1);

const savedArticle: SavedArticle = {
	id: ARTICLE_ID,
	userId: USER,
	url: URL,
	destinationUrl: DESTINATION,
	metadata: articleDisplayMetadata({ url: URL, destinationUrl: DESTINATION, title: "T", siteName: "S", excerpt: "E", wordCount: 1, imageUrl: undefined, publishedOn: undefined, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined }),
	servedBody: { kind: "legacy" },
	estimatedReadTime: ONE_MINUTE,
	status: "unread",
	savedAt: new Date("2026-08-19T10:00:00.000Z"),
};

describe("bindArticleStoreToReadlist", () => {
	it("routes every read and write the delete flow makes into the bound readlist", async () => {
		const calls: Record<string, unknown>[] = [];
		const bound = bindArticleStoreToReadlist(
			{
				deleteReadlistArticle: async (params) => {
					calls.push({ op: "delete", readlist: params.readlist });
					return true;
				},
				findReadlistArticleById: async (params) => {
					calls.push({ op: "find", readlist: params.readlist });
					return savedArticle;
				},
			},
			WORK,
		);

		await bound.deleteArticle(ARTICLE_ID, USER);
		await bound.findArticleById(ARTICLE_ID, USER);

		expect(calls).toEqual([
			{ op: "delete", readlist: "work" },
			{ op: "find", readlist: "work" },
		]);
	});
});

describe("initPublishLinkDequeuedUnlessSavedElsewhere", () => {
	it("announces the link is gone once the reader holds it in no readlist at all", async () => {
		const published: { url: string; userId: UserId }[] = [];
		const publish = initPublishLinkDequeuedUnlessSavedElsewhere({
			listUserSavesForUrl: async () => [],
			publishLinkDequeued: async (params) => {
				published.push(params);
			},
		});

		await publish({ url: URL, userId: USER });

		expect(published).toEqual([{ url: URL, userId: USER }]);
	});

	it("stays silent while the reader still holds the link in another readlist", async () => {
		const published: { url: string; userId: UserId }[] = [];
		const publish = initPublishLinkDequeuedUnlessSavedElsewhere({
			listUserSavesForUrl: async () => [{}],
			publishLinkDequeued: async (params) => {
				published.push(params);
			},
		});

		await publish({ url: URL, userId: USER });

		expect(published).toEqual([]);
	});

	it("stays silent when a move between two other readlists hides both copies from the first look", async () => {
		const purged: { url: string; userId: UserId }[] = [];
		const looks = [[], [{}]];
		const purge = initPublishLinkDequeuedUnlessSavedElsewhere({
			listUserSavesForUrl: async () => looks.shift() ?? [],
			publishLinkDequeued: async (params) => {
				purged.push(params);
			},
		});

		await purge({ url: URL, userId: USER });

		expect(purged).toEqual([]);
	});
});

describe("initDeleteArticleHighlightsUnlessSavedElsewhere", () => {
	it("deletes the article's highlights under its normalised key once the reader holds it in no readlist at all", async () => {
		const deleted: { url: string; userId: UserId }[] = [];
		const deleteHighlights = initDeleteArticleHighlightsUnlessSavedElsewhere({
			listUserSavesForUrl: async () => [],
			deleteArticleHighlights: async (params) => {
				deleted.push(params);
			},
		});

		await deleteHighlights({ url: "https://example.com/article?utm_source=x", userId: USER });

		expect(deleted).toEqual([{ url: "example.com/article", userId: USER }]);
	});

	it("keeps the highlights while the reader still holds the link in another readlist", async () => {
		const deleted: { url: string; userId: UserId }[] = [];
		const deleteHighlights = initDeleteArticleHighlightsUnlessSavedElsewhere({
			listUserSavesForUrl: async () => [{}],
			deleteArticleHighlights: async (params) => {
				deleted.push(params);
			},
		});

		await deleteHighlights({ url: URL, userId: USER });

		expect(deleted).toEqual([]);
	});

	it("keeps the highlights when a move between two other readlists hides both copies from the first look", async () => {
		const purged: { url: string; userId: UserId }[] = [];
		const looks = [[], [{}]];
		const purge = initDeleteArticleHighlightsUnlessSavedElsewhere({
			listUserSavesForUrl: async () => looks.shift() ?? [],
			deleteArticleHighlights: async (params) => {
				purged.push(params);
			},
		});

		await purge({ url: URL, userId: USER });

		expect(purged).toEqual([]);
	});
});

describe("initDeleteReadingPlaceUnlessSavedElsewhere", () => {
	it.each([
		{ title: "deletes the place, by the address as given, once no readlist holds the article", looks: [[], []], deletes: true },
		{ title: "keeps the place while another readlist holds the article", looks: [[{}]], deletes: false },
		{ title: "keeps the place when a move between two other readlists hides both copies from the first look", looks: [[], [{}]], deletes: false },
	])("$title", async ({ looks, deletes }) => {
		const url = "https://example.com/article?utm_source=x";
		const remaining = [...looks];
		const deleted: { url: string; userId: UserId }[] = [];
		const deletePlace = initDeleteReadingPlaceUnlessSavedElsewhere({
			listUserSavesForUrl: async () => remaining.shift() ?? [],
			deleteReadingPlace: async (params) => {
				deleted.push(params);
			},
		});

		await deletePlace({ url, userId: USER });

		expect(deleted).toEqual(deletes ? [{ url, userId: USER }] : []);
	});
});
