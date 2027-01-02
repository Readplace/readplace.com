import { deflateSync } from "node:zlib";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { UserIdSchema } from "@packages/domain/user";
import {
	defineDynamoTable,
	type DynamoDBDocumentClient,
	dynamoField,
	withoutUndefinedAttributes,
	writeIfCondition,
} from "@packages/storage-client";
import { z } from "zod";

const LARGEST_STORED_WORDS_BYTES = 102_400;

const SearchWordsRow = z.object({
	canonicalContentHash: dynamoField(z.string()),
	contentSelectionRevision: dynamoField(z.number()),
	ownerUserId: dynamoField(UserIdSchema),
	searchWords: dynamoField(z.instanceof(Uint8Array)),
	searchWordsHash: dynamoField(z.string()),
});

export type SearchWordsState = z.infer<typeof SearchWordsRow>;

export type ReadSearchWordsState = (url: string) => Promise<SearchWordsState | undefined>;

export type WriteSearchWords = (params: {
	url: string;
	words: string;
	read: Pick<SearchWordsState, "canonicalContentHash" | "contentSelectionRevision">;
}) => Promise<"written" | "over the limit">;

export type ClearSearchWords = (url: string) => Promise<void>;

interface ArticlesTable {
	client: Pick<DynamoDBDocumentClient, "send">;
	tableName: string;
}

export function initReadSearchWordsState(deps: ArticlesTable): ReadSearchWordsState {
	const table = defineDynamoTable({ ...deps, schema: SearchWordsRow });
	return (url) =>
		table.get(
			{ url: ArticleResourceUniqueId.parse(url).value },
			{ consistentRead: true, projection: SearchWordsRow.keyof().options },
		);
}

function updateExpressionFor(stored: { fits: boolean; hasHash: boolean }): string {
	if (stored.fits) {
		return stored.hasHash
			? "SET searchWords = :words, searchWordsHash = :hash"
			: "SET searchWords = :words REMOVE searchWordsHash";
	}
	return stored.hasHash
		? "SET searchWordsHash = :hash REMOVE searchWords"
		: "REMOVE searchWords, searchWordsHash";
}

export function initWriteSearchWords(deps: ArticlesTable): WriteSearchWords {
	const table = defineDynamoTable({ ...deps, schema: z.object({}) });
	return async ({ url, words, read }) => {
		const { canonicalContentHash: hash, contentSelectionRevision: revision } = read;
		const packed = deflateSync(words);
		const fits = packed.byteLength <= LARGEST_STORED_WORDS_BYTES;
		const values = withoutUndefinedAttributes({ ":words": fits ? packed : undefined, ":hash": hash, ":revision": revision });
		await table.update({
			Key: { url: ArticleResourceUniqueId.parse(url).value },
			UpdateExpression: updateExpressionFor({ fits, hasHash: hash !== undefined }),
			ConditionExpression: `attribute_exists(#url) AND ${revision === undefined ? "attribute_not_exists(contentSelectionRevision)" : "contentSelectionRevision = :revision"}`,
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: Object.keys(values).length === 0 ? undefined : values,
		});
		return fits ? "written" : "over the limit";
	};
}

export function initClearSearchWords(deps: ArticlesTable): ClearSearchWords {
	const table = defineDynamoTable({ ...deps, schema: z.object({}) });
	return async (url) => {
		await writeIfCondition(() =>
			table.update({
				Key: { url: ArticleResourceUniqueId.parse(url).value },
				UpdateExpression: "REMOVE searchWords, searchWordsHash ADD contentSelectionRevision :one",
				ConditionExpression: "attribute_exists(#url)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":one": 1 },
			}),
		);
	};
}
