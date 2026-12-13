import { defineSurface } from "../../define-surface";
import { enAU } from "./en-AU";
import { enUS } from "./en-US";

export const hutchEmails = defineSurface({
	purpose: "Every email Readplace sends: subjects, paragraphs and calls to action for transactional, digest, export and notice emails",
	defaultMessages: enUS,
	otherLocales: { "en-AU": enAU },
});
