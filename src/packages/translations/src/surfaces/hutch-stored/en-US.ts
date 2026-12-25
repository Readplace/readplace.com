export const enUS = {
	audioFailure: {
		unreadable: "Readplace couldn't read this audio file. Upload an MP3, M4A or M4B that plays on your device.",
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
