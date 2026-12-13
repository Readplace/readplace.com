import { defineSurface } from "../../define-surface";
import { enAU } from "./en-AU";
import { enUS } from "./en-US";

export const hutchIntegrations = defineSurface({
	purpose: "Getting links in and out: the import review, export, install pages, Gmail newsletters, the MCP connect page and the developers page",
	defaultMessages: enUS,
	otherLocales: { "en-AU": enAU },
});
