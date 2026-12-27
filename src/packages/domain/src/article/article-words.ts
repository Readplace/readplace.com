import { inflateSync } from "node:zlib";
import { z } from "zod";
import type { UserId } from "../user";
import type { ServedBody } from "./article.types";
import { isNonArticleHost } from "./non-article-host";
import { mayReadItem, type Viewer } from "./private-item-access";
import { normalizeForSearch } from "./search-match";

const ArticleWordsSchema = z.instanceof(Uint8Array).brand<"ArticleWords">();
export type ArticleWords = z.infer<typeof ArticleWordsSchema>;

export function articleWords(text: string): string {
	const words = normalizeForSearch(text).split(/\s+/);
	return [...new Set(words)].filter((word) => word.length > 0).join("\n");
}

export function storedArticleWords(stored: {
	url: string;
	words: Uint8Array | undefined;
	wordsHash: string | undefined;
	canonicalContentHash: string | undefined;
	wordCount: number;
	servedBody: ServedBody;
	viewer: Viewer;
	ownerUserId: UserId | undefined;
}): ArticleWords | undefined {
	if (isNonArticleHost(stored.url)) return undefined;
	if (!mayReadItem(stored)) return undefined;
	if (stored.servedBody.kind === "withheld") return undefined;
	if (stored.wordsHash !== stored.canonicalContentHash) return undefined;
	if (stored.canonicalContentHash === undefined && stored.wordCount === 0) return undefined;
	return stored.words && ArticleWordsSchema.parse(stored.words);
}

export function listedWords(words: ArticleWords): string {
	return inflateSync(words).toString();
}
