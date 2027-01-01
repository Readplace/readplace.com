import { defineSurface } from "../../define-surface";
import { enAU } from "./en-AU";
import { enUS } from "./en-US";

export const shell = defineSurface({
	purpose: "The web shell every Readplace site renders around its pages: navigation, footer, banners, toast, confirm popover, offline indicator, pagination, copy buttons, the account-locked page, pricing, local-time words and the labels of a page's Markdown version",
	defaultMessages: enUS,
	otherLocales: { "en-AU": enAU },
});
