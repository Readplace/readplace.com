export const enUS = {
	oauthConsent: {
		selfRegisteredBody: "Allow {clientName} to read and change your readlists. Its tools can save and open articles, change their read status and organize them into readlists.",
		access: "This app can read your saved newsletter issues, including their text and summaries. It can open a signed-in browser session and use your Readplace inbox to read imported and forwarded messages. Disconnecting Gmail leaves that access in place. Disconnecting the app revokes its tokens, but a browser session it already opened can stay signed in.",
	},
	forgotPassword: {
		sent: {
			limit: "A reset link can be sent to the same address up to {count} times a day. If none arrives, check your spam folder or try again later.",
		},
		ipPausedUnderAnHour: "Reset links from this network are paused. Try again in less than an hour.",
		ipPaused: {
			one: "Reset links from this network are paused. Try again in about {count} hour.",
			other: "Reset links from this network are paused. Try again in about {count} hours.",
		},
	},
	checkoutReturn: {
		notPaid: {
			trial: "Payment wasn't completed, so nothing was charged. Your trial continues until {trialEnd}. You can choose a plan again from your account.",
			noTrial: "Payment wasn't completed, so nothing was charged. You can choose a plan again from your account.",
		},
		paidNotApplied:
			"Your payment went through, but your account didn't update. Don't pay again: your billing history has the receipt, and support@readplace.com will finish updating your plan.",
	},
	signup: {
		allowanceSpent: {
			one: "This network has reached today's limit of {count} new Readplace account. Sign in to an account you already have, or try again tomorrow.",
			other: "This network has reached today's limit of {count} new Readplace accounts. Sign in to an account you already have, or try again tomorrow.",
		},
	},
} as const;
