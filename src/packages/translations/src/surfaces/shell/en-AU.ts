import type { LocaleOverrides } from "../../message.types";
import type { enUS } from "./en-US";

export const enAU = {
	localeChoice: {
		ownName: "English (Australia)",
	},
} as const satisfies LocaleOverrides<typeof enUS>;
