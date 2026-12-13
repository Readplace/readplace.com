import { defineSurface } from "../../define-surface";
import { enUS } from "./en-US";

export const hutchApi = defineSurface({
	purpose: "What the API hands a client to render: Siren action and link titles, message bodies, API error messages and the slogans the apps' sign-in screens rotate through; a client skips an action with no title, so none may be empty",
	nonEmpty: true,
	defaultMessages: enUS,
	otherLocales: { "en-AU": {} },
});
