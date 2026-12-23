import assert from "node:assert";
import { noExtract, noRecovery, noTransform, type SiteRules } from "@packages/site-rules";
import { parseHTML } from "linkedom";
import { type CrawlFetch, PROXIED_CRAWL_HEADERS_MILLISECONDS } from "./crawl-fetch";
import { MAX_HTML_BYTES } from "./html-body-limit";
import { readBodyWithCap } from "./read-capped-body";

const MAX_EDITION_LENGTH = 64;

type BookReader = { page: URL; edition: string };

function bookReader(url: string): BookReader | undefined {
	if (!URL.canParse(url)) return undefined;
	const page = new URL(url);
	if (page.protocol !== "https:" || page.host !== "lumitheca.com") return undefined;
	if (page.username !== "" || page.password !== "") return undefined;
	if (!/^\/books\/[a-z0-9]+(?:-[a-z0-9]+)*\/read$/.test(page.pathname)) return undefined;
	const editions = page.searchParams.getAll("edition");
	if (editions.length !== 1) return undefined;
	const [edition] = editions;
	if (edition.length > MAX_EDITION_LENGTH || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(edition)) return undefined;
	return { page, edition };
}

function declaredPdf(params: BookReader & { html: string }): string | undefined {
	const { document } = parseHTML(params.html);
	for (const anchor of document.querySelectorAll("a[download][href]")) {
		const href = anchor.getAttribute("href");
		assert(href !== null, "a[download][href] selects only anchors with an href");
		if (!URL.canParse(href, params.page.href)) continue;
		const target = new URL(href, params.page);
		if (target.origin !== params.page.origin || target.search !== "" || target.hash !== "") continue;
		if (target.pathname !== `/api/private-reader/${params.edition}/searchable-pdf`) continue;
		return target.href;
	}
	return undefined;
}

export function initLumithecaReaderSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
}): SiteRules {
	return {
		matches: ({ url }) => bookReader(url) !== undefined,
		onCrawl: async ({ url }) => {
			const reader = bookReader(url);
			if (reader === undefined) return { kind: "skip" };
			try {
				const response = await deps.crawlFetch(url, { budgetMs: PROXIED_CRAWL_HEADERS_MILLISECONDS });
				if (!response.ok) return { kind: "skip" };
				const html = (await readBodyWithCap(response, MAX_HTML_BYTES.bytes)).toString("utf8");
				const target = declaredPdf({ ...reader, html });
				if (target === undefined) return { kind: "skip" };
				return { kind: "declared-document", url: target };
			} catch (error) {
				deps.logError("[CrawlArticle] Lumitheca reader resolution failed", error instanceof Error ? error : undefined);
				return { kind: "skip" };
			}
		},
		recoverContent: noRecovery,
		extract: noExtract,
		transform: noTransform,
	};
}
