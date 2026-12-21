import type { CrawlFetch } from "./crawl-fetch";
import { initPaprSiteRules } from "./papr-site-rules";

const ARTICLE_ID = "0123456789abcdef01234567";
const ARTICLE_URL = `https://papr.space/article/${ARTICLE_ID}`;
const API_URL = `https://papr.space/api/articles/${ARTICLE_ID}`;
const PAGE_ONE_HTML = "<p>The lighthouse keeper counted the ships.</p>";
const PAGE_TWO_HTML = "<p>By morning the <strong>fog</strong> had lifted from the harbour.</p>";

const noopLogError = () => {};

const json = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const pageBody = (pageNumber: number, contentHTML: string) => ({
	success: true,
	data: { pageNumber, contentHTML, totalPages: 12 },
});

const articleBody = (title: string) => ({ success: true, data: { title, excerpt: "A short excerpt." } });

function paprApi(overrides: Record<string, () => Response> = {}): { crawlFetch: CrawlFetch; requested: string[] } {
	const requested: string[] = [];
	const routes: Record<string, () => Response> = {
		[API_URL]: () => json(articleBody("The Keeper's Log")),
		[`${API_URL}/pages/1`]: () => json(pageBody(1, PAGE_ONE_HTML)),
		[`${API_URL}/pages/2`]: () => json(pageBody(2, PAGE_TWO_HTML)),
		...overrides,
	};
	return {
		requested,
		crawlFetch: async (url) => {
			requested.push(url);
			const route = routes[url];
			return route === undefined ? json({ success: false }, 404) : route();
		},
	};
}

describe("paprSiteRules.matches", () => {
	const site = initPaprSiteRules({ crawlFetch: paprApi().crawlFetch, logError: noopLogError });
	const matches = (url: string) => site.matches({ url, hostname: "papr.space" });

	it("matches an article URL with no query", () => {
		expect(matches(ARTICLE_URL)).toBe(true);
	});

	it("matches an article URL with a positive page number", () => {
		expect(matches(`${ARTICLE_URL}?page=2`)).toBe(true);
		expect(matches(`${ARTICLE_URL}?page=10`)).toBe(true);
	});

	it.each([
		["another host", `https://example.com/article/${ARTICLE_ID}`],
		["plain http", `http://papr.space/article/${ARTICLE_ID}`],
		["an id that is not 24 hex characters", "https://papr.space/article/0123456789abcdef0123456"],
		["an id with non-hex characters", "https://papr.space/article/0123456789abcdef0123456z"],
		["a path below the article", `${ARTICLE_URL}/comments`],
		["page zero", `${ARTICLE_URL}?page=0`],
		["a page that is not a number", `${ARTICLE_URL}?page=abc`],
		["a repeated page", `${ARTICLE_URL}?page=1&page=2`],
		["another query parameter", `${ARTICLE_URL}?ref=share`],
		["a page beside another parameter", `${ARTICLE_URL}?page=2&ref=share`],
		["a value that is not a URL", "not a url"],
	])("does not match %s", (_label, url) => {
		expect(matches(url)).toBe(false);
	});
});

describe("paprSiteRules.onCrawl", () => {
	it("builds the requested page from the pages API with the article title", async () => {
		const api = paprApi();
		const site = initPaprSiteRules({ crawlFetch: api.crawlFetch, logError: noopLogError });

		const result = await site.onCrawl({ url: `${ARTICLE_URL}?page=2` });

		expect(result).toEqual({
			kind: "content",
			html:
				"<html><head>" +
				"<title>The Keeper&#39;s Log</title>" +
				"</head><body><article>" +
				"<h1>The Keeper&#39;s Log</h1>" +
				PAGE_TWO_HTML +
				"</article></body></html>",
		});
		expect(api.requested.sort()).toEqual([API_URL, `${API_URL}/pages/2`]);
	});

	it("does not carry the server-rendered loading placeholder", async () => {
		const site = initPaprSiteRules({ crawlFetch: paprApi().crawlFetch, logError: noopLogError });

		const result = await site.onCrawl({ url: `${ARTICLE_URL}?page=2` });

		expect(JSON.stringify(result)).not.toContain("Loading...");
	});

	it("reads page 1 when the URL names no page", async () => {
		const api = paprApi();
		const site = initPaprSiteRules({ crawlFetch: api.crawlFetch, logError: noopLogError });

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "content", html: expect.stringContaining(PAGE_ONE_HTML) });
		expect(api.requested).toContain(`${API_URL}/pages/1`);
	});

	it("escapes markup characters carried by the title", async () => {
		const site = initPaprSiteRules({
			crawlFetch: paprApi({ [API_URL]: () => json(articleBody("Tides <and> Ships & Gulls")) }).crawlFetch,
			logError: noopLogError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({
			kind: "content",
			html: expect.stringContaining("<h1>Tides &lt;and&gt; Ships &amp; Gulls</h1>"),
		});
	});

	it.each([
		["a 401 login wall", { [`${API_URL}/pages/2`]: () => json({ success: false, error: "LOGIN_REQUIRED" }, 401) }],
		["a 400 past the last page", { [`${API_URL}/pages/2`]: () => json({ success: false }, 400) }],
		["a failed article lookup", { [API_URL]: () => json({ success: false }, 500) }],
		["success false on the page", { [`${API_URL}/pages/2`]: () => json({ ...pageBody(2, PAGE_TWO_HTML), success: false }) }],
		["success false on the article", { [API_URL]: () => json({ success: false, data: { title: "The Keeper's Log" } }) }],
		["a page number that is not the one asked for", { [`${API_URL}/pages/2`]: () => json(pageBody(1, PAGE_ONE_HTML)) }],
		["an empty page body", { [`${API_URL}/pages/2`]: () => json(pageBody(2, "  ")) }],
		["a body that is not JSON", { [`${API_URL}/pages/2`]: () => new Response("<html>Loading...</html>", { status: 200 }) }],
	])("skips on %s", async (_label, overrides) => {
		const logError = jest.fn();
		const site = initPaprSiteRules({ crawlFetch: paprApi(overrides).crawlFetch, logError });

		const result = await site.onCrawl({ url: `${ARTICLE_URL}?page=2` });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledTimes(1);
		expect(logError.mock.calls[0][0]).toContain(`${ARTICLE_URL}?page=2`);
	});

	it("skips and logs the error when the fetch throws", async () => {
		const logError = jest.fn();
		const failure = new Error("budget exhausted");
		const site = initPaprSiteRules({
			crawlFetch: async () => {
				throw failure;
			},
			logError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] papr page API error for ${ARTICLE_URL}`, failure);
	});

	it("skips without an error object when the fetch rejects with a non-error value", async () => {
		const logError = jest.fn();
		const site = initPaprSiteRules({
			crawlFetch: () => Promise.reject("socket closed"),
			logError,
		});

		const result = await site.onCrawl({ url: ARTICLE_URL });

		expect(result).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] papr page API error for ${ARTICLE_URL}`, undefined);
	});
});
