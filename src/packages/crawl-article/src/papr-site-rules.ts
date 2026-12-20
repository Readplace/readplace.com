import assert from "node:assert";
import { noExtract, noRecovery, noTransform } from "@packages/site-rules";
import type { SiteRules } from "@packages/site-rules";
import { z } from "zod";
import type { CrawlFetch } from "./crawl-fetch";
import { escapeHtmlText } from "./pdf-html-helpers";

const FETCH_TIMEOUT_MS = 10000;
const ARTICLE_PATH = /^\/article\/([0-9a-f]{24})$/;
const PAGE_NUMBER = /^[1-9]\d*$/;

const pageResponseSchema = z.object({
	success: z.literal(true),
	data: z.object({
		pageNumber: z.number(),
		contentHTML: z.string().trim().min(1),
	}),
});

const articleResponseSchema = z.object({
	success: z.literal(true),
	data: z.object({
		title: z.string(),
	}),
});

type PaprPage = { articleId: string; pageNumber: number };

function paprPage(url: string): PaprPage | undefined {
	let target: URL;
	try {
		target = new URL(url);
	} catch {
		return undefined;
	}
	if (target.protocol !== "https:" || target.hostname !== "papr.space") return undefined;
	const articleId = ARTICLE_PATH.exec(target.pathname)?.[1];
	if (articleId === undefined) return undefined;
	const keys = Array.from(target.searchParams.keys());
	if (keys.length === 0) return { articleId, pageNumber: 1 };
	const page = target.searchParams.get("page");
	if (keys.length !== 1 || page === null || !PAGE_NUMBER.test(page)) return undefined;
	return { articleId, pageNumber: Number(page) };
}

async function fetchJson(params: { crawlFetch: CrawlFetch; url: string }): Promise<unknown> {
	const response = await params.crawlFetch(params.url, { budgetMs: FETCH_TIMEOUT_MS });
	if (!response.ok) throw new Error(`HTTP ${response.status} from ${params.url}`);
	return response.json();
}

export function initPaprSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
}): SiteRules {
	const { crawlFetch, logError } = deps;
	const onCrawl: SiteRules["onCrawl"] = async (params) => {
		const page = paprPage(params.url);
		assert(page, "onCrawl only runs for a URL `matches` accepted");
		const articleUrl = `https://papr.space/api/articles/${page.articleId}`;
		try {
			const [pageBody, articleBody] = await Promise.all([
				fetchJson({ crawlFetch, url: `${articleUrl}/pages/${page.pageNumber}` }),
				fetchJson({ crawlFetch, url: articleUrl }),
			]);
			const pageResult = pageResponseSchema.safeParse(pageBody);
			const articleResult = articleResponseSchema.safeParse(articleBody);
			if (!pageResult.success || !articleResult.success || pageResult.data.data.pageNumber !== page.pageNumber) {
				logError(`[CrawlArticle] papr page API answered an unexpected shape for ${params.url}`);
				return { kind: "skip" };
			}
			const title = escapeHtmlText(articleResult.data.data.title);
			return {
				kind: "content",
				html: [
					"<html><head>",
					`<title>${title}</title>`,
					"</head><body><article>",
					`<h1>${title}</h1>`,
					pageResult.data.data.contentHTML,
					"</article></body></html>",
				].join(""),
			};
		} catch (error) {
			logError(
				`[CrawlArticle] papr page API error for ${params.url}`,
				error instanceof Error ? error : undefined,
			);
			return { kind: "skip" };
		}
	};

	return {
		matches: ({ url }) => paprPage(url) !== undefined,
		onCrawl,
		recoverContent: noRecovery,
		extract: noExtract,
		transform: noTransform,
	};
}
