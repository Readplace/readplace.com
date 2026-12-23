import assert from "node:assert/strict";
import { initCrawlArticle, rejectDocumentLandingPage, type CrawlFetch } from "@packages/crawl-article";
import { initArticleSiteRules } from "./article-site-rules";
import { initReadabilityParser } from "./readability-parser";
import { readabilityAdditions } from "./readability-additions";

const paragraph = (text: string) => ({ type: "unstyled", text, inline_style_ranges: [], entity_ranges: [] });

const articleAnswer = {
	data: { tweet_result_by_rest_id: { result: { article: { article_results: { result: {
		title: "Replit and the dawn of the self-driving company",
		content_state: {
			blocks: [
				paragraph("One thing I love about Amjad is, sometimes he really says the thing and articulates something."),
				{ ...paragraph("Computers"), type: "header-one" },
				paragraph("Many people working in tech today have no memory of this, but the early wave was chaos."),
			],
			entity_map: [],
		},
		metadata: { first_published_at_secs: 1793030928 },
	} } } } } },
};

it("reads the title, date and body of the X Article behind a cover tweet", async () => {
	const url = "https://x.com/pmarca/status/2114751107293749731";
	const crawlFetch: CrawlFetch = async (target, init) => {
		if (target.startsWith("https://publish.twitter.com/oembed")) {
			return Response.json({ author_name: "Marc Andreessen", html: '<blockquote><p><a href="https://t.co/rv1SShz6q8">https://t.co/rv1SShz6q8</a></p></blockquote>' });
		}
		if (target === "https://t.co/rv1SShz6q8") {
			init.onRedirect?.({ fromUrl: target, toUrl: "https://x.com/i/article/2114743948346556416" });
			return new Response(null, { status: 200 });
		}
		assert(target.startsWith("https://api.x.com/"), `unexpected fetch: ${target}`);
		return Response.json(articleAnswer);
	};
	const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
	const crawl = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch, siteRules, logWarn: () => {}, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} });
	const { parseHtml } = initReadabilityParser({ siteRules, readabilityAdditions, coverageRules: { inspect: () => [] }, logWarn: () => {}, logError: () => {} });

	const crawled = await crawl({ chargeOcrPages: undefined, url });
	assert(crawled.status === "fetched", `expected a fetched article, got ${crawled.status}`);
	const parsed = parseHtml({ url, documentUrl: url, html: crawled.html, thumbnailUrl: null });

	assert(parsed.ok, "the article must parse");
	expect(parsed.article.title).toBe("Replit and the dawn of the self-driving company");
	expect(parsed.article.publishedOn).toBe("2026-10-26");
	expect(parsed.article.content).toContain("One thing I love about Amjad");
	expect(parsed.article.content).toContain("Computers</h2>");
});
