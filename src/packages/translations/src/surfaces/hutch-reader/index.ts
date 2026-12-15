import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const hutchReader = defineSurface({
	purpose: "Reading an article: the view and reader pages, save page, article-body slots, the offline reader and EPUB front matter",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
