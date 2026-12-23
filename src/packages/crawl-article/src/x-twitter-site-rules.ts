import assert from "node:assert";
import { parseHTML } from "linkedom";
import { z } from "zod";
import { noExtract, noRecovery, noTransform } from "@packages/site-rules";
import type { SiteCrawlOutcome, SiteRules } from "@packages/site-rules";
import { HONEST_BOT_HEADERS } from "./crawl-article";
import type { CrawlFetch } from "./crawl-fetch";
import { xArticleHtml } from "./x-article-html";

const FETCH_TIMEOUT_MS = 10000;
const ARTICLE_BY_TWEET_ID_QUERY_ID = "cdlQRFp3jA0rkHZOQqZM7Q";
const X_WEB_CLIENT_PUBLIC_BEARER =
	"AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

const OembedResponse = z
	.object({
		author_name: z.string().catch(""),
		html: z.string().catch(""),
	})
	.catch({ author_name: "", html: "" });
const X_TWITTER_PATTERN = /^https?:\/\/(x\.com|twitter\.com)\//;
const TWEET_STATUS_PATH = /^\/(?:[^/]+|i\/web)\/status\/(\d+)(?=\/|$)/;
const ARTICLE_PATH = /^\/i\/article\/\d+/;

/** oEmbed fails closed, so claiming a trending page would turn its 404 into
 * a failed crawl. Even tweets need their /video/<n> or /photo/<n> suffix removed. */
function canonicalTweetUrl(raw: string): string | undefined {
	if (!X_TWITTER_PATTERN.test(raw)) return undefined;
	const url = new URL(raw);
	const status = url.pathname.match(TWEET_STATUS_PATH);
	return status === null ? undefined : `${url.origin}${status[0]}`;
}

function isXArticleUrl(url: string): boolean {
	return X_TWITTER_PATTERN.test(url) && ARTICLE_PATH.test(new URL(url).pathname);
}

function coverLinkCandidates(syntheticHtml: string): string[] {
	const { document } = parseHTML(syntheticHtml);
	const paragraph = document.querySelector("blockquote p");
	if (!paragraph) return [];
	const isLinkOnly = [...paragraph.childNodes].every(
		(node) => node.nodeName === "A" || (node.nodeName === "#text" && node.textContent.trim() === ""),
	);
	if (!isLinkOnly) return [];
	return [...paragraph.querySelectorAll("a[href]")].map((anchor): string => {
		const href = anchor.getAttribute("href");
		assert(href !== null, "a[href] matched an anchor without an href");
		return href;
	}).filter((href) => URL.canParse(href) && new URL(href).hostname === "t.co");
}

async function firstRedirectHopOf(deps: { crawlFetch: CrawlFetch; url: string }): Promise<string | undefined> {
	const controller = new AbortController();
	let target: string | undefined;
	try {
		const response = await deps.crawlFetch(deps.url, {
			budgetMs: FETCH_TIMEOUT_MS,
			headers: HONEST_BOT_HEADERS,
			signal: controller.signal,
			onRedirect: ({ toUrl }) => {
				target = toUrl;
				controller.abort();
			},
		});
		await response.body?.cancel();
		return target;
	} catch {
		return target;
	}
}

function tweetIdOf(url: string): string {
	const status = new URL(url).pathname.match(TWEET_STATUS_PATH);
	assert(status, "an article cover is a tweet permalink");
	return status[1];
}

async function fetchArticle(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
	url: string;
}): Promise<SiteCrawlOutcome> {
	const { crawlFetch, logError, url } = deps;
	const variables = encodeURIComponent(JSON.stringify({ restId: tweetIdOf(url) }));
	try {
		const response = await crawlFetch(
			`https://api.x.com/graphql/${ARTICLE_BY_TWEET_ID_QUERY_ID}/ArticleByTweetId?variables=${variables}`,
			{
				budgetMs: FETCH_TIMEOUT_MS,
				headers: { ...HONEST_BOT_HEADERS, authorization: `Bearer ${X_WEB_CLIENT_PUBLIC_BEARER}` },
			},
		);
		if (!response.ok) {
			logError(`[CrawlArticle] X article API HTTP ${response.status} for ${url}`);
			return { kind: "failed" };
		}
		const article = xArticleHtml(JSON.parse(await response.text()));
		if (!article.ok) {
			logError(`[CrawlArticle] X article API answered no article for ${url} (${article.issue})`);
			return { kind: "failed" };
		}
		return { kind: "content", html: article.html };
	} catch (error) {
		logError(`[CrawlArticle] X article API error for ${url}`, error instanceof Error ? error : undefined);
		return { kind: "failed" };
	}
}

function readingArticleCovers(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
	oembedCrawl: SiteRules["onCrawl"];
}): SiteRules["onCrawl"] {
	const { crawlFetch, logError, oembedCrawl } = deps;
	return async (params) => {
		const outcome = await oembedCrawl(params);
		if (outcome.kind !== "content") return outcome;
		for (const url of coverLinkCandidates(outcome.html)) {
			const hop = await firstRedirectHopOf({ crawlFetch, url });
			if (hop !== undefined && isXArticleUrl(hop)) return fetchArticle({ crawlFetch, logError, url: params.url });
		}
		return outcome;
	};
}

/** This site replaces the crawl with Twitter's oembed API, which returns the
 * actual tweet text. It fails closed on an oembed error rather than declining. */
export function initXTwitterSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
}): SiteRules {
	const { crawlFetch, logError } = deps;
	const onCrawl: SiteRules["onCrawl"] = async (params) => {
		const canonicalUrl = canonicalTweetUrl(params.url);
		if (canonicalUrl === undefined) return { kind: "skip" };
		const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(canonicalUrl)}`;
		try {
			const response = await crawlFetch(oembedUrl, { budgetMs: FETCH_TIMEOUT_MS });
			if (!response.ok) {
				logError(`[CrawlArticle] oembed HTTP ${response.status} for ${params.url}`);
				return { kind: "failed" };
			}
			const text = await response.text();
			const { author_name: authorName, html: embed } = OembedResponse.parse(JSON.parse(text));
			const html = `<html><head><title>${authorName}</title></head><body>${embed}</body></html>`;
			return { kind: "content", html };
		} catch (error) {
			logError(`[CrawlArticle] oembed error for ${params.url}`, error instanceof Error ? error : undefined);
			return { kind: "failed" };
		}
	};

	return {
		matches: ({ url }) => canonicalTweetUrl(url) !== undefined,
		onCrawl: readingArticleCovers({ crawlFetch, logError, oembedCrawl: onCrawl }),
		recoverContent: noRecovery,
		extract: noExtract,
		transform: noTransform,
	};
}
