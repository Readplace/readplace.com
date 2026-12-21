import { defineSurface } from "../../define-surface";
import { enAU } from "./en-AU";
import { enUS } from "./en-US";

export const hutchAuth = defineSurface({
	purpose: "Readplace sign-in: login, signup, password reset and change, OAuth consent, onboarding and the messages the auth middleware shows",
	defaultMessages: enUS,
	otherLocales: { "en-AU": enAU },
});
