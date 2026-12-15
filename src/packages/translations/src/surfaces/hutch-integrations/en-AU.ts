import type { LocaleOverrides } from "../../message.types";
import type { enUS } from "./en-US";

export const enAU = {
	mcpConnect: {
		setup: {
			chatgpt: {
				steps: {
					s1: "Complete the OAuth sign-in to authorise ChatGPT.",
				},
			},
			gemini: {
				steps: {
					s3: "Complete the browser sign-in to authorise Gemini, then run “/mcp list” to confirm Readplace is connected.",
				},
			},
			claude: {
				steps: {
					s1: "Complete the one-time OAuth sign-in to authorise Claude.",
				},
			},
			perplexity: {
				steps: {
					s3: "Authorise Readplace when you are redirected to the sign-in screen.",
				},
			},
		},
	},
} as const satisfies LocaleOverrides<typeof enUS>;
