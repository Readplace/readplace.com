import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const inbox = defineSurface({
	purpose: "The inbox site's pages and components",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
