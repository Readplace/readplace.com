import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const webEmbed = defineSurface({
	purpose: "The embeddable save widget other sites place on their pages",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
