import { deflateSync } from "node:zlib";
import { PRIVATE_ITEM_HOST } from "@packages/media-contracts";
import { UserIdSchema } from "../user/user.schema";
import { articleWords, storedArticleWords } from "./article-words";
import { ANONYMOUS_VIEWER, viewerFor } from "./private-item-access";

describe("articleWords", () => {
	it("keeps each folded word once, with its punctuation", () => {
		expect(articleWords("The Café’s wall.\nThe café's\u00a0WALL, and\tthe wall.")).toBe("the\ncafe's\nwall.\nwall,\nand");
	});

	it("holds no word for a text of spaces alone", () => {
		expect(articleWords(" \n ")).toBe("");
	});
});

describe("storedArticleWords", () => {
	const OWNER = UserIdSchema.parse("owner");
	const upload = `https://${PRIVATE_ITEM_HOST}/upload`;
	const words = deflateSync(articleWords("The harbour wall"));
	type Stored = Parameters<typeof storedArticleWords>[0];
	const ordinary: Stored = {
		url: "https://example.com/article",
		words,
		wordsHash: "hash-of-the-body",
		canonicalContentHash: "hash-of-the-body",
		wordCount: 1000,
		servedBody: { kind: "legacy" },
		viewer: ANONYMOUS_VIEWER,
		ownerUserId: undefined,
	};

	it.each<{ row: string; stored: Partial<Stored>; handedOver: Uint8Array | undefined }>([
		{ row: "an ordinary article", stored: {}, handedOver: words },
		{ row: "a row with no content hash", stored: { wordsHash: undefined, canonicalContentHash: undefined }, handedOver: words },
		{ row: "a book of pictures, whose contents name its chapters", stored: { wordCount: 0 }, handedOver: words },
		{ row: "a row whose body a removal took", stored: { wordCount: 0, wordsHash: undefined, canonicalContentHash: undefined }, handedOver: undefined },
		{ row: "a private upload, read by its owner", stored: { url: upload, ownerUserId: OWNER, viewer: viewerFor(OWNER) }, handedOver: words },
		{ row: "a private upload, read by another reader", stored: { url: upload, ownerUserId: OWNER, viewer: viewerFor(UserIdSchema.parse("another-reader")) }, handedOver: undefined },
		{ row: "a webmail page", stored: { url: "https://mail.google.com/mail/u/0/" }, handedOver: undefined },
		{ row: "a withheld body", stored: { servedBody: { kind: "withheld" } }, handedOver: undefined },
		{ row: "the words of an older body", stored: { wordsHash: "hash-of-an-older-body" }, handedOver: undefined },
		{ row: "words without a hash, beside a body that has one", stored: { wordsHash: undefined }, handedOver: undefined },
		{ row: "a row with no words", stored: { words: undefined }, handedOver: undefined },
	])("hands over the words only when every rule passes: $row", ({ stored, handedOver }) => {
		expect(storedArticleWords({ ...ordinary, ...stored })).toBe(handedOver);
	});
});
