import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const shell = defineSurface({
	purpose: "The web shell every Readplace site renders around its pages: navigation, footer, banners, toast, confirm popover, offline indicator, pagination, copy buttons, the account-locked page, the choice of what an email saves, pricing, local-time words and the labels of a page's Markdown version",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
