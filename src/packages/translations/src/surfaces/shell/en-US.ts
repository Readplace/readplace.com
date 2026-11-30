export const enUS = {
	accountLocked: {
		title: "Your account is locked",
		lede: {
			before: "Your email was never verified within 7 days of signing up, so your account is locked. Email",
			after: "and I'll restore your access.",
		},
		signOut: "Sign out",
		seo: {
			title: "Account locked — Readplace",
			description: "This Readplace account is locked pending email verification.",
		},
	},
	notFound: {
		seo: {
			title: "Page Not Found — Readplace",
			description: "The page you are looking for does not exist.",
		},
		title: "Page not found",
		text: "The page you are looking for does not exist or has been moved.",
		action: "Go to homepage",
	},
	popover: {
		close: "Close",
		cancel: "Cancel",
	},
	pricing: {
		freePlan: "Free to use, with no card: save new links within daily limits and read everything you save.",
		firstDays: "Every new account gets the paid plan for its first {days} days. If you do nothing, it then moves to the free plan.",
		upgrade:
			"Upgrade for the Inbox, Next read, Past reads, readlist purpose filtering and Gmail, without the free plan's daily limits: {prices} You pay when you complete the purchase.",
		trialChoice:
			"The first {days} days include the paid plan, with no card. Do nothing and your account moves to the free plan. Upgrade and you pay when you complete the purchase: {prices}",
		dueToday: {
			monthly: "{amount} today. Renews at {renewal} a month until you cancel.",
			yearly: "{amount} today. Renews at {renewal} a year until you cancel.",
			triennial: "{amount} today. Renews at {renewal} every 3 years until you cancel.",
		},
		dueTodayFirstPeriod: {
			monthly: "{amount} today for your first month. Renews at {renewal} a month until you cancel.",
			yearly: "{amount} today for your first year. Renews at {renewal} a year until you cancel.",
			triennial: "{amount} today for your first 3 years. Renews at {renewal} every 3 years until you cancel.",
		},
	},
} as const;
