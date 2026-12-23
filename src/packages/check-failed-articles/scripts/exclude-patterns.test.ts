import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXCLUDE_PATTERNS, isExcluded } from "./exclude-patterns";

describe("isExcluded", () => {
	it("returns false when no patterns are configured", () => {
		assert.equal(isExcluded("https://example.test/a", []), false);
	});

	it("returns true when any configured pattern matches the URL", () => {
		const patterns = [/:\/\/internal\.test/];
		assert.equal(isExcluded("https://internal.test/a", patterns), true);
		assert.equal(isExcluded("https://other.test/a", patterns), false);
	});

	it("returns true when at least one of multiple patterns matches", () => {
		const patterns = [/:\/\/foo\.test/, /:\/\/bar\.test/];
		assert.equal(isExcluded("https://bar.test/a", patterns), true);
	});
});

describe("EXCLUDE_PATTERNS — Castorama product page", () => {
	const cases: ReadonlyArray<{ url: string; excluded: boolean; label: string }> = [
		{
			url: "https://www.castorama.fr/coffre-de-jardin-resine-effet-rotin-tresse-270-l-l-118-x-h-57-x-p-45-cm-marron-keter-emily/7290112634603_CAFR.prd",
			excluded: true,
			label: "castorama Keter box stored row shape (l-l-118)",
		},
		{
			url: "https://www.castorama.fr/coffre-de-jardin-resine-effet-rotin-tresse-270-l-l-18-x-h-57-x-p-45-cm-marron-keter-emily/7290112634603_CAFR.prd",
			excluded: true,
			label: "castorama Keter box one-digit transcription variant (l-l-18)",
		},
		{
			url: "https://www.castorama.fr/coffre-de-jardin-resine-effet-rotin-tresse-270-l-l-118-x-h-57-x-p-45-cm-marron-keter-emily/7290112634603_CAFR.prd?utm=x",
			excluded: false,
			label: "castorama Keter box with a query suffix — anchored exact, should NOT match",
		},
		{
			url: "https://www.castorama.fr/perceuse-visseuse-sans-fil-18v/1234567890123_CAFR.prd",
			excluded: false,
			label: "different castorama product — must NOT be hidden",
		},
		{
			url: "https://www.castorama.fr/",
			excluded: false,
			label: "castorama homepage — should NOT match",
		},
	];
	for (const { url, excluded, label } of cases) {
		it(`${excluded ? "excludes" : "keeps"}: ${label} — ${url}`, () => {
			assert.equal(isExcluded(url, EXCLUDE_PATTERNS), excluded);
		});
	}
});

describe("EXCLUDE_PATTERNS — news.ycombinator.com/item soft-404", () => {
	const cases: ReadonlyArray<{ url: string; excluded: boolean; label: string }> = [
		{ url: "https://news.ycombinator.com/item?id", excluded: true, label: "stored row shape — /item with an empty id query" },
		{ url: "https://news.ycombinator.com/item?id=44567890", excluded: false, label: "a real item with its id — must NOT be hidden" },
		{ url: "https://news.ycombinator.com/item", excluded: false, label: "/item with no query — must NOT be hidden" },
		{ url: "https://news.ycombinator.com/newest", excluded: false, label: "different HN page — must NOT be hidden" },
	];
	for (const { url, excluded, label } of cases) {
		it(`${excluded ? "excludes" : "keeps"}: ${label} — ${url}`, () => {
			assert.equal(isExcluded(url, EXCLUDE_PATTERNS), excluded);
		});
	}
});

describe("EXCLUDE_PATTERNS — X/Twitter profile pages (issue #1173)", () => {
	const cases: ReadonlyArray<{ url: string; excluded: boolean; label: string }> = [
		{ url: "https://twitter.com/mheap/", excluded: true, label: "the saved trailing-slash profile row" },
		{ url: "https://twitter.com/mheap", excluded: true, label: "slashless twitter.com profile" },
		{ url: "https://x.com/mheap", excluded: true, label: "x.com profile" },
		{ url: "https://mobile.twitter.com/mheap", excluded: true, label: "mobile.twitter.com profile" },
		{ url: "https://x.com/mheap?s=21", excluded: true, label: "profile with a share query" },
		{ url: "https://twitter.com/mheap/status/1234567890", excluded: false, label: "tweet permalink — must still surface" },
		{ url: "https://x.com/i/article/123", excluded: false, label: "X article — must still surface" },
		{ url: "https://notx.com/mheap", excluded: false, label: "prefixed similar host (should NOT match)" },
		{ url: "https://x.com.evil.com/mheap", excluded: false, label: "subdomain trick (should NOT match)" },
		{ url: "https://other.test/x.com/mheap", excluded: false, label: "x.com inside a path" },
	];
	for (const { url, excluded, label } of cases) {
		it(`${excluded ? "excludes" : "keeps"}: ${label} — ${url}`, () => {
			assert.equal(isExcluded(url, EXCLUDE_PATTERNS), excluded);
		});
	}
});

describe("EXCLUDE_PATTERNS — subscription publishers (issue #1497)", () => {
	const cases: ReadonlyArray<{ url: string; excluded: boolean; label: string }> = [
		{ url: "https://www.economist.com/finance/2026/01/01/a-story", excluded: true, label: "economist article" },
		{ url: "https://www.wsj.com/tech/a-story-1234", excluded: true, label: "wsj article" },
		{ url: "https://www.nytimes.com/2026/01/01/us/a-story.html", excluded: true, label: "nytimes article" },
		{ url: "https://www.ft.com/content/0000-1111", excluded: true, label: "ft article" },
		{ url: "https://www.derekthompson.org/p/a-post", excluded: true, label: "derekthompson post" },
		{ url: "https://www.newcomer.co/p/a-post", excluded: true, label: "newcomer post" },
		{ url: "https://www.tomshardware.com/news/a-story", excluded: true, label: "tomshardware article" },
		{ url: "https://www.nationalreview.com/2026/01/a-story/", excluded: true, label: "nationalreview article" },
		{ url: "nytimes.com/a-story", excluded: true, label: "schemeless bare host" },
		{ url: "https://cooking.nytimes.com/recipes/1", excluded: true, label: "publisher subdomain" },
		{ url: "https://www.microsoft.com/a-page", excluded: false, label: "host ending in ft.com without a dot boundary" },
		{ url: "https://nytimes.com.evil.test/a", excluded: false, label: "suffix trick" },
		{ url: "https://blog.test/?ref=https://www.nytimes.com/a", excluded: false, label: "publisher only linked in the query" },
	];
	for (const { url, excluded, label } of cases) {
		it(`${excluded ? "excludes" : "keeps"}: ${label} — ${url}`, () => {
			assert.equal(isExcluded(url, EXCLUDE_PATTERNS), excluded);
		});
	}
});

describe("EXCLUDE_PATTERNS — Amazon Music (issue #1548)", () => {
	const cases: ReadonlyArray<{ url: string; excluded: boolean; label: string }> = [
		{ url: "https://music.amazon.co.uk/albums/B0EXAMPLE1?trackAsin=B0EXAMPLE2", excluded: true, label: "album link on the UK store" },
		{ url: "https://music.amazon.com/podcasts/0000-1111/episodes/2222", excluded: true, label: "podcast episode on the US store" },
		{ url: "https://music.amazon.com.au/playlists/B0EXAMPLE3", excluded: true, label: "playlist on the Australian store" },
		{ url: "https://music.amazon.co.jp/artists/B0EXAMPLE4", excluded: true, label: "artist on the Japanese store" },
		{ url: "http://music.amazon.de", excluded: true, label: "bare host over http" },
		{ url: "music.amazon.co.uk/albums/B0EXAMPLE1", excluded: true, label: "schemeless legacy row" },
		{ url: "https://www.amazon.co.uk/dp/1492043451", excluded: false, label: "a product page on the same store" },
		{ url: "https://amazon.com/music/unlimited", excluded: false, label: "a music path on the store host" },
		{ url: "https://music.amazon.co.uk.evil.test/albums/B0EXAMPLE1", excluded: false, label: "suffix trick" },
		{ url: "https://notmusic.amazon.com/albums/B0EXAMPLE1", excluded: false, label: "prefixed similar host" },
		{ url: "https://blog.test/?ref=https://music.amazon.com/albums/B0EXAMPLE1", excluded: false, label: "Amazon Music only linked in the query" },
	];
	for (const { url, excluded, label } of cases) {
		it(`${excluded ? "excludes" : "keeps"}: ${label} — ${url}`, () => {
			assert.equal(isExcluded(url, EXCLUDE_PATTERNS), excluded);
		});
	}
});
