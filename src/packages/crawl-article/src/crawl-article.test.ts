import http from "node:http";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { DocumentLandingPageError, documentLandingPageFailure, rejectDocumentLandingPage } from "./document-landing-page";
import { withResolvedUrl } from "./follow-redirects";
import assert from "node:assert";
import { createHash } from "node:crypto";
import {
	DEFAULT_CRAWL_HEADERS,
	initCrawlArticle,
	parseHtmlFromBuffer,
	parsePdfFromBuffer,
} from "./crawl-article";
import type { CrawlArticleResult } from "./crawl-article.types";
import type { CrawlEgress, CrawlFetch } from "./crawl-fetch";
import type { LogThumbnailNotDelivered } from "./extract-thumbnail";
import { initCrawlFetch } from "./crawl-fetch";
import type { CurlFetch } from "./curl-fetch";
import { redirectable, type RedirectableFetch } from "./follow-redirects";
import { deriveTitleFromUrl } from "./pdf-html-helpers";
import type { FetchH2 } from "./h2-fetch";
import type { ChargeOcrPages, ExtractPdf, ParsedPdfScope } from "./pdf-extract.types";
import { UserIdSchema } from "@packages/article-state-types";
import { MAX_HTML_BYTES } from "./html-body-limit";
import { TransportLadderFailure } from "./transport-ladder-failure";
import type { Persona } from "./persona-fallback";
import { isProxyWorthyError } from "./proxied-ladder-fallback";
import { initXTwitterSiteRules } from "./x-twitter-site-rules";
import { noExtract, noRecovery, noTransform, skipCrawl } from "@packages/site-rules";
import type { SiteCrawlOutcome, SiteRules } from "@packages/site-rules";

const PDF_BYTES_CAP = 25 * 1024 * 1024;

const PDF_EXTRACT_FAILURE_REASON = "synthetic extractor failure";
const PDF_MAGIC_BUFFER = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(64, 0x20)]);

const noopLogError = () => {};
const allowOcrPages: ChargeOcrPages = async () => ({ allowed: true });
const noopLogInfo = () => {};

const WRAPPER_URL = "https://wrapper.example/link/188518/8babea547d";
const DESTINATION_URL = "https://dest.example/article";

function redirectingHop(respond: () => Response): RedirectableFetch {
	return async (url) =>
		url === WRAPPER_URL
			? new Response(null, { status: 301, headers: { location: DESTINATION_URL } })
			: respond();
}

function redirectingOrigin(respond: () => Response): typeof fetch {
	const hop = redirectingHop(respond);
	return async (input) => hop(String(input));
}

function followingFallback(respond: () => Response): RedirectableFetch {
	return redirectable(redirectingHop(respond), "test-fallback");
}

// Never reached in unit tests: curl/h2 fallback only fires on block-class
// responses/errors, which these fixtures don't produce. The fallback chain has
// its own coverage in crawl-fetch/curl-fetch/h2-fetch tests.
const stubFetchCurl: CurlFetch = async () => {
	throw new Error("stub fetchCurl: not invoked");
};
const stubFetchH2: FetchH2 = async () => {
	throw new Error("stub fetchH2: not invoked");
};

/** Wrap a fake origin `fetch` in the real crawl-fetch stack so tests exercise
 * the same header-merge + fallback wiring production uses. */
function buildCrawlFetch(overrides: {
	fetch: typeof fetch;
	fetchCurl?: CurlFetch;
	fetchH2?: FetchH2;
	personas?: ReadonlyArray<Persona>;
	rateLimitRetryDelaysMs?: readonly number[];
	egress?: CrawlEgress;
}): CrawlFetch {
	return initCrawlFetch({
		fetch: overrides.fetch,
		personas: overrides.personas ?? [{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } }],
		isBlocked: () => false,
		logInfo: () => {},
		egress: overrides.egress ?? { kind: "direct" },
		fetchCurl: overrides.fetchCurl ?? stubFetchCurl,
		fetchH2: overrides.fetchH2 ?? stubFetchH2,
		rateLimitRetryDelaysMs: overrides.rateLimitRetryDelaysMs,
	});
}

async function proxyTunnelRefusal(statusLine: string): Promise<unknown> {
	const proxy = http.createServer();
	proxy.on("connect", (_request, socket) => socket.end(`HTTP/1.1 ${statusLine}\r\n\r\n`));
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	const address = proxy.address();
	assert(address !== null && typeof address === "object");
	const dispatcher = new ProxyAgent({ uri: `http://127.0.0.1:${address.port}` });
	try {
		return await undiciFetch("https://www.nytimes.com/2026/12/06/opinion/article.html", { dispatcher }).catch((error: unknown) => error);
	} finally {
		await dispatcher.close();
		await new Promise<void>((resolve) => proxy.close(() => resolve()));
	}
}

function initCrawl(overrides: {
	fetch: typeof fetch;
	extractPdf?: ExtractPdf;
	logError?: (message: string, error?: Error) => void;
	logWarn?: (message: string) => void;
	logInfo?: (message: string) => void;
	fetchCurl?: CurlFetch;
	fetchH2?: FetchH2;
	personas?: ReadonlyArray<Persona>;
	siteRules?: readonly SiteRules[];
	fetchTimeouts?: { headersMs: number; bodyMs: number };
	rateLimitRetryDelaysMs?: readonly number[];
	egress?: CrawlEgress;
	now?: () => number;
}) {
	const crawlFetch = buildCrawlFetch(overrides);
	const logError = overrides.logError ?? noopLogError;
	return initCrawlArticle({
		now: overrides.now ?? Date.now,
		rejectDocumentLandingPage,
		crawlFetch,
		siteRules: overrides.siteRules ?? [initXTwitterSiteRules({ crawlFetch, logError })],
		extractPdf: overrides.extractPdf,
		logWarn: overrides.logWarn ?? noopLogInfo,
		logError,
		logInfo: overrides.logInfo ?? noopLogInfo,
		logThumbnailNotDelivered: () => {},
		fetchTimeouts: overrides.fetchTimeouts,
	});
}

function plainHeaders(init: RequestInit | undefined): Record<string, string> {
	assert(init !== undefined, "Expected fetch init to be captured");
	const headers = init.headers;
	assert(headers !== undefined, "Expected init.headers to be set");
	assert(!(headers instanceof Headers), "Expected plain object headers, not Headers instance");
	assert(!Array.isArray(headers), "Expected plain object headers, not array");
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		assert(typeof value === "string", `Expected string header value for "${key}"`);
		result[key] = value;
	}
	return result;
}

function assertFetched(result: CrawlArticleResult): asserts result is CrawlArticleResult & { status: "fetched" } {
	assert(result.status === "fetched", `Expected 'fetched', got '${result.status}'`);
}

describe("initCrawlArticle — single-fetch orchestration", () => {
	it("routes X/Twitter URLs through oembed without fetching the article URL", async () => {
		const requested: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			requested.push(url);
			return new Response(JSON.stringify({ author_name: "User", html: "<blockquote>x</blockquote>" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://x.com/user/status/123" });

		assertFetched(result);
		expect(requested).toEqual(["https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fuser%2Fstatus%2F123"]);
	});

	it("fails an X Article cover tweet its article API refuses, without fetching the status page", async () => {
		const tweetUrl = "https://x.com/pmarca/status/2114751107293749731";
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input, init) => {
				init?.signal?.throwIfAborted();
				const url = String(input);
				requested.push(url);
				if (url.startsWith("https://publish.twitter.com/oembed")) {
					return Response.json({ author_name: "Marc Andreessen", html: '<blockquote><p><a href="https://t.co/rv1SShz6q8">https://t.co/rv1SShz6q8</a></p></blockquote>' });
				}
				if (url === "https://t.co/rv1SShz6q8") {
					return new Response(null, { status: 301, headers: { location: "https://x.com/i/article/2114743948346556416" } });
				}
				return new Response(null, { status: 404 });
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: tweetUrl });

		expect(result.status).toBe("failed");
		expect(requested.map((url) => new URL(url).hostname)).toEqual(["publish.twitter.com", "t.co", "api.x.com"]);
	});

	it("falls through to the normal fetch when a matching site declines the crawl (skip)", async () => {
		const fetched: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			fetched.push(url);
			return new Response(
				"<html><body><article><p>Real body fetched after the site declined the crawl override with enough words for readability.</p></article></body></html>",
				{ status: 200, headers: { "content-type": "text/html" } },
			);
		};
		const decliningSite: SiteRules = { matches: () => true, onCrawl: skipCrawl, recoverContent: noRecovery, extract: noExtract, transform: noTransform };
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [decliningSite] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		assertFetched(result);
		expect(fetched).toEqual(["https://example.com/post"]);
	});

	it("fails closed when a matching site's crawl override fails, without fetching the URL", async () => {
		const fetched: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			fetched.push(url);
			return new Response("body", { status: 200, headers: { "content-type": "text/html" } });
		};
		const failingSite: SiteRules = {
			matches: () => true,
			onCrawl: async () => ({ kind: "failed" }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [failingSite] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		expect(result).toEqual({ status: "failed" });
		expect(fetched).toEqual([]);
	});

	it("fails closed without escaping or fetching when a matching site's onCrawl throws", async () => {
		const onCrawlError = new Error("onCrawl boom");
		const fetched: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			fetched.push(url);
			return new Response("body", { status: 200, headers: { "content-type": "text/html" } });
		};
		const throwingSite: SiteRules = {
			matches: () => true,
			onCrawl: async () => {
				throw onCrawlError;
			},
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [throwingSite], logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		expect(result).toEqual({ status: "failed" });
		expect(fetched).toEqual([]);
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Site onCrawl threw for https://example.com/post", onCrawlError);
	});

	it("fails closed and logs undefined when a matching site's onCrawl throws a non-Error value", async () => {
		const fakeFetch: typeof fetch = async () => {
			throw new Error("fetch must not be invoked when a site has claimed the URL");
		};
		const throwingSite: SiteRules = {
			matches: () => true,
			onCrawl: async () => {
				throw "boom";
			},
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [throwingSite], logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		expect(result).toEqual({ status: "failed" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Site onCrawl threw for https://example.com/post", undefined);
	});

	it("skips a site and falls through to the normal fetch when its matches throws, without escaping", async () => {
		const matchesError = new Error("matches boom");
		const fetched: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			fetched.push(url);
			return new Response(
				"<html><body><article><p>Real body fetched after the throwing matches was skipped, with enough words for readability.</p></article></body></html>",
				{ status: 200, headers: { "content-type": "text/html" } },
			);
		};
		const throwingMatchSite: SiteRules = {
			matches: () => {
				throw matchesError;
			},
			onCrawl: skipCrawl,
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [throwingMatchSite], logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		assertFetched(result);
		expect(fetched).toEqual(["https://example.com/post"]);
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Site matches threw for https://example.com/post", matchesError);
	});

	it("skips a site and logs undefined when its matches throws a non-Error value", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response(
				"<html><body><article><p>Real body fetched after the non-Error matches throw was skipped, with enough words for readability.</p></article></body></html>",
				{ status: 200, headers: { "content-type": "text/html" } },
			);
		const throwingMatchSite: SiteRules = {
			matches: () => {
				throw "boom";
			},
			onCrawl: skipCrawl,
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, siteRules: [throwingMatchSite], logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/post" });

		assertFetched(result);
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Site matches threw for https://example.com/post", undefined);
	});

	it("fails closed without throwing or fetching when given a malformed URL", async () => {
		const fakeFetch: typeof fetch = async () => {
			throw new Error("fetch must not be invoked for a malformed URL");
		};
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "not a valid url" });

		expect(result).toEqual({ status: "failed" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Invalid URL not a valid url");
	});

	it("returns not-modified on 304 and forwards If-None-Match / If-Modified-Since", async () => {
		let capturedInit: RequestInit | undefined;
		const fakeFetch: typeof fetch = async (_input, init) => {
			capturedInit = init;
			return new Response(null, { status: 304 });
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined,
			url: "https://example.com",
			etag: '"abc123"',
			lastModified: "Wed, 21 Oct 2025 07:28:00 GMT",
		});

		expect(result).toEqual({ status: "not-modified" });
		const headers = plainHeaders(capturedInit);
		expect(headers["if-none-match"]).toBe('"abc123"');
		expect(headers["if-modified-since"]).toBe("Wed, 21 Oct 2025 07:28:00 GMT");
	});

	it("makes exactly one request and returns fetched html + captured validators on an HTML 200", async () => {
		let calls = 0;
		const fakeFetch: typeof fetch = async () => {
			calls += 1;
			return new Response("<html>Hello</html>", {
				status: 200,
				headers: {
					"content-type": "text/html",
					etag: '"abc123"',
					"last-modified": "Wed, 21 Oct 2025 07:28:00 GMT",
				},
			});
		};
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({
			status: "fetched",
			html: "<html>Hello</html>",
			etag: '"abc123"',
			lastModified: "Wed, 21 Oct 2025 07:28:00 GMT",
			bodyHash: createHash("sha256").update(Buffer.from("<html>Hello</html>")).digest("hex"),
			finalUrl: "https://example.com",
		});
		expect(calls).toBe(1);
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("treats application/xhtml+xml as HTML", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response("<html>XHTML content</html>", {
				status: 200,
				headers: { "content-type": "application/xhtml+xml; charset=utf-8" },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		assertFetched(result);
		expect(result.html).toBe("<html>XHTML content</html>");
	});

	it("makes one request and extracts the PDF when given application/pdf and an extractPdf dep", async () => {
		let capturedExtract: { buffer: Buffer; url: string } | undefined;
		let calls = 0;
		const extractPdf: ExtractPdf = async (params) => {
			capturedExtract = params;
			return { kind: "fetched", html: "<html><body><h1>Title</h1><p>Body</p></body></html>", title: "Title" };
		};
		const fakeFetch: typeof fetch = async () => {
			calls += 1;
			return new Response(PDF_MAGIC_BUFFER, {
				status: 200,
				headers: {
					"content-type": "application/pdf",
					etag: '"pdf-123"',
					"last-modified": "Wed, 21 Oct 2025 07:28:00 GMT",
				},
			});
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/doc.pdf" });

		expect(result).toEqual({
			status: "fetched",
			html: "<html><body><h1>Title</h1><p>Body</p></body></html>",
			etag: '"pdf-123"',
			lastModified: "Wed, 21 Oct 2025 07:28:00 GMT",
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			finalUrl: "https://example.com/doc.pdf",
		});
		expect(calls).toBe(1);
		expect(capturedExtract?.url).toBe("https://example.com/doc.pdf");
		expect(capturedExtract?.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
	});

	it("dispatches to the PDF path via magic-byte sniffing when the content-type is octet-stream", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>().mockResolvedValue({
			kind: "fetched",
			html: "<html><body><p>sniffed</p></body></html>",
			title: "sniffed",
		});
		const fakeFetch: typeof fetch = async () =>
			new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/octet-stream" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/noheader" });

		expect(result.status).toBe("fetched");
		expect(extractPdf).toHaveBeenCalledTimes(1);
		expect(extractPdf.mock.calls[0][0].scope).toEqual({ kind: "none" });
	});

	it("returns unsupported for a PDF body when constructed without an extractPdf dep (simple-only path) and logs the deferral at info", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/doc.pdf" });

		expect(result).toEqual({
			status: "unsupported",
			reason: "unsupported content type: application/pdf",
			finalUrl: "https://example.com/doc.pdf",
			deferredPdf: { buffer: PDF_MAGIC_BUFFER, httpStatus: 200, etag: undefined, lastModified: undefined },
		});
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] PDF deferred to comprehensive crawl (no extractPdf in this runtime) for https://example.com/doc.pdf");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns unsupported and never invokes the extractor for a non-HTML non-PDF content type", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const fakeFetch: typeof fetch = async () =>
			new Response(Buffer.from([0, 1, 2, 3]), { status: 200, headers: { "content-type": "video/mp4" } });
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/clip.mp4" });

		expect(result).toEqual({ status: "unsupported", reason: "unsupported content type: video/mp4", finalUrl: "https://example.com/clip.mp4" });
		expect(extractPdf).not.toHaveBeenCalled();
		expect(JSON.parse(logInfo.mock.calls[0][0])).toMatchObject({ level: "INFO", reason: "unsupported content type: video/mp4", message: expect.stringContaining("https://example.com/clip.mp4") });
	});

	it("dispatches text/plain to the plain-text path, wrapping the body as article HTML without the extractor", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response("Line one.\n\nLine two.", {
				status: 200,
				headers: { "content-type": "text/plain; charset=utf-8", etag: '"txt-1"' },
			});
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/notes/readme.txt" });

		assertFetched(result);
		expect(result.mediaType).toBe("plain-text");
		assert(result.mediaType === "plain-text");
		expect(result.plainText).toBe("Line one.\n\nLine two.");
		expect(result.html).toBe(
			"<!DOCTYPE html><html><head><title>readme</title></head><body><article><h1>readme</h1><pre><code>Line one.\n\nLine two.</code></pre></article></body></html>",
		);
		expect(result.etag).toBe('"txt-1"');
		expect(result.evaluationHtml).toBe("Line one.\n\nLine two.");
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("dispatches a feed to the feed path, composing its posts as a page", async () => {
		const feed = `<rss version="2.0"><channel>
<title>Paper &amp; Boats</title>
<description>&lt;p&gt;Folding "tips"&lt;/p&gt;</description>
<item><title>Fold &lt;one&gt;</title><link>/posts/1?a=1&amp;b=2</link></item>
<item><link>https://example.com/posts/2</link><description>${"word ".repeat(60)}</description></item>
<item><link>https://example.com/posts/3</link></item>
<item><title>No address</title></item>
<item></item>
</channel></rss>`;
		const fakeFetch: typeof fetch = async () =>
			new Response(feed, {
				status: 200,
				headers: { "content-type": "application/rss+xml", etag: '"feed-1"', "last-modified": "Fri, 25 Dec 2026 00:00:00 GMT" },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/feed.xml" });

		assertFetched(result);
		expect(result.mediaType).toBe("feed");
		expect(result.html).toBe(`<!DOCTYPE html>
<html><head>
<title>Paper &amp; Boats</title>
<meta name="description" content="Folding &quot;tips&quot;">
</head><body>
<div data-feed-links="true">
<p>Folding &quot;tips&quot;</p>
<ol>
<li><a href="https://example.com/posts/1?a=1&amp;b=2">Fold &lt;one&gt;</a></li>
<li><a href="https://example.com/posts/2">${"word ".repeat(48).trim()}…</a></li>
<li><a href="https://example.com/posts/3">https://example.com/posts/3</a></li>
<li>No address</li>
</ol>
</div>
</body></html>`);
		expect(result.etag).toBe('"feed-1"');
		expect(result.lastModified).toBe("Fri, 25 Dec 2026 00:00:00 GMT");
	});

	it.each([
		{
			name: "without title, description and addresses",
			feed: "<rss><channel><item><title>Only words</title></item></channel></rss>",
			html: "<!DOCTYPE html>\n<html><head>\n</head><body>\n<ol>\n<li>Only words</li>\n</ol>\n</body></html>",
		},
		{
			name: "without posts",
			feed: "<feed><title>Quiet</title></feed>",
			html: "<!DOCTYPE html>\n<html><head>\n<title>Quiet</title>\n</head><body>\n</body></html>",
		},
	])("composes a feed $name", async ({ feed, html }) => {
		const fakeFetch: typeof fetch = async () =>
			new Response(feed, { status: 200, headers: { "content-type": "application/xml" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/feed.xml" });

		assertFetched(result);
		expect(result.html).toBe(html);
	});

	it("dispatches an image content-type to the image path, carrying the bytes and tagging mediaType:image", async () => {
		const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const fakeFetch: typeof fetch = async () =>
			new Response(imageBytes, {
				status: 200,
				headers: { "content-type": "image/jpeg", etag: '"img-1"' },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/photo.jpg" });

		assertFetched(result);
		expect(result.mediaType).toBe("image");
		expect(result.thumbnail?.image).toEqual({
			body: imageBytes,
			contentType: "image/jpeg",
			url: "https://example.com/photo.jpg",
			extension: ".jpg",
		});
		expect(result.html).toBe('<figure><img src="https://example.com/photo.jpg" alt=""></figure>');
		expect(result.etag).toBe('"img-1"');
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("returns failed and logs the HTTP status on a non-ok, non-304 response", async () => {
		const fakeFetch: typeof fetch = async () => new Response(null, { status: 500 });
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logWarn });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({
			status: "failed",
			finalUrl: "https://example.com",
			failure: { kind: "fetch-failed", httpStatus: 500 },
		});
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", httpStatus: 500, message: "[CrawlArticle] HTTP 500 for https://example.com" });
	});

	it("logs edge-diagnostic headers when the failing response carries them", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response(null, {
				status: 503,
				headers: {
					server: "cloudflare",
					"cf-mitigated": "challenge",
					"cf-ray": "9560a1b2c3d4e5f6-SYD",
				},
			});
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logWarn });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({
			status: "failed",
			finalUrl: "https://example.com",
			failure: { kind: "origin-unreachable", httpStatus: 503 },
		});
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", httpStatus: 503, message: "[CrawlArticle] HTTP 503 for https://example.com (server=cloudflare, cf-mitigated=challenge, cf-ray=9560a1b2c3d4e5f6-SYD)" });
	});

	it("returns not-found on an HTTP 404 and logs at info because the miss is non-recoverable", async () => {
		const fakeFetch: typeof fetch = async () => new Response(null, { status: 404 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/deleted" });

		expect(result).toEqual({ status: "not-found", httpStatus: 404, finalUrl: "https://example.com/deleted" });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 404 for https://example.com/deleted");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked on an HTTP 406 and logs at info because content-negotiation refusals are non-recoverable", async () => {
		const fakeFetch: typeof fetch = async () => new Response(null, { status: 406 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 406, finalUrl: "https://example.com" });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 406 for https://example.com");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked on an HTTP 451 so the caller can offer a browser capture instead of retrying a legal takedown at this egress", async () => {
		const fakeFetch: typeof fetch = async () => new Response(null, { status: 451 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/geo-blocked" });

		expect(result).toEqual({ status: "blocked", httpStatus: 451, finalUrl: "https://example.com/geo-blocked" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] HTTP 451 for https://example.com/geo-blocked");
		expect(logInfo).not.toHaveBeenCalled();
	});

	it("returns blocked and logs at info when every TLS-fingerprint fallback stays blocked with 403", async () => {
		const blocked = async () => new Response(null, { status: 403 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: blocked,
			fetchH2: blocked,
			fetchCurl: blocked,
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 403 });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 403 for https://example.com");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked on a Cloudflare-challenged 403, logging the edge diagnostics at info so the block stays off the errors dashboard", async () => {
		const challenged = async () =>
			new Response(null, {
				status: 403,
				headers: {
					server: "cloudflare",
					"cf-mitigated": "challenge",
					"cf-ray": "9560a1b2c3d4e5f6-SYD",
				},
			});
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: challenged,
			fetchH2: challenged,
			fetchCurl: challenged,
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/article" });

		expect(result).toEqual({ status: "blocked", httpStatus: 403 });
		expect(logInfo).toHaveBeenCalledWith(
			"[CrawlArticle] HTTP 403 for https://example.com/article (server=cloudflare, cf-mitigated=challenge, cf-ray=9560a1b2c3d4e5f6-SYD)",
		);
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked and logs at info when every persona is rejected with 498", async () => {
		const blocked = async () => new Response(null, { status: 498 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: blocked, logError, logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 498, finalUrl: "https://example.com" });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 498 for https://example.com");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked and warns when every persona's primary answer stays 401", async () => {
		const blockedFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () =>
			new Response(null, { status: 401 }),
		);
		const blockedH2 = jest.fn<ReturnType<FetchH2>, Parameters<FetchH2>>(async () =>
			new Response(null, { status: 401 }),
		);
		const blockedCurl = jest.fn<ReturnType<CurlFetch>, Parameters<CurlFetch>>(async () =>
			new Response(null, { status: 401 }),
		);
		const logError = jest.fn();
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({
			fetch: blockedFetch,
			fetchH2: blockedH2,
			fetchCurl: blockedCurl,
			personas: [
				{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } },
				{ name: "test-honest-bot", headers: { "user-agent": "TestBot/1.0", accept: "*/*" } },
			],
			logError,
			logWarn,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 401, finalUrl: "https://example.com" });
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", httpStatus: 401 });
		expect(logError).not.toHaveBeenCalled();
		expect(blockedFetch).toHaveBeenCalledTimes(2);
		expect(blockedH2).not.toHaveBeenCalled();
		expect(blockedCurl).not.toHaveBeenCalled();
	});

	it("returns blocked and warns when the origin keeps rate-limiting with 429", async () => {
		const rateLimited = async () => new Response(null, { status: 429 });
		const logError = jest.fn();
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({
			fetch: rateLimited,
			fetchH2: rateLimited,
			fetchCurl: rateLimited,
			rateLimitRetryDelaysMs: [],
			logError,
			logWarn,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 429 });
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", httpStatus: 429 });
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns blocked and logs at info when every fallback rung stays blocked with 402, because a pay-per-crawl edge answers the same way on every retry", async () => {
		const blockedFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () =>
			new Response(null, { status: 402 }),
		);
		const blockedH2 = jest.fn<ReturnType<FetchH2>, Parameters<FetchH2>>(async () =>
			new Response(null, { status: 402 }),
		);
		const blockedCurl = jest.fn<ReturnType<CurlFetch>, Parameters<CurlFetch>>(async () =>
			new Response(null, { status: 402 }),
		);
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: blockedFetch,
			fetchH2: blockedH2,
			fetchCurl: blockedCurl,
			personas: [
				{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } },
				{ name: "test-honest-bot", headers: { "user-agent": "TestBot/1.0", accept: "*/*" } },
			],
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 402 });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 402 for https://example.com");
		expect(logError).not.toHaveBeenCalled();
		expect(blockedFetch).toHaveBeenCalledTimes(2);
		expect(blockedH2).toHaveBeenCalledTimes(2);
		expect(blockedCurl).toHaveBeenCalledTimes(2);
	});

	it("returns blocked and logs at info when every leg under every persona is refused with 419", async () => {
		const refusedFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () =>
			new Response("Sorry\n", { status: 419 }),
		);
		const refusedH2 = jest.fn<ReturnType<FetchH2>, Parameters<FetchH2>>(async () =>
			new Response("Sorry\n", { status: 419 }),
		);
		const refusedCurl = jest.fn<ReturnType<CurlFetch>, Parameters<CurlFetch>>(async () =>
			new Response("Sorry\n", { status: 419 }),
		);
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: refusedFetch,
			fetchH2: refusedH2,
			fetchCurl: refusedCurl,
			personas: [
				{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } },
				{ name: "test-honest-bot", headers: { "user-agent": "TestBot/1.0", accept: "*/*" } },
			],
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toEqual({ status: "blocked", httpStatus: 419 });
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] HTTP 419 for https://example.com");
		expect(logError).not.toHaveBeenCalled();
		expect(refusedFetch).toHaveBeenCalledTimes(2);
		expect(refusedH2).toHaveBeenCalledTimes(2);
		expect(refusedCurl).toHaveBeenCalledTimes(2);
	});

	it("fetches the article when a pay-per-crawl 402 gives way to a disclosed-bot persona", async () => {
		const blockedH2: FetchH2 = async () => new Response(null, { status: 402 });
		const blockedCurl: CurlFetch = async () => new Response(null, { status: 402 });
		const perPersona: typeof fetch = async (_input, init) =>
			plainHeaders(init)["user-agent"] === "TestBot/1.0"
				? new Response(
						"<html><body><article><p>The publisher serves the whole recipe to a disclosed bot after refusing the browser persona with a payment demand.</p></article></body></html>",
						{ status: 200, headers: { "content-type": "text/html" } },
					)
				: new Response(null, { status: 402 });
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: perPersona,
			fetchH2: blockedH2,
			fetchCurl: blockedCurl,
			personas: [
				{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } },
				{ name: "test-honest-bot", headers: { "user-agent": "TestBot/1.0", accept: "*/*" } },
			],
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/recipe" });

		assertFetched(result);
		expect(result.html).toContain("the whole recipe to a disclosed bot");
		expect(logError).not.toHaveBeenCalled();
	});

	it("returns not-found with the status on an HTTP 410 Gone", async () => {
		const fakeFetch: typeof fetch = async () => new Response(null, { status: 410 });
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/delisted" });

		expect(result).toEqual({ status: "not-found", httpStatus: 410, finalUrl: "https://example.com/delisted" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] HTTP 410 for https://example.com/delisted");
	});

	it("returns failed and warns when the fetch throws a network error", async () => {
		const networkError = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
		const fakeFetch: typeof fetch = async () => { throw networkError; };
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logWarn });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toMatchObject({
			status: "failed",
			failure: { kind: "origin-unreachable", code: "ECONNREFUSED" },
		});
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", reason: "connect ECONNREFUSED", code: "ECONNREFUSED" });
	});

	describe("when the crawl proxy refuses the tunnel", () => {
		const outerRealmDomExceptionPrototype = Object.getPrototypeOf(DOMException.prototype);
		beforeAll(() => Object.setPrototypeOf(DOMException.prototype, Error.prototype));
		afterAll(() => Object.setPrototypeOf(DOMException.prototype, outerRealmDomExceptionPrototype));

		it("returns failed and warns when the crawl proxy refuses the tunnel with a 403", async () => {
			const refusal = await proxyTunnelRefusal("403 Forbidden");
			const fakeFetch: typeof fetch = async () => { throw refusal; };
			const logWarn = jest.fn();
			const logError = jest.fn();
			const crawlArticle = initCrawl({ fetch: fakeFetch, logWarn, logError });

			const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://www.nytimes.com/2026/12/06/opinion/article.html" });

			expect(result).toMatchObject({ status: "failed" });
			const failures = logWarn.mock.calls.map(([line]) => JSON.parse(line)).filter((line) => line.event === "crawl-fetch-failed");
			expect(failures).toEqual([expect.objectContaining({ level: "WARN", code: "UND_ERR_ABORTED", proxyStatus: 403 })]);
			expect(logError).not.toHaveBeenCalled();
		});

		it("logs an error when the crawl proxy refuses the tunnel with a 407", async () => {
			const refusal = await proxyTunnelRefusal("407 Proxy Authentication Required");
			const fakeFetch: typeof fetch = async () => { throw refusal; };
			const logError = jest.fn();
			const crawlArticle = initCrawl({ fetch: fakeFetch, logError });

			const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://www.nytimes.com/2026/12/06/opinion/article.html" });

			expect(result).toMatchObject({ status: "failed" });
			expect(logError).toHaveBeenCalledWith(expect.stringContaining("[CrawlArticle] Network error for"), refusal);
		});
	});

	it("returns not-modified without invoking the extractor when previousBodyHash matches the materialised bytes (PDF path)", async () => {
		const expectedHash = createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex");
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const fakeFetch: typeof fetch = async () =>
			new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: undefined,
			url: "https://example.com/doc.pdf",
			previousBodyHash: expectedHash,
		});

		expect(result).toEqual({ status: "not-modified" });
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("returns not-modified without decoding HTML when previousBodyHash matches the materialised bytes (HTML path)", async () => {
		const html = "<html>Hello</html>";
		const expectedHash = createHash("sha256").update(Buffer.from(html)).digest("hex");
		const fakeFetch: typeof fetch = async () =>
			new Response(html, { status: 200, headers: { "content-type": "text/html" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined,
			url: "https://example.com",
			previousBodyHash: expectedHash,
		});

		expect(result).toEqual({ status: "not-modified" });
	});

	it("falls through to the parser when previousBodyHash differs from the materialised bytes (gate miss)", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response("<html>changed</html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined,
			url: "https://example.com",
			previousBodyHash: "0".repeat(64),
		});

		assertFetched(result);
		expect(result.html).toBe("<html>changed</html>");
		expect(result.bodyHash).toBe(
			createHash("sha256").update(Buffer.from("<html>changed</html>")).digest("hex"),
		);
	});

	it("populates bodyHash on the fetched result even when previousBodyHash was not supplied (first-ever fetch)", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response("<html>x</html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		assertFetched(result);
		expect(result.bodyHash).toBe(
			createHash("sha256").update(Buffer.from("<html>x</html>")).digest("hex"),
		);
	});

	it("forwards fetchThumbnail through to the HTML parser so the thumbnail prefetches in the same crawl", async () => {
		const articleHtml = `<html><head><meta property="og:image" content="https://cdn.example.com/thumb.jpg"></head></html>`;
		const imageBytes = Buffer.from([0xff, 0xd8, 0xff]);
		let call = 0;
		const fakeFetch: typeof fetch = async (input) => {
			call += 1;
			if (call === 1) return new Response(articleHtml, { status: 200, headers: { "content-type": "text/html" } });
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			expect(url).toBe("https://cdn.example.com/thumb.jpg");
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/article", fetchThumbnail: true });

		assertFetched(result);
		expect(result.thumbnail?.image).toEqual({
			body: imageBytes,
			contentType: "image/jpeg",
			url: "https://cdn.example.com/thumb.jpg",
			extension: ".jpg",
		});
	});

	it("keys a saved tracking link on the article it redirects to, not on the tracker", async () => {
		const article = () =>
			new Response("<html><body>hi</body></html>", { status: 200, headers: { "content-type": "text/html" } });
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(article) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.finalUrl).toBe(DESTINATION_URL);
	});

	it("keys a proxied save on the destination the tracker redirects to, not on the tracker", async () => {
		let trackerCalls = 0;
		let destinationCalls = 0;
		const html = () =>
			new Response("<html><body>hi</body></html>", { status: 200, headers: { "content-type": "text/html" } });
		const originAndUnlocker: typeof fetch = async (input) => {
			const url = String(input);
			if (url === WRAPPER_URL) {
				trackerCalls += 1;
				return trackerCalls === 1 ? new Response(null, { status: 301, headers: { location: DESTINATION_URL } }) : html();
			}
			destinationCalls += 1;
			return destinationCalls === 1 ? new Response(null, { status: 403 }) : html();
		};
		const blocked = async (): Promise<Response> => new Response(null, { status: 403 });
		const crawlArticle = initCrawl({
			fetch: originAndUnlocker,
			fetchH2: blocked,
			fetchCurl: blocked,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.finalUrl).toBe(DESTINATION_URL);
	});

	it("still keys on the article when a 403 sends the crawl back down the fallback transports with the tracker URL", async () => {
		const article = () =>
			new Response("<html><body>hi</body></html>", { status: 200, headers: { "content-type": "text/html" } });
		const crawlArticle = initCrawl({
			fetch: async () => new Response(null, { status: 403 }),
			fetchH2: async () => new Response(null, { status: 403 }),
			fetchCurl: followingFallback(article),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.finalUrl).toBe(DESTINATION_URL);
	});

	it("attributes a Cloudflare challenge to the destination that sent it, not to the tracker that redirected there", async () => {
		const challenge = () =>
			new Response(null, {
				status: 403,
				headers: { server: "cloudflare", "cf-mitigated": "challenge", "cf-ray": "a224aec2da7b0119-SYD" },
			});
		const logError = jest.fn();
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: redirectingOrigin(challenge),
			fetchH2: followingFallback(challenge),
			fetchCurl: followingFallback(challenge),
			logError,
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(result).toEqual({ status: "blocked", httpStatus: 403, finalUrl: DESTINATION_URL });
		expect(logInfo).toHaveBeenCalledWith(
			`[CrawlArticle] HTTP 403 for ${WRAPPER_URL} → ${DESTINATION_URL} (server=cloudflare, cf-mitigated=challenge, cf-ray=a224aec2da7b0119-SYD)`,
		);
		expect(logError).not.toHaveBeenCalled();
	});

	it("keys a dead link on the destination that 404s, not on the tracker that still redirects", async () => {
		const gone = () => new Response(null, { status: 404 });
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(gone) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(result).toEqual({ status: "not-found", httpStatus: 404, finalUrl: DESTINATION_URL });
	});

	it("names the destination that stalled, even though the aborted chain produced no response to read it off", async () => {
		const stallsAfterRedirecting: typeof fetch = async (input, init) => {
			if (String(input) === WRAPPER_URL) {
				return new Response(null, { status: 301, headers: { location: DESTINATION_URL } });
			}
			const signal = init?.signal;
			assert(signal, "Expected the crawl fetch to pass an AbortSignal");
			return new Promise((_resolve, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		};
		const stallUntilAborted = (signal: AbortSignal | undefined): Promise<Response> => {
			assert(signal, "Expected every transport leg to receive a deadline");
			return new Promise((_resolve, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		};
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({
			fetch: stallsAfterRedirecting,
			fetchH2: async (_url, init) => stallUntilAborted(init?.signal),
			fetchCurl: async (_url, init) => stallUntilAborted(init.signal),
			logWarn,
			fetchTimeouts: { headersMs: 15, bodyMs: 5000 },
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(result).toMatchObject({
			status: "failed",
			finalUrl: DESTINATION_URL,
			failure: { kind: "fetch-failed" },
		});
		expect(logWarn).toHaveBeenCalledTimes(1);
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({
			level: "WARN", name: "TimeoutError", finalUrl: DESTINATION_URL, message: `[CrawlArticle] Network error for ${WRAPPER_URL} → ${DESTINATION_URL}`,
		});
	});

	it("attributes an unsupported body to the destination that served it, not to the tracker", async () => {
		const video = () =>
			new Response(Buffer.from([0, 1, 2, 3]), { status: 200, headers: { "content-type": "video/mp4" } });
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(video), logInfo });

		await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(JSON.parse(logInfo.mock.calls[0][0])).toMatchObject({ level: "INFO", reason: "unsupported content type: video/mp4", message: expect.stringContaining(DESTINATION_URL) });
	});

	it("attributes a deferred PDF to the destination that served it, not to the tracker", async () => {
		const pdf = () => new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(pdf), logInfo });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(result).toMatchObject({ status: "unsupported", finalUrl: DESTINATION_URL, deferredPdf: { buffer: PDF_MAGIC_BUFFER, httpStatus: 200 } });
		expect(logInfo).toHaveBeenCalledWith(
			`[CrawlArticle] PDF deferred to comprehensive crawl (no extractPdf in this runtime) for ${WRAPPER_URL} → ${DESTINATION_URL}`,
		);
	});

	it.each<{ name: string; respond: () => Response }>([
		{
			name: "an unsupported content type",
			respond: () => new Response(Buffer.from([0, 1, 2, 3]), { status: 200, headers: { "content-type": "video/mp4" } }),
		},
		{
			name: "a deferred PDF",
			respond: () => new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } }),
		},
		{
			name: "an oversized body",
			respond: () =>
				new Response(Buffer.alloc(MAX_HTML_BYTES.bytes + 1, 0x61), { status: 200, headers: { "content-type": "text/html" } }),
		},
	])("carries the tracker's destination on $name it refuses as unsupported", async ({ respond }) => {
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(respond) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		expect(result).toMatchObject({ status: "unsupported", finalUrl: DESTINATION_URL });
	});

	it("resolves a relative og:image against the article the tracker redirects to, not against the tracker", async () => {
		const article = () =>
			new Response('<html><head><meta property="og:image" content="images/hero.png"></head><body>hi</body></html>', {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(article) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://dest.example/images/hero.png");
	});

	it("resolves a bare relative <img src> against the destination, the shape a tracker's catch-all turns into the article page", async () => {
		const article = () =>
			new Response("<html><body><img src=\"qcrack.webp\"></body></html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(article) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://dest.example/qcrack.webp");
	});

	it("fetches the thumbnail from the destination and cites the destination as referer, which same-origin hotlink protection requires", async () => {
		const THUMBNAIL_URL = "https://dest.example/images/hero.png";
		const requested: string[] = [];
		const refererByUrl = new Map<string, string | undefined>();
		const fakeFetch: typeof fetch = async (input, init) => {
			const url = String(input);
			requested.push(url);
			refererByUrl.set(url, plainHeaders(init).referer);
			if (url === WRAPPER_URL) {
				return new Response(null, { status: 301, headers: { location: DESTINATION_URL } });
			}
			if (url === THUMBNAIL_URL) {
				return new Response(Buffer.from("PNGBYTES"), { status: 200, headers: { "content-type": "image/png" } });
			}
			return new Response('<html><head><meta property="og:image" content="images/hero.png"></head></html>', {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		};
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL, fetchThumbnail: true });

		assertFetched(result);
		expect(requested).toContain(THUMBNAIL_URL);
		expect(result.thumbnail?.image?.url).toBe(THUMBNAIL_URL);
		expect(refererByUrl.get(THUMBNAIL_URL)).toBe(DESTINATION_URL);
	});

	it("keeps finalUrl as the crawl's terminal while the parsers resolve against the same destination", async () => {
		const article = () =>
			new Response('<html><head><meta property="og:image" content="images/hero.png"></head></html>', {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		const crawlArticle = initCrawl({ fetch: redirectingOrigin(article) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL });

		assertFetched(result);
		expect(result.finalUrl).toBe(DESTINATION_URL);
		expect(result.thumbnailUrl).toBe("https://dest.example/images/hero.png");
	});

	it("leaves finalUrl unset for the site-rule/oembed path, which issues no article fetch", async () => {
		const fakeFetch: typeof fetch = async () =>
			new Response(JSON.stringify({ author_name: "User", html: "<blockquote>x</blockquote>" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		const crawlArticle = initCrawl({ fetch: fakeFetch });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://x.com/user/status/123" });

		assertFetched(result);
		expect(result.finalUrl).toBeUndefined();
	});
});

describe("initCrawlArticle — site-rule redirect restarts the crawl", () => {
	function redirectSite(params: { hostname: string; redirectTo: string }): SiteRules {
		return {
			matches: ({ hostname }) => hostname === params.hostname,
			onCrawl: async () => ({ kind: "redirect", url: params.redirectTo }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
	}

	function urlStampingFetch(collector: string[]): typeof fetch {
		return async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			collector.push(url);
			return new Response(
				"<html><body><article><p>Publisher article body served at the redirect target.</p></article></body></html>",
				{ status: 200, headers: { "content-type": "text/html" } },
			);
		};
	}

	it("fetches the redirect target instead of the claimed URL and stamps it as finalUrl", async () => {
		const fetched: string[] = [];
		const crawlArticle = initCrawl({
			fetch: urlStampingFetch(fetched),
			siteRules: [redirectSite({ hostname: "shell.example", redirectTo: "https://story.example/article" })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		assertFetched(result);
		expect(fetched).toEqual(["https://story.example/article"]);
		expect(result.finalUrl).toBe("https://story.example/article");
	});

	it("re-runs site rules for the redirect target so it gets its own bespoke treatment", async () => {
		const fetched: string[] = [];
		const targetContentSite: SiteRules = {
			matches: ({ hostname }) => hostname === "story.example",
			onCrawl: async () => ({ kind: "content", html: "<html><body>bespoke</body></html>" }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const crawlArticle = initCrawl({
			fetch: urlStampingFetch(fetched),
			siteRules: [
				redirectSite({ hostname: "shell.example", redirectTo: "https://story.example/article" }),
				targetContentSite,
			],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		assertFetched(result);
		expect(result.html).toBe("<html><body>bespoke</body></html>");
		expect(fetched).toEqual([]);
	});

	it("fails closed when site-rule redirects exceed the hop cap", async () => {
		const logError = jest.fn();
		const selfRedirectingSite: SiteRules = {
			matches: ({ hostname }) => hostname === "loop.example",
			onCrawl: async () => ({ kind: "redirect", url: "https://loop.example/again" }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const fetched: string[] = [];
		const crawlArticle = initCrawl({
			fetch: urlStampingFetch(fetched),
			siteRules: [selfRedirectingSite],
			logError,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://loop.example/entry" });

		expect(result).toEqual({ status: "failed" });
		expect(fetched).toEqual([]);
		expect(logError).toHaveBeenCalledWith(
			"[CrawlArticle] Too many site-rule redirects (>3) for https://loop.example/entry",
		);
	});

	it("fails when a site-rule redirect target is not a parseable URL", async () => {
		const logError = jest.fn();
		const fetched: string[] = [];
		const crawlArticle = initCrawl({
			fetch: urlStampingFetch(fetched),
			siteRules: [redirectSite({ hostname: "shell.example", redirectTo: "::::" })],
			logError,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		expect(result).toEqual({ status: "failed" });
		expect(fetched).toEqual([]);
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Invalid URL ::::");
	});
});

describe("initCrawlArticle — split fetch budgets (headers vs body)", () => {
	const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	function requireSignal(init: RequestInit | undefined): AbortSignal {
		const signal = init?.signal;
		assert(signal, "Expected the crawl fetch to pass an AbortSignal");
		return signal;
	}

	it("spends the headers budget across the whole ladder, reaching curl without overrunning it", async () => {
		const curlCalls: string[] = [];
		const fakeFetchCurl: CurlFetch = async (url) => {
			curlCalls.push(url);
			throw new Error("curl reached, and still inside the caller's budget");
		};
		const fakeFetch: typeof fetch = (_input, init) =>
			new Promise((_resolve, reject) => {
				const signal = requireSignal(init);
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		const logError = jest.fn();
		const crawlArticle = initCrawl({
			fetch: fakeFetch,
			fetchCurl: fakeFetchCurl,
			logError,
			fetchTimeouts: { headersMs: 15, bodyMs: 5000 },
		});

		const startedAt = Date.now();
		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/huge.pdf" });

		expect(result).toMatchObject({ status: "failed", failure: { kind: "fetch-failed" } });
		expect(curlCalls).toEqual(["https://example.com/huge.pdf"]);
		expect(Date.now() - startedAt).toBeLessThan(1000);
		expect(logError).toHaveBeenCalledTimes(1);
		const [loggedMessage, loggedError] = logError.mock.calls[0];
		expect(loggedMessage).toBe("[CrawlArticle] Network error for https://example.com/huge.pdf");
		assert(loggedError instanceof Error, "Expected the failing leg to be logged as an Error");
		expect(loggedError.message).toBe("curl reached, and still inside the caller's budget");
	});

	it("aborts with a TimeoutError when the body is not fully read within the body budget, recording how far the body got", async () => {
		const fakeFetch: typeof fetch = async (_input, init) => {
			const signal = requireSignal(init);
			const body = new ReadableStream<Uint8Array>({
				start(streamController) {
					streamController.enqueue(new Uint8Array(Buffer.from("<html>")));
					signal.addEventListener("abort", () => streamController.error(signal.reason), { once: true });
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "text/html", "content-length": "32903132" } });
		};
		const clockReadings = [1_000, 181_000];
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({
			fetch: fakeFetch,
			logWarn,
			fetchTimeouts: { headersMs: 5000, bodyMs: 15 },
			now: () => {
				const reading = clockReadings.shift();
				assert(reading !== undefined, "the body read consults the clock at its start and at its failure only");
				return reading;
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(result).toMatchObject({ status: "failed", failure: { kind: "fetch-failed", phase: "reading-body" } });
		expect(logWarn).toHaveBeenCalledTimes(1);
		expect(JSON.parse(logWarn.mock.calls[0][0])).toEqual({
			level: "WARN",
			event: "crawl-fetch-failed",
			stage: "fetch",
			url: "https://example.com",
			message: "[CrawlArticle] Network error for https://example.com (HTTP 200 body: 6 of 32903132 bytes after 180000ms)",
			name: "TimeoutError",
			reason: "body not fully read within 15ms",
			phase: "reading-body",
			httpStatus: 200,
			bytesReceived: 6,
			expectedBytes: 32903132,
			elapsedMs: 180000,
		});
	});

	it("leaves the expected length out when the declared length counts compressed bytes", async () => {
		const fakeFetch: typeof fetch = async (_input, init) => {
			const signal = requireSignal(init);
			const body = new ReadableStream<Uint8Array>({
				start(streamController) {
					streamController.enqueue(new Uint8Array(Buffer.from("<html>")));
					signal.addEventListener("abort", () => streamController.error(signal.reason), { once: true });
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "text/html", "content-length": "3", "content-encoding": "gzip" } });
		};
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logWarn, fetchTimeouts: { headersMs: 5000, bodyMs: 15 }, now: () => 0 });

		await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com" });

		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({
			message: "[CrawlArticle] Network error for https://example.com (HTTP 200 body: 6 bytes after 0ms)",
			phase: "reading-body",
			bytesReceived: 6,
		});
	});

	it("records that no response headers arrived when the connection never answers", async () => {
		const logWarn = jest.fn();
		const crawlArticle = initCrawl({
			fetch: async () => {
				throw Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
			},
			logWarn,
			fetchCurl: async () => {
				throw Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
			},
			fetchH2: async () => {
				throw Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" });
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://dosya.example/report.pdf" });

		expect(result).toMatchObject({ status: "failed", failure: { kind: "origin-unreachable", code: "UND_ERR_CONNECT_TIMEOUT", phase: "awaiting-headers" } });
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ phase: "awaiting-headers", message: "[CrawlArticle] Network error for https://dosya.example/report.pdf" });
	});

	it("materialises a body that takes longer than the headers budget (slow large PDF) and defers it as unsupported", async () => {
		const chunkSize = Math.ceil(PDF_MAGIC_BUFFER.length / 3);
		const chunks = [
			new Uint8Array(PDF_MAGIC_BUFFER.subarray(0, chunkSize)),
			new Uint8Array(PDF_MAGIC_BUFFER.subarray(chunkSize, chunkSize * 2)),
			new Uint8Array(PDF_MAGIC_BUFFER.subarray(chunkSize * 2)),
		];
		let delivered = 0;
		const fakeFetch: typeof fetch = async () => {
			const body = new ReadableStream<Uint8Array>({
				async pull(streamController) {
					await delay(20);
					streamController.enqueue(chunks[delivered]);
					delivered += 1;
					if (delivered === chunks.length) streamController.close();
				},
			});
			return new Response(body, { status: 200, headers: { "content-type": "application/pdf" } });
		};
		const crawlArticle = initCrawl({
			fetch: fakeFetch,
			fetchTimeouts: { headersMs: 25, bodyMs: 5000 },
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/report.pdf" });

		expect(delivered).toBe(3);
		expect(result).toEqual({
			status: "unsupported",
			reason: "unsupported content type: application/pdf",
			finalUrl: "https://example.com/report.pdf",
			deferredPdf: { buffer: PDF_MAGIC_BUFFER, httpStatus: 200, etag: undefined, lastModified: undefined },
		});
	});
});

describe("initCrawlArticle — oversized HTML body cap", () => {
	it("refuses an HTML body larger than the cap as content-too-large before parsing", async () => {
		const oversizeBytes = MAX_HTML_BYTES.bytes + 1;
		const body = Buffer.alloc(oversizeBytes, 0x61);
		const fakeFetch: typeof fetch = async () =>
			new Response(body, { status: 200, headers: { "content-type": "text/html" } });
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/huge-index" });

		expect(result).toEqual({
			status: "unsupported",
			reason: `content body too large: ${oversizeBytes} bytes (cap ${MAX_HTML_BYTES.bytes} bytes)`,
			unsupportedReason: { kind: "content-too-large", bytes: oversizeBytes },
			finalUrl: "https://example.com/huge-index",
		});
		expect(logError).toHaveBeenCalledWith(
			`[CrawlArticle] Body too large (${oversizeBytes} bytes, cap ${MAX_HTML_BYTES.label}) for https://example.com/huge-index`,
		);
	});

	it("refuses a feed over its own cap, naming that cap in the reason and the log", async () => {
		const oversizeBytes = 5 * 1024 * 1024 + 1;
		const start = Buffer.from("<rss><channel>");
		const body = Buffer.concat([start, Buffer.alloc(oversizeBytes - start.byteLength, 0x20)]);
		const fakeFetch: typeof fetch = async () =>
			new Response(body, { status: 200, headers: { "content-type": "application/rss+xml" } });
		const logError = jest.fn();
		const crawlArticle = initCrawl({ fetch: fakeFetch, logError });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/feed.xml" });

		expect(result).toEqual({
			status: "unsupported",
			reason: `content body too large: ${oversizeBytes} bytes (cap ${5 * 1024 * 1024} bytes)`,
			unsupportedReason: { kind: "content-too-large", bytes: oversizeBytes },
			finalUrl: "https://example.com/feed.xml",
		});
		expect(logError).toHaveBeenCalledWith(
			`[CrawlArticle] Body too large (${oversizeBytes} bytes, cap 5 MB) for https://example.com/feed.xml`,
		);
	});

	it("never applies the HTML cap to a PDF, so a PDF well past it still reaches the extractor", async () => {
		const oversizePdf = Buffer.concat([PDF_MAGIC_BUFFER, Buffer.alloc(MAX_HTML_BYTES.bytes, 0x20)]);
		const extractPdf: ExtractPdf = async () => ({
			kind: "fetched",
			html: "<html><body><p>Extracted from a very large PDF.</p></body></html>",
			title: "Large PDF",
		});
		const fakeFetch: typeof fetch = async () =>
			new Response(oversizePdf, { status: 200, headers: { "content-type": "application/pdf" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/big.pdf" });

		assertFetched(result);
		expect(result.html).toBe("<html><body><p>Extracted from a very large PDF.</p></body></html>");
	});

	it("classifies a PDF mislabelled text/html by its magic bytes, so the HTML cap cannot reject it", async () => {
		const oversizePdf = Buffer.concat([PDF_MAGIC_BUFFER, Buffer.alloc(MAX_HTML_BYTES.bytes, 0x20)]);
		const extractPdf: ExtractPdf = async () => ({
			kind: "fetched",
			html: "<html><body><p>Sniffed as PDF despite the header.</p></body></html>",
			title: "Mislabelled PDF",
		});
		const fakeFetch: typeof fetch = async () =>
			new Response(oversizePdf, { status: 200, headers: { "content-type": "text/html" } });
		const crawlArticle = initCrawl({ fetch: fakeFetch, extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/mislabelled.pdf" });

		assertFetched(result);
		expect(result.html).toBe("<html><body><p>Sniffed as PDF despite the header.</p></body></html>");
	});
});

describe("parseHtmlFromBuffer — thumbnailUrl extraction", () => {
	const throwingCrawlFetch: CrawlFetch = async () => {
		throw new Error("crawlFetch must not be invoked when fetchThumbnail is off");
	};

	async function parse(html: string, url = "https://example.com"): Promise<CrawlArticleResult> {
		return parseHtmlFromBuffer({
			buffer: Buffer.from(html),
			bodyHash: createHash("sha256").update(Buffer.from(html)).digest("hex"),
			response: new Response(null, {}),
			documentUrl: url,
			crawlFetch: throwingCrawlFetch,
			logError: noopLogError,
			logInfo: noopLogInfo,
			logThumbnailNotDelivered: () => {},
		});
	}

	it("extracts og:image as thumbnailUrl", async () => {
		const result = await parse('<html><head><meta property="og:image" content="https://example.com/og.jpg"></head></html>');
		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://example.com/og.jpg");
	});

	it("extracts twitter:image when og:image is absent", async () => {
		const result = await parse('<html><head><meta name="twitter:image" content="https://example.com/tw.jpg"></head></html>');
		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://example.com/tw.jpg");
	});

	it("prefers og:image over twitter:image", async () => {
		const result = await parse('<html><head><meta property="og:image" content="https://example.com/og.jpg"><meta name="twitter:image" content="https://example.com/tw.jpg"></head></html>');
		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://example.com/og.jpg");
	});

	it("falls back to the first body img when no meta tags exist", async () => {
		const result = await parse('<html><body><img src="https://example.com/photo.jpg"><img src="https://example.com/second.jpg"></body></html>');
		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://example.com/photo.jpg");
	});

	it("returns thumbnailUrl undefined when no images exist", async () => {
		const result = await parse("<html><head></head><body><p>No images</p></body></html>");
		assertFetched(result);
		expect(result.thumbnailUrl).toBeUndefined();
	});

	it("rejects data: and javascript: URIs", async () => {
		const result = await parse('<html><head><meta property="og:image" content="data:image/png;base64,abc"></head><body><img src="javascript:alert(1)"></body></html>');
		assertFetched(result);
		expect(result.thumbnailUrl).toBeUndefined();
	});

	it("resolves relative og:image against the article URL", async () => {
		const result = await parse('<html><head><meta property="og:image" content="/images/og.jpg"></head></html>', "https://example.com/post");
		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://example.com/images/og.jpg");
	});

	it("surfaces etag and last-modified from the response headers", async () => {
		const bodyHash = createHash("sha256").update(Buffer.from("<html></html>")).digest("hex");
		const result = await parseHtmlFromBuffer({
			buffer: Buffer.from("<html></html>"),
			bodyHash,
			response: new Response(null, { headers: { etag: '"v1"', "last-modified": "Wed, 21 Oct 2025 07:28:00 GMT" } }),
			documentUrl: "https://example.com",
			crawlFetch: throwingCrawlFetch,
			logError: noopLogError,
			logInfo: noopLogInfo,
			logThumbnailNotDelivered: () => {},
		});
		expect(result).toEqual({
			status: "fetched",
			html: "<html></html>",
			etag: '"v1"',
			lastModified: "Wed, 21 Oct 2025 07:28:00 GMT",
			bodyHash,
		});
	});
});

describe("initCrawlArticle — a page in a legacy encoding", () => {
	it.each([
		{ declaredBy: "its meta tag", meta: '<meta http-equiv="Content-Type" content="text/html; charset=gbk" />', contentType: "text/html" },
		{ declaredBy: "its response header", meta: "", contentType: "text/html; charset=gbk" },
	])("reads a GBK page whose encoding is declared by $declaredBy", async ({ meta, contentType }) => {
		const page = Buffer.concat([
			Buffer.from(`<html><head>${meta}</head><body><p>`),
			Buffer.from("b4baccec", "hex"),
			Buffer.from("</p></body></html>"),
		]);
		const crawlArticle = initCrawl({
			fetch: async () => new Response(page, { status: 200, headers: { "content-type": contentType } }),
		});

		const result = await crawlArticle({ url: "https://books.example/chapter-1.html", chargeOcrPages: undefined });

		assertFetched(result);
		expect(result.html).toBe(`<html><head>${meta}</head><body><p>春天</p></body></html>`);
	});
});

describe("parseHtmlFromBuffer — thumbnail prefetch (fetchThumbnail opt-in)", () => {
	const articleHtml = `<html><head><meta property="og:image" content="https://cdn.example.com/thumb.jpg"></head><body></body></html>`;
	const imageBytes = Buffer.from([0xff, 0xd8, 0xff]);

	function parseWithImage(input: {
		html?: string;
		fetchThumbnail?: boolean;
		crawlFetch: CrawlFetch;
		logError?: (message: string, error?: Error) => void;
		logInfo?: (message: string) => void;
		logThumbnailNotDelivered?: LogThumbnailNotDelivered;
	}): Promise<CrawlArticleResult> {
		const buffer = Buffer.from(input.html ?? articleHtml);
		return parseHtmlFromBuffer({
			buffer,
			bodyHash: createHash("sha256").update(buffer).digest("hex"),
			response: new Response(null, {}),
			documentUrl: "https://example.com/article",
			fetchThumbnail: input.fetchThumbnail ?? true,
			crawlFetch: input.crawlFetch,
			logError: input.logError ?? noopLogError,
			logInfo: input.logInfo ?? noopLogInfo,
			logThumbnailNotDelivered: input.logThumbnailNotDelivered ?? (() => {}),
		});
	}

	/** crawlFetch fake that serves the thumbnail image (the article body comes
	 * from the buffer, so only the image request flows through crawlFetch). */
	function imageCrawlFetch(respond: (url: string, init?: Parameters<CrawlFetch>[1]) => Response | (() => Response)): CrawlFetch {
		return async (url, init) => {
			const out = respond(url, init);
			return typeof out === "function" ? out() : out;
		};
	}

	it("does not fetch a thumbnail when fetchThumbnail is false", async () => {
		let calls = 0;
		const crawlFetch: CrawlFetch = async () => { calls += 1; return new Response(null, { status: 200 }); };
		const result = await parseWithImage({ fetchThumbnail: false, crawlFetch });

		assertFetched(result);
		expect(calls).toBe(0);
		expect(result.thumbnailUrl).toBe("https://cdn.example.com/thumb.jpg");
		expect(result.thumbnail?.image).toBeUndefined();
	});

	it("returns thumbnail.image when the og:image fetches successfully", async () => {
		const crawlFetch = imageCrawlFetch((url) => {
			expect(url).toBe("https://cdn.example.com/thumb.jpg");
			return new Response(imageBytes, {
				status: 200,
				headers: { "content-type": "image/jpeg", "content-length": String(imageBytes.length) },
			});
		});
		const result = await parseWithImage({ crawlFetch });

		assertFetched(result);
		expect(result.thumbnail?.image).toEqual({
			body: imageBytes,
			contentType: "image/jpeg",
			url: "https://cdn.example.com/thumb.jpg",
			extension: ".jpg",
		});
	});

	it("sends an image Accept header when fetching the thumbnail", async () => {
		let thumbnailInit: Parameters<CrawlFetch>[1] | undefined;
		const crawlFetch = imageCrawlFetch((_url, init) => {
			thumbnailInit = init;
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
		});
		await parseWithImage({ crawlFetch });

		expect(thumbnailInit?.headers?.accept).toBe("image/*,*/*;q=0.8");
	});

	it("returns thumbnail.image undefined when the article has no thumbnail URL", async () => {
		const crawlFetch: CrawlFetch = async () => { throw new Error("should not fetch"); };
		const result = await parseWithImage({
			html: "<html><head><title>No image</title></head><body></body></html>",
			crawlFetch,
		});

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
	});

	it("logs at info and returns undefined when the thumbnail request fails with a non-recoverable 403", async () => {
		const crawlFetch = imageCrawlFetch(() => new Response(null, { status: 403 }));
		const logError = jest.fn();
		const logInfo = jest.fn();
		const result = await parseWithImage({ crawlFetch, logError, logInfo });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(logInfo).toHaveBeenCalledWith("[CrawlArticle] Thumbnail HTTP 403 for https://cdn.example.com/thumb.jpg");
		expect(logError).not.toHaveBeenCalled();
	});

	it("logs and returns undefined when the thumbnail content-type is not an image", async () => {
		const crawlFetch = imageCrawlFetch(() => new Response("not-an-image", { status: 200, headers: { "content-type": "text/html" } }));
		const logInfo = jest.fn();
		const result = await parseWithImage({ crawlFetch, logInfo });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(JSON.parse(logInfo.mock.calls[0][0])).toMatchObject({ level: "INFO", event: "thumbnail-unsupported-content-type", url: "https://cdn.example.com/thumb.jpg", contentType: "text/html" });
	});

	it("logs and returns undefined when content-length exceeds the cap", async () => {
		const oversizedLength = String(6 * 1024 * 1024);
		const crawlFetch = imageCrawlFetch(() => new Response(imageBytes, {
			status: 200,
			headers: { "content-type": "image/jpeg", "content-length": oversizedLength },
		}));
		const logInfo = jest.fn();
		const result = await parseWithImage({ crawlFetch, logInfo });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(JSON.parse(logInfo.mock.calls[0][0])).toMatchObject({ level: "INFO", event: "thumbnail-too-large", url: "https://cdn.example.com/thumb.jpg", contentLength: oversizedLength });
	});

	it("logs and returns undefined when the downloaded body exceeds the cap", async () => {
		const oversizedBody = Buffer.alloc(6 * 1024 * 1024, 0);
		const crawlFetch = imageCrawlFetch(() => new Response(oversizedBody, { status: 200, headers: { "content-type": "image/jpeg" } }));
		const logInfo = jest.fn();
		const result = await parseWithImage({ crawlFetch, logInfo });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(JSON.parse(logInfo.mock.calls[0][0])).toMatchObject({ level: "INFO", event: "thumbnail-too-large", url: "https://cdn.example.com/thumb.jpg" });
	});

	it("logs the not-delivered event naming the error when the thumbnail fetch throws a network error", async () => {
		const networkError = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
		const crawlFetch: CrawlFetch = async () => { throw networkError; };
		const logError = jest.fn();
		const logThumbnailNotDelivered = jest.fn();
		const result = await parseWithImage({ crawlFetch, logError, logThumbnailNotDelivered });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(logThumbnailNotDelivered).toHaveBeenCalledWith({
			message: "[CrawlArticle] thumbnail candidate not delivered",
			url: "https://cdn.example.com/thumb.jpg",
			name: "Error",
			reason: "connect ECONNREFUSED",
		});
		expect(logError).not.toHaveBeenCalled();
	});

	it("logs the not-delivered event with the value as its reason when the thumbnail fetch throws a non-Error value", async () => {
		const crawlFetch: CrawlFetch = async () => { throw "boom"; };
		const logError = jest.fn();
		const logThumbnailNotDelivered = jest.fn();
		const result = await parseWithImage({ crawlFetch, logError, logThumbnailNotDelivered });

		assertFetched(result);
		expect(result.thumbnail?.image).toBeUndefined();
		expect(logThumbnailNotDelivered).toHaveBeenCalledWith({
			message: "[CrawlArticle] thumbnail candidate not delivered",
			url: "https://cdn.example.com/thumb.jpg",
			name: "unknown",
			reason: "boom",
		});
		expect(logError).not.toHaveBeenCalled();
	});

	it("cascades to the second candidate when the first og:image fetch fails", async () => {
		const html = `<html><head>
			<meta property="og:image" content="https://dead.example.com/og.jpg">
		</head><body>
			<img src="https://cdn.example.com/body.jpg">
		</body></html>`;
		const crawlFetch = imageCrawlFetch((url) => {
			if (url === "https://dead.example.com/og.jpg") return new Response(null, { status: 404 });
			return new Response(imageBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
		});
		const result = await parseWithImage({ html, crawlFetch });

		assertFetched(result);
		expect(result.thumbnailUrl).toBe("https://dead.example.com/og.jpg");
		expect(result.thumbnail?.image).toEqual({
			body: imageBytes,
			contentType: "image/jpeg",
			url: "https://cdn.example.com/body.jpg",
			extension: ".jpg",
		});
	});
});

describe("parsePdfFromBuffer", () => {
	function htmlResponse(headers: Record<string, string> = {}): Response {
		return new Response(null, { headers });
	}

	function respondedFrom(url: string): Promise<Response> {
		return redirectable(async () => new Response(null, {}), "test-terminal")(url);
	}

	it("names the redirect destination in the extraction-failed log", async () => {
		const extractPdf: ExtractPdf = async () => ({ kind: "failed", reason: PDF_EXTRACT_FAILURE_REASON });
		const logError = jest.fn();

		await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			response: await respondedFrom(DESTINATION_URL),
			url: WRAPPER_URL,
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError,
		});

		expect(logError).toHaveBeenCalledWith(
			`[CrawlArticle] PDF extraction failed for ${WRAPPER_URL} → ${DESTINATION_URL}: ${PDF_EXTRACT_FAILURE_REASON}`,
		);
	});

	it("hands the extractor the destination of a redirected PDF while the failure log keeps both URLs", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "failed", reason: PDF_EXTRACT_FAILURE_REASON }));

		await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			response: await respondedFrom(DESTINATION_URL),
			url: WRAPPER_URL,
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(extractPdf.mock.calls[0][0].url).toBe(DESTINATION_URL);
	});

	it("hands the extractor the requested URL when the response carries no URL", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<p>ok</p>", title: "ok" }));

		await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			response: htmlResponse(),
			url: "https://example.com/doc.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(extractPdf.mock.calls[0][0].url).toBe("https://example.com/doc.pdf");
	});

	it("returns the extracted html with captured validators on success", async () => {
		const extractPdf: ExtractPdf = async () => ({
			kind: "fetched",
			html: "<html><body><p>PDF body</p></body></html>",
			title: "doc",
		});
		const bodyHash = createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex");
		const result = await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash,
			response: htmlResponse({ etag: '"pdf-1"', "last-modified": "Wed, 21 Oct 2025 07:28:00 GMT" }),
			url: "https://example.com/doc.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(result).toEqual({
			status: "fetched",
			html: "<html><body><p>PDF body</p></body></html>",
			etag: '"pdf-1"',
			lastModified: "Wed, 21 Oct 2025 07:28:00 GMT",
			bodyHash,
		});
	});

	it("forwards the account scope through to the extractor", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>().mockResolvedValue({
			kind: "fetched",
			html: "<html><body><p>ok</p></body></html>",
			title: "ok",
		});
		const bodyHash = createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex");
		const scope: ParsedPdfScope = { kind: "account", userId: UserIdSchema.parse("user-1"), fileHash: bodyHash };
		await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash,
			response: undefined,
			url: "https://example.com/doc.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope,
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(extractPdf.mock.calls[0][0].scope).toEqual(scope);
		expect(extractPdf.mock.calls[0][0].url).toBe("https://example.com/doc.pdf");
	});

	it("forwards the onProgress callback through to the extractor", async () => {
		const onProgress = jest.fn();
		const extractPdf: ExtractPdf = async (params) => {
			params.onProgress?.({ partIndex: 1, partCount: 3, stage: "comprehensive-extracting" });
			return { kind: "fetched", html: "<html><body><p>ok</p></body></html>", title: "ok" };
		};
		await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			response: htmlResponse(),
			url: "https://example.com/doc.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			onProgress,
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(onProgress).toHaveBeenCalledWith({ partIndex: 1, partCount: 3, stage: "comprehensive-extracting" });
	});

	it("returns unsupported with the extractor reason when extraction fails", async () => {
		const extractPdf: ExtractPdf = async () => ({ kind: "failed", reason: PDF_EXTRACT_FAILURE_REASON });
		const logError = jest.fn();
		const result = await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex"),
			response: htmlResponse(),
			url: "https://example.com/scan.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError,
		});

		expect(result).toEqual({ status: "unsupported", reason: `pdf extraction failed: ${PDF_EXTRACT_FAILURE_REASON}` });
		expect(logError).toHaveBeenCalledWith(
			`[CrawlArticle] PDF extraction failed for https://example.com/scan.pdf: ${PDF_EXTRACT_FAILURE_REASON}`,
		);
	});

	it("drops etag and last-modified from the result when the caller has no Response (client-uploaded PDF bytes)", async () => {
		const extractPdf: ExtractPdf = async () => ({
			kind: "fetched",
			html: "<html><body><p>PDF body</p></body></html>",
			title: "doc",
		});
		const bodyHash = createHash("sha256").update(PDF_MAGIC_BUFFER).digest("hex");
		const result = await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: PDF_MAGIC_BUFFER,
			bodyHash,
			response: undefined,
			url: "https://example.com/doc.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(result).toEqual({
			status: "fetched",
			html: "<html><body><p>PDF body</p></body></html>",
			etag: undefined,
			lastModified: undefined,
			bodyHash,
		});
	});

	it("returns unsupported with the byte count when the body exceeds the cap, without invoking the extractor", async () => {
		const oversize = Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(PDF_BYTES_CAP + 1, 0x20)]);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
		const logError = jest.fn();
		const result = await parsePdfFromBuffer({ chargeOcrPages: allowOcrPages,
			buffer: oversize,
			bodyHash: createHash("sha256").update(oversize).digest("hex"),
			response: htmlResponse(),
			url: "https://example.com/huge.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf,
			scope: { kind: "none" },
			logWarn: () => {},
			logInfo: () => {},
			logError,
		});

		expect(result).toEqual({ status: "unsupported", reason: `pdf body too large: ${oversize.length} bytes` });
		expect(extractPdf).not.toHaveBeenCalled();
		expect(logError).toHaveBeenCalledWith(`[CrawlArticle] PDF body too large (${oversize.length} bytes) for https://example.com/huge.pdf`);
	});
});

describe("initCrawlArticle — a redirecting site recovers a refused terminal", () => {
	const RECOVERED_HTML =
		"<html><head><title>Recovered</title></head><body><article><p>A body the redirecting site supplied itself.</p></article></body></html>";

	function recoveringSite(params: { redirectTo: string; recovered?: string }): SiteRules {
		return {
			matches: ({ hostname }) => hostname === "shell.example",
			onCrawl: async () => ({ kind: "redirect", url: params.redirectTo }),
			recoverContent: async () => params.recovered,
			extract: noExtract,
			transform: noTransform,
		};
	}

	function refusingCrawl(params: { status: number; recovered?: string; redirectTo?: string }) {
		const redirectTo = params.redirectTo ?? "https://paywalled.example/a";
		return initCrawl({
			fetch: async () => new Response(null, { status: params.status }),
			siteRules: [recoveringSite({ redirectTo, recovered: params.recovered })],
		});
	}

	it("serves the recovered body when the redirect terminal refuses the crawler", async () => {
		const result = await refusingCrawl({ status: 451, recovered: RECOVERED_HTML })({ chargeOcrPages: undefined,
			url: "https://shell.example/A123",
		});

		assertFetched(result);
		expect(result.html).toBe(RECOVERED_HTML);
	});

	it("keeps the refused terminal as finalUrl so the article still adopts the publisher identity", async () => {
		const result = await refusingCrawl({ status: 451, recovered: RECOVERED_HTML })({ chargeOcrPages: undefined,
			url: "https://shell.example/A123",
		});

		assertFetched(result);
		expect(result.finalUrl).toBe("https://paywalled.example/a");
	});

	it("serves the recovered body when the redirect terminal fails outright", async () => {
		const result = await refusingCrawl({
			status: 402,
			recovered: RECOVERED_HTML,
			redirectTo: "https://metered.example/a",
		})({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		assertFetched(result);
		expect(result.html).toBe(RECOVERED_HTML);
	});

	it("serves the recovered body when the redirect terminal is gone", async () => {
		const result = await refusingCrawl({
			status: 404,
			recovered: RECOVERED_HTML,
			redirectTo: "https://missing.example/a",
		})({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		assertFetched(result);
		expect(result.html).toBe(RECOVERED_HTML);
	});

	it("passes the origin's refusal through when the site has nothing to recover", async () => {
		const result = await refusingCrawl({ status: 451 })({ chargeOcrPages: undefined, url: "https://shell.example/A123" });

		expect(result.status).toBe("blocked");
	});

	it("leaves an unchanged terminal alone rather than replacing it with a recovered body", async () => {
		let recoveries = 0;
		const crawlArticle = initCrawl({
			fetch: async () => new Response(null, { status: 304 }),
			siteRules: [
				{
					matches: ({ hostname }) => hostname === "shell.example",
					onCrawl: async () => ({ kind: "redirect", url: "https://story.example/a" }),
					recoverContent: async () => {
						recoveries += 1;
						return RECOVERED_HTML;
					},
					extract: noExtract,
					transform: noTransform,
				},
			],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://shell.example/A123", etag: '"v1"' });

		expect(result.status).toBe("not-modified");
		expect(recoveries).toBe(0);
	});

	it("never recovers when no site redirected the crawl", async () => {
		const crawlArticle = initCrawl({ fetch: async () => new Response(null, { status: 451 }) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://direct.example/a" });

		expect(result.status).toBe("blocked");
	});
});

describe("initCrawlArticle — site rules recognise twitter.com and x.com alike", () => {
	const ORIGIN_HTML =
		"<html><body><article><p>Body the origin served for the URL no site rule claimed, with enough words for readability.</p></article></body></html>";

	function recordingFetch(requested: string[]): typeof fetch {
		return async (input) => {
			requested.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
			return new Response(ORIGIN_HTML, { status: 200, headers: { "content-type": "text/html" } });
		};
	}

	function claimingSite(params: { matches: SiteRules["matches"]; onCrawlUrls: string[]; html: string }): SiteRules {
		return {
			matches: params.matches,
			onCrawl: async ({ url }) => {
				params.onCrawlUrls.push(url);
				return { kind: "content", html: params.html };
			},
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
	}

	const onXStatus: SiteRules["matches"] = ({ url }) => /^https:\/\/x\.com\/[^/]+\/status\/\d+/.test(url);
	const onTwitter: SiteRules["matches"] = ({ hostname }) => hostname === "twitter.com";

	it("hands an x.com-only rule the x.com spelling of a twitter.com URL", async () => {
		const onCrawlUrls: string[] = [];
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: recordingFetch(requested),
			siteRules: [claimingSite({ matches: onXStatus, onCrawlUrls, html: "<p>x</p>" })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://twitter.com/jack/status/20?s=20" });

		assertFetched(result);
		expect(result.html).toBe("<p>x</p>");
		expect(onCrawlUrls).toEqual(["https://x.com/jack/status/20?s=20"]);
		expect(requested).toEqual([]);
	});

	it("hands a twitter.com-only rule the twitter.com spelling of an x.com URL", async () => {
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: recordingFetch([]),
			siteRules: [claimingSite({ matches: onTwitter, onCrawlUrls, html: "<p>t</p>" })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://x.com/jack/status/20" });

		assertFetched(result);
		expect(onCrawlUrls).toEqual(["https://twitter.com/jack/status/20"]);
	});

	it("runs a rule that recognises both hosts once, with the x.com spelling", async () => {
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: recordingFetch([]),
			siteRules: [
				claimingSite({
					matches: ({ hostname }) => hostname === "x.com" || hostname === "twitter.com",
					onCrawlUrls,
					html: "<p>both</p>",
				}),
			],
		});

		await crawlArticle({ chargeOcrPages: undefined, url: "https://twitter.com/jack/status/20" });

		expect(onCrawlUrls).toEqual(["https://x.com/jack/status/20"]);
	});

	it("keeps the rule's path restriction, fetching the URL as given when the rule declines it", async () => {
		const onCrawlUrls: string[] = [];
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: recordingFetch(requested),
			siteRules: [claimingSite({ matches: onXStatus, onCrawlUrls, html: "<p>x</p>" })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://twitter.com/jack" });

		assertFetched(result);
		expect(onCrawlUrls).toEqual([]);
		expect(requested).toEqual(["https://twitter.com/jack"]);
	});

	it("keeps registration order: the first registered rule claims on either host", async () => {
		const twitterRuleUrls: string[] = [];
		const xRuleUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: recordingFetch([]),
			siteRules: [
				claimingSite({ matches: onTwitter, onCrawlUrls: twitterRuleUrls, html: "<p>twitter rule</p>" }),
				claimingSite({ matches: onXStatus, onCrawlUrls: xRuleUrls, html: "<p>x rule</p>" }),
			],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://x.com/jack/status/20" });

		assertFetched(result);
		expect(result.html).toBe("<p>twitter rule</p>");
		expect(twitterRuleUrls).toEqual(["https://twitter.com/jack/status/20"]);
		expect(xRuleUrls).toEqual([]);
	});

	it("gives a redirecting rule's recovery the same spelling its crawl hook matched", async () => {
		const onCrawlUrls: string[] = [];
		const recoverUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async () => new Response(null, { status: 451 }),
			siteRules: [
				{
					matches: onTwitter,
					onCrawl: async ({ url }) => {
						onCrawlUrls.push(url);
						return { kind: "redirect", url: "https://paywalled.example/a" };
					},
					recoverContent: async ({ url }) => {
						recoverUrls.push(url);
						return "<html><body><p>recovered</p></body></html>";
					},
					extract: noExtract,
					transform: noTransform,
				},
			],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://x.com/jack/status/20" });

		assertFetched(result);
		expect(onCrawlUrls).toEqual(["https://twitter.com/jack/status/20"]);
		expect(recoverUrls).toEqual(["https://twitter.com/jack/status/20"]);
	});

	it("asks X's oembed about the x.com spelling of a twitter.com tweet", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				requested.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
				return new Response(JSON.stringify({ author_name: "Jack", html: "<blockquote>just setting up</blockquote>" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://twitter.com/jack/status/20" });

		assertFetched(result);
		expect(result.html).toContain("just setting up");
		expect(requested).toEqual(["https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fjack%2Fstatus%2F20"]);
	});
});

describe("bounded wrapper response candidates", () => {
	it("returns a fresh received body for comparison even when it matches the previous body hash", async () => {
		const html = "<html><body><article>Unchanged readable article.</article></body></html>";
		const bodyHash = createHash("sha256").update(html).digest("hex");
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response(html, { status: 200, headers: { "content-type": "text/html", etag: '"capture-v1"' } }), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		expect(await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/article", previousBodyHash: bodyHash, retainResponseBody: true })).toEqual({ status: "fetched", html, bodyHash, httpStatus: 200, finalUrl: undefined, etag: '"capture-v1"' });
	});
	it.each([403, 429, 451])("reports a retained %i as blocked rather than a body for the judge", async (status) => {
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response("<html><body>Access denied</body></html>", { status, headers: { "content-type": "text/html" } }), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		expect(await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/article", retainResponseBody: true })).toEqual({ status: "blocked", httpStatus: status, finalUrl: undefined });
	});
	it("retains an error response without Content-Type for the article judge", async () => {
		const html = "<html><body><article>Article returned without a media declaration.</article></body></html>";
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response(Buffer.from(html), { status: 503 }), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		expect(await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/article", retainResponseBody: true })).toEqual({ status: "fetched", html, bodyHash: createHash("sha256").update(html).digest("hex"), httpStatus: 503, finalUrl: undefined });
	});
	it("defers a retained PDF response without an extractor and extracts it when comprehensive work resumes", async () => {
		const shared = { crawlFetch: async () => new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/octet-stream" } }), siteRules: [], logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} };
		expect(await initCrawlArticle({ now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, ...shared })({ chargeOcrPages: undefined, url: "https://example.com/report.pdf", retainResponseBody: true })).toMatchObject({ status: "unsupported" });
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "PDF article", html: "<html><body>Extracted PDF article</body></html>" }));
		const result = await initCrawlArticle({ now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, ...shared, extractPdf })({ chargeOcrPages: allowOcrPages, url: "https://example.com/report.pdf", retainResponseBody: true });
		expect(result).toMatchObject({ status: "fetched", html: "<html><body>Extracted PDF article</body></html>", httpStatus: 200 });
		expect(extractPdf).toHaveBeenCalledTimes(1);
	});
	it("bounds an unknown retained body before parsing it as HTML", async () => {
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response("x".repeat(MAX_HTML_BYTES.bytes + 1), { status: 200, headers: { "content-type": "application/octet-stream" } }), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		expect(await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/unknown", retainResponseBody: true })).toMatchObject({ status: "unsupported", unsupportedReason: { kind: "content-too-large" } });
	});
	it.each([200, 403, 404, 410, 429, 500])("retains HTTP %i body for the article judge", async (status) => {
		const html = "<html><body><h1>Verify you are human</h1></body></html>";
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response(html, { status, headers: { "content-type": "text/html" } }), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://archive.ph/abcde", retainResponseBody: true, retainBlockedResponse: true });
		expect(result).toEqual({ status: "fetched", html, bodyHash: createHash("sha256").update(html).digest("hex"), httpStatus: status, finalUrl: undefined });
	});
});

describe.each([false, true])("AWS WAF classification with retainResponseBody=%s", (retainResponseBody) => {
	it.each([
		{ status: 202, action: "challenge" },
		{ status: 200, action: "challenge" },
		{ status: 202, action: "captcha" },
		{ status: 200, action: "captcha" },
	])("blocks HTTP $status carrying $action before reading the body", async ({ status, action }) => {
		const response = new Response(
			new ReadableStream<Uint8Array>({
				pull(controller) {
					controller.error(new Error("challenge body must not be read"));
				},
			}),
			{ status, headers: { "content-type": "text/html", "x-amzn-waf-action": action } },
		);
		Object.defineProperty(response, "url", { value: DESTINATION_URL });
		const logInfo = jest.fn();
		const logError = jest.fn();
		const crawlArticle = initCrawlArticle({
		now: Date.now,
		rejectDocumentLandingPage,
			crawlFetch: async () => response,
			siteRules: [],
			logInfo,
			logWarn: () => {},
			logError,
			logThumbnailNotDelivered: () => {},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL, retainResponseBody });

		expect(result).toEqual({ status: "blocked", httpStatus: status, finalUrl: DESTINATION_URL });
		expect(response.bodyUsed).toBe(false);
		expect(logInfo.mock.calls).toEqual([
			[`[CrawlArticle] HTTP ${status} for ${WRAPPER_URL} → ${DESTINATION_URL} (x-amzn-waf-action=${action})`],
		]);
		expect(logError.mock.calls).toEqual([]);
	});

	it("preserves an ordinary HTTP 202 article", async () => {
		const html = "<html><body><article>Accepted article content.</article></body></html>";
		const crawlArticle = initCrawl({
			fetch: async () => new Response(html, { status: 202, headers: { "content-type": "text/html" } }),
			siteRules: [],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: DESTINATION_URL, retainResponseBody });

		expect(result).toMatchObject({ status: "fetched", html, finalUrl: DESTINATION_URL });
	});
});

describe("AWS WAF recovery", () => {
	it("keeps the redirected terminal after every transport and persona remains challenged", async () => {
		const challenge = () => new Response("verification required", {
			status: 202,
			headers: { "content-type": "text/html", "x-amzn-waf-action": "challenge" },
		});
		const primary = jest.fn(redirectingOrigin(challenge));
		const h2 = jest.fn(followingFallback(challenge));
		const curl = jest.fn(followingFallback(challenge));
		const crawlArticle = initCrawl({
			fetch: primary,
			fetchH2: h2,
			fetchCurl: curl,
			personas: [
				{ name: "browser", headers: { "user-agent": "Browser/1.0" } },
				{ name: "bot", headers: { "user-agent": "Bot/1.0" } },
			],
			siteRules: [],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: WRAPPER_URL, retainResponseBody: true });

		expect(result).toEqual({ status: "blocked", httpStatus: 202, finalUrl: DESTINATION_URL });
		expect(primary).toHaveBeenCalledTimes(4);
		expect(h2).toHaveBeenCalledTimes(2);
		expect(curl).toHaveBeenCalledTimes(2);
	});
});

describe("initCrawlArticle — a page that only refreshes to another URL", () => {
	const ALIAS_URL = "https://blog.example/posts/a-post.";
	const ARTICLE_URL = "https://blog.example/posts/a-post/";
	const ALIAS_HTML = `<!doctype html><html lang=en-gb><head><title>${ARTICLE_URL}</title><link rel=canonical href=${ARTICLE_URL}><meta charset=utf-8><meta http-equiv=refresh content="0; url=${ARTICLE_URL}"></head></html>`;
	const ARTICLE_HTML =
		'<html><head><title>A post</title><meta property="og:image" content="images/hero.png"></head><body><article><p>The article body.</p></article></body></html>';

	function html(body: string, status = 200): Response {
		return new Response(body, { status, headers: { "content-type": "text/html" } });
	}

	function stall(signal: AbortSignal | null | undefined): Promise<Response> {
		assert(signal, "Expected the crawl fetch to pass an AbortSignal");
		return new Promise((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	}

	it("crawls the target of a zero-delay refresh on a page with no body", async () => {
		const requested: string[] = [];
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				requested.push(url);
				if (url === ALIAS_URL) return html(ALIAS_HTML);
				if (url === ARTICLE_URL) return html(ARTICLE_HTML);
				return new Response(null, { status: 404 });
			},
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL });

		assertFetched(result);
		expect(result.html).toBe(ARTICLE_HTML);
		expect(result.finalUrl).toBe(ARTICLE_URL);
		expect(result.thumbnailUrl).toBe("https://blog.example/posts/a-post/images/hero.png");
		expect(requested).toEqual([ALIAS_URL, ARTICLE_URL]);
		expect(logInfo).toHaveBeenCalledWith(`[CrawlArticle] Following meta refresh from ${ALIAS_URL} to ${ARTICLE_URL}`);
	});

	it("resolves the refresh from the page an HTTP redirect landed on", async () => {
		const SAVED_URL = "https://essays.example/a-essay";
		const STUB_URL = "https://essays.example/a-essay/";
		const TARGET_URL = "https://essays.example/2020/a-essay/";
		const stub = `<!doctype html><html lang=en-GB><head><title>${TARGET_URL}</title><link rel=canonical href=${TARGET_URL}><meta name=robots content="noindex"><meta charset=utf-8><meta http-equiv=refresh content="0; url=${TARGET_URL}"></head></html><script type="module" src="https://beacon.example/b.js" crossorigin="anonymous"></script>`;
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				if (url === SAVED_URL) return new Response(null, { status: 307, headers: { location: STUB_URL } });
				if (url === STUB_URL) return html(stub);
				if (url === TARGET_URL) return html(ARTICLE_HTML);
				return new Response(null, { status: 404 });
			},
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		assertFetched(result);
		expect(result.html).toBe(ARTICLE_HTML);
		expect(result.finalUrl).toBe(TARGET_URL);
		expect(logInfo).toHaveBeenCalledWith(`[CrawlArticle] Following meta refresh from ${STUB_URL} to ${TARGET_URL}`);
	});

	it("follows a delayed, quoted, relative refresh through to a publisher that answers only the proxied pass", async () => {
		const DOI_URL = "https://resolver.example/10.1000/abc";
		const HUB_STUB_URL = "https://hub.example/retrieve/item/0001";
		const HUB_SELECT_URL = "https://hub.example/retrieve/select?next=https%3A%2F%2Fpublisher.example%2Farticle&key=k1";
		const PUBLISHER_URL = "https://publisher.example/article";
		const hubStub = `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">
<html>
<head>
<meta charset="utf-8">
<META http-equiv=Content-Type content="text/html">
<meta HTTP-EQUIV="REFRESH" content="2; url='/retrieve/select?next=https%3A%2F%2Fpublisher.example%2Farticle&amp;key=k1'"/>
<title>Redirecting</title>
<script type="text/javascript">function go() { window.location = "/retrieve/elsewhere"; }</script>
</head>
<body onload="go();">
<tr style="display:none;"><td colspan="2"><input type="hidden" name="key" value="k1"/></td></tr>
</body>
<script>analytics.track("redirect");</script>
</html>`;
		let publisherCalls = 0;
		const logInfo = jest.fn();
		const blocked = async (): Promise<Response> => new Response(null, { status: 403 });
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				if (url === DOI_URL) return new Response(null, { status: 302, headers: { location: HUB_STUB_URL } });
				if (url === HUB_STUB_URL) {
					return new Response(hubStub, { status: 200, headers: { "content-type": "text/html;charset=UTF-8" } });
				}
				if (url === HUB_SELECT_URL) return new Response(null, { status: 301, headers: { location: PUBLISHER_URL } });
				if (url === PUBLISHER_URL) {
					publisherCalls += 1;
					return publisherCalls === 1 ? new Response(null, { status: 403 }) : html(ARTICLE_HTML);
				}
				return new Response(null, { status: 404 });
			},
			fetchH2: blocked,
			fetchCurl: blocked,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
			logInfo,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: DOI_URL });

		assertFetched(result);
		expect(result.html).toBe(ARTICLE_HTML);
		expect(result.finalUrl).toBe(PUBLISHER_URL);
		expect(publisherCalls).toBe(2);
		expect(logInfo).toHaveBeenCalledWith(`[CrawlArticle] Following meta refresh from ${HUB_STUB_URL} to ${HUB_SELECT_URL}`);
	});

	it("follows one refresh and keeps the page it lands on even when that page refreshes again", async () => {
		const ONE_URL = "https://chain.example/one";
		const TWO_URL = "https://chain.example/two";
		const THREE_URL = "https://chain.example/three";
		const stubTo = (target: string) => `<html><head><meta http-equiv=refresh content="0; url=${target}"></head></html>`;
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				requested.push(url);
				if (url === ONE_URL) return html(stubTo(TWO_URL));
				if (url === TWO_URL) return html(stubTo(THREE_URL));
				return html(ARTICLE_HTML);
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: ONE_URL });

		assertFetched(result);
		expect(result.html).toBe(stubTo(THREE_URL));
		expect(result.finalUrl).toBe(TWO_URL);
		expect(requested).toEqual([ONE_URL, TWO_URL]);
	});

	it("fetches a page that refreshes to itself once more and stops", async () => {
		const SELF_URL = "https://loop.example/self";
		const self = `<html><head><meta http-equiv=refresh content="0; url=${SELF_URL}"></head></html>`;
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				requested.push(String(input));
				return html(self);
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SELF_URL });

		assertFetched(result);
		expect(result.html).toBe(self);
		expect(result.finalUrl).toBe(SELF_URL);
		expect(requested).toEqual([SELF_URL, SELF_URL]);
	});

	it("keeps a readable page that reloads itself on a timer", async () => {
		const PAGE_URL = "https://news.example/live";
		const page = `<html><head><meta http-equiv="refresh" content="300; url=${PAGE_URL}"></head><body><p>Breaking news body text.</p></body></html>`;
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				requested.push(String(input));
				return html(page);
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: PAGE_URL });

		assertFetched(result);
		expect(result.html).toBe(page);
		expect(requested).toEqual([PAGE_URL]);
	});

	it("reports a gone refresh target under the URL its own redirect reached", async () => {
		const GONE_URL = "https://blog.example/gone";
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				if (url === ALIAS_URL) return html(ALIAS_HTML);
				if (url === ARTICLE_URL) return new Response(null, { status: 301, headers: { location: GONE_URL } });
				return new Response(null, { status: 404 });
			},
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL })).toEqual({ status: "not-found", httpStatus: 404, finalUrl: GONE_URL });
	});

	it("reports a refresh target that never answers under the target URL", async () => {
		const crawlArticle = initCrawl({
			fetch: async (input, init) => (String(input) === ALIAS_URL ? html(ALIAS_HTML) : stall(init?.signal)),
			fetchH2: async (_url, init) => stall(init?.signal),
			fetchCurl: async (_url, init) => stall(init.signal),
			fetchTimeouts: { headersMs: 15, bodyMs: 5000 },
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL })).toMatchObject({
			status: "failed",
			finalUrl: ARTICLE_URL,
			failure: { kind: "fetch-failed" },
		});
	});

	it("sends the caller's validators to the refresh target and reports its 304 as not modified", async () => {
		const seen: Array<{ url: string; ifNoneMatch: string }> = [];
		const crawlArticle = initCrawl({
			fetch: async (input, init) => {
				const url = String(input);
				const ifNoneMatch = plainHeaders(init)["if-none-match"];
				seen.push({ url, ifNoneMatch });
				if (url === ALIAS_URL) return html(ALIAS_HTML);
				return ifNoneMatch === '"v1"' ? new Response(null, { status: 304 }) : html(ARTICLE_HTML);
			},
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL, etag: '"v1"' })).toEqual({ status: "not-modified" });
		expect(seen).toEqual([
			{ url: ALIAS_URL, ifNoneMatch: '"v1"' },
			{ url: ARTICLE_URL, ifNoneMatch: '"v1"' },
		]);
	});

	it("compares the previous body hash with the refresh target's body", async () => {
		const crawlArticle = initCrawl({
			fetch: async (input) => (String(input) === ALIAS_URL ? html(ALIAS_HTML) : html(ARTICLE_HTML)),
		});
		const previousBodyHash = createHash("sha256").update(ARTICLE_HTML).digest("hex");

		expect(await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL, previousBodyHash })).toEqual({ status: "not-modified" });
	});

	it("hands a refresh that lands on a PDF to the PDF path", async () => {
		const PDF_URL = "https://blog.example/paper.pdf";
		const stub = `<html><head><meta http-equiv=refresh content="0; url=${PDF_URL}"></head></html>`;
		const logInfo = jest.fn();
		const crawlArticle = initCrawl({
			fetch: async (input) =>
				String(input) === ALIAS_URL
					? html(stub)
					: new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } }),
			logInfo,
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL })).toEqual({
			status: "unsupported",
			reason: "unsupported content type: application/pdf",
			finalUrl: "https://blog.example/paper.pdf",
			deferredPdf: { buffer: PDF_MAGIC_BUFFER, httpStatus: 200, etag: undefined, lastModified: undefined },
		});
		expect(logInfo).toHaveBeenCalledWith(
			`[CrawlArticle] PDF deferred to comprehensive crawl (no extractPdf in this runtime) for ${ALIAS_URL} → ${PDF_URL}`,
		);
	});

	it("retains the refresh target's body and status when the caller retains response bodies", async () => {
		const crawlArticle = initCrawl({
			fetch: async (input) => (String(input) === ALIAS_URL ? html(ALIAS_HTML) : html(ARTICLE_HTML)),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL, retainResponseBody: true });

		assertFetched(result);
		expect(result.html).toBe(ARTICLE_HTML);
		expect(result.httpStatus).toBe(200);
		expect(result.finalUrl).toBe(ARTICLE_URL);
	});

	it("keeps a retained refresh page that answered with a server error", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				requested.push(String(input));
				return html(ALIAS_HTML, 503);
			},
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: ALIAS_URL, retainResponseBody: true });

		assertFetched(result);
		expect(result.html).toBe(ALIAS_HTML);
		expect(result.httpStatus).toBe(503);
		expect(requested).toEqual([ALIAS_URL]);
	});
});

describe("initCrawlArticle block classification on the direct ladder", () => {
	const CHALLENGE_PAGE = "<html><head><title>Client Challenge</title></head><body><script src=\"/_fs-ch-1T1wmsGaOgGaSxcX/script.js\"></script></body></html>";

	it("returns blocked with the terminal URL for a Fastly client-challenge 200", async () => {
		const crawlArticle = initCrawl({
			fetch: async () => new Response(CHALLENGE_PAGE, { status: 200, headers: { "content-type": "text/html" } }),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/challenged" });

		expect(result).toEqual({ status: "blocked", httpStatus: 200, finalUrl: "https://example.com/challenged" });
	});

	it("returns blocked for a Fastly client-challenge 200 when the response body is retained", async () => {
		const crawlArticle = initCrawl({
			fetch: async () => new Response(CHALLENGE_PAGE, { status: 200, headers: { "content-type": "text/html" } }),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/challenged", retainResponseBody: true });

		expect(result.status).toBe("blocked");
	});

	it("keeps a plain-text body that quotes the challenge markers", async () => {
		const crawlArticle = initCrawl({
			fetch: async () => new Response(CHALLENGE_PAGE, { status: 200, headers: { "content-type": "text/plain" } }),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/notes.txt" });

		expect(result.status).toBe("fetched");
	});

	it("carries the underlying error on a failed fetch so a caller can tell a block from a hard failure", async () => {
		const reset = Object.assign(new Error("no response headers"), { name: "TimeoutError" });
		const crawlArticle = initCrawl({
			fetch: async () => { throw reset; },
			fetchH2: async () => { throw reset; },
			fetchCurl: async () => { throw reset; },
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/reset" });

		assert(result.status === "failed");
		expect(isProxyWorthyError(result.cause)).toBe(true);
	});
});

describe("initCrawlArticle — a click tracker that answers a Location-less 302 with a script redirect", () => {
	const TRACKER_URL = "https://email.tracker.example/MzAwLUFCQy0xMjM/abcDEF123";
	const DESTINATION_URL = "https://news.example/2026/10/a-report?mkt_tok=TOKEN";
	const ARTICLE_HTML =
		"<html><head><title>A report</title></head><body><article><h1>A report</h1><p>Body text of the report.</p></article></body></html>";

	function stub(redirectUrl: string): string {
		return `<html>
<head>
<meta charset='UTF-8'>
<meta name='robots' content='noindex'>
<script language='javascript'>
var redirecturl = '${redirectUrl}';
document.getElementsByTagName('head')[0].addEventListener('load',redirect());
function redirect() {
var anchor = window.location.hash;
window.self.location = redirecturl + anchor;
}
</script>
</head>
<body></body>
</html>
`;
	}

	function locationless302(body: string | null): Response {
		return new Response(body, { status: 302, headers: { "content-type": "text/html; charset=UTF-8" } });
	}

	function html(body: string): Response {
		return new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
	}

	it("crawls the destination the tracker's script redirects to", async () => {
		const requested: string[] = [];
		const logInfo = jest.fn();
		const logError = jest.fn();
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				requested.push(url);
				if (url === TRACKER_URL) return locationless302(stub(DESTINATION_URL));
				if (url === DESTINATION_URL) return html(ARTICLE_HTML);
				return new Response(null, { status: 404 });
			},
			logInfo,
			logError,
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(result.html).toBe(ARTICLE_HTML);
		expect(result.finalUrl).toBe(DESTINATION_URL);
		expect(requested).toEqual([TRACKER_URL, DESTINATION_URL]);
		expect(logInfo).toHaveBeenCalledWith(`[CrawlArticle] Following script redirect from ${TRACKER_URL} to ${DESTINATION_URL}`);
		expect([...logInfo.mock.calls, ...logError.mock.calls].flat()).not.toContainEqual(
			expect.stringContaining("[CrawlArticle] HTTP 302"),
		);
	});

	it.each([
		["a non-stub HTML body", "<html><body><p>Moved.</p></body></html>"],
		["no body", null],
	])("still reports a Location-less 302 with %s as a failed fetch", async (_label, body) => {
		const crawlArticle = initCrawl({ fetch: async () => locationless302(body) });

		expect(await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL })).toEqual({
			status: "failed",
			finalUrl: TRACKER_URL,
			failure: { kind: "fetch-failed", httpStatus: 302 },
		});
	});

	it("reports a Location-less 302 whose body never finishes within the body budget as a failed fetch", async () => {
		const crawlArticle = initCrawl({
			fetch: async (_input, init) => {
				const signal = init?.signal;
				assert(signal, "Expected the crawl fetch to pass an AbortSignal");
				const body = new ReadableStream<Uint8Array>({
					start(controller) {
						signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
					},
				});
				return new Response(body, { status: 302, headers: { "content-type": "text/html" } });
			},
			fetchTimeouts: { headersMs: 5000, bodyMs: 15 },
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL })).toEqual({
			status: "failed",
			finalUrl: TRACKER_URL,
			failure: { kind: "fetch-failed", httpStatus: 302 },
		});
	});

	it("does not follow a second script redirect stub", async () => {
		const SECOND_TRACKER_URL = "https://email.tracker.example/second";
		const requested: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				const url = String(input);
				requested.push(url);
				return locationless302(stub(url === TRACKER_URL ? SECOND_TRACKER_URL : DESTINATION_URL));
			},
		});

		expect(await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL })).toEqual({
			status: "failed",
			finalUrl: SECOND_TRACKER_URL,
			failure: { kind: "fetch-failed", httpStatus: 302 },
		});
		expect(requested).toEqual([TRACKER_URL, SECOND_TRACKER_URL]);
	});
});

it("applies injected document validation before accepting or hashing the buffered article", async () => {
	const url = "https://publisher.example/article";
	const response = new Response("article", { status: 200, headers: { "content-type": "text/html" } });
	const rejection = new Error("document validation rejected this response");
	const validateDocument = jest.fn(async (_url: string, _response: Response, _buffer?: Buffer) => { throw rejection; });
	const logError = jest.fn();
	const crawl = initCrawlArticle({
		now: Date.now,
		crawlFetch: async () => response,
		rejectDocumentLandingPage: validateDocument,
		siteRules: [],
		logWarn: () => {},
		logError,
		logInfo: noopLogInfo,
		logThumbnailNotDelivered: () => {},
	});
	expect(await crawl({ chargeOcrPages: undefined, url, previousBodyHash: createHash("sha256").update("article").digest("hex") })).toMatchObject({ status: "failed" });
	expect(validateDocument).toHaveBeenCalledWith(url, response, Buffer.from("article"));
	expect(logError).toHaveBeenCalledWith(expect.stringContaining("Network error"), rejection);
});

it("reports a crawl failure when the transport rejects with a non-Error value", async () => {
	const url = "https://publisher.example/article";
	const logError = jest.fn();
	const crawl = initCrawlArticle({
		now: Date.now,
		crawlFetch: async () => { throw "connection closed"; },
		rejectDocumentLandingPage,
		siteRules: [],
		logWarn: () => {},
		logError,
		logInfo: noopLogInfo,
		logThumbnailNotDelivered: () => {},
	});

	expect(await crawl({ chargeOcrPages: undefined, url })).toMatchObject({ status: "failed", failure: { kind: "fetch-failed" } });
	expect(logError).toHaveBeenCalledTimes(1);
	expect(logError).toHaveBeenCalledWith(`[CrawlArticle] Network error for ${url}`, undefined);
});

it.each([{}, { retainResponseBody: true }, { retainBlockedResponse: true }, { previousBodyHash: createHash("sha256").update("homepage").digest("hex") }])("rejects the CIA homepage at the crawl boundary with options %j", async (options) => {
	const url = "https://www.cia.gov/readingroom/docs/report.pdf";
	const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => withResolvedUrl(new Response("homepage", { headers: { "content-type": "text/html" } }), "https://www.cia.gov/readingroom/"), siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
	expect(await crawl({ chargeOcrPages: undefined, url, fetchThumbnail: true, ...options })).toMatchObject({ status: "failed", finalUrl: url, failure: { kind: "fetch-failed" } });
});
it("retains CIA PDF identity after a rejected redirect and later timeout", async () => {
	const url = "https://www.cia.gov/readingroom/docs/report.pdf";
	const home = "https://www.cia.gov/readingroom/";
	const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async (_url, init) => {
		init.onRedirect?.({ fromUrl: url, toUrl: home });
		throw new TransportLadderFailure({ legs: [], escalatedStatuses: [], previousErrors: [new DocumentLandingPageError({ requestedUrl: url, landingPageUrl: home })], error: new Error("timeout"), retryDisposition: "recoverable" });
	}, siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
	expect(await crawl({ chargeOcrPages: undefined, url })).toMatchObject({ status: "failed", finalUrl: url });
});

it("reports one document mismatch after different rejected landing pages and a timeout exhaust recovery", async () => {
	const url = "https://journal.example.org/archive/docs/report.pdf";
	const landingPages = ["https://journal.example.org/archive/", "https://journal.example.org/archive/docs/"];
	const logError = jest.fn();
	const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async (_url, init) => {
		for (const landingPageUrl of landingPages) init.onRedirect?.({ fromUrl: url, toUrl: landingPageUrl });
		throw new TransportLadderFailure({ legs: [], escalatedStatuses: [],
			previousErrors: landingPages.map(landingPageUrl => new DocumentLandingPageError({ requestedUrl: url, landingPageUrl })),
			error: new Error("timeout"),
			retryDisposition: "recoverable",
		});
	}, siteRules: [], logWarn: () => {}, logError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
	expect(await crawl({ chargeOcrPages: undefined, url })).toMatchObject({ status: "failed", finalUrl: url });
	expect(logError).toHaveBeenCalledTimes(1);
	expect(logError).toHaveBeenCalledWith(expect.stringContaining("Document response mismatch"), expect.any(TransportLadderFailure));
});

it("does not replace an unrelated later redirect with the rejected CIA document", async () => {
	const url = "https://www.cia.gov/readingroom/docs/report.pdf";
	const home = "https://www.cia.gov/readingroom/";
	const later = "https://www.cia.gov/different-document";
	const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async (_url, init) => {
		init.onRedirect?.({ fromUrl: home, toUrl: later });
		throw new TransportLadderFailure({ legs: [], escalatedStatuses: [], previousErrors: [new DocumentLandingPageError({ requestedUrl: url, landingPageUrl: home })], error: new Error("timeout"), retryDisposition: "recoverable" });
	}, siteRules: [], logWarn: () => {}, logError: noopLogError, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
	expect(await crawl({ chargeOcrPages: undefined, url })).toMatchObject({ status: "failed", finalUrl: later });
});
it("extracts the recovered CIA PDF without attempting homepage thumbnails", async () => {
	const url = "https://www.cia.gov/readingroom/docs/report.pdf";
	const calls: string[] = [];
	const logError = jest.fn();
	const homepage = () => withResolvedUrl(new Response('<html><img src="/tracking.jpg"></html>', { headers: { "content-type": "text/html" } }), "https://www.cia.gov/readingroom/");
	const crawl = initCrawl({ logError, fetch: async (input) => { calls.push(String(input)); return String(input) === url ? new Response(null, { status: 302, headers: { location: "https://www.cia.gov/readingroom/" } }) : homepage(); }, fetchH2: async () => homepage(), fetchCurl: async () => withResolvedUrl(new Response(PDF_MAGIC_BUFFER, { headers: { "content-type": "application/pdf" } }), url), extractPdf: async ({ buffer }) => {
		expect(buffer).toEqual(PDF_MAGIC_BUFFER);
		return { kind: "fetched", html: "<article>Warren Commission</article>", title: "CIA report" };
	} });
	const result = await crawl({ chargeOcrPages: allowOcrPages, url, fetchThumbnail: true });
	expect(result).toMatchObject({ status: "fetched", finalUrl: url });
	expect(calls).toEqual([url, "https://www.cia.gov/readingroom/"]);
	expect(logError).toHaveBeenCalledTimes(0);
});
it("fails the CIA PDF as a wrong document without parsing or thumbnailing the homepage every transport returned", async () => {
	const url = "https://www.cia.gov/readingroom/docs/COMPUTERS%20AND%20AUTOMATION%20[16505689].pdf";
	const home = "https://www.cia.gov/readingroom/";
	const calls: string[] = [];
	const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>();
	const homepage = () => withResolvedUrl(new Response('<html><head><meta property="og:image" content="/homepage.jpg"></head><body><img src="/seal.png"></body></html>', { status: 200, headers: { "content-type": "text/html" } }), home);
	const crawl = initCrawl({
		fetch: async (input) => { calls.push(String(input)); return String(input) === url ? new Response(null, { status: 302, headers: { location: home } }) : homepage(); },
		fetchH2: async () => homepage(),
		fetchCurl: async () => homepage(),
		extractPdf,
	});
	const result = await crawl({ chargeOcrPages: undefined, url, fetchThumbnail: true });
	assert(result.status === "failed");
	expect(result.finalUrl).toBe(url);
	expect(documentLandingPageFailure(result.cause)).toMatchObject({ requestedUrl: url, landingPageUrl: home });
	expect(calls).toEqual([url, home]);
	expect(extractPdf).toHaveBeenCalledTimes(0);
});
it("keeps the CIA reading-room homepage when it was the page requested", async () => {
	const home = "https://www.cia.gov/readingroom/";
	const crawl = initCrawl({
		fetch: async () => withResolvedUrl(new Response("<html><head><title>Reading Room</title></head><body><article><p>Freedom of Information Act Electronic Reading Room</p></article></body></html>", { status: 200, headers: { "content-type": "text/html" } }), home),
	});
	expect(await crawl({ chargeOcrPages: undefined, url: home })).toMatchObject({ status: "fetched", finalUrl: home });
});

describe("the retry decision on a failed crawl", () => {
	function resetEveryLeg(): never {
		throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
	}

	it("is durable-retryable when the direct ladder fails with a reset on every leg", async () => {
		const crawl = initCrawl({
			fetch: async () => resetEveryLeg(),
			fetchH2: async () => resetEveryLeg(),
			fetchCurl: async () => resetEveryLeg(),
			siteRules: [],
		});

		const result = await crawl({ chargeOcrPages: undefined, url: "https://publisher.example/article" });

		assert(result.status === "failed", "a ladder that resets on every leg fails the crawl");
		expect(result.decision).toEqual({ kind: "retryable", scope: "durable", cause: result.cause });
	});

	it("is absent when the origin answered with an HTTP status", async () => {
		const crawl = initCrawl({ fetch: async () => new Response("down", { status: 503 }), siteRules: [] });

		const result = await crawl({ chargeOcrPages: undefined, url: "https://publisher.example/article" });

		assert(result.status === "failed", "a 503 fails the crawl");
		expect(result).toHaveProperty("decision", undefined);
	});
});


describe("closed publisher notices through the decorated crawler", () => {
	const source = "https://link.camper.com/u/nrd.php?d=synthetic-notice";
	const target = "https://www.camper.com/int/at_cliente_faq?faq=97";
	const tracked = `${target}&utm_source=synthetic&sc_uid=synthetic`;
	const notice = (url: string) => `<html><head><style type="text/css">body { color: #555; font-family: Arial, Verdana, Helvetica, sans-serif; font-weight: normal; font-size: 11px; } a { color: #555; }</style><meta http-equiv="content-type" content="text/html"><meta http-equiv="refresh" content="0; url=${url.replaceAll("&", "&amp;")}"></head><body>If you are not redirected, please click <a href="${url.replaceAll("&", "&amp;")}" id="redir">here</a></body></html>`;
	const article = '<html><head><title>Synthetic public answer</title></head><body><article><p>The public answer is available here.</p></article></body></html>';
	it("requests the bare semantic target with the existing validators and terminal provenance", async () => {
		const requests: { url: string; headers: Record<string, string> }[] = [];
		const terminal = "https://www.camper.com/en_GB/at_cliente_faq?faq=97";
		const crawl = initCrawl({ fetch: async (input, init) => {
			const url = String(input); requests.push({ url, headers: plainHeaders(init) });
			if (url === source) return new Response(notice(tracked), { headers: { "content-type": "text/html" } });
			if (url === target) return new Response(null, { status: 302, headers: { location: terminal } });
			assert.equal(url, terminal);
			return new Response(article, { headers: { "content-type": "text/html", etag: '"new"' } });
		} });
		const result = await crawl({ chargeOcrPages: undefined, url: source, etag: '"old"', lastModified: "Wed, 01 Jan 2025 00:00:00 GMT" });
		assertFetched(result);
		expect(requests.map(request => request.url)).toEqual([source, target, terminal]);
		for (const request of requests) {
			expect(request.headers["if-none-match"]).toBe('"old"');
			expect(request.headers["if-modified-since"]).toBe("Wed, 01 Jan 2025 00:00:00 GMT");
		}
		expect(result).toMatchObject({ html: article, finalUrl: terminal, etag: '"new"' });
	});
	it("does not fetch the rejected returns answer from a nonempty public notice", async () => {
		const returns = "https://www.camper.com/int/at_cliente_faq?faq=54&utm_source=synthetic";
		const requested: string[] = [];
		const crawl = initCrawl({ fetch: async input => {
			requested.push(String(input));
			return new Response(notice(returns), { headers: { "content-type": "text/html" } });
		} });
		const result = await crawl({ chargeOcrPages: undefined, url: source });
		assertFetched(result);
		expect(requested).toEqual([source]);
		expect(result.html).toBe(notice(returns));
	});
	it("preserves the earlier textless redirect behavior for the same returns selector", async () => {
		const returns = "https://www.camper.com/int/at_cliente_faq?faq=54";
		const requested: string[] = [];
		const crawl = initCrawl({ fetch: async input => {
			const url = String(input); requested.push(url);
			const html = url === source ? `<html><head><meta http-equiv="refresh" content="0; url=${returns}"></head></html>` : article;
			return new Response(html, { headers: { "content-type": "text/html" } });
		} });
		const result = await crawl({ chargeOcrPages: undefined, url: source });
		assertFetched(result);
		expect(requested).toEqual([source, returns]);
		expect(result.html).toBe(article);
	});
	it("keeps the existing single-stub-hop cap", async () => {
		const requested: string[] = [];
		const crawl = initCrawl({ fetch: async input => {
			const url = String(input); requested.push(url);
			return new Response(notice(url === source ? tracked : "https://example.test/third"), { headers: { "content-type": "text/html" } });
		} });
		const result = await crawl({ chargeOcrPages: undefined, url: source });
		assertFetched(result);
		expect(requested).toEqual([source, target]);
		expect(result.html).toBe(notice("https://example.test/third"));
	});
	it.each([false, true])("does not follow the nonempty PDF notice (extractor available: %s)", async available => {
		const pdf = "https://www.camper.com/html/legal/pdfs/privacy/general_privacy_policy_EN.pdf";
		const requested: string[] = [];
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: article, title: "Synthetic privacy" }));
		const crawl = initCrawl({ extractPdf: available ? extractPdf : undefined, fetch: async input => {
			const url = String(input); requested.push(url);
			return url === source ? new Response(notice(`${pdf}?utm_source=synthetic`), { headers: { "content-type": "text/html" } }) : new Response(PDF_MAGIC_BUFFER, { headers: { "content-type": "application/pdf" } });
		} });
		const result = await crawl({ chargeOcrPages: undefined, url: source });
		assertFetched(result);
		expect(requested).toEqual([source]);
		expect(result.html).toBe(notice(`${pdf}?utm_source=synthetic`));
		expect(extractPdf).toHaveBeenCalledTimes(0);
	});
	it.each([`${target}&signature=synthetic`, `${target}&faq=98`, target.replace("faq=97", "faq=action"), target.replace("/int/", "/account/"), `${target}&utm_new=x`])("makes no new request for excluded target %s", async excluded => {
		const requested: string[] = [];
		const crawl = initCrawl({ fetch: async input => { requested.push(String(input)); return new Response(notice(excluded), { headers: { "content-type": "text/html" } }); } });
		await crawl({ chargeOcrPages: undefined, url: source });
		expect(requested).toEqual([source]);
	});
});

describe("initCrawlArticle — site rules claim the terminal an HTTP redirect landed on", () => {
	const TRACKER_URL = "https://tracker.example/ls/click?upn=abc";
	const TWEET_URL = "https://x.com/u/status/1";
	const OEMBED_URL = `https://publish.twitter.com/oembed?url=${encodeURIComponent(TWEET_URL)}`;
	const SHELL_HTML =
		"<html><body><article><p>Logged-out shell page the origin served at the redirect terminal, with enough words.</p></article></body></html>";

	function trackerTo(params: { location: string; requested: string[] }): typeof fetch {
		return async (input) => {
			const url = String(input);
			params.requested.push(url);
			if (url === TRACKER_URL) return new Response(null, { status: 302, headers: { location: params.location } });
			if (url === OEMBED_URL) {
				return new Response(JSON.stringify({ author_name: "U", html: "<blockquote><p>The tweet text.</p></blockquote>" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response(SHELL_HTML, { status: 200, headers: { "content-type": "text/html" } });
		};
	}

	function terminalSite(params: { hostname: string; outcome: SiteCrawlOutcome; onCrawlUrls: string[] }): SiteRules {
		return {
			matches: ({ hostname }) => hostname === params.hostname,
			onCrawl: async ({ url }) => {
				params.onCrawlUrls.push(url);
				return params.outcome;
			},
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
	}

	it("serves the X oEmbed body for a tracker link that redirects to a tweet, as a direct save of the tweet does", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({ fetch: trackerTo({ location: TWEET_URL, requested }) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(result.html).toBe("<html><head><title>U</title></head><body><blockquote><p>The tweet text.</p></blockquote></body></html>");
		expect(requested).toEqual([TRACKER_URL, TWEET_URL, OEMBED_URL]);
	});

	it("keeps the fetched body and makes no further fetch when no site rule claims the terminal", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({ fetch: trackerTo({ location: "https://dest.example/post", requested }) });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(result.html).toContain("Logged-out shell page");
		expect(result.finalUrl).toBe("https://dest.example/post");
		expect(requested).toEqual([TRACKER_URL, "https://dest.example/post"]);
	});

	it("keeps the fetched body when the rule claiming the terminal skips it", async () => {
		const requested: string[] = [];
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: trackerTo({ location: "https://claimed.example/post", requested }),
			siteRules: [terminalSite({ hostname: "claimed.example", outcome: { kind: "skip" }, onCrawlUrls })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(result.html).toContain("Logged-out shell page");
		expect(onCrawlUrls).toEqual(["https://claimed.example/post"]);
		expect(requested).toEqual([TRACKER_URL, "https://claimed.example/post"]);
	});

	it("keeps the fetched body when the rule claiming the terminal fails, since a body is already in hand", async () => {
		const requested: string[] = [];
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: trackerTo({ location: "https://claimed.example/post", requested }),
			siteRules: [terminalSite({ hostname: "claimed.example", outcome: { kind: "failed" }, onCrawlUrls })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(result.html).toContain("Logged-out shell page");
		expect(onCrawlUrls).toEqual(["https://claimed.example/post"]);
	});

	it("does not ask the site rules again when the response answered the URL they already skipped", async () => {
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: async (input) =>
				withResolvedUrl(new Response(SHELL_HTML, { status: 200, headers: { "content-type": "text/html" } }), String(input)),
			siteRules: [terminalSite({ hostname: "claimed.example", outcome: { kind: "skip" }, onCrawlUrls })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://claimed.example/post" });

		assertFetched(result);
		expect(result.html).toContain("Logged-out shell page");
		expect(onCrawlUrls).toEqual(["https://claimed.example/post"]);
	});

	it("restarts the crawl at the target of a site-rule redirect on the terminal", async () => {
		const requested: string[] = [];
		const onCrawlUrls: string[] = [];
		const crawlArticle = initCrawl({
			fetch: trackerTo({ location: "https://claimed.example/landing", requested }),
			siteRules: [
				terminalSite({
					hostname: "claimed.example",
					outcome: { kind: "redirect", url: "https://document.example/file" },
					onCrawlUrls,
				}),
			],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assertFetched(result);
		expect(requested).toEqual([TRACKER_URL, "https://claimed.example/landing", "https://document.example/file"]);
		expect(result.finalUrl).toBe("https://document.example/file");
	});
});

describe("initCrawlArticle — OCR page allowance", () => {
	function pdfFetch(): typeof fetch {
		return async () => new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
	}

	const retryAt = new Date("2026-11-16T03:00:00.000Z");

	it("holds a crawled PDF for a saver when no charge is supplied, without reading it", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<p>x</p>", title: "x" }));
		const crawlArticle = initCrawl({ fetch: pdfFetch(), extractPdf });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://example.com/doc.pdf" });

		expect(result).toEqual({ status: "pdf-awaiting-saver" });
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("still defers a PDF as unsupported in a runtime without an extractor, even with a charge", async () => {
		const crawlArticle = initCrawl({ fetch: pdfFetch() });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/doc.pdf" });

		expect(result).toMatchObject({ status: "unsupported" });
	});

	it("hands the saver's charge to the extractor", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<p>x</p>", title: "x" }));
		const crawlArticle = initCrawl({ fetch: pdfFetch(), extractPdf });

		await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/doc.pdf" });

		expect(extractPdf.mock.calls[0][0].chargeOcrPages).toBe(allowOcrPages);
	});

	it("reports an over-quota PDF with its pages, pages left and retry time", async () => {
		const extractPdf: ExtractPdf = async () => ({ kind: "over-ocr-quota", pages: 40, pagesLeft: 12, retryAt });
		const crawlArticle = initCrawl({ fetch: pdfFetch(), extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://example.com/doc.pdf" });

		expect(result).toEqual({ status: "over-ocr-quota", pages: 40, pagesLeft: 12, retryAt });
	});

	it("carries the charge through a site-rule redirect to a PDF", async () => {
		const fetched: string[] = [];
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<p>x</p>", title: "x" }));
		const shell: SiteRules = {
			matches: ({ hostname }) => hostname === "shell.example",
			onCrawl: async () => ({ kind: "redirect", url: "https://files.example/report.pdf" }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const crawlArticle = initCrawl({
			fetch: async (input) => {
				fetched.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
				return new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
			},
			extractPdf,
			siteRules: [shell],
		});

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: "https://shell.example/A1" });

		expect(result.status).toBe("fetched");
		expect(fetched).toEqual(["https://files.example/report.pdf"]);
		expect(extractPdf.mock.calls[0][0].chargeOcrPages).toBe(allowOcrPages);
	});

	it("holds a site-rule-redirected PDF for a saver when no charge is supplied", async () => {
		const shell: SiteRules = {
			matches: ({ hostname }) => hostname === "shell.example",
			onCrawl: async () => ({ kind: "redirect", url: "https://files.example/report.pdf" }),
			recoverContent: noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
		const crawlArticle = initCrawl({ fetch: pdfFetch(), extractPdf: async () => ({ kind: "fetched", html: "<p>x</p>", title: "x" }), siteRules: [shell] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: "https://shell.example/A1" });

		expect(result).toEqual({ status: "pdf-awaiting-saver" });
	});

	it("maps an over-quota extraction from an uploaded buffer", async () => {
		const result = await parsePdfFromBuffer({
			buffer: PDF_MAGIC_BUFFER,
			bodyHash: "hash",
			response: undefined,
			url: "https://example.com/upload.pdf",
			maxPdfBytes: PDF_BYTES_CAP,
			extractPdf: async () => ({ kind: "over-ocr-quota", pages: 120, pagesLeft: 98, retryAt }),
			scope: { kind: "none" },
			chargeOcrPages: allowOcrPages,
			logWarn: () => {},
			logInfo: () => {},
			logError: noopLogError,
		});

		expect(result).toEqual({ status: "over-ocr-quota", pages: 120, pagesLeft: 98, retryAt });
	});
});

describe("initCrawlArticle — a site rule declares the document a page stands for", () => {
	const SAVED_URL = "https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE&mode=EXAMPLEM";
	const DOWNLOAD_URL = "https://lumitheca.com/api/private-reader/ABC-1234-D567/searchable-pdf";
	const SIGNED_URL = "https://objects.example/signed/book.pdf?X-Amz-Signature=abc";
	const TRACKER_URL = "https://tracker.example/ls/click?upn=abc";
	const SHELL_HTML = '<html><body><a class="text-link" href="/api/private-reader/ABC-1234-D567/searchable-pdf" download="">Download searchable PDF</a></body></html>';

	function declaringSite(params: { recoverContent?: SiteRules["recoverContent"] } = {}): SiteRules {
		return {
			matches: ({ hostname }) => hostname === "lumitheca.com",
			onCrawl: async ({ url }) => (url === SAVED_URL ? { kind: "declared-document", url: DOWNLOAD_URL } : { kind: "skip" }),
			recoverContent: params.recoverContent ?? noRecovery,
			extract: noExtract,
			transform: noTransform,
		};
	}

	function signedDocumentFetch(params: { document: () => Response; requested: string[] }): typeof fetch {
		return async (input) => {
			const url = String(input);
			params.requested.push(url);
			if (url === TRACKER_URL) return new Response(null, { status: 302, headers: { location: SAVED_URL } });
			if (url === SAVED_URL) return new Response(SHELL_HTML, { status: 200, headers: { "content-type": "text/html" } });
			if (url === DOWNLOAD_URL) return new Response(null, { status: 307, headers: { location: SIGNED_URL } });
			if (url === SIGNED_URL) return params.document();
			return new Response(null, { status: 500 });
		};
	}

	const pdfDocument = () => new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });

	it("defers the declared PDF the signed host serves, without reporting the signed URL as finalUrl", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document: pdfDocument, requested }), siteRules: [declaringSite()] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		assert(result.status === "unsupported");
		expect(result.deferredPdf?.buffer).toEqual(PDF_MAGIC_BUFFER);
		expect(result.finalUrl).toBeUndefined();
		expect(requested).toEqual([DOWNLOAD_URL, SIGNED_URL]);
	});

	it.each([
		["text/html", "<html><body><article><p>The declared document is a readable page with enough words to parse.</p></article></body></html>"],
		["text/plain", "The declared document is plain text with enough words to read."],
	])("parses a declared %s document without reporting the signed URL as finalUrl", async (contentType, body) => {
		const requested: string[] = [];
		const document = () => new Response(body, { status: 200, headers: { "content-type": contentType } });
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document, requested }), siteRules: [declaringSite()] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		assertFetched(result);
		expect(result.finalUrl).toBeUndefined();
	});

	it("reports an unsupported declared document without reporting the signed URL as finalUrl", async () => {
		const requested: string[] = [];
		const document = () => new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), { status: 200, headers: { "content-type": "application/zip" } });
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document, requested }), siteRules: [declaringSite()] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		assert(result.status === "unsupported");
		expect(result.deferredPdf).toBeUndefined();
		expect(result.finalUrl).toBeUndefined();
	});

	it.each([
		[404, "not-found"],
		[403, "blocked"],
	])("reports a declared document refused with %i as %s without a finalUrl", async (status, expected) => {
		const requested: string[] = [];
		const document = () => new Response("refused", { status, headers: { "content-type": "text/html" } });
		const refused = async () => new Response(null, { status });
		const crawlArticle = initCrawl({
			fetch: signedDocumentFetch({ document, requested }),
			fetchH2: refused,
			fetchCurl: refused,
			siteRules: [declaringSite()],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		expect(result.status).toBe(expected);
		expect("finalUrl" in result ? result.finalUrl : undefined).toBeUndefined();
	});

	it("serves the declaring rule's recovered body for a refused declared document without a finalUrl", async () => {
		const requested: string[] = [];
		const recovered: string[] = [];
		const document = () => new Response("refused", { status: 403, headers: { "content-type": "text/html" } });
		const refused = async () => new Response(null, { status: 403 });
		const crawlArticle = initCrawl({
			fetch: signedDocumentFetch({ document, requested }),
			fetchH2: refused,
			fetchCurl: refused,
			siteRules: [declaringSite({ recoverContent: async ({ url }) => { recovered.push(url); return "<html><body>recovered</body></html>"; } })],
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		assertFetched(result);
		expect(result.html).toBe("<html><body>recovered</body></html>");
		expect(result.finalUrl).toBeUndefined();
		expect(recovered).toEqual([SAVED_URL]);
	});

	it("keeps the saved identity when the declaring page is claimed at an HTTP redirect terminal", async () => {
		const requested: string[] = [];
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document: pdfDocument, requested }), siteRules: [declaringSite()] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: TRACKER_URL });

		assert(result.status === "unsupported");
		expect(result.deferredPdf?.buffer).toEqual(PDF_MAGIC_BUFFER);
		expect(result.finalUrl).toBeUndefined();
		expect(requested).toEqual([TRACKER_URL, SAVED_URL, DOWNLOAD_URL, SIGNED_URL]);
	});

	it("holds a declared PDF for a saver when no charge is supplied, without reading it", async () => {
		const requested: string[] = [];
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<p>x</p>", title: "x" }));
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document: pdfDocument, requested }), extractPdf, siteRules: [declaringSite()] });

		const result = await crawlArticle({ chargeOcrPages: undefined, url: SAVED_URL });

		expect(result).toEqual({ status: "pdf-awaiting-saver" });
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("extracts the prefetched declared PDF on the comprehensive leg without fetching it or reporting a finalUrl", async () => {
		const requested: string[] = [];
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", html: "<html><body><p>Book body</p></body></html>", title: "Book" }));
		const crawlArticle = initCrawl({ fetch: signedDocumentFetch({ document: pdfDocument, requested }), extractPdf, siteRules: [declaringSite()] });

		const result = await crawlArticle({
			chargeOcrPages: allowOcrPages,
			url: SAVED_URL,
			prefetchedPdf: { buffer: PDF_MAGIC_BUFFER, httpStatus: 200 },
		});

		assertFetched(result);
		expect(result.finalUrl).toBeUndefined();
		expect(requested).toEqual([]);
		expect(extractPdf.mock.calls[0][0].buffer).toBe(PDF_MAGIC_BUFFER);
		expect(extractPdf.mock.calls[0][0].url).toBe(DOWNLOAD_URL);
	});
});

describe("a PDF the render tier already fetched", () => {
	const PDF_URL = "https://example.com/report.pdf";
	const RENDERED_PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(481_453 - 9, 0x20)]);
	const extracted = { kind: "fetched" as const, title: "Report", html: "<html><body><p>Report body</p></body></html>" };

	function initPrefetchedCrawl(overrides: { extractPdf?: ExtractPdf; crawlFetch?: CrawlFetch } = {}) {
		const crawlFetch = overrides.crawlFetch ?? jest.fn<ReturnType<CrawlFetch>, Parameters<CrawlFetch>>();
		const crawlArticle = initCrawlArticle({
			now: Date.now,
			rejectDocumentLandingPage,
			crawlFetch,
			siteRules: [],
			extractPdf: overrides.extractPdf,
			logWarn: () => {},
			logError: noopLogError,
			logInfo: noopLogInfo,
			logThumbnailNotDelivered: () => {},
		});
		return { crawlArticle, crawlFetch };
	}

	it("extracts the 481,453-byte PDF from the 2026-11-28 run without fetching the article URL", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => extracted);
		const { crawlArticle, crawlFetch } = initPrefetchedCrawl({ extractPdf });

		const result = await crawlArticle({
			chargeOcrPages: allowOcrPages,
			url: PDF_URL,
			prefetchedPdf: { buffer: RENDERED_PDF, httpStatus: 200 },
		});

		expect(crawlFetch).not.toHaveBeenCalled();
		expect(extractPdf).toHaveBeenCalledTimes(1);
		expect(extractPdf.mock.calls[0][0].buffer).toBe(RENDERED_PDF);
		expect(result).toMatchObject({
			status: "fetched",
			bodyHash: createHash("sha256").update(RENDERED_PDF).digest("hex"),
			finalUrl: PDF_URL,
		});
	});

	it("returns not-modified for a prefetched PDF whose hash matches the previous body, without extracting or fetching", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => extracted);
		const { crawlArticle, crawlFetch } = initPrefetchedCrawl({ extractPdf });

		const result = await crawlArticle({
			chargeOcrPages: allowOcrPages,
			url: PDF_URL,
			previousBodyHash: createHash("sha256").update(RENDERED_PDF).digest("hex"),
			prefetchedPdf: { buffer: RENDERED_PDF, httpStatus: 200 },
		});

		expect(result).toEqual({ status: "not-modified" });
		expect(extractPdf).not.toHaveBeenCalled();
		expect(crawlFetch).not.toHaveBeenCalled();
	});

	it("awaits a saver for a prefetched PDF when no OCR charge is available", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => extracted);
		const { crawlArticle } = initPrefetchedCrawl({ extractPdf });

		const result = await crawlArticle({
			chargeOcrPages: undefined,
			url: PDF_URL,
			prefetchedPdf: { buffer: RENDERED_PDF, httpStatus: 200 },
		});

		expect(result).toEqual({ status: "pdf-awaiting-saver" });
		expect(extractPdf).not.toHaveBeenCalled();
	});

	it("stamps the render tier's final URL, validators and status on the result", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => extracted);
		const { crawlArticle, crawlFetch } = initPrefetchedCrawl({ extractPdf });

		const result = await crawlArticle({
			chargeOcrPages: allowOcrPages,
			url: PDF_URL,
			retainResponseBody: true,
			prefetchedPdf: {
				buffer: RENDERED_PDF,
				httpStatus: 200,
				finalUrl: "https://cdn.example.com/report.pdf",
				etag: '"report-v1"',
				lastModified: "Fri, 27 Nov 2026 10:00:00 GMT",
			},
		});

		expect(crawlFetch).not.toHaveBeenCalled();
		expect(extractPdf.mock.calls[0][0].url).toBe("https://cdn.example.com/report.pdf");
		expect(result).toMatchObject({
			status: "fetched",
			finalUrl: "https://cdn.example.com/report.pdf",
			etag: '"report-v1"',
			lastModified: "Fri, 27 Nov 2026 10:00:00 GMT",
			httpStatus: 200,
		});
	});

	it("leaves the validators unset when the render tier received none", async () => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => extracted);
		const { crawlArticle } = initPrefetchedCrawl({ extractPdf });

		const result = await crawlArticle({
			chargeOcrPages: allowOcrPages,
			url: PDF_URL,
			prefetchedPdf: { buffer: RENDERED_PDF, httpStatus: 200 },
		});

		assert(result.status === "fetched", "Expected the prefetched PDF to be extracted");
		expect(result.etag).toBeUndefined();
		expect(result.lastModified).toBeUndefined();
	});

	it("carries the received validators on a deferred PDF", async () => {
		const { crawlArticle } = initPrefetchedCrawl({
			crawlFetch: async () =>
				new Response(RENDERED_PDF, {
					status: 200,
					headers: { "content-type": "application/pdf", etag: '"report-v1"', "last-modified": "Fri, 27 Nov 2026 10:00:00 GMT" },
				}),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: PDF_URL });

		expect(result).toMatchObject({
			status: "unsupported",
			deferredPdf: { buffer: RENDERED_PDF, httpStatus: 200, etag: '"report-v1"', lastModified: "Fri, 27 Nov 2026 10:00:00 GMT" },
		});
	});

	it("defers a retained non-2xx PDF-typed body without handing its bytes on", async () => {
		const { crawlArticle } = initPrefetchedCrawl({
			crawlFetch: async () => new Response(RENDERED_PDF, { status: 500, headers: { "content-type": "application/pdf" } }),
		});

		const result = await crawlArticle({ chargeOcrPages: undefined, url: PDF_URL, retainResponseBody: true });

		expect(result).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", finalUrl: undefined });
	});
});

describe("main-document fetch diagnostics", () => {
	it.each([
		{ url: "https://archiveofourown.org/works/123", finalUrl: undefined, httpStatus: 418, denied: true },
		{ url: WRAPPER_URL, finalUrl: "https://www.linkedin.com/posts/123", httpStatus: 999, denied: true },
		{ url: "https://www.linkedin.com/posts/123", finalUrl: "https://www.linkedin.com.example/posts/123", httpStatus: 999, denied: false },
		{ url: "https://archiveofourown.org.example/works/123", finalUrl: undefined, httpStatus: 418, denied: false },
		{ url: "https://archiveofourown.org/works/123", finalUrl: undefined, httpStatus: 999, denied: false },
	])("keeps HTTP $httpStatus for $url and uses the effective publisher identity", async ({ url, finalUrl, httpStatus, denied }) => {
		const response = new Response(null, { status: 418, headers: { server: "edge" } });
		Object.defineProperty(response, "status", { value: httpStatus });
		if (finalUrl) Object.defineProperty(response, "url", { value: finalUrl });
		const logError = jest.fn();
		const logWarn = jest.fn();
		const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => response, siteRules: [], logError, logWarn, logInfo: noopLogInfo, logThumbnailNotDelivered: () => {} });
		expect(await crawl({ url, chargeOcrPages: undefined })).toMatchObject({ status: "failed", finalUrl, failure: { httpStatus } });
		if (denied) {
			expect(logError).not.toHaveBeenCalled();
			expect(logWarn).toHaveBeenCalledTimes(1);
			expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", event: "publisher-crawl-denied", stage: "fetch", url, httpStatus, message: expect.stringContaining("server=edge") });
			expect(JSON.parse(logWarn.mock.calls[0][0]).finalUrl).toBe(finalUrl);
		} else {
			expect(logWarn).not.toHaveBeenCalled();
			expect(logError).toHaveBeenCalledTimes(1);
		}
	});

	it.each([
		{ contentType: "", level: "WARN" },
		{ contentType: "unknown", level: "WARN" },
		{ contentType: "text/", level: "WARN" },
		{ contentType: "*/*", level: "WARN" },
		{ contentType: "Application/Octet-Stream; charset=binary", level: "WARN" },
		{ contentType: "text/javascript; charset=UTF-8", level: "INFO" },
	])("records unsupported content type '$contentType' as $level", async ({ contentType, level }) => {
		const logWarn = jest.fn();
		const logInfo = jest.fn();
		const logError = jest.fn();
		const crawl = initCrawl({ fetch: async () => new Response(Buffer.from([1, 2, 3]), { status: 200, headers: { "content-type": contentType } }), logError, logInfo, logWarn });
		const result = await crawl({ url: DESTINATION_URL, chargeOcrPages: undefined });
		expect(result).toMatchObject({ status: "unsupported", reason: `unsupported content type: ${contentType}` });
		const sink = level === "INFO" ? logInfo : logWarn;
		expect(JSON.parse(sink.mock.calls[0][0])).toMatchObject({ level, event: "unsupported-crawl", reason: `unsupported content type: ${contentType}` });
		expect(logError).not.toHaveBeenCalled();
	});

	it.each([
		{ reason: "401 pages exceeds the 300-page cap", level: "INFO" },
		{ reason: "OCR succeeded for 2 of 3 chunks — below 80% threshold (Tesseract image too large)", level: "WARN" },
		{ reason: "OCR succeeded for 2 of 3 chunks — below 80% threshold", level: "ERROR" },
	])("records the PDF outcome '$reason' as $level", async ({ reason, level }) => {
		const logInfo = jest.fn();
		const logWarn = jest.fn();
		const logError = jest.fn();
		const result = await parsePdfFromBuffer({
			buffer: PDF_MAGIC_BUFFER, bodyHash: "hash", response: undefined, url: DESTINATION_URL, maxPdfBytes: PDF_BYTES_CAP,
			extractPdf: async () => ({ kind: "failed", reason }), scope: { kind: "none" }, chargeOcrPages: allowOcrPages,
			logError, logInfo, logWarn,
		});
		expect(result).toEqual({ status: "unsupported", reason: `pdf extraction failed: ${reason}` });
		if (level === "ERROR") {
			expect(logError).toHaveBeenCalledTimes(1);
		} else {
			const sink = level === "INFO" ? logInfo : logWarn;
			expect(JSON.parse(sink.mock.calls[0][0])).toMatchObject({ level, reason: `pdf extraction failed: ${reason}` });
			expect(logError).not.toHaveBeenCalled();
		}
	});
});

describe("a PDF reached through a newsletter tracking link", () => {
	const TRACKING_URL = "https://tracking.example/CL0/aHR0cHM6Ly90aW0uYmxvZy80LWhvdXItYm9keS5wZGY/1/abc";

	function trackingFetch(destination: string): typeof fetch {
		return async (input) =>
			String(input) === TRACKING_URL
				? new Response(null, { status: 302, headers: { location: destination } })
				: new Response(PDF_MAGIC_BUFFER, { status: 200, headers: { "content-type": "application/pdf" } });
	}

	const titleFromUrl: ExtractPdf = async ({ url }) => {
		const title = deriveTitleFromUrl(url);
		return { kind: "fetched", title, html: `<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>` };
	};

	it.each([
		{ destination: "https://files.example/books/4-hour-body.pdf" },
		{ destination: "https://files.example/books/4-hour-body.pdf?X-Amz-Signature=abc123&X-Amz-Expires=300" },
	])("titles the PDF from its destination $destination", async ({ destination }) => {
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(titleFromUrl);
		const crawlArticle = initCrawl({ fetch: trackingFetch(destination), extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: TRACKING_URL });

		expect(extractPdf.mock.calls[0][0].url).toBe(destination);
		assert(result.status === "fetched");
		expect(result.html).toContain("<h1>4 hour body</h1>");
	});

	it("titles a directly saved PDF the same way", async () => {
		const destination = "https://files.example/books/4-hour-body.pdf";
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(titleFromUrl);
		const crawlArticle = initCrawl({ fetch: trackingFetch(destination), extractPdf });

		const result = await crawlArticle({ chargeOcrPages: allowOcrPages, url: destination });

		expect(extractPdf.mock.calls[0][0].url).toBe(destination);
		assert(result.status === "fetched");
		expect(result.html).toContain("<h1>4 hour body</h1>");
	});
});
