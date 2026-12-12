export const enUS = {
	popup: {
		login: {
			visitHome: "Visit Readplace",
			signIn: "Sign in to Readplace",
			failedTitle: "Couldn’t sign in",
			failedBody: "You’re still signed out. Try again.",
		},
		search: {
			label: "Filter this readlist page by title or web address",
			noMatches: "No matches on this page",
		},
		list: {
			loading: "Loading your articles…",
			signOut: "Sign out",
			emptyTitle: "No unread articles",
			emptyBody: "You’re all caught up. Save a new article or open some tabs to add them to your readlist.",
		},
		pagination: {
			label: "Pagination",
			previous: "Previous page",
			next: "Next page",
		},
		listError: {
			actionFailedBody: "Nothing changed. Try again.",
			actionFailedTitle: "Couldn't {action}",
			loadFailedTitle: "Couldn't load your articles",
			loadFailedBody: "Your saved articles are still there.",
			retry: "Try again",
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
		save: {
			saving: "Saving…",
			failedTitle: "Couldn’t save this page",
			failedBody: "Nothing was saved.",
			retry: "Try again",
		},
		saveAll: {
			failureBody: "Some tabs may have saved. Check your readlist before trying again.",
			backgroundHint: "Saving continues if you close this popup. You’ll get a notification when it’s done.",
			continueInBackground: "Continue in background",
			viewAll: "View All",
			buttonTitle: "Save all tabs in this window",
			buttonUncounted: "Save tabs",
			buttonTail: " in this window",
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
			summary: {
				saved: "Saved {count}",
				alreadySaved: "Already in readlist {count}",
				skipped: "Skipped {count}",
				failed: "Failed {count}",
				queued: "Queued {count}",
				retrying: "Retrying {count}",
			},
			tooBig: {
				message: "Some pages were too large to capture in full (saved as links): {pages}",
				page: "{url} ({mb} MB)",
			},
			detail: {
				failedUrl: "Couldn't save {url}",
				moreFailed: "And {count} more failed.",
				moreReasons: "… and others",
			},
		},
		relativeTime: {
			justNow: "just now",
			minutes: "{count}m ago",
			hours: "{count}h ago",
			days: "{count}d ago",
			months: "{count}mo ago",
			years: "{count}y ago",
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
			savedMessage: "Saved {saved} after retrying",
			savedRetryingMessage: "Saved {saved} after retrying · Retrying {retrying}",
		},
	},
	contextMenu: {
		saveLink: "Save Link to Readplace",
		saveAllTabs: "Save All Tabs to Readplace",
	},
} as const;
