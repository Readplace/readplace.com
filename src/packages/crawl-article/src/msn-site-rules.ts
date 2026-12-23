import assert from "node:assert";
import { noExtract, noRecovery, noTransform } from "@packages/site-rules";
import type { SiteRules } from "@packages/site-rules";
import { z } from "zod";
import type { CrawlFetch } from "./crawl-fetch";
import { escapeHtmlText } from "./pdf-html-helpers";

const FETCH_TIMEOUT_MS = 10000;
const LOCALE = /^[a-z]{2}-[a-z]{2}$/;
const ARTICLE_SEGMENT = /^ar-([A-Za-z0-9]+)$/;
const IMG_TAG = /<img\b[^>]*>/gi;
const DOCUMENT_ID = /\sdata-document-id="([^"]*)"/i;

const detailResponseSchema = z.object({
	type: z.literal("article"),
	title: z.string(),
	body: z.string().trim().min(1),
	imageResources: z.array(z.object({ url: z.string(), cmsId: z.string() })),
});

type MsnArticle = { locale: string; articleId: string };

function msnArticle(url: string): MsnArticle | undefined {
	let target: URL;
	try {
		target = new URL(url);
	} catch {
		return undefined;
	}
	if (target.protocol !== "https:" || target.hostname !== "www.msn.com") return undefined;
	const segments = target.pathname.split("/").slice(1);
	if (segments.length < 2 || !LOCALE.test(segments[0])) return undefined;
	const articleId = ARTICLE_SEGMENT.exec(segments[segments.length - 1])?.[1];
	if (articleId === undefined) return undefined;
	return { locale: segments[0], articleId };
}

function withImageSources(params: { body: string; imageUrls: Map<string, string> }): string {
	return params.body.replace(IMG_TAG, (tag) => {
		const documentId = DOCUMENT_ID.exec(tag)?.[1];
		const imageUrl = documentId === undefined ? undefined : params.imageUrls.get(documentId);
		if (imageUrl === undefined) return tag;
		return `<img src="${escapeHtmlText(imageUrl)}"${tag.slice(4)}`;
	});
}

export function initMsnSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
}): SiteRules {
	const { crawlFetch, logError } = deps;
	const onCrawl: SiteRules["onCrawl"] = async (params) => {
		const article = msnArticle(params.url);
		assert(article, "onCrawl only runs for a URL `matches` accepted");
		const apiUrl = `https://assets.msn.com/content/view/v2/Detail/${article.locale}/${article.articleId}`;
		try {
			const response = await crawlFetch(apiUrl, { budgetMs: FETCH_TIMEOUT_MS });
			if (!response.ok) throw new Error(`HTTP ${response.status} from ${apiUrl}`);
			const result = detailResponseSchema.safeParse(await response.json());
			if (!result.success) {
				logError(`[CrawlArticle] msn content API answered an unexpected shape for ${params.url}`);
				return { kind: "skip" };
			}
			const title = escapeHtmlText(result.data.title);
			const imageUrls = new Map(result.data.imageResources.map((image) => [image.cmsId, image.url]));
			return {
				kind: "content",
				html: [
					"<html><head>",
					`<title>${title}</title>`,
					"</head><body><article>",
					`<h1>${title}</h1>`,
					withImageSources({ body: result.data.body, imageUrls }),
					"</article></body></html>",
				].join(""),
			};
		} catch (error) {
			logError(
				`[CrawlArticle] msn content API error for ${params.url}`,
				error instanceof Error ? error : undefined,
			);
			return { kind: "skip" };
		}
	};

	return {
		matches: ({ url }) => msnArticle(url) !== undefined,
		onCrawl,
		recoverContent: noRecovery,
		extract: noExtract,
		transform: noTransform,
	};
}
