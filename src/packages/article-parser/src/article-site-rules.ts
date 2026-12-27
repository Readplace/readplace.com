import {
	type CrawlFetch,
	initAppleNewsSiteRules,
	initClaudeArtifactSiteRules,
	initDigitalBooksPreviewSiteRules,
	initGitHubPdfSiteRules,
	initFtPartnersTransactionSiteRules,
	initGallupDocumentSiteRules,
	initHnSearchSiteRules,
	initMercadoLibreOpenFileSiteRules,
	initMsnSiteRules,
	initNvdCveSiteRules,
	initLumithecaReaderSiteRules,
	initOjsGalleySiteRules,
	initPaprSiteRules,
	initStackOverflowSiteRules,
	initXTwitterSiteRules,
} from "@packages/crawl-article";
import type { SiteRules } from "@packages/site-rules";
import { archiveOfOurOwnSiteRules } from "./archive-of-our-own-site-rules";
import { bugzillaSiteRules } from "./bugzilla-site-rules";
import { danaMcNeilSiteRules } from "./dana-mcneil-site-rules";
import { defensePhotoSiteRules } from "./defense-photo-site-rules";
import { furoSiteRules } from "./furo-site-rules";
import { githubGistSiteRules } from "./github-gist-site-rules";
import { githubPullRequestSiteRules } from "./github-pull-request-site-rules";
import { granolaSiteRules } from "./granola-site-rules";
import { intuitPrivacySiteRules } from "./intuit-privacy-site-rules";
import { lavcaSiteRules } from "./lavca-site-rules";
import { lessWrongSiteRules } from "./lesswrong-site-rules";
import { linkedinSiteRules } from "./linkedin-site-rules";
import { managerDevSiteRules } from "./manager-dev-site-rules";
import { mediaWikiSiteRules } from "./mediawiki-site-rules";
import { mediumSiteRules } from "./medium-site-rules";
import { quoraSiteRules } from "./quora-site-rules";
import { substackSiteRules } from "./substack-site-rules";
import { theInformationSiteRules } from "./the-information-site-rules";
import { wechatSiteRules } from "./wechat-site-rules";
import { xkcdSiteRules } from "./xkcd-site-rules";
import { initYouTubeSiteRules } from "./youtube-site-rules";

export type ArticleSiteRules = {
	siteRules: readonly SiteRules[];
	crawlClaimingSiteRules: readonly SiteRules[];
};

export function initArticleSiteRules(deps: {
	crawlFetch: CrawlFetch;
	logInfo: (message: string) => void;
	logError: (message: string, error?: Error) => void;
}): ArticleSiteRules {
	const crawlClaimingSiteRules = [
		initXTwitterSiteRules(deps),
		initAppleNewsSiteRules(deps),
		initGitHubPdfSiteRules(deps),
		initOjsGalleySiteRules(deps),
		initLumithecaReaderSiteRules(deps),
		initDigitalBooksPreviewSiteRules(deps),
		initMercadoLibreOpenFileSiteRules(deps),
		initClaudeArtifactSiteRules(deps),
		initGallupDocumentSiteRules(deps),
		initFtPartnersTransactionSiteRules(deps),
		initStackOverflowSiteRules(deps),
		initHnSearchSiteRules(deps),
		initNvdCveSiteRules(deps),
		initPaprSiteRules(deps),
		initMsnSiteRules(deps),
	];
	return {
		siteRules: [xkcdSiteRules, lavcaSiteRules, defensePhotoSiteRules, theInformationSiteRules, mediumSiteRules, linkedinSiteRules, mediaWikiSiteRules, quoraSiteRules, substackSiteRules, granolaSiteRules, initYouTubeSiteRules(deps), githubPullRequestSiteRules, githubGistSiteRules, danaMcNeilSiteRules, bugzillaSiteRules, intuitPrivacySiteRules, managerDevSiteRules, furoSiteRules, wechatSiteRules, lessWrongSiteRules, archiveOfOurOwnSiteRules, ...crawlClaimingSiteRules],
		crawlClaimingSiteRules,
	};
}
