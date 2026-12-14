export const enUS = {
	saveLimit: {
		daily: "You've reached today's limit for new saves. Links you already saved still open.",
		ocrPages: "You've used today's PDF page allowance. Try again tomorrow, or upgrade for no daily limit.",
	},
	rateLimit: {
		network: "Too many requests from your network. Please try again later.",
	},
	paidFeature: {
		refused: "This feature isn't on the free plan.",
	},
	ageAccess: {
		refusedUnder13: "Readplace is for people 13 and over.",
		refusedParentalApproval: "A parent or guardian needs to approve Readplace in the app store before you can use it.",
		accountPaused: "This account is paused. Check its email for how to unlock it.",
	},
	ocrPagesHeld: {
		warning: "This PDF has {pages} pages, more than are left in today's allowance.",
	},
	homeReadlist: {
		setAction: "Set {label} as home",
	},
	readlistDestination: {
		preferences: "Preferences",
		integrations: "Connectors",
		createReadlist: "Create a readlist with a purpose",
	},
	handPickedHint: {
		text: "Saves from the web, browser extensions and mobile apps appear here. To add another article, use “Add to readlist” on the web.",
		link: "Open All on the web",
	},
	findArticles: {
		search: "Search articles or sources",
		readingTime: "Reading time",
		savedDate: "Saved date",
		time: {
			under5: "Under 5 min",
			from5To10: "5–10 min",
			from10To20: "10–20 min",
			over20: "20+ min",
		},
		saved: {
			today: "Today",
			week: "This week",
			month: "This month",
			older: "Older",
		},
		noMatches: "No matching articles",
		clearSearch: "Clear search",
		clearFilters: "Clear filters",
		clearAll: "Clear search and filters",
	},
	article: {
		read: "Read",
		markRead: "Mark as read",
		markUnread: "Mark as unread",
	},
	saveResult: {
		saved: "Article saved",
		savedToReadingList: "Saved to your reading list",
		savedTo: "Saved to {readlists}",
		alreadySaved: "Already saved",
		bumped: "Bumped to the top of the list",
		viewReadlist: "View Readlist",
	},
	saveNotice: {
		inProgress: "Don't close this — it's still saving.",
		queued: "This link is queued while Readplace finds the original article.",
	},
	collection: {
		account: "Account",
		howToAddLinks: "How to add links",
		saveLink: "Save a link",
		saveFile: "Save a file",
		search: "Search",
	},
	accountLocked: {
		lead: "Your account is locked because your email was never verified. Email ",
		tail: " to restore access.",
	},
	saveError: {
		failed: "Could not save article",
		originalUnresolved: "The original article could not be resolved. Try saving the original link.",
		notAPdf: "Uploaded bytes do not look like a PDF (missing %PDF- magic header)",
		tooManyTabs: "Too many tabs to save in one request (max {max})",
		tabsTooLarge: "Captured tab content was too large to upload in one request (over {limit})",
		contentTooLarge: "Content upload exceeded {limit}",
		captureNotAllowed: "This link isn't an article, so the page capture wasn't kept",
		uploadAttemptInvalid: "The upload attempt is missing or invalid; please re-upload",
		uploadNotFound: "No uploaded content found for this URL",
		uploadExpired: "The uploaded content has expired; please re-upload",
	},
	urlRejected: {
		malformedUrl: "Please enter a valid URL",
		unsupportedScheme: "Only http and https URLs can be saved",
		privateNetwork: "Private-network and loopback addresses can't be saved",
		privateItem: "Private upload links can't be saved",
	},
	slogans: {
		dependablePlace: "A warm, dependable place for your reading list.",
		pasteALink: "Paste a link. Read it clean.",
		withoutTheNoise: "Your reading list, without the noise.",
		readingUniverse: "Your reading universe. Here.",
		readWhatMatters: "Read what matters",
		itJustWorksQuote: "It just works. - Matthew Motz",
	},
} as const;
