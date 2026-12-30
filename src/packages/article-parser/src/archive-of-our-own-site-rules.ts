import { noExtract, noRecovery, skipCrawl, type SiteRules } from "@packages/site-rules";

const PAGE_CONTAINER = "#outer";
const TERMS_PROMPT = "#tos_prompt";

export const archiveOfOurOwnSiteRules = {
	matches: ({ hostname }) => hostname === "archiveofourown.org",
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }) => {
		const page = document.querySelector<HTMLElement>(PAGE_CONTAINER);
		if (page === null) return;
		page.removeAttribute("aria-hidden");
		page.style.removeProperty("visibility");
		document.querySelector(TERMS_PROMPT)?.remove();
	},
} satisfies SiteRules;
