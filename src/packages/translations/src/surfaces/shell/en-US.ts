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
		firstDays: "Every new account gets the paid plan for its first {days} days.",
		upgrade:
			"Upgrade for the Inbox, Next read, Past reads, readlist purpose filtering and Gmail, without the free plan's daily limits: {prices}",
	},
} as const;
