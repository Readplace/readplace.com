import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { ANONYMOUS_VIEWER } from "./private-item-access";
import {
	ReadlistFilterSchema,
	discoveryCandidateOf,
	discoveryNeedsArticle,
	foundOnlyInText,
	isSenderSelected,
	matchesArticleDiscovery,
	matchesSavedAtRanges,
	resolveArticleDiscovery,
} from "./article-discovery";
import { articleDestinationUrl, articleDisplayMetadata } from "./article-site";
import { articleWords, storedArticleWords } from "./article-words";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "./generated-content";
import { MinutesSchema } from "./article.schema";
import type { SavedArticle } from "./article.types";
import { ReaderArticleHashId } from "./reader-article-hash-id";
import { searchableTextOf } from "./search-match";
import { UserIdSchema } from "../user/user.schema";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const savedAgo = (ms: number) => new Date(NOW.getTime() - ms);

function savedArticle(input: {
	url?: string;
	displayUrl?: string;
	title?: string;
	siteName?: string;
	wordCount?: number;
	minutes?: number;
	savedAt?: Date;
}): SavedArticle {
	const url = input.url ?? "https://example.com/article";
	const destinationUrl = articleDestinationUrl({ url, displayUrl: input.displayUrl });
	return {
		id: ReaderArticleHashId.from(url),
		userId: UserIdSchema.parse("user-1"),
		url,
		destinationUrl,
		metadata: articleDisplayMetadata({
			url,
			destinationUrl,
			title: input.title ?? "An article",
			siteName: input.siteName ?? "Example",
			excerpt: "",
			wordCount: input.wordCount ?? 1000,
			imageUrl: undefined,
			publishedOn: undefined,
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
		}),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(input.minutes ?? 5),
		status: "unread",
		savedAt: input.savedAt ?? NOW,
	};
}

const query = (input: Partial<Parameters<typeof resolveArticleDiscovery>[0]>) =>
	resolveArticleDiscovery({ time: [], saved: [], now: NOW, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, ...input });

const candidateOf = (article: SavedArticle, words?: ReturnType<typeof storedArticleWords>) =>
	discoveryCandidateOf({ article, text: searchableTextOf({ article, highlights: [], summary: undefined, words }) });

const matches = (article: SavedArticle, discovery: ReturnType<typeof query>) =>
	matchesArticleDiscovery(candidateOf(article), discovery);

describe("matchesArticleDiscovery: reading time", () => {
	it("puts each edge minute in the bucket that starts at it, so a 10 min read sits under 10–20 min", () => {
		const bucketsOf = (minutes: number) =>
			(["under-5", "5-10", "10-20", "20-plus"] as const).filter((bucket) =>
				matches(savedArticle({ minutes }), query({ time: [bucket] })),
			);

		assert.deepEqual(bucketsOf(4), ["under-5"]);
		assert.deepEqual(bucketsOf(5), ["5-10"]);
		assert.deepEqual(bucketsOf(9), ["5-10"]);
		assert.deepEqual(bucketsOf(10), ["10-20"]);
		assert.deepEqual(bucketsOf(19), ["10-20"]);
		assert.deepEqual(bucketsOf(20), ["20-plus"]);
	});

	it("leaves an article with no displayable read time out of every bucket, and in when no bucket is ticked", () => {
		const uncrawled = savedArticle({ wordCount: 0, minutes: 1 });

		assert.equal(matches(uncrawled, query({ time: ["under-5", "5-10", "10-20", "20-plus"] })), false);
		assert.equal(matches(uncrawled, query({ q: "article" })), true);
	});
});

describe("matchesArticleDiscovery: saved date", () => {
	it("keeps the rolling window's own edge inside it and the millisecond before it outside", () => {
		const windowsOf = (savedAt: Date) =>
			(["today", "week", "month", "older"] as const).filter((window) =>
				matches(savedArticle({ savedAt }), query({ saved: [window] })),
			);

		assert.deepEqual(windowsOf(savedAgo(DAY_MS)), ["today", "week", "month"]);
		assert.deepEqual(windowsOf(savedAgo(DAY_MS + 1)), ["week", "month"]);
		assert.deepEqual(windowsOf(savedAgo(7 * DAY_MS)), ["week", "month"]);
		assert.deepEqual(windowsOf(savedAgo(7 * DAY_MS + 1)), ["month"]);
		assert.deepEqual(windowsOf(savedAgo(30 * DAY_MS)), ["month"]);
		assert.deepEqual(windowsOf(savedAgo(30 * DAY_MS + 1)), ["older"]);
	});
});

describe("matchesSavedAtRanges", () => {
	it("passes any saved date when no range is given", () => {
		assert.equal(matchesSavedAtRanges(savedAgo(400 * DAY_MS), []), true);
	});

	it("passes a saved date inside any one of the ranges and fails one outside all of them", () => {
		const ranges = query({ saved: ["today", "older"] }).savedAtRanges;

		assert.equal(matchesSavedAtRanges(savedAgo(1000), ranges), true);
		assert.equal(matchesSavedAtRanges(savedAgo(31 * DAY_MS), ranges), true);
		assert.equal(matchesSavedAtRanges(savedAgo(2 * DAY_MS), ranges), false);
	});
});

describe("discoveryNeedsArticle", () => {
	it("needs the article for search terms or a reading time, and not for saved date alone", () => {
		assert.equal(discoveryNeedsArticle(query({ q: "deflate" })), true);
		assert.equal(discoveryNeedsArticle(query({ time: ["under-5"] })), true);
		assert.equal(discoveryNeedsArticle(query({ saved: ["week"] })), false);
		assert.equal(discoveryNeedsArticle(query({})), false);
	});
});

describe("resolveArticleDiscovery", () => {
	it("resolves the saved windows against the clock it is given", () => {
		assert.deepEqual(query({ saved: ["today"] }).savedAtRanges, [
			{ from: new Date("2026-10-09T12:00:00.000Z") },
		]);
	});
});

describe("matchesArticleDiscovery: combining facets", () => {
	it("passes an article that hits any ticked option inside a group", () => {
		const either = query({ time: ["under-5", "20-plus"] });

		assert.equal(matches(savedArticle({ minutes: 3 }), either), true);
		assert.equal(matches(savedArticle({ minutes: 25 }), either), true);
		assert.equal(matches(savedArticle({ minutes: 12 }), either), false);
	});

	it("passes an article only when it hits every group that has a tick", () => {
		const shortAndRecent = query({ time: ["under-5"], saved: ["today"] });

		assert.equal(matches(savedArticle({ minutes: 3, savedAt: savedAgo(1000) }), shortAndRecent), true);
		assert.equal(matches(savedArticle({ minutes: 3, savedAt: savedAgo(2 * DAY_MS) }), shortAndRecent), false);
		assert.equal(matches(savedArticle({ minutes: 8, savedAt: savedAgo(1000) }), shortAndRecent), false);
	});
});

describe("matchesArticleDiscovery: search", () => {
	it("requires every term to appear somewhere in the article", () => {
		const article = savedArticle({ title: "Minimalism at home", siteName: "Calm Living" });

		assert.equal(matches(article, query({ q: "minimalism calm" })), true);
		assert.equal(matches(article, query({ q: "minimalism office" })), false);
	});

	it("ignores case and accents on both sides", () => {
		const article = savedArticle({ title: "Walking São Paulo" });

		assert.equal(matches(article, query({ q: "sao PAULO" })), true);
		assert.equal(matches(savedArticle({ title: "Sao Paulo by night" }), query({ q: "São" })), true);
	});

	it("finds an article by its site label", () => {
		assert.equal(matches(savedArticle({ siteName: "The Paris Review" }), query({ q: "paris" })), true);
	});

	it("finds an article by the host it links to", () => {
		const article = savedArticle({ url: "https://blog.example.org/post", title: "Untitled" });

		assert.equal(matches(article, query({ q: "blog.example" })), true);
	});

	it("never lets a term span two fields of the article", () => {
		const article = savedArticle({ title: "Deep", siteName: "Work" });

		assert.equal(matches(article, query({ q: "deepwork" })), false);
	});
});

describe("foundOnlyInText", () => {
	const wordsOf = (body: string) =>
		storedArticleWords({
			url: "https://example.com/article",
			words: deflateSync(articleWords(body)),
			wordsHash: "hash",
			canonicalContentHash: "hash",
			wordCount: 1000,
			servedBody: { kind: "legacy" },
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
		});

	it.each<{ row: string; body: string; input: Parameters<typeof query>[0]; found: boolean }>([
		{ row: "one word is in the title and one in the text", body: "Silt closed the Café.", input: { q: "harbour cafe" }, found: true },
		{ row: "the title is enough", body: "The old harbour.", input: { q: "old harbour" }, found: false },
		{ row: "a word is nowhere", body: "Silt closed the café.", input: { q: "harbour cafe lamps" }, found: false },
		{ row: "the text holds the letters inside a word only", body: "The airport closed.", input: { q: "harbour port" }, found: false },
		{ row: "the reading time is filtered out", body: "Silt closed the café.", input: { q: "harbour cafe", time: ["20-plus"] }, found: false },
		{ row: "the saved date is filtered out", body: "Silt closed the café.", input: { q: "harbour cafe", saved: ["older"] }, found: false },
		{ row: "nothing is typed", body: "Silt closed the café.", input: {}, found: false },
	])("says when only the article text completes a search: $row", ({ body, input, found }) => {
		const candidate = candidateOf(savedArticle({ title: "The old harbour" }), wordsOf(body));

		assert.equal(foundOnlyInText(candidate, query(input)), found);
	});

	it("finds nothing in an article without words", () => {
		assert.equal(foundOnlyInText(candidateOf(savedArticle({ title: "The old harbour" })), query({ q: "harbour cafe" })), false);
	});
});

describe("discoveryCandidateOf", () => {
	it("gives an article whose crawl has not landed no read time", () => {
		const candidate = candidateOf(savedArticle({ wordCount: 0, minutes: 1 }));

		assert.equal(candidate.readTimeMinutes, undefined);
	});

	it("reads the host from where the article links to, not from the URL it was saved under", () => {
		const candidate = candidateOf(
			savedArticle({ url: "https://news.google.com/read/abc", displayUrl: "https://www.example.com/story" }),
		);

		assert.equal(candidate.text.destinationHost, "www.example.com");
	});
});

it("retains the session's chosen newsletter senders", () => {
	for (const senders of [["daily@example.com", "weekly@example.com"], "all"]) {
		const filter = { time: [], saved: [], managedSource: "sender", senders };
		expect(ReadlistFilterSchema.parse(filter)).toEqual(filter);
	}
});

it("drops a single sender remembered before senders could be several, leaving no sender selected", () => {
	expect(ReadlistFilterSchema.parse({ time: [], saved: [], managedSource: "sender", sender: "daily@example.com" }))
		.toEqual({ time: [], saved: [], managedSource: "sender" });
});

it("selects a sender only when it is listed, or every sender with an address when all are", () => {
	expect([
		isSenderSelected({ senders: ["a@example.com"], sender: "a@example.com" }),
		isSenderSelected({ senders: ["a@example.com"], sender: "b@example.com" }),
		isSenderSelected({ senders: "all", sender: "b@example.com" }),
		isSenderSelected({ senders: "all", sender: "" }),
	]).toEqual([true, false, true, false]);
});

describe("ReadlistFilterSchema", () => {
	it("keeps only known chip ids, in the order the drawer lists them", () => {
		const filter = ReadlistFilterSchema.parse({
			time: ["20-plus", "unknown", "under-5"],
			saved: ["older", "today", "today"],
		});

		assert.deepEqual(filter, { time: ["under-5", "20-plus"], saved: ["today", "older"] });
	});
});
