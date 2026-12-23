import { DEFAULT_CRAWL_HEADERS, initCrawlArticle, initCrawlFetch, rejectDocumentLandingPage } from "@packages/crawl-article";
import { initArticleSiteRules } from "./article-site-rules";

const READER = "https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE&mode=EXAMPLEM";
const DOWNLOAD = "https://lumitheca.com/api/private-reader/ABC-1234-D567/searchable-pdf";
const SIGNED = "https://objects.example/signed/book.pdf?X-Amz-Signature=abc";

const READER_SHELL = `<!DOCTYPE html>
<html lang="en">
<head><title>An example book</title></head>
<body>
	<main class="reader">
		<a class="text-link" href="/api/private-reader/ABC-1234-D567/searchable-pdf" download="">Download searchable PDF</a>
		<img src="/api/private-reader/ABC-1234-D567/pages/1.png" alt="Page 1" />
	</main>
</body>
</html>`;

it("defers the book's declared PDF to the comprehensive crawl and keeps the saved page as its identity", async () => {
	const requested: string[] = [];
	const originFetch: typeof fetch = async (input) => {
		const target = String(input);
		requested.push(target);
		if (target === READER) return new Response(READER_SHELL, { status: 200, headers: { "content-type": "text/html" } });
		if (target === DOWNLOAD) return new Response(null, { status: 307, headers: { location: SIGNED } });
		if (target === SIGNED) return new Response("%PDF-1.4\nBook PDF bytes", { status: 200, headers: { "content-type": "application/pdf" } });
		return new Response(null, { status: 500 });
	};
	const crawlFetch = initCrawlFetch({
		fetch: originFetch,
		personas: [{ name: "test-default", headers: { ...DEFAULT_CRAWL_HEADERS } }],
		isBlocked: () => false,
		logInfo: () => {},
		egress: { kind: "direct" },
		fetchCurl: async () => { throw new Error("fetchCurl is not used by this crawl"); },
		fetchH2: async () => { throw new Error("fetchH2 is not used by this crawl"); },
	});
	const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
	const crawl = initCrawlArticle({
		now: Date.now,
		rejectDocumentLandingPage,
		crawlFetch,
		siteRules,
		logWarn: () => {},
		logError: () => {},
		logInfo: () => {},
		logThumbnailNotDelivered: () => {},
	});

	const result = await crawl({ chargeOcrPages: undefined, url: READER });

	expect(result).toEqual({
		status: "unsupported",
		reason: "unsupported content type: application/pdf",
		deferredPdf: expect.objectContaining({ httpStatus: 200 }),
		finalUrl: undefined,
	});
	expect(requested).toEqual([READER, DOWNLOAD, SIGNED]);
});
