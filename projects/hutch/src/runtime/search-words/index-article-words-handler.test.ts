import assert from "node:assert/strict";
import { initReadArticleContentOrThrow, initS3ReadContent, type SearchWordsState } from "@packages/article-store";
import { UserIdSchema } from "@packages/domain/user";
import { Logger } from "@packages/logger";
import { PRIVATE_ITEM_HOST } from "@packages/media-contracts";
import type { ContentProvider } from "@packages/provider-contracts/article-store";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initIndexArticleWordsHandler } from "./index-article-words-handler";

const PAGE = "https://example.com/harbour";
const UPLOAD = `https://${PRIVATE_ITEM_HOST}/0123456789abcdef0123456789abcdef`;
const MAILBOX = "https://mail.google.com/mail/u/0/";
const OWNER = UserIdSchema.parse("00000000000000000000000000000001");
const BODY = "<h1>The Harbour</h1><p>The café’s wall.</p><p>Gulls</p><script>track()</script>";
const WORDS = "the\nharbour\ncafe's\nwall.\ngulls";

const NOT_INDEXED: SearchWordsState = {
	canonicalContentHash: "hash-1",
	contentSelectionRevision: 3,
	ownerUserId: undefined,
	searchWords: undefined,
	searchWordsHash: undefined,
};
const INDEXED: SearchWordsState = { ...NOT_INDEXED, searchWords: Buffer.from("packed"), searchWordsHash: "hash-1" };

function makeHarness(stored: {
	row: SearchWordsState | undefined;
	html: string | undefined;
	readBody?: ContentProvider;
	limit?: number;
}) {
	const { limit = Number.POSITIVE_INFINITY } = stored;
	const article = { row: stored.row, html: stored.html };
	const lines: unknown[][] = [];
	const written: { url: string; words: string; hash: string | undefined }[] = [];
	const handler = initIndexArticleWordsHandler({
		readSearchWordsState: async () => article.row,
		readArticleContent: initReadArticleContentOrThrow({
			storageProviderQueryOrder: [stored.readBody ?? (async () => article.html)],
			findItemOwner: async () => article.row?.ownerUserId,
		}),
		writeSearchWords: async ({ url, words, read }) => {
			assert.equal(article.row?.contentSelectionRevision, read.contentSelectionRevision, "the row changed since it was read");
			if (words.length > limit) return "over the limit";
			written.push({ url, words, hash: read.canonicalContentHash });
			return "written";
		},
		logger: Logger.from({
			info: (...args: unknown[]) => {
				lines.push(args);
			},
			error: () => {},
			warn: () => {},
			debug: () => {},
		}),
	});
	const deliver = async (url: string) => {
		const event = buildSqsEvent([{ messageId: "msg-1", body: JSON.stringify({ detail: { url } }) }]);
		const response = await handler(event, buildLambdaContext(), () => {});
		assert(response, "the handler always returns a batch response");
		return response.batchItemFailures;
	};
	return { article, deliver, lines, written };
}

const lineOf = (handled: { url: string; outcome: string }) => ["[index-article-words] record handled", handled];

describe("initIndexArticleWordsHandler", () => {
	it("writes each word of the body once, for the version it read", async () => {
		const { deliver, lines, written } = makeHarness({ row: NOT_INDEXED, html: BODY });

		expect(await deliver(PAGE)).toEqual([]);

		expect(written).toEqual([{ url: PAGE, words: WORDS, hash: "hash-1" }]);
		expect(lines).toEqual([lineOf({ url: PAGE, outcome: "written" })]);
	});

	it.each([
		{ row: "a row whose words are of an older body", stored: { ...INDEXED, canonicalContentHash: "hash-2" }, hash: "hash-2" },
		{ row: "a row that was over the limit", stored: { ...INDEXED, searchWords: undefined }, hash: "hash-1" },
		{ row: "a row that lost its hash", stored: { ...INDEXED, canonicalContentHash: undefined }, hash: undefined },
	])("writes the words again on $row", async ({ stored, hash }) => {
		const { deliver, lines, written } = makeHarness({ row: stored, html: BODY });

		expect(await deliver(PAGE)).toEqual([]);

		expect(written).toEqual([{ url: PAGE, words: WORDS, hash }]);
		expect(lines).toEqual([lineOf({ url: PAGE, outcome: "written" })]);
	});

	it("says when the words are over the limit", async () => {
		const { deliver, lines } = makeHarness({ row: NOT_INDEXED, html: BODY, limit: 10 });

		expect(await deliver(PAGE)).toEqual([]);

		expect(lines).toEqual([lineOf({ url: PAGE, outcome: "over the limit" })]);
	});

	it.each([
		{ row: "a hash", stored: INDEXED },
		{ row: "no hash", stored: { ...INDEXED, canonicalContentHash: undefined, searchWordsHash: undefined } },
	])("leaves the words of the body it already indexed, on a row with $row", async ({ stored }) => {
		const { deliver, lines, written } = makeHarness({ row: stored, html: BODY });

		expect(await deliver(PAGE)).toEqual([]);

		expect(written).toEqual([]);
		expect(lines).toEqual([lineOf({ url: PAGE, outcome: "unchanged" })]);
	});

	it.each([
		{ name: "there is no row", url: PAGE, row: undefined, html: BODY },
		{ name: "the row has no body", url: PAGE, row: NOT_INDEXED, html: undefined },
		{ name: "the page is a mailbox", url: MAILBOX, row: NOT_INDEXED, html: BODY },
	])("writes nothing when $name", async ({ url, row, html }) => {
		const { deliver, lines, written } = makeHarness({ row, html });

		expect(await deliver(url)).toEqual([]);

		expect(written).toEqual([]);
		expect(lines).toEqual([lineOf({ url, outcome: "no body" })]);
	});

	it("reads a private upload as its owner", async () => {
		const { deliver, written } = makeHarness({ row: { ...NOT_INDEXED, ownerUserId: OWNER }, html: BODY });

		expect(await deliver(UPLOAD)).toEqual([]);

		expect(written).toEqual([{ url: UPLOAD, words: WORDS, hash: "hash-1" }]);
	});

	it("fails the record when S3 does not answer", async () => {
		const { deliver, lines, written } = makeHarness({
			row: NOT_INDEXED,
			html: undefined,
			readBody: initS3ReadContent({
				send: async () => {
					throw new Error("SlowDown");
				},
				readContentLocation: async () => ({ bucket: "content", key: "harbour/content.html" }),
			}),
		});

		expect(await deliver(PAGE)).toEqual([{ itemIdentifier: "msg-1" }]);

		expect(written).toEqual([]);
		expect(lines).toEqual([]);
	});

	it("a removal during the read leaves no words", async () => {
		const removeDuringTheRead: ContentProvider = async () => {
			const { html } = article;
			article.row = { ...NOT_INDEXED, canonicalContentHash: undefined, contentSelectionRevision: 4 };
			article.html = undefined;
			return html;
		};
		const { article, deliver, lines, written } = makeHarness({ row: NOT_INDEXED, html: BODY, readBody: removeDuringTheRead });

		expect(await deliver(PAGE)).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(await deliver(PAGE)).toEqual([]);

		expect(written).toEqual([]);
		expect(lines).toEqual([lineOf({ url: PAGE, outcome: "no body" })]);
	});
});
