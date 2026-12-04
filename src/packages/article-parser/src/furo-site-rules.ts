import { noExtract, noRecovery, skipCrawl, type SiteRules } from "@packages/site-rules";

export const furoSiteRules = {
	matches: (_params: { url: string; hostname: string }) => true,
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }) => {
		const sphinx = document.querySelector('script[src*="documentation_options"]');
		if (!sphinx || !document.querySelector("article#furo-main-content")) return;
		for (const footer of document.querySelectorAll("footer:has(> .related-pages, > .bottom-of-page)")) footer.remove();
	},
} satisfies SiteRules;
