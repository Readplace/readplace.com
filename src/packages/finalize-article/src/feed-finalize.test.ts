import { initCrawlArticle, rejectDocumentLandingPage } from "@packages/crawl-article";
import { initCrawlAndFinalizeArticle } from "./crawl-and-finalize-article";
import { initFinalizeArticle } from "./finalize-article";

const FEED_URL = "https://paperboats.example/feed.xml";

function createFinalize() {
	return initFinalizeArticle({
		parseHtml: () => { throw new Error("Unexpected article parse"); },
		downloadMedia: async () => { throw new Error("Unexpected media download"); },
		processContent: async () => { throw new Error("Unexpected content processing"); },
		fetchThumbnailImage: async () => { throw new Error("Unexpected thumbnail fetch"); },
		putImageObject: async () => { throw new Error("Unexpected image write"); },
		imagesCdnBaseUrl: "https://cdn.example.org",
	});
}

function saveFeed(xml: string) {
	const crawlArticle = initCrawlArticle({
		now: Date.now,
		rejectDocumentLandingPage,
		crawlFetch: async () => new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } }),
		siteRules: [],
		logWarn: () => {},
		logError: () => {},
		logInfo: () => {},
		logThumbnailNotDelivered: () => {},
	});
	return initCrawlAndFinalizeArticle({ crawlArticle, finalizeArticle: createFinalize() })({ url: FEED_URL });
}

describe("a saved feed", () => {
	it("becomes a numbered list of its posts' titles", async () => {
		const result = await saveFeed(`<rss><channel>
<title>Paper Boats</title>
<description>Notes on folding &amp;amp; flying</description>
<item><title>Fold &lt;script&gt;alert(1)&lt;/script&gt;</title><link>https://paperboats.example/fold?a=1&amp;b=2</link></item>
<item><title>Fly</title><link>https://other.example/fly</link></item>
</channel></rss>`);

		expect(result.status === "fetched" && result.article).toEqual({
			html: `<div data-feed-links="true">
<p>Notes on folding &amp; flying</p>
<ol>
<li><a href="https://paperboats.example/fold?a=1&b=2">Fold &lt;script&gt;alert(1)&lt;/script&gt;</a></li>
<li><a href="https://other.example/fly">Fly</a></li>
</ol>
</div>`,
			metadata: {
				title: "Paper Boats",
				siteName: "paperboats.example",
				excerpt: "Notes on folding & flying",
				wordCount: 8,
				estimatedReadTime: 1,
				directResourceKind: "feed",
			},
		});
	});

	it("shows the text of posts without titles", async () => {
		const result = await saveFeed(`<rss><channel><title>Notes</title><description>Short ones</description>
<item><link>https://paperboats.example/1</link><description>&lt;p&gt;A plain note&lt;/p&gt;</description></item>
</channel></rss>`);

		expect(result.status === "fetched" && result.article).toEqual({
			html: `<div data-feed-links="true">
<p>Short ones</p>
<ol>
<li><a href="https://paperboats.example/1">A plain note</a></li>
</ol>
</div>`,
			metadata: {
				title: "Notes",
				siteName: "paperboats.example",
				excerpt: "Short ones",
				wordCount: 5,
				estimatedReadTime: 1,
				directResourceKind: "feed",
			},
		});
	});

	it("is named by its host when the feed has no title and description", async () => {
		const result = await saveFeed("<rss><channel><item><title>One</title><link>https://paperboats.example/1</link></item></channel></rss>");

		expect(result.status === "fetched" && result.article).toEqual({
			html: '<div data-feed-links="true">\n<ol>\n<li><a href="https://paperboats.example/1">One</a></li>\n</ol>\n</div>',
			metadata: {
				title: "Article from paperboats.example",
				siteName: "paperboats.example",
				excerpt: "Content saved from paperboats.example.",
				wordCount: 1,
				estimatedReadTime: 1,
				directResourceKind: "feed",
			},
		});
	});

	it("carries no feed marker when no post has an address", async () => {
		const result = await saveFeed("<rss><channel><title>Words</title><item><title>One</title></item><item><title>Two</title></item></channel></rss>");

		expect(result.status === "fetched" && result.article).toEqual({
			html: "<ol>\n<li>One</li>\n<li>Two</li>\n</ol>",
			metadata: {
				title: "Words",
				siteName: "paperboats.example",
				excerpt: "Content saved from paperboats.example.",
				wordCount: 2,
				estimatedReadTime: 1,
				directResourceKind: "feed",
			},
		});
	});

	it("fails when it has no posts", async () => {
		const result = await saveFeed("<rss><channel><title>Quiet</title></channel></rss>");

		expect(result).toMatchObject({ status: "failed", reason: "Feed has no posts" });
	});

	it.each([
		{ url: "::invalid::", documentUrl: FEED_URL },
		{ url: FEED_URL, documentUrl: "::invalid::" },
	])("rejects an invalid URL: %j", async ({ url, documentUrl }) => {
		const result = await createFinalize()({ url, documentUrl, html: "<html><body><ol><li>One</li></ol></body></html>", mediaType: "feed" });

		expect(result).toEqual({ ok: false, reason: "Invalid URL" });
	});
});
