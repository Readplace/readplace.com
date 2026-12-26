import { noExtract, noRecovery, type SiteRules } from "@packages/site-rules";
import { type CrawlFetch, PROXIED_CRAWL_HEADERS_MILLISECONDS } from "./crawl-fetch";
import { MAX_HTML_BYTES } from "./html-body-limit";
import { readBodyWithCap } from "./read-capped-body";

const ORIGIN = "https://reader.digitalbooks.pro";
const PREVIEW_PATH = /^\/book\/preview\/(\d+)\/[^/]+$/;
const CHAPTER_URL = /\bchapter_url\s*=\s*'([^']+)'/;

function previewedBook(url: string): string | undefined {
	if (!URL.canParse(url)) return undefined;
	const page = new URL(url);
	if (page.origin !== ORIGIN || page.username !== "" || page.password !== "") return undefined;
	return PREVIEW_PATH.exec(page.pathname)?.[1];
}

function previewChapter(params: { book: string; html: string }): string | undefined {
	const chapterUrl = CHAPTER_URL.exec(params.html)?.[1];
	if (chapterUrl === undefined || !URL.canParse(chapterUrl)) return undefined;
	const chapter = new URL(chapterUrl);
	const bookPath = `/content/books/${params.book}/book/`;
	if (chapter.origin !== ORIGIN || chapter.search !== "" || chapter.hash !== "") return undefined;
	if (!chapter.pathname.startsWith(bookPath)) return undefined;
	return `${ORIGIN}${chapter.pathname.replace("/content/", "/content/preview/")}`;
}

export function initDigitalBooksPreviewSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
}): SiteRules {
	return {
		matches: ({ url }) => previewedBook(url) !== undefined,
		onCrawl: async ({ url }) => {
			const book = previewedBook(url);
			if (book === undefined) return { kind: "skip" };
			try {
				const response = await deps.crawlFetch(url, { budgetMs: PROXIED_CRAWL_HEADERS_MILLISECONDS });
				if (!response.ok) return { kind: "skip" };
				const html = (await readBodyWithCap(response, MAX_HTML_BYTES.bytes)).toString("utf8");
				const chapter = previewChapter({ book, html });
				return chapter === undefined ? { kind: "skip" } : { kind: "declared-document", url: chapter };
			} catch (error) {
				deps.logError("[CrawlArticle] Digital Books preview resolution failed", error instanceof Error ? error : undefined);
				return { kind: "skip" };
			}
		},
		recoverContent: noRecovery,
		extract: noExtract,
		transform: ({ document }) => {
			const heading = document.querySelector("h1");
			if (document.title.trim() === "" && heading !== null) document.title = heading.textContent.trim();
		},
	};
}
