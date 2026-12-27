import { matchingSiteRuleUrl } from "@packages/site-rules";
import type { CrawlFetch } from "@packages/crawl-article";
import { initArticleSiteRules } from "./article-site-rules";
import { archiveOfOurOwnSiteRules } from "./archive-of-our-own-site-rules";
import { bugzillaSiteRules } from "./bugzilla-site-rules";
import { danaMcNeilSiteRules } from "./dana-mcneil-site-rules";
import { defensePhotoSiteRules } from "./defense-photo-site-rules";
import { furoSiteRules } from "./furo-site-rules";
import { githubGistSiteRules } from "./github-gist-site-rules";
import { githubPullRequestSiteRules } from "./github-pull-request-site-rules";
import { granolaSiteRules } from "./granola-site-rules";
import { intuitPrivacySiteRules } from "./intuit-privacy-site-rules";
import { managerDevSiteRules } from "./manager-dev-site-rules";
import { lavcaSiteRules } from "./lavca-site-rules";
import { lessWrongSiteRules } from "./lesswrong-site-rules";
import { linkedinSiteRules } from "./linkedin-site-rules";
import { mediaWikiSiteRules } from "./mediawiki-site-rules";
import { mediumSiteRules } from "./medium-site-rules";
import { quoraSiteRules } from "./quora-site-rules";
import { substackSiteRules } from "./substack-site-rules";
import { theInformationSiteRules } from "./the-information-site-rules";
import { wechatSiteRules } from "./wechat-site-rules";
import { xkcdSiteRules } from "./xkcd-site-rules";

function recordingCrawlFetch(requested: string[]): CrawlFetch {
	return async (url) => {
		requested.push(url);
		return new Response(JSON.stringify({ author_name: "Jack", html: "<blockquote>just setting up</blockquote>" }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
}

describe("initArticleSiteRules", () => {
	it("registers the parse-time rules ahead of the crawl-claiming ones, in a fixed order", () => {
		const { siteRules, crawlClaimingSiteRules } = initArticleSiteRules({
			logInfo: jest.fn(),
			crawlFetch: recordingCrawlFetch([]),
			logError: () => {},
		});

		const youtubeSlot = siteRules[10];
		expect(youtubeSlot.matches({ url: "https://www.youtube.com/watch?v=J3PGI4yqta4", hostname: "www.youtube.com" })).toBe(true);
		expect(youtubeSlot.matches({ url: "https://example.com/watch?v=J3PGI4yqta4", hostname: "example.com" })).toBe(false);
		expect(siteRules).toEqual([
			xkcdSiteRules,
			lavcaSiteRules,
			defensePhotoSiteRules,
			theInformationSiteRules,
			mediumSiteRules,
			linkedinSiteRules,
			mediaWikiSiteRules,
			quoraSiteRules,
			substackSiteRules,
			granolaSiteRules,
			youtubeSlot,
			githubPullRequestSiteRules,
			githubGistSiteRules,
			danaMcNeilSiteRules,
			bugzillaSiteRules,
			intuitPrivacySiteRules,
			managerDevSiteRules,
			furoSiteRules,
			wechatSiteRules,
			lessWrongSiteRules,
			archiveOfOurOwnSiteRules,
			...crawlClaimingSiteRules,
		]);
		expect(crawlClaimingSiteRules).toHaveLength(15);
	});

	it("claims X, Apple News, GitHub PDF, OJS galley, Lumitheca reader, Digital Books preview and Stack Overflow URLs among the crawl-claiming rules", () => {
		const { crawlClaimingSiteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: recordingCrawlFetch([]), logError: () => {} });

		const claimed = (url: string) =>
			crawlClaimingSiteRules.filter((site) => matchingSiteRuleUrl({ site, url }) !== undefined).length;

		expect(claimed("https://x.com/jack/status/20")).toBe(1);
		expect(claimed("https://twitter.com/jack/status/20")).toBe(1);
		expect(claimed("https://apple.news/A123")).toBe(1);
		expect(claimed("https://github.com/sample/docs/blob/main/paper.pdf")).toBe(1);
		expect(claimed("https://journals.example.org/index.php/sample/article/view/37/33")).toBe(1);
		expect(claimed("https://www.gallup.com/analytics/123/sample-report.aspx")).toBe(1);
		expect(claimed("https://ftpartners.com/transactions/sample-deal")).toBe(1);
		expect(claimed("https://journals.example.org/index.php/sample/article/view/37")).toBe(0);
		expect(claimed("https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE&mode=EXAMPLEM")).toBe(1);
		expect(claimed("https://lumitheca.com/books/an-example-book/read")).toBe(0);
		expect(claimed("https://reader.digitalbooks.pro/book/preview/12345/id-001?1700000000000")).toBe(1);
		expect(claimed("https://reader.digitalbooks.pro/book/12345/id-001")).toBe(0);
		expect(claimed("https://investor.mercadolibre.com/open-file?file=aHR0cHM6Ly9maWxlcy5leGFtcGxlLmNvbS9yZXBvcnQucGRm")).toBe(1);
		expect(claimed("https://investor.mercadolibre.com/open-file/pdf?file=aHR0cHM6Ly9maWxlcy5leGFtcGxlLmNvbS9yZXBvcnQucGRm")).toBe(0);
		expect(claimed("https://claude.ai/artifact/InventedArtifactId123")).toBe(1);
		expect(claimed("https://claude.ai/artifact/InventedArtifactId123/edit")).toBe(0);
		expect(claimed("https://stackoverflow.com/questions/42/why")).toBe(1);
		expect(claimed("https://hn.algolia.com/?dateRange=all&page=0&prefix=true&query=typescript&sort=byPopularity&type=story")).toBe(1);
		expect(claimed("https://nvd.nist.gov/vuln/detail/CVE-2099-0001")).toBe(1);
		expect(claimed("https://papr.space/article/0123456789abcdef01234567?page=2")).toBe(1);
		expect(claimed("https://www.msn.com/en-xx/news/world/ar-AAbc123?ocid=share")).toBe(1);
		expect(claimed("https://example.com/story")).toBe(0);
	});

	it("gives the crawl-claiming rules the crawl fetch it was built with", async () => {
		const requested: string[] = [];
		const { crawlClaimingSiteRules } = initArticleSiteRules({
			logInfo: jest.fn(),
			crawlFetch: recordingCrawlFetch(requested),
			logError: () => {},
		});
		const [xTwitter] = crawlClaimingSiteRules;

		const outcome = await xTwitter.onCrawl({ url: "https://x.com/jack/status/20" });

		expect(outcome).toEqual({
			kind: "content",
			html: "<html><head><title>Jack</title></head><body><blockquote>just setting up</blockquote></body></html>",
		});
		expect(requested).toEqual(["https://publish.twitter.com/oembed?url=https%3A%2F%2Fx.com%2Fjack%2Fstatus%2F20"]);
	});
});
