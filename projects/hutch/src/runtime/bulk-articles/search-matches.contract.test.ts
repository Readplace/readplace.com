import assert from "node:assert/strict";
import { initDynamoDbHighlights, initDynamoDbSavedArticleStore } from "@packages/article-store";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	discoveryCandidateOf,
	type Highlight,
	HighlightIdSchema,
	MinutesSchema,
	matchesArticleDiscovery,
	ReaderArticleHashId,
	readlistFilterOf,
	resolveArticleDiscovery,
} from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import type {
	CountArticlesByUser,
	FindArticleById,
	FindArticlesByUser,
	FindReadlistArticleById,
	FindSearchableText,
} from "@packages/provider-contracts/article-store";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryHighlights } from "@packages/test-fixtures/providers/highlights";
import { initBulkPreparation } from "./dynamo-preparation";
import { newSelection } from "./selection";

const USER = UserIdSchema.parse("search-contract-user");
const NOW = new Date("2026-12-27T12:00:00.000Z");
const SAVED_AT = new Date("2026-12-20T12:00:00.000Z");
const WEBMAIL = "https://mail.google.com/mail/u/0/";

interface SavedPage {
	url: string;
	title?: string;
	excerpt?: string;
	highlight?: Pick<Highlight, "exact" | "basisQuote" | "note">;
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
					const key = Object(command.input.Key);
					return { Item: saves.find((item) => item.url === key.url) };
				}
				case "BatchGetCommand": {
					const { Keys, ProjectionExpression } = Object(command.input.RequestItems).articles;
					const projected = String(ProjectionExpression).split(", ");
					assert.equal(new Set(projected).size, projected.length, "DynamoDB refuses a projection that names a column twice");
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
			wordCount: 1000,
			estimatedReadTime: 5,
			savedAt: SAVED_AT.toISOString(),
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
	for (const page of pages) {
		await store.saveArticle({
			userId: USER,
			url: page.url,
			metadata: { title: page.title ?? "Untitled", siteName: "Example", excerpt: page.excerpt ?? "", wordCount: 1000 },
			estimatedReadTime: MinutesSchema.parse(5),
			provenance: { kind: "web" },
			savedAt: SAVED_AT,
			saveTrigger: "manual",
		});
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
}) {
	const { store, client } = await input.open(input.pages);
	const filters = { q: input.q, time: [], saved: [] };
	const discovery = resolveArticleDiscovery({ ...readlistFilterOf(filters), q: input.q, now: NOW });

	const listed = await store.findArticlesByUser({ userId: USER, discovery });
	const throughThePort: string[] = [];
	for (const page of input.pages) {
		const article = await store.findArticleById(ReaderArticleHashId.from(page.url), USER);
		assert(article, "every page was saved");
		const text = await store.findSearchableText({ userId: USER, article });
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
			await foundEverywhere({ open, pages, q: "harbour" }),
			everywhere([
				"https://example.com/titled",
				"https://example.com/described",
				"https://example.com/quoted",
				"https://example.com/edited",
				"https://example.com/noted",
			]),
		);
	});
});
