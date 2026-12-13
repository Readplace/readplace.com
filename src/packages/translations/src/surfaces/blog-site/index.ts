import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const blogSite = defineSurface({
	purpose: "The blog site's chrome around its posts: index, post layout and navigation (posts themselves are not translated)",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
