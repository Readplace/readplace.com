import type { CrawlFetch } from "./crawl-fetch";
import { initMsnSiteRules } from "./msn-site-rules";

const ARTICLE_URL = "https://www.msn.com/en-xx/news/harbour/lighthouse-keeper-counts-ships/ar-AAzz9Q1?ocid=share&cvid=0f0f";
const API_URL = "https://assets.msn.com/content/view/v2/Detail/en-xx/AAzz9Q1";
const IMAGE_ID = "cms/api/amp/image/AAimg01";
const BODY =
	"<p>The lighthouse keeper counted the ships.</p>" +
	`<img data-reference="image" data-document-id="${IMAGE_ID}">` +
	"<p>By morning the <strong>fog</strong> had lifted.</p>";

const noopLogError = () => {};

const json = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const detailBody = (overrides: Record<string, unknown> = {}) => ({
	type: "article",
	title: "The Keeper's Log",
	body: BODY,
	imageResources: [
		{ url: "https://img.example.test/harbour.jpg?w=800&h=600", cmsId: IMAGE_ID, width: 800, height: 600, caption: "A harbour" },
	],
	abstract: "An invented abstract.",
	...overrides,
});

function msnApi(answer: () => Response = () => json(detailBody())): { crawlFetch: CrawlFetch; requested: string[] } {
	const requested: string[] = [];
	return {
		requested,
		crawlFetch: async (url) => {
			requested.push(url);
			return url === API_URL ? answer() : json({}, 404);
		},
	};
}

describe("msnSiteRules.matches", () => {
	const site = initMsnSiteRules({ crawlFetch: msnApi().crawlFetch, logError: noopLogError });
	const matches = (url: string) => site.matches({ url, hostname: "www.msn.com" });

	it("matches an article URL with a tracking query", () => {
		expect(matches(ARTICLE_URL)).toBe(true);
	});

	it("matches an article URL with no segments between the locale and the article", () => {
		expect(matches("https://www.msn.com/en-xx/ar-AAzz9Q1")).toBe(true);
	});

	it("matches an article URL with a fragment", () => {
		expect(matches("https://www.msn.com/fr-yy/a/b/c/ar-BB12#comments")).toBe(true);
	});

	it.each([
		["another host", "https://msn.com/en-xx/news/ar-AAzz9Q1"],
		["plain http", "http://www.msn.com/en-xx/news/ar-AAzz9Q1"],
		["a locale that is not language-region", "https://www.msn.com/english/news/ar-AAzz9Q1"],
		["an upper-case locale", "https://www.msn.com/EN-XX/news/ar-AAzz9Q1"],
		["no locale before the article", "https://www.msn.com/ar-AAzz9Q1"],
		["a video page", "https://www.msn.com/en-xx/news/vi-AAzz9Q1"],
		["a gallery page", "https://www.msn.com/en-xx/news/gm-AAzz9Q1"],
		["a slideshow page", "https://www.msn.com/en-xx/news/ss-AAzz9Q1"],
		["an id with punctuation", "https://www.msn.com/en-xx/news/ar-AA_zz9"],
		["a trailing slash after the article", "https://www.msn.com/en-xx/news/ar-AAzz9Q1/"],
		["a value that is not a URL", "not a url"],
	])("does not match %s", (_label, url) => {
		expect(matches(url)).toBe(false);
	});
});

describe("msnSiteRules.onCrawl", () => {
	it("composes the title and body and gives a matching image its source", async () => {
		const api = msnApi();
		const site = initMsnSiteRules({ crawlFetch: api.crawlFetch, logError: noopLogError });

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({
			kind: "content",
			html:
				"<html><head>" +
				"<title>The Keeper&#39;s Log</title>" +
				"</head><body><article>" +
				"<h1>The Keeper&#39;s Log</h1>" +
				"<p>The lighthouse keeper counted the ships.</p>" +
				`<img src="https://img.example.test/harbour.jpg?w=800&amp;h=600" data-reference="image" data-document-id="${IMAGE_ID}">` +
				"<p>By morning the <strong>fog</strong> had lifted.</p>" +
				"</article></body></html>",
		});
		expect(api.requested).toEqual([API_URL]);
	});

	it("leaves an image whose id has no resource, and an image with no id, untouched", async () => {
		const unmatched = '<img data-reference="image" data-document-id="cms/api/amp/image/AAother">';
		const noId = '<img alt="divider">';
		const site = initMsnSiteRules({
			crawlFetch: msnApi(() => json(detailBody({ body: `<p>Tide tables.</p>${unmatched}${noId}` }))).crawlFetch,
			logError: noopLogError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({
			kind: "content",
			html: expect.stringContaining(`<p>Tide tables.</p>${unmatched}${noId}</article>`),
		});
	});

	it("escapes markup characters carried by the title", async () => {
		const site = initMsnSiteRules({
			crawlFetch: msnApi(() => json(detailBody({ title: "Tides <and> Ships & Gulls" }))).crawlFetch,
			logError: noopLogError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({
			kind: "content",
			html: expect.stringContaining("<h1>Tides &lt;and&gt; Ships &amp; Gulls</h1>"),
		});
	});

	it.each([
		["a 404 answer", () => json({ error: "not found" }, 404)],
		["a 500 answer", () => json({}, 500)],
		["a type other than article", () => json(detailBody({ type: "video" }))],
		["an empty body", () => json(detailBody({ body: "   " }))],
		["missing image resources", () => json(detailBody({ imageResources: undefined }))],
		["a body that is not JSON", () => new Response("<html>shell</html>", { status: 200 })],
	])("skips and logs on %s", async (_label, answer) => {
		const logError = jest.fn();
		const site = initMsnSiteRules({ crawlFetch: msnApi(answer).crawlFetch, logError });

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledTimes(1);
		expect(logError.mock.calls[0][0]).toContain(ARTICLE_URL);
	});

	it("logs an unexpected shape with the shape message", async () => {
		const logError = jest.fn();
		const site = initMsnSiteRules({ crawlFetch: msnApi(() => json(detailBody({ type: "video" }))).crawlFetch, logError });

		await site.onCrawl({ url: ARTICLE_URL });

		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] msn content API answered an unexpected shape for ${ARTICLE_URL}`);
	});

	it("skips and logs the error when the fetch throws", async () => {
		const logError = jest.fn();
		const failure = new Error("budget exhausted");
		const site = initMsnSiteRules({
			crawlFetch: async () => {
				throw failure;
			},
			logError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] msn content API error for ${ARTICLE_URL}`, failure);
	});

	it("skips without an error object when the fetch rejects with a non-error value", async () => {
		const logError = jest.fn();
		const site = initMsnSiteRules({
			crawlFetch: () => Promise.reject("socket closed"),
			logError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] msn content API error for ${ARTICLE_URL}`, undefined);
	});
});
