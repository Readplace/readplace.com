import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { initDynamoDbHighlights, initDynamoDbSavedArticleStore } from "@packages/article-store";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	articleWords,
	discoveryCandidateOf,
	GENERATED_CONTENT_OUTSIDE_A_REQUEST,
	type GeneratedContentAccess,
	generatedContentAccessFor,
	type Highlight,
	HighlightIdSchema,
	MinutesSchema,
	matchesArticleDiscovery,
	ReaderArticleHashId,
	readlistFilterOf,
	resolveArticleDiscovery,
} from "@packages/domain/article";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import type {
	CountArticlesByUser,
	FindArticleById,
	FindArticlesByUser,
	FindReadlistArticleById,
	FindSearchableText,
} from "@packages/provider-contracts/article-store";
import { PRIVATE_ITEM_HOST } from "@packages/media-contracts";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { initInMemoryHighlights } from "@packages/test-fixtures/providers/highlights";
import { initBulkPreparation } from "./dynamo-preparation";
import { newSelection } from "./selection";

const USER = UserIdSchema.parse("search-contract-user");
const ANOTHER_READER = UserIdSchema.parse("another-reader");
const NOW = new Date("2026-12-27T12:00:00.000Z");
const SAVED_AT = new Date("2026-12-20T12:00:00.000Z");
const BODY_HASH = "hash-of-the-body";
const WEBMAIL = "https://mail.google.com/mail/u/0/";
const WITHHELD = generatedContentAccessFor({ viewerCountry: "CN", storefront: undefined });

interface SavedPage {
	url: string;
	title?: string;
	excerpt?: string;
	highlight?: Pick<Highlight, "exact" | "basisQuote" | "note">;
	summary?: { text: string; teaser?: string; bodyHash?: string };
	body?: string;
	hashless?: true;
	wordCount?: number;
	owner?: UserId;
}

interface SearchedStore {
	findArticlesByUser: FindArticlesByUser;
	countArticlesByUser: CountArticlesByUser;
	findArticleById: FindArticleById;
	findReadlistArticleById: FindReadlistArticleById;
	findSearchableText: FindSearchableText;
}

type Item = Record<string, unknown>;

const keyOf = (url: string) => ArticleResourceUniqueId.parse(url).value;

const uploadUrl = (id: string) => `https://${PRIVATE_ITEM_HOST}/${id}`;

const packedWordsOf = (body: string) => deflateSync(articleWords(body));

const hashOf = (page: SavedPage) => (page.hashless ? undefined : BODY_HASH);

const highlightOn = (page: SavedPage, words: NonNullable<SavedPage["highlight"]>): Highlight => ({
	highlightId: HighlightIdSchema.parse(crypto.randomUUID()),
	highlightOf: keyOf(page.url),
	prefix: "",
	suffix: "",
	start: 0,
	end: words.exact.length,
	anchoredContentHash: "hash",
	anchorState: "anchored",
	orderKey: 0,
	createdAt: SAVED_AT,
	updatedAt: SAVED_AT,
	anchorRevision: 0,
	...words,
});

function refuseRepeatedColumns(projection: unknown) {
	const projected = String(projection).split(", ");
	assert.equal(new Set(projected).size, projected.length, "DynamoDB refuses a projection that names a column twice");
}

function fakeTables() {
	const saves: Item[] = [];
	const articles: Item[] = [];
	const query = (input: { IndexName?: string; ExpressionAttributeValues: Item }) => {
		const values = input.ExpressionAttributeValues;
		if (input.IndexName === "routeId-index") return articles.filter((item) => item.routeId === values[":routeId"]);
		if (values[":bookmarks"] !== undefined) return [];
		const prefix = values[":prefix"];
		if (prefix === undefined) return saves.filter((item) => item.savedAt !== undefined);
		return saves.filter(
			(item) =>
				String(item.url).startsWith(String(prefix)) &&
				(values[":highlightOf"] === undefined || item.highlightOf === values[":highlightOf"]),
		);
	};
	const client: Pick<DynamoDBDocumentClient, "send"> = {
		send: (async (command: { constructor: { name: string }; input: Item }) => {
			switch (command.constructor.name) {
				case "PutCommand":
					saves.push(Object(command.input.Item));
					return {};
				case "GetCommand": {
					refuseRepeatedColumns(command.input.ProjectionExpression);
					const table = command.input.TableName === "articles" ? articles : saves;
					const key = Object(command.input.Key);
					return { Item: table.find((item) => item.url === key.url) };
				}
				case "BatchGetCommand": {
					const { Keys, ProjectionExpression } = Object(command.input.RequestItems).articles;
					refuseRepeatedColumns(ProjectionExpression);
					return { Responses: { articles: articles.filter((item) => Keys.some((key: Item) => key.url === item.url)) } };
				}
				default: {
					assert.equal(command.constructor.name, "QueryCommand");
					const Items = query(Object(command.input));
					return { Items, Count: Items.length };
				}
			}
		}) as DynamoDBDocumentClient["send"],
	};
	return { client: client as typeof client & DynamoDBDocumentClient, saves, articles };
}

async function dynamoDbStore(pages: readonly SavedPage[]): Promise<{ store: SearchedStore; client: DynamoDBDocumentClient }> {
	const { client, saves, articles } = fakeTables();
	const highlights = initDynamoDbHighlights({ client, userArticlesTableName: "user-articles" });
	for (const page of pages) {
		articles.push({
			url: keyOf(page.url),
			routeId: ReaderArticleHashId.from(page.url).value,
			originalUrl: page.url,
			title: page.title ?? "Untitled",
			siteName: "Example",
			excerpt: page.excerpt ?? "",
			wordCount: page.wordCount ?? 1000,
			estimatedReadTime: 5,
			savedAt: SAVED_AT.toISOString(),
			ownerUserId: page.owner,
			canonicalContentHash: hashOf(page),
			...(page.summary && {
				summaryStatus: "ready",
				summary: page.summary.text,
				summaryExcerpt: page.summary.teaser,
				summarySourceContentHash: page.summary.bodyHash ?? BODY_HASH,
			}),
			...(page.body && { searchWords: packedWordsOf(page.body), searchWordsHash: hashOf(page) }),
		});
		saves.push({ userId: USER, url: keyOf(page.url), status: "unread", savedAt: SAVED_AT.toISOString() });
		if (page.highlight) {
			await highlights.createHighlight({ userId: USER, highlights: [highlightOn(page, page.highlight)], replacedIds: [] });
		}
	}
	const store = initDynamoDbSavedArticleStore({
		client,
		tableName: "articles",
		userArticlesTableName: "user-articles",
		logger: Logger.from(noopLogger),
		now: () => NOW,
	});
	return { store, client };
}

async function inMemoryStore(pages: readonly SavedPage[]): Promise<{ store: SearchedStore; client: DynamoDBDocumentClient }> {
	const highlights = initInMemoryHighlights();
	const store = initInMemoryArticleStore({ highlights });
	const summaries = initInMemoryGeneratedSummary({ findItemOwner: store.findItemOwner });
	store.readSummariesFrom(summaries.findGeneratedSummary);
	for (const page of pages) {
		await store.saveArticle({
			userId: USER,
			url: page.url,
			metadata: { title: page.title ?? "Untitled", siteName: "Example", excerpt: page.excerpt ?? "", wordCount: page.wordCount ?? 1000 },
			estimatedReadTime: MinutesSchema.parse(5),
			provenance: { kind: "web" },
			savedAt: SAVED_AT,
			saveTrigger: "manual",
		});
		if (page.owner) await store.recordItemOwner({ url: page.url, ownerUserId: page.owner });
		if (page.summary) await summaries.markSummaryReady({ url: page.url, summary: page.summary.text, excerpt: page.summary.teaser });
		if (page.body) {
			if (!page.hashless) await store.setCanonicalContentHash({ url: page.url, canonicalContentHash: BODY_HASH });
			await store.setArticleWords({ url: page.url, words: packedWordsOf(page.body), wordsHash: hashOf(page) });
		}
		if (page.highlight) {
			await highlights.createHighlight({ userId: USER, highlights: [highlightOn(page, page.highlight)], replacedIds: [] });
		}
	}
	return { store, client: (await dynamoDbStore(pages)).client };
}

async function foundEverywhere(input: {
	open: (pages: readonly SavedPage[]) => Promise<{ store: SearchedStore; client: DynamoDBDocumentClient }>;
	pages: readonly SavedPage[];
	q: string;
	generatedContent: GeneratedContentAccess;
}) {
	const { generatedContent } = input;
	const { store, client } = await input.open(input.pages);
	const filters = { q: input.q, time: [], saved: [], generatedContent };
	const discovery = resolveArticleDiscovery({ ...readlistFilterOf(filters), q: input.q, now: NOW, generatedContent });

	const listed = await store.findArticlesByUser({ userId: USER, discovery });
	const throughThePort: string[] = [];
	for (const page of input.pages) {
		const article = await store.findArticleById(ReaderArticleHashId.from(page.url), USER);
		assert(article, "every page was saved");
		const text = await store.findSearchableText({ userId: USER, article, generatedContent });
		if (matchesArticleDiscovery(discoveryCandidateOf({ article, text }), discovery)) throughThePort.push(page.url);
	}
	const prepare = initBulkPreparation({ client, saves: "user-articles", ...store });
	const bulk = await prepare(
		newSelection(USER, { source: "all", status: "unread", page: 1, order: "desc", extent: "all", action: { kind: "read" }, discovery: filters }, NOW),
		() => 60_000,
	);
	return {
		listed: listed.articles.map((article) => article.url).sort(),
		counted: await store.countArticlesByUser({ userId: USER, discovery }),
		throughThePort: throughThePort.sort(),
		bulk: bulk.targets.map((target) => target.url).sort(),
	};
}

const everywhere = (urls: readonly string[]) => {
	const sorted = [...urls].sort();
	return { listed: sorted, counted: sorted.length, throughThePort: sorted, bulk: sorted };
};

describe.each([
	{ name: "in-memory", open: inMemoryStore },
	{ name: "DynamoDB", open: dynamoDbStore },
])("a word search over the $name store", ({ open }) => {
	it("both stores, both ports and the bulk worker find the same articles", async () => {
		const pages: SavedPage[] = [
			{ url: "https://example.com/titled", title: "Old Harbour" },
			{ url: "https://example.com/described", excerpt: "Silt closed the harbour." },
			{ url: "https://example.com/quoted", highlight: { exact: "the harbour lamps" } },
			{ url: "https://example.com/edited", highlight: { exact: "the quay wall", basisQuote: "the harbour wall" } },
			{ url: "https://example.com/noted", highlight: { exact: "a wall", note: "Ask Dad about the harbour" } },
			{ url: "https://example.com/part-of-a-word", excerpt: "An unharboured grudge" },
			{ url: "https://example.com/unrelated", excerpt: "Bread" },
			{ url: WEBMAIL, highlight: { exact: "the harbour", note: "harbour" } },
		];

		assert.deepEqual(
			await foundEverywhere({ open, pages, q: "harbour", generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }),
			everywhere([
				"https://example.com/titled",
				"https://example.com/described",
				"https://example.com/quoted",
				"https://example.com/edited",
				"https://example.com/noted",
			]),
		);
	});

	it("finds an article by its ready summary or its teaser, unless the reader may not see that summary", async () => {
		const summary = { text: "The town moved its harbour twice." };
		const pages: SavedPage[] = [
			{ url: "https://example.com/summarised", summary },
			{ url: "https://example.com/teased", summary: { text: "Silt closed it.", teaser: "How the harbour moved." } },
			{ url: "https://example.com/no-summary" },
			{ url: uploadUrl("mine"), owner: USER, summary },
			{ url: uploadUrl("theirs"), owner: ANOTHER_READER, summary },
			{ url: WEBMAIL, summary },
		];

		assert.deepEqual(
			await foundEverywhere({ open, pages, q: "harbour", generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }),
			everywhere(["https://example.com/summarised", "https://example.com/teased", uploadUrl("mine")]),
		);
		assert.deepEqual(await foundEverywhere({ open, pages, q: "harbour", generatedContent: WITHHELD }), everywhere([]));
	});

	it("never hands over a webmail page's, another reader's upload's or a removed copy's words", async () => {
		const body = "The town moved its harbour twice.";
		const pages: SavedPage[] = [
			{ url: "https://example.com/ordinary", body },
			{ url: "https://example.com/older", body, hashless: true },
			{ url: "https://example.com/book-of-pictures", body, wordCount: 0 },
			{ url: "https://example.com/removed", body, hashless: true, wordCount: 0 },
			{ url: "https://example.com/no-words" },
			{ url: uploadUrl("mine"), owner: USER, body },
			{ url: uploadUrl("theirs"), owner: ANOTHER_READER, body },
			{ url: WEBMAIL, body },
		];
		const { store } = await open(pages);

		const handedOver = await Promise.all(
			pages.map(async ({ url }) => {
				const article = await store.findArticleById(ReaderArticleHashId.from(url), USER);
				assert(article, "every page was saved");
				const { words } = await store.findSearchableText({
					userId: USER,
					article,
					generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
				});
				return [url, words] as const;
			}),
		);

		assert.deepEqual(new Map(handedOver), new Map([
			["https://example.com/ordinary", packedWordsOf(body)],
			["https://example.com/older", packedWordsOf(body)],
			["https://example.com/book-of-pictures", packedWordsOf(body)],
			["https://example.com/removed", undefined],
			["https://example.com/no-words", undefined],
			[uploadUrl("mine"), packedWordsOf(body)],
			[uploadUrl("theirs"), undefined],
			[WEBMAIL, undefined],
		]));
	});

	it("a word found only in the article text selects nothing yet", async () => {
		const pages: SavedPage[] = [
			{ url: "https://example.com/titled", title: "Old Harbour", body: "Silt closed it." },
			{ url: "https://example.com/written-about", body: "The town moved its harbour twice." },
		];

		assert.deepEqual(
			await foundEverywhere({ open, pages, q: "harbour", generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }),
			everywhere(["https://example.com/titled"]),
		);
	});
});

describe("a word search over DynamoDB", () => {
	it("leaves out a summary written for an older body", async () => {
		const pages: SavedPage[] = [
			{ url: "https://example.com/current", summary: { text: "The harbour moved." } },
			{ url: "https://example.com/older", summary: { text: "The harbour moved.", bodyHash: "hash-of-an-older-body" } },
		];

		assert.deepEqual(
			await foundEverywhere({ open: dynamoDbStore, pages, q: "harbour", generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }),
			everywhere(["https://example.com/current"]),
		);
	});
});
