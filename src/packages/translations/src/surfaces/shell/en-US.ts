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
	emailDeliveryChoice: {
		whatToSave: "What to save",
		option: {
			issue: "The issue itself",
			links: "The articles it links to",
			both: "Both",
		},
		description: {
			issue: "Each issue is saved as one article to All and the destinations you choose, and checked against your saved readlist preferences. Its links are not checked.",
			links: "Each linked article is saved to All and checked against your saved readlist preferences. The issue stays in Inbox.",
			both: "The issue is saved to All and the destinations you choose. Each linked article is also saved to All. Both are checked against your saved readlist preferences.",
		},
		row: {
			issue: "Saves each issue",
			links: "Saves the linked articles",
			both: "Saves each issue and its linked articles",
		},
	},
	popover: {
		close: "Close",
		cancel: "Cancel",
	},
	nav: {
		main: "Main",
		toggle: "Toggle navigation",
		groups: {
			library: "Library",
			account: "Account",
		},
		items: {
			readlist: "Readlist",
			import: "Import Links",
			inbox: "Newsletters",
			integrations: "Connectors",
			account: "Account",
			blog: "Blog",
			privacy: "Privacy",
			terms: "Terms",
			logout: "Sign out",
			install: "Install",
			features: "Features",
			login: "Log in",
		},
		userMenu: {
			anonymousName: "Account",
			anonymousAriaLabel: "Account menu",
			ariaLabelForEmail: "Account menu for {email}",
			ariaLabelForNamedUser: "Account menu for {name} ({email})",
		},
	},
	footer: {
		blog: "Blog",
		upload: "Upload a book",
		privacy: "Privacy",
		terms: "Terms",
		copyright: "© {year} Readplace. Made in Australia.",
	},
	offlineBanner: {
		message: "Your internet is not working, your reading is offline. Readplace is read-only until you're back online.",
		backOnline: "Back online",
	},
	newerVersionBanner: {
		message: "There's a newer version of this article reader, want to refresh?",
		refresh: "Refresh",
	},
	changelogBanner: {
		learnMore: "Learn more",
		dismiss: "Dismiss changelog banner",
	},
	verifyBanner: {
		locked: {
			before: "Your account is locked. Email",
			after: "to restore access.",
		},
		countingDown: {
			one: "Please verify your email within {count} day to keep your account active. Check your inbox or spam folder.",
			other: "Please verify your email within {count} days to keep your account active. Check your inbox or spam folder.",
		},
		pending: "Please verify your email. Check your inbox or spam folder.",
	},
	extensionSuggestionBanner: {
		dismiss: "Dismiss extension suggestion",
		installed:
			"Some sites don’t allow Readplace to save the full article. Open the page and save it again with the Readplace extension to capture the whole page.",
		notInstalled: "Some sites don’t allow Readplace to save the full article. Use {clients} to save the complete page.",
		cta: "See ways to save",
	},
	tldrDisclosure: {
		heading: "Summary",
		more: "view more …",
	},
	tldrCallout: {
		title: "Summary (TL;DR)",
	},
	pricing: {
		featuredBadge: "Most popular",
		upgradeCta: "Upgrade",
		freePlan: "Free to use, with no card: save new links within daily limits and read everything you save.",
		firstDays: "Every new account gets the paid plan, all but Gmail, for its first {days} days. If you do nothing, it then moves to the free plan.",
		upgrade:
			"Upgrade for the Inbox, Next read, Past reads, readlist purpose filtering and Gmail, without the free plan's daily limits: {prices} You pay when you complete the purchase.",
		trialChoice:
			"The first {days} days include the paid plan, all but Gmail, with no card. Do nothing and your account moves to the free plan. Upgrade and you pay when you complete the purchase: {prices}",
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
		planName: { monthly: "Monthly", yearly: "Yearly", triennial: "Every 3 years" },
		summaryName: { monthly: "Monthly plan", yearly: "Yearly plan", triennial: "3-year plan" },
		periodDisplay: {
			monthly: "{amount} a month",
			yearly: "{amount} a year",
			triennial: "{amount} every 3 years",
		},
		periodDisplayFirstPeriod: {
			monthly: "{amount} for the first month, then {renewal} a month",
			yearly: "{amount} for the first year, then {renewal} a year",
			triennial: "{amount} for the first 3 years, then {renewal} every 3 years",
		},
		billedNote: {
			monthly: "{amount} billed monthly",
			yearly: "{amount} billed once a year",
			triennial: "{amount} billed once every 3 years",
		},
		billedNoteFirstPeriod: {
			monthly: "{amount} for the first month, then {renewal} billed monthly",
			yearly: "{amount} for the first year, then {renewal} billed once a year",
			triennial: "{amount} for the first 3 years, then {renewal} billed once every 3 years",
		},
		cadenceDisplay: {
			monthly: "{amount}/month",
			yearly: "{amount}/year",
			triennial: "{amount} every 3 years",
		},
		cadenceDisplayFirstPeriod: {
			monthly: "{amount} for the first month, then {renewal}/month",
			yearly: "{amount} for the first year, then {renewal}/year",
			triennial: "{amount} for the first 3 years, then {renewal} every 3 years",
		},
	},
	localTime: {
		phrase: {
			justNow: "just now",
			minute: { one: "{count} minute ago", other: "{count} minutes ago" },
			hour: { one: "{count} hour ago", other: "{count} hours ago" },
			day: { one: "{count} day ago", other: "{count} days ago" },
			week: { one: "{count} week ago", other: "{count} weeks ago" },
			month: { one: "{count} month ago", other: "{count} months ago" },
			year: { one: "{count} year ago", other: "{count} years ago" },
		},
	},
	markdownFrontmatter: {
		author: "Author: {author}",
		date: "Date: {date}",
		canonical: "Canonical: {url}",
	},
	clipboardCopy: {
		copied: "Copied",
		failed: "Press Ctrl+C",
	},
} as const;
