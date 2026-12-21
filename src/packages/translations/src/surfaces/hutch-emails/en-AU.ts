import type { LocaleOverrides } from "../../message.types";
import type { enUS } from "./en-US";

export const enAU = {
	gmailNewsletterNoticeEmail: {
		single: {
			opening: {
				beforeUnnamed: "Readplace recognises this newsletter in your Gmail: ",
				beforeNamed: "Readplace recognises {name} in your Gmail: ",
			},
		},
		group: {
			introLine: "Readplace recognises {count} newsletters in your Gmail that are ready to connect to your readlists:",
		},
	},
} as const satisfies LocaleOverrides<typeof enUS>;
