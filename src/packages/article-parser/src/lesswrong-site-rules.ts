import { noExtract, noRecovery, skipCrawl, type SiteRules } from "@packages/site-rules";

const HIDDEN_WIKI_EDIT_FORM = ".LWTagPage-unselectedEditForm";

export const lessWrongSiteRules = {
	matches: (_params: { url: string; hostname: string }) => true,
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }) => {
		for (const form of document.querySelectorAll(HIDDEN_WIKI_EDIT_FORM)) form.remove();
	},
} satisfies SiteRules;
