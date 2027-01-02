import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { UserIdSchema } from "@packages/domain/user";
import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";
import { initClearSearchWords, initReadSearchWordsState, initWriteSearchWords } from "./article-search-words";

const CommandInput = z.object({ input: z.looseObject({}) });

function clientAnswering(answer: () => unknown) {
	const sent: Record<string, unknown>[] = [];
	const client = {
		send: async (command: unknown) => {
			sent.push(CommandInput.parse(command).input);
			return answer();
		},
	} as unknown as Pick<DynamoDBDocumentClient, "send">;
	return { deps: { client, tableName: "articles" }, sent };
}

const refuseTheCondition = () => {
	throw new ConditionalCheckFailedException({ $metadata: {}, message: "The conditional request failed" });
};

const URL = "https://EXAMPLE.com/post";
const WORDS = "the\nharbour\nwall";
const PACKED = deflateSync(WORDS);
const TOO_MANY_WORDS = randomBytes(102_400).toString("base64");

describe("initReadSearchWordsState", () => {
	it("reads the five columns of one row consistently", async () => {
		const { deps, sent } = clientAnswering(() => ({ Item: undefined }));

		await initReadSearchWordsState(deps)(URL);

		expect(sent).toEqual([
			{
				TableName: "articles",
				Key: { url: "example.com/post" },
				ConsistentRead: true,
				ProjectionExpression: "#canonicalContentHash, #contentSelectionRevision, #ownerUserId, #searchWords, #searchWordsHash",
				ExpressionAttributeNames: {
					"#canonicalContentHash": "canonicalContentHash",
					"#contentSelectionRevision": "contentSelectionRevision",
					"#ownerUserId": "ownerUserId",
					"#searchWords": "searchWords",
					"#searchWordsHash": "searchWordsHash",
				},
			},
		]);
	});

	it("hands over what the row holds, a removal's empty hash as none", async () => {
		const ownerUserId = UserIdSchema.parse("owner-1");
		const { deps } = clientAnswering(() => ({
			Item: { canonicalContentHash: null, contentSelectionRevision: 4, ownerUserId, searchWords: PACKED, searchWordsHash: "hash-1" },
		}));

		expect(await initReadSearchWordsState(deps)(URL)).toEqual({
			canonicalContentHash: undefined,
			contentSelectionRevision: 4,
			ownerUserId,
			searchWords: PACKED,
			searchWordsHash: "hash-1",
		});
	});

	it("answers undefined when there is no row", async () => {
		const { deps } = clientAnswering(() => ({}));

		expect(await initReadSearchWordsState(deps)(URL)).toBeUndefined();
	});
});

describe("initWriteSearchWords", () => {
	it.each([
		{
			name: "words that fit, on a row with a hash",
			words: WORDS,
			read: { canonicalContentHash: "hash-1", contentSelectionRevision: 3 },
			outcome: "written",
			update: "SET searchWords = :words, searchWordsHash = :hash",
			values: { ":words": PACKED, ":hash": "hash-1", ":revision": 3 },
		},
		{
			name: "words that fit, on a row without a hash",
			words: WORDS,
			read: { canonicalContentHash: undefined, contentSelectionRevision: 3 },
			outcome: "written",
			update: "SET searchWords = :words REMOVE searchWordsHash",
			values: { ":words": PACKED, ":revision": 3 },
		},
		{
			name: "words over the limit, on a row with a hash",
			words: TOO_MANY_WORDS,
			read: { canonicalContentHash: "hash-1", contentSelectionRevision: 3 },
			outcome: "over the limit",
			update: "SET searchWordsHash = :hash REMOVE searchWords",
			values: { ":hash": "hash-1", ":revision": 3 },
		},
		{
			name: "words over the limit, on a row without a hash",
			words: TOO_MANY_WORDS,
			read: { canonicalContentHash: undefined, contentSelectionRevision: 3 },
			outcome: "over the limit",
			update: "REMOVE searchWords, searchWordsHash",
			values: { ":revision": 3 },
		},
	])("stores $name", async ({ words, read, outcome, update, values }) => {
		const { deps, sent } = clientAnswering(() => ({}));

		expect(await initWriteSearchWords(deps)({ url: URL, words, read })).toBe(outcome);
		expect(sent).toEqual([
			{
				TableName: "articles",
				Key: { url: "example.com/post" },
				UpdateExpression: update,
				ConditionExpression: "attribute_exists(#url) AND contentSelectionRevision = :revision",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: values,
			},
		]);
	});

	it("counts the limit on the packed words, not on the text", async () => {
		const noise = Array.from({ length: 4_000 }, (_, index) => createHash("sha256").update(String(index)).digest("base64")).join("");
		let fits = 0;
		let over = noise.length;
		while (over - fits > 1) {
			const middle = Math.floor((fits + over) / 2);
			if (deflateSync(noise.slice(0, middle)).byteLength > 102_400) over = middle;
			else fits = middle;
		}
		const { deps } = clientAnswering(() => ({}));
		const read = { canonicalContentHash: "hash-1", contentSelectionRevision: 3 };
		const write = initWriteSearchWords(deps);

		expect(await write({ url: URL, words: noise.slice(0, fits), read })).toBe("written");
		expect(await write({ url: URL, words: noise.slice(0, over), read })).toBe("over the limit");
	});

	it("asks for a row that never had a selection when it read none", async () => {
		const { deps, sent } = clientAnswering(() => ({}));

		await initWriteSearchWords(deps)({
			url: URL,
			words: TOO_MANY_WORDS,
			read: { canonicalContentHash: undefined, contentSelectionRevision: undefined },
		});

		expect(sent).toEqual([
			{
				TableName: "articles",
				Key: { url: "example.com/post" },
				UpdateExpression: "REMOVE searchWords, searchWordsHash",
				ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(contentSelectionRevision)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: undefined,
			},
		]);
	});

	it("fails when the row changed since it was read", async () => {
		const { deps } = clientAnswering(refuseTheCondition);

		await expect(
			initWriteSearchWords(deps)({
				url: URL,
				words: WORDS,
				read: { canonicalContentHash: "hash-1", contentSelectionRevision: 3 },
			}),
		).rejects.toThrow(ConditionalCheckFailedException);
	});
});

describe("initClearSearchWords", () => {
	it("removes both columns and moves the revision, so that a write still under way fails", async () => {
		const { deps, sent } = clientAnswering(() => ({}));

		await initClearSearchWords(deps)(URL);

		expect(sent).toEqual([
			{
				TableName: "articles",
				Key: { url: "example.com/post" },
				UpdateExpression: "REMOVE searchWords, searchWordsHash ADD contentSelectionRevision :one",
				ConditionExpression: "attribute_exists(#url)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":one": 1 },
			},
		]);
	});

	it("has nothing to clear on a row that is gone", async () => {
		const { deps } = clientAnswering(refuseTheCondition);

		await expect(initClearSearchWords(deps)(URL)).resolves.toBeUndefined();
	});
});
