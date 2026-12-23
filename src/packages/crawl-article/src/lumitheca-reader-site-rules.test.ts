import { initLumithecaReaderSiteRules } from "./lumitheca-reader-site-rules";
import type { CrawlFetch } from "./crawl-fetch";

const READER = "https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE&mode=EXAMPLEM";
const DOWNLOAD_PATH = "/api/private-reader/ABC-1234-D567/searchable-pdf";

function readerHtml(anchors: string): string {
	return `<!DOCTYPE html>
<html lang="en">
<head><title>An example book</title></head>
<body>
	<main class="reader">
		<div class="reader-toolbar">${anchors}</div>
		<img src="/api/private-reader/ABC-1234-D567/pages/1.png" alt="Page 1" />
	</main>
</body>
</html>`;
}

function downloadAnchor(href: string): string {
	return `<a class="text-link" href="${href}" download="">Download searchable PDF</a>`;
}

function siteFor(html: string) {
	const crawlFetch: CrawlFetch = async () => new Response(html, { status: 200 });
	return initLumithecaReaderSiteRules({ crawlFetch, logError: () => {} });
}

describe("Lumitheca reader site rules", () => {
	it.each([
		READER,
		"https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE",
		"https://lumitheca.com/books/an-example-book/read?mode=EXAMPLEM&edition=ABC-1234-D567",
	])("claims a book reader URL: %s", (url) => {
		expect(siteFor("").matches({ url, hostname: "lumitheca.com" })).toBe(true);
	});

	it.each([
		"http://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://www.lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://lumitheca.com.example/books/an-example-book/read?edition=ABC-1234-D567",
		"https://notlumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://lumitheca.com:8443/books/an-example-book/read?edition=ABC-1234-D567",
		"https://user:pw@lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://user@lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567",
		"https://lumitheca.com/books/an-example-book?edition=ABC-1234-D567",
		"https://lumitheca.com/books/an-example-book/read/extra?edition=ABC-1234-D567",
		"https://lumitheca.com/books/An-Example/read?edition=ABC-1234-D567",
		"https://lumitheca.com/books/an-example-book/read",
		"https://lumitheca.com/books/an-example-book/read?page=ABC-1234-D567-EXAMPLEPG-ABCDE",
		"https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&edition=ABC-1234-D567",
		"https://lumitheca.com/books/an-example-book/read?edition=abc-1234-d567",
		"https://lumitheca.com/books/an-example-book/read?edition=",
		`https://lumitheca.com/books/an-example-book/read?edition=${"A".repeat(65)}`,
		"invalid",
	])("declines a URL that is not a book reader: %s", (url) => {
		expect(siteFor("").matches({ url, hostname: "lumitheca.com" })).toBe(false);
	});

	it("claims an edition of exactly 64 characters", () => {
		const url = `https://lumitheca.com/books/an-example-book/read?edition=${"A".repeat(64)}`;
		expect(siteFor("").matches({ url, hostname: "lumitheca.com" })).toBe(true);
	});

	it.each([
		DOWNLOAD_PATH,
		`https://lumitheca.com${DOWNLOAD_PATH}`,
	])("declares the same-origin searchable PDF the page links to: %s", async (href) => {
		expect(await siteFor(readerHtml(downloadAnchor(href))).onCrawl({ url: READER })).toEqual({
			kind: "declared-document",
			url: `https://lumitheca.com${DOWNLOAD_PATH}`,
		});
	});

	it("declares the first qualifying download anchor after invalid ones", async () => {
		const html = readerHtml([
			downloadAnchor("https://[invalid"),
			downloadAnchor("https://cdn.example/api/private-reader/ABC-1234-D567/searchable-pdf"),
			downloadAnchor(DOWNLOAD_PATH),
		].join(""));
		expect(await siteFor(html).onCrawl({ url: READER })).toEqual({
			kind: "declared-document",
			url: `https://lumitheca.com${DOWNLOAD_PATH}`,
		});
	});

	it.each([
		["no anchor", readerHtml("")],
		["an anchor without download", readerHtml(`<a class="text-link" href="${DOWNLOAD_PATH}">Download searchable PDF</a>`)],
		["a download anchor without href", readerHtml('<a class="text-link" download="">Download searchable PDF</a>')],
		["a cross-origin anchor", readerHtml(downloadAnchor(`https://cdn.example${DOWNLOAD_PATH}`))],
		["an http anchor", readerHtml(downloadAnchor(`http://lumitheca.com${DOWNLOAD_PATH}`))],
		["an edition mismatch", readerHtml(downloadAnchor("/api/private-reader/ABC-1234-D568/searchable-pdf"))],
		["an anchor with a query", readerHtml(downloadAnchor(`${DOWNLOAD_PATH}?format=pdf`))],
		["an anchor with a hash", readerHtml(downloadAnchor(`${DOWNLOAD_PATH}#page=1`))],
		["another path", readerHtml(downloadAnchor("/api/private-reader/ABC-1234-D567/original-pdf"))],
		["an unparsable href", readerHtml(downloadAnchor("https://[invalid"))],
	])("skips a page with %s", async (_case, html) => {
		expect(await siteFor(html).onCrawl({ url: READER })).toEqual({ kind: "skip" });
	});

	it("skips a URL that is not a book reader when called directly", async () => {
		const html = readerHtml(downloadAnchor(DOWNLOAD_PATH));
		expect(await siteFor(html).onCrawl({ url: "https://lumitheca.com/books/an-example-book" })).toEqual({ kind: "skip" });
	});

	it("skips when the reader page answers 403", async () => {
		const site = initLumithecaReaderSiteRules({
			crawlFetch: async () => new Response(readerHtml(downloadAnchor(DOWNLOAD_PATH)), { status: 403 }),
			logError: () => {},
		});
		expect(await site.onCrawl({ url: READER })).toEqual({ kind: "skip" });
	});

	it.each([new Error("network failure"), "network failure"])("logs and skips on a reader fetch error", async (error) => {
		const logError = jest.fn();
		const site = initLumithecaReaderSiteRules({ crawlFetch: async () => { throw error; }, logError });
		expect(await site.onCrawl({ url: READER })).toEqual({ kind: "skip" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Lumitheca reader resolution failed", error instanceof Error ? error : undefined);
	});
});
