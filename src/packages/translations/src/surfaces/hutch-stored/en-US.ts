export const enUS = {
	audioFailure: {
		processingExhausted: "We couldn't prepare this audio file. Please upload it again.",
		stagedBytesGone: "We couldn't find the file you uploaded. Please upload it again.",
		unreadable: "Readplace couldn't read this audio file. Upload an MP3, M4A or M4B that plays on your device.",
	},
	bookFailure: {
		drmProtected: "This book is protected by DRM, so we can't open it. Upload a DRM-free copy.",
		notAnEpub: "This file isn't an EPUB we can read. Check the file and upload it again.",
		processingExhausted: "We couldn't prepare this book. Please upload it again.",
		stagedBytesGone: "We couldn't find the file you uploaded. Please upload it again.",
		tooLargeForReader: "This book is too large to read or export. Split it into smaller EPUB files and upload each one.",
	},
	gmailDiscovery: {
		paused: "Gmail sender loading paused. Try again to continue.",
		rejected: "Gmail could not load your senders. Try again.",
		reconnectToLoad: "Reconnect Gmail to allow Readplace to load senders.",
		reconnectLinkedAccount: "Reconnect the Gmail account linked to Readplace.",
	},
	gmailFilter: {
		malformedFilter: "malformed filter",
		malformedFilterList: "malformed filter list",
		storedDifferentQuery: "Gmail stored a different query than the one sent ({query})",
		noStoredQuery: "none",
	},
	starterReadlist: {
		label: "Hacker News picks",
	},
	upload: {
		defaultFileName: {
			audio: "Audio upload",
			book: "Book upload",
			video: "Video upload",
		},
	},
} as const;
