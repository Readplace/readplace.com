import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const common = defineSurface({
	purpose: "Words every web surface shares: the names of the client apps that save to Readplace",
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
