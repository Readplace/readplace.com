import type { LocaleOverrides } from "../../message.types";
import type { enUS } from "./en-US";

export const enAU = {
	oauthConsent: {
		selfRegisteredNotice: {
			between: " registered itself with Readplace and will send your authorisation to ",
		},
		selfRegisteredBody: "Allow {clientName} to read and change your readlists. Its tools can save and open articles, change their read status and organise them into readlists.",
		consentRequired: "Reopen the authorisation page and choose Allow access to connect this app.",
	},
	oauthComplete: {
		title: "Authorisation Complete",
		seo: {
			title: "Authorisation Complete — Readplace",
			description: "OAuth authorisation is complete.",
		},
	},
} as const satisfies LocaleOverrides<typeof enUS>;
