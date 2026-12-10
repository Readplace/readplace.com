export const enUS = {
	popup: {
		search: {
			label: "Filter this readlist page by title or web address",
			noMatches: "No matches on this page",
		},
		list: {
			loading: "Loading your articles…",
		},
		pagination: {
			previous: "Previous page",
			next: "Next page",
		},
		listError: {
			actionFailedBody: "Nothing changed. Try again.",
			loadFailedTitle: "Couldn't load your articles",
			loadFailedBody: "Your saved articles are still there.",
		},
		shortcutHint: {
			save: {
				before: "Save any page with ",
				after: ".",
			},
			saveAll: {
				before: "Save all tabs with ",
				after: ".",
			},
		},
		saveAll: {
			count: {
				sent: "Sent {sent} of {total}",
				capturing: "Sent {sent} of {total} · Capturing {capturing}",
				sending: "Sent {sent} of {total} · Sending {sending}",
			},
			title: {
				saving: "Saving tabs…",
				savingCount: {
					one: "Saving {count} tab…",
					other: "Saving {count} tabs…",
				},
				saved: "Tabs saved",
				signedOut: "Not signed in",
			},
			button: {
				one: "Save {count} tab",
				other: "Save {count} tabs",
			},
			detail: {
				failedUrl: "Couldn't save {url}",
				moreFailed: "And {count} more failed.",
				moreReasons: "… and others",
			},
		},
	},
	notification: {
		bulkSave: {
			failedTitle: "Couldn't save tabs",
			failedMessage: "Something went wrong. Please try again.",
			signedOutTitle: "Not signed in",
			signedOutMessage: "Sign in to Readplace to save your tabs.",
			signInForRest: "Sign in to Readplace to save the rest.",
		},
		settle: {
			signedOutTitle: "Not signed in",
			signedOutMessage: "Sign in to Readplace and run Save all tabs again.",
			someFailedTitle: "Couldn't save some tabs",
			someFailedMessage: "{count} tabs couldn't be saved after retrying.",
			savedTitle: "Tabs saved",
		},
	},
	contextMenu: {
		saveLink: "Save Link to Readplace",
		saveAllTabs: "Save All Tabs to Readplace",
	},
} as const;
