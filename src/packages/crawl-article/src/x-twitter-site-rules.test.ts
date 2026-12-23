import { HONEST_BOT_HEADERS } from "./crawl-article";
import type { CrawlFetch, CrawlFetchInit } from "./crawl-fetch";
import { initXTwitterSiteRules } from "./x-twitter-site-rules";

const noopLogError = () => {};

function stubCrawlFetch(handler: (url: string) => Promise<Response> | Response): CrawlFetch {
	return async (url) => handler(url);
}

const okJson = (payload: unknown): Response =>
	new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });

describe("xTwitterSiteRules.matches", () => {
	const site = initXTwitterSiteRules({ crawlFetch: stubCrawlFetch(() => new Response()), logError: noopLogError });

	it("matches x.com URLs", () => {
		expect(site.matches({ url: "https://x.com/user/status/123", hostname: "x.com" })).toBe(true);
	});

	it("matches twitter.com URLs", () => {
		expect(site.matches({ url: "https://twitter.com/user/status/123", hostname: "twitter.com" })).toBe(true);
	});

	it.each([
		"https://x.com/user/status/123/video/1?s=46",
		"https://x.com/i/status/123",
		"https://twitter.com/i/web/status/123",
	])("claims tweet permalinks including %s", (url) => {
		expect(site.matches({ url, hostname: new URL(url).hostname })).toBe(true);
	});

	it.each([
		"https://x.com/i/trending/2130681329087906197",
		"https://x.com/i/article/2114743948346556416",
		"https://twitter.com/user",
		"https://x.com/user/status/123other",
	])("leaves %s to the normal crawl", (url) => {
		expect(site.matches({ url, hostname: new URL(url).hostname })).toBe(false);
	});

	it("does not match unrelated origins", () => {
		expect(site.matches({ url: "https://example.com/user/status/123", hostname: "example.com" })).toBe(false);
	});
});

describe("xTwitterSiteRules.onCrawl", () => {
	it("returns synthesised content wrapping author name and embed for a 200 oembed response", async () => {
		const oembedPayload = {
			author_name: "Elon Musk",
			html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Test tweet</p></blockquote>\n',
		};
		const site = initXTwitterSiteRules({ crawlFetch: stubCrawlFetch(async () => okJson(oembedPayload)), logError: noopLogError });

		const result = await site.onCrawl({ url: "https://x.com/elonmusk/status/1519480761749016577" });

		expect(result).toEqual({
			kind: "content",
			html: '<html><head><title>Elon Musk</title></head><body><blockquote class="twitter-tweet"><p lang="en" dir="ltr">Test tweet</p></blockquote>\n</body></html>',
		});
	});

	it("uses empty strings when the oembed payload omits author_name and html", async () => {
		const site = initXTwitterSiteRules({ crawlFetch: stubCrawlFetch(async () => okJson({})), logError: noopLogError });

		const result = await site.onCrawl({ url: "https://twitter.com/user/status/123" });

		expect(result).toEqual({ kind: "content", html: "<html><head><title></title></head><body></body></html>" });
	});

	it("fails closed and logs status when oembed responds non-ok", async () => {
		const logError = jest.fn();
		const site = initXTwitterSiteRules({ crawlFetch: stubCrawlFetch(async () => new Response(null, { status: 404 })), logError });

		const result = await site.onCrawl({ url: "https://x.com/user/status/123" });

		expect(result).toEqual({ kind: "failed" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] oembed HTTP 404 for https://x.com/user/status/123");
	});

	it("fails closed and logs the error when crawlFetch throws", async () => {
		const networkError = new Error("network down");
		const logError = jest.fn();
		const site = initXTwitterSiteRules({ crawlFetch: async () => { throw networkError; }, logError });

		const result = await site.onCrawl({ url: "https://x.com/user/status/123" });

		expect(result).toEqual({ kind: "failed" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] oembed error for https://x.com/user/status/123", networkError);
	});

	it("fails closed and logs an undefined error when crawlFetch rejects with a non-Error value", async () => {
		const logError = jest.fn();
		const site = initXTwitterSiteRules({ crawlFetch: async () => { throw "string error"; }, logError });

		const result = await site.onCrawl({ url: "https://x.com/user/status/123" });

		expect(result).toEqual({ kind: "failed" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] oembed error for https://x.com/user/status/123", undefined);
	});

	it("canonicalises the tweet URL — strips query string before calling oembed", async () => {
		let capturedUrl = "";
		const site = initXTwitterSiteRules({
			crawlFetch: stubCrawlFetch(async (url) => { capturedUrl = url; return okJson({ author_name: "", html: "" }); }),
			logError: noopLogError,
		});

		await site.onCrawl({ url: "https://x.com/user/status/123?ref=test" });

		expect(capturedUrl).toBe("https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fuser%2Fstatus%2F123");
	});

	it("canonicalises the tweet URL — strips /video/<n>?s=<n> sub-path that oembed 404s on", async () => {
		let capturedUrl = "";
		const site = initXTwitterSiteRules({
			crawlFetch: stubCrawlFetch(async (url) => { capturedUrl = url; return okJson({ author_name: "", html: "" }); }),
			logError: noopLogError,
		});

		await site.onCrawl({ url: "https://x.com/AnatoliKopadze/status/2057105488165163198/video/1?s=46" });

		expect(capturedUrl).toBe("https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2FAnatoliKopadze%2Fstatus%2F2057105488165163198");
	});

	it.each(["https://x.com/i/trending/2130681329087906197", "https://x.com/user/profile", "not a url"])("skips %s without requesting oEmbed", async (url) => {
		const crawlFetch = jest.fn<ReturnType<CrawlFetch>, Parameters<CrawlFetch>>();
		const site = initXTwitterSiteRules({ crawlFetch, logError: noopLogError });

		expect(await site.onCrawl({ url })).toEqual({ kind: "skip" });
		expect(crawlFetch).not.toHaveBeenCalled();
	});
});

describe("xTwitterSiteRules.onCrawl for X Article cover tweets", () => {
	type RecordedRequest = { url: string; init: CrawlFetchInit };

	const coverTweetUrl = "https://x.com/pmarca/status/2114751107293749731";
	const oembedUrl = "https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fpmarca%2Fstatus%2F2114751107293749731";
	const coverLink = "https://t.co/rv1SShz6q8";
	const authorName = "Marc Andreessen";

	const embedWith = (paragraph: string): string =>
		`<blockquote class="twitter-tweet"><p lang="zxx" dir="ltr">${paragraph}</p>&mdash; Marc Andreessen (@pmarca) <a href="${coverTweetUrl}?ref_src=twsrc%5Etfw">October 26, 2026</a></blockquote>`;
	const tcoAnchor = (url: string): string => `<a href="${url}">${url}</a>`;
	const contentOf = (embed: string) => ({
		kind: "content",
		html: `<html><head><title>${authorName}</title></head><body>${embed}</body></html>`,
	});

	function stubXFetch(deps: {
		oembedHtml: string;
		answerLink: (url: string, init: CrawlFetchInit) => Response;
		answerArticle: () => Response;
		requests: RecordedRequest[];
	}): CrawlFetch {
		return async (url, init) => {
			deps.requests.push({ url, init });
			if (url.startsWith("https://publish.twitter.com/oembed")) {
				return okJson({ author_name: authorName, html: deps.oembedHtml });
			}
			if (url.startsWith("https://api.x.com/")) return deps.answerArticle();
			return deps.answerLink(url, init);
		};
	}

	const redirectingTo = (hops: Map<string, string>) => (url: string, init: CrawlFetchInit): Response => {
		const toUrl = hops.get(url);
		if (toUrl !== undefined) init.onRedirect?.({ fromUrl: url, toUrl });
		init.signal?.throwIfAborted();
		return new Response("<html>login</html>", { status: 200 });
	};

	const neverFetched = (url: string): Response => {
		throw new Error(`unexpected link fetch: ${url}`);
	};

	const articleApiUrl =
		"https://api.x.com/graphql/cdlQRFp3jA0rkHZOQqZM7Q/ArticleByTweetId?variables=%7B%22restId%22%3A%222114751107293749731%22%7D";
	const articleHtml =
		"<html><head><title>Replit</title></head><body><article><h1>Replit</h1><p>One thing I love about Amjad</p></article></body></html>";
	const articleAnswer = {
		data: {
			tweet_result_by_rest_id: {
				result: {
					article: {
						article_results: {
							result: {
								title: "Replit",
								content_state: {
									blocks: [{ type: "unstyled", text: "One thing I love about Amjad", inline_style_ranges: [], entity_ranges: [] }],
									entity_map: [],
								},
							},
						},
					},
				},
			},
		},
	};
	const landingOnArticle = redirectingTo(new Map([[coverLink, "https://x.com/i/article/2114743948346556416"]]));

	async function crawl(deps: {
		oembedHtml: string;
		answerLink: (url: string, init: CrawlFetchInit) => Response;
		answerArticle?: () => Response;
	}) {
		const requests: RecordedRequest[] = [];
		const logError = jest.fn();
		const site = initXTwitterSiteRules({
			crawlFetch: stubXFetch({ answerArticle: () => okJson(articleAnswer), ...deps, requests }),
			logError,
		});
		const result = await site.onCrawl({ url: coverTweetUrl });
		return { result, requests, logError, requestedUrls: requests.map((request) => request.url) };
	}

	it("t.co answers a browser user-agent with a 200 meta-refresh page, so the hop sends the bot user-agent", async () => {
		const { result, requests, requestedUrls } = await crawl({
			oembedHtml: embedWith(tcoAnchor(coverLink)),
			answerLink: landingOnArticle,
		});

		expect(result).toEqual({ kind: "content", html: articleHtml });
		expect(requestedUrls).toEqual([oembedUrl, coverLink, articleApiUrl]);
		expect(requests[1]?.init.headers?.["user-agent"]).toBe(HONEST_BOT_HEADERS["user-agent"]);
		expect(requests[1]?.init.signal?.aborted).toBe(true);
	});

	it("keeps the oembed content for a media link-only tweet whose links land on other tweets", async () => {
		const firstLink = "https://t.co/aaaaaaaaaa";
		const secondLink = "https://t.co/bbbbbbbbbb";
		const embed = embedWith(`${tcoAnchor(firstLink)} ${tcoAnchor(secondLink)}`);

		const { result, requestedUrls } = await crawl({
			oembedHtml: embed,
			answerLink: redirectingTo(new Map([
				[firstLink, "https://twitter.com/nima_owji/status/2116566623926587522"],
				[secondLink, "https://twitter.com/svpino/status/2116688390263578808/photo/1"],
			])),
		});

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl, firstLink, secondLink]);
	});

	it("keeps the oembed content for a link-only tweet whose t.co leaves X", async () => {
		const embed = embedWith(tcoAnchor(coverLink));

		const { result, requestedUrls } = await crawl({
			oembedHtml: embed,
			answerLink: redirectingTo(new Map([[coverLink, "https://example.com/post"]])),
		});

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl, coverLink]);
	});

	it("never follows a link for a plain text tweet", async () => {
		const embed = embedWith("Just setting up my account");

		const { result, requestedUrls } = await crawl({ oembedHtml: embed, answerLink: neverFetched });

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl]);
	});

	it("never follows a link when the tweet carries text alongside its t.co link", async () => {
		const embed = embedWith(`Read this ${tcoAnchor(coverLink)}`);

		const { result, requestedUrls } = await crawl({ oembedHtml: embed, answerLink: neverFetched });

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl]);
	});

	it("never follows a link-only tweet's link when it is not on t.co", async () => {
		const embed = embedWith(tcoAnchor("https://example.com/post"));

		const { result, requestedUrls } = await crawl({ oembedHtml: embed, answerLink: neverFetched });

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl]);
	});

	it("fails open to the oembed content when the t.co fetch throws before any hop", async () => {
		const embed = embedWith(tcoAnchor(coverLink));

		const { result, requestedUrls } = await crawl({
			oembedHtml: embed,
			answerLink: () => {
				throw new Error("network down");
			},
		});

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl, coverLink]);
	});

	it("fails open to the oembed content when t.co answers 200 with a body and no redirect", async () => {
		const embed = embedWith(tcoAnchor(coverLink));

		const { result, requestedUrls } = await crawl({
			oembedHtml: embed,
			answerLink: () => new Response('<noscript><META http-equiv="refresh"></noscript>', { status: 200 }),
		});

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl, coverLink]);
	});

	it("fails open to the oembed content when t.co answers 200 with no body and no redirect", async () => {
		const embed = embedWith(tcoAnchor(coverLink));

		const { result, requestedUrls } = await crawl({
			oembedHtml: embed,
			answerLink: () => new Response(null, { status: 200 }),
		});

		expect(result).toEqual(contentOf(embed));
		expect(requestedUrls).toEqual([oembedUrl, coverLink]);
	});

	it("detects an article cover whose t.co lands on the twitter.com spelling", async () => {
		const { result, requestedUrls } = await crawl({
			oembedHtml: embedWith(tcoAnchor(coverLink)),
			answerLink: redirectingTo(new Map([[coverLink, "https://twitter.com/i/article/1"]])),
		});

		expect(result).toEqual({ kind: "content", html: articleHtml });
		expect(requestedUrls).toEqual([oembedUrl, coverLink, articleApiUrl]);
	});

	it("asks X's article API as the bot with the web client's public bearer and no guest token", async () => {
		const { requests } = await crawl({ oembedHtml: embedWith(tcoAnchor(coverLink)), answerLink: landingOnArticle });

		expect(requests[2]?.init).toEqual({
			budgetMs: 10000,
			headers: { ...HONEST_BOT_HEADERS, authorization: expect.stringMatching(/^Bearer A{21}/) },
		});
	});

	it.each([403, 404, 429])("fails the crawl when the article API answers %i", async (status) => {
		const { result, logError } = await crawl({
			oembedHtml: embedWith(tcoAnchor(coverLink)),
			answerLink: landingOnArticle,
			answerArticle: () => new Response(null, { status }),
		});

		expect(result).toEqual({ kind: "failed" });
		expect(logError.mock.calls).toEqual([[`[CrawlArticle] X article API HTTP ${status} for ${coverTweetUrl}`]]);
	});

	it("fails the crawl when the article API answers 200 without an article", async () => {
		const { result, logError } = await crawl({
			oembedHtml: embedWith(tcoAnchor(coverLink)),
			answerLink: landingOnArticle,
			answerArticle: () => okJson({ data: { tweet_result_by_rest_id: { result: {} } } }),
		});

		expect(result).toEqual({ kind: "failed" });
		expect(logError.mock.calls).toEqual([
			[`[CrawlArticle] X article API answered no article for ${coverTweetUrl} (data.tweet_result_by_rest_id.result.article)`],
		]);
	});

	const timeout = new Error("The operation timed out");

	it.each([
		["the answer is not JSON", () => new Response("<html>login</html>", { status: 200 }), expect.any(SyntaxError)],
		["the request times out", () => { throw timeout; }, timeout],
		["the request rejects with a non-Error value", () => { throw "string error"; }, undefined],
	])("fails the crawl when %s", async (_case, answerArticle, loggedError) => {
		const { result, logError } = await crawl({
			oembedHtml: embedWith(tcoAnchor(coverLink)),
			answerLink: landingOnArticle,
			answerArticle,
		});

		expect(result).toEqual({ kind: "failed" });
		expect(logError.mock.calls).toEqual([[`[CrawlArticle] X article API error for ${coverTweetUrl}`, loggedError]]);
	});
});
