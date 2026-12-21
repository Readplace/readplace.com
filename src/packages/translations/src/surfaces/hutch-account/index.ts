import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const hutchAccount = defineSurface({
	purpose: "The account pages: profile, plans, billing, sessions and account deletion",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
