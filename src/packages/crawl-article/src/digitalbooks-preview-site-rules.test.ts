import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import type { CrawlFetch } from "./crawl-fetch";
import { initDigitalBooksPreviewSiteRules } from "./digitalbooks-preview-site-rules";

const PREVIEW = "https://reader.digitalbooks.pro/book/preview/12345/id-001?1700000000000";
const CHAPTER = "https://reader.digitalbooks.pro/content/books/12345/book/OEBPS/Text/Cover.xhtml";
const PREVIEW_CHAPTER = "https://reader.digitalbooks.pro/content/preview/books/12345/book/OEBPS/Text/Cover.xhtml";

function viewerHtml(chapterUrl: string): string {
	return `<html><head><title>Example book - Cover</title></head><body><iframe id="book_ifr" src="about:blank"></iframe><script>
	var chapter_url = '${chapterUrl}';
	</script></body></html>`;
}

function siteFor(html: string, status = 200) {
	const crawlFetch: CrawlFetch = async () => new Response(html, { status });
	return initDigitalBooksPreviewSiteRules({ crawlFetch, logError: () => {} });
}

function transformedTitle(html: string): string {
	const { document } = parseHTML(html);
	siteFor("").transform({ document }, { savedUrl: PREVIEW, documentUrl: PREVIEW_CHAPTER });
	return document.title;
}

describe("Digital Books preview site rules", () => {
	it.each([
		PREVIEW,
		"https://reader.digitalbooks.pro/book/preview/12345/chapter_0001.xhtml",
	])("claims a book preview page: %s", (url) => {
		assert.equal(siteFor("").matches({ url, hostname: "reader.digitalbooks.pro" }), true);
	});

	it.each([
		"invalid",
		"http://reader.digitalbooks.pro/book/preview/12345/id-001",
		"https://reader.digitalbooks.pro:8443/book/preview/12345/id-001",
		"https://user@reader.digitalbooks.pro/book/preview/12345/id-001",
		"https://:pw@reader.digitalbooks.pro/book/preview/12345/id-001",
		"https://digitalbooks.pro/book/preview/12345/id-001",
		"https://reader.digitalbooks.pro/book/preview/12345/",
		"https://reader.digitalbooks.pro/book/preview/abc/id-001",
		"https://reader.digitalbooks.pro/book/12345/id-001",
	])("declines a URL that is not a book preview page: %s", async (url) => {
		const site = siteFor(viewerHtml(CHAPTER));
		assert.equal(site.matches({ url, hostname: "reader.digitalbooks.pro" }), false);
		assert.deepEqual(await site.onCrawl({ url }), { kind: "skip" });
	});

	it("declares the preview copy of the file the viewer loads, whose name differs from the page's address", async () => {
		assert.deepEqual(await siteFor(viewerHtml(CHAPTER)).onCrawl({ url: PREVIEW }), {
			kind: "declared-document",
			url: PREVIEW_CHAPTER,
		});
	});

	it.each([
		["no chapter address", "<html><body>Settings</body></html>"],
		["an unparsable chapter address", viewerHtml("https://[invalid")],
		["another book's chapter", viewerHtml(CHAPTER.replace("12345", "99999"))],
		["a chapter on another origin", viewerHtml(CHAPTER.replace("reader.digitalbooks.pro", "cdn.example"))],
		["a chapter address with a query", viewerHtml(`${CHAPTER}?session=1`)],
		["a chapter address with a fragment", viewerHtml(`${CHAPTER}#p2`)],
	])("skips a viewer page with %s", async (_case, html) => {
		assert.deepEqual(await siteFor(html).onCrawl({ url: PREVIEW }), { kind: "skip" });
	});

	it("skips when the viewer page answers 403", async () => {
		assert.deepEqual(await siteFor(viewerHtml(CHAPTER), 403).onCrawl({ url: PREVIEW }), { kind: "skip" });
	});

	it.each([new Error("network failure"), "network failure"])("logs and skips when the viewer page cannot be fetched", async (error) => {
		const logError = jest.fn();
		const site = initDigitalBooksPreviewSiteRules({ crawlFetch: async () => { throw error; }, logError });
		assert.deepEqual(await site.onCrawl({ url: PREVIEW }), { kind: "skip" });
		expect(logError).toHaveBeenCalledWith("[CrawlArticle] Digital Books preview resolution failed", error instanceof Error ? error : undefined);
	});

	it("titles a chapter whose title is empty from its heading", () => {
		assert.equal(transformedTitle("<html><head><title></title></head><body><h1> 1. The Cover </h1></body></html>"), "1. The Cover");
	});

	it.each([
		["a chapter that has a title", "<html><head><title>Kept</title></head><body><h1>Heading</h1></body></html>", "Kept"],
		["a chapter with no heading", "<html><head><title></title></head><body><p>Text</p></body></html>", ""],
	])("keeps the title of %s", (_case, html, title) => {
		assert.equal(transformedTitle(html), title);
	});
});
