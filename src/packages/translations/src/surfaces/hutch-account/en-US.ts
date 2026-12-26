export const enUS = {
	account: {
		heading: "Account",
		lede: "Manage your account, billing and preferences.",
		ledeWithoutBilling: "Manage your account and preferences.",
		seoTitle: "Account — Readplace",
		seoDescription: "Manage your account, billing and preferences.",
		profile: {
			heading: "Profile",
			edit: "Edit",
			editTarget: "profile",
		},
		appearance: {
			heading: "Appearance",
			theme: {
				title: "Theme",
				description: "Choose how Readplace looks. Auto follows your device's light or dark setting.",
			},
			options: {
				system: "Auto",
				light: "Light",
				dark: "Dark",
			},
		},
		language: {
			heading: "Language",
			label: "Language and spelling",
			description: "Choose how Readplace spells its pages and emails.",
			system: "System Settings",
			optionLabel: "{flag} {country} ({tag})",
			countries: {
				unitedStates: "United States",
				australia: "Australia",
			},
			apply: "Apply",
			saved: "Language saved",
		},
		data: {
			heading: "Your data",
			export: {
				title: "Export your data",
				description: "Download a list of your saved articles and reading history.",
				action: "Export data",
			},
			import: {
				title: "Import your links",
				description: "Paste a page link or upload a bookmarks file.",
				action: "Import links",
			},
		},
		danger: {
			heading: "Danger zone",
			title: "Delete your account",
			description:
				"Permanently delete your account and every saved article. This can't be undone. The privacy page lists the records Readplace keeps.",
			action: "Delete account",
			confirmNotice: 'Your account was not deleted. Type "{phrase}" exactly to confirm.',
			confirmTitle: "Type the phrase exactly: {phrase}",
			dialog: {
				title: "Delete your account?",
				body: "This deletes your account and every saved article. It can't be undone. The privacy page lists the records Readplace keeps.",
				cancel: "Cancel",
			},
		},
	},
	accountProfile: {
		nameLabel: "Name",
		dialog: {
			title: "Edit profile",
			body: "Your name replaces your email in the header. Leave it blank to show your email instead.",
		},
		cancel: "Cancel",
		save: "Save",
	},
	accountSecurity: {
		heading: "Security",
		password: {
			title: "Password",
			change: "Change password",
			updatedBefore: "Last updated",
			updatedAfter: ".",
		},
		changed: {
			title: "Password changed",
			message: "Other browsers were signed out and your other connected apps were disconnected.",
		},
	},
	accountPassword: {
		currentIncorrect: "Current password is incorrect",
		tooManyAttempts: "Too many attempts — try again later",
	},
	accountDanger: {
		confirmLabel: 'Type "{phrase}" to confirm',
	},
	accountInvoices: {
		seoTitle: "Invoices — Readplace",
		seoDescription: "Your paid Readplace invoices.",
		loadFailed: "Couldn't load your invoices. Refresh the page to try again.",
		back: "Account",
		title: "Invoices",
		viewInvoice: "View invoice",
		empty: {
			title: "No invoices yet",
			body: "Your invoices appear here after your first payment.",
		},
		pagination: {
			label: "Pagination",
			newer: "Newer",
			older: "Older",
		},
	},
	accountKindle: {
		heading: "Send to Kindle",
		address: {
			title: "Your Send to Kindle address",
			description: "Readplace emails an article's EPUB to this address when you press Send to Kindle.",
			none: "No address added yet.",
			label: "Send to Kindle address",
			placeholder: "name@kindle.com",
			save: "Save address",
			remove: "Remove address",
			invalid: "Use your Send to Kindle address, which ends in @kindle.com or @free.kindle.com",
			saved: "Send to Kindle address saved",
			removed: "Send to Kindle address removed",
		},
		approve: {
			title: "Approve Readplace on Amazon",
			intro: "Amazon delivers documents only from addresses on your Approved Personal Document Email List. Add {sender} to it once:",
			steps: {
				open: "On Amazon, open Manage Your Content and Devices.",
				preferences: "Under Preferences, scroll down to Personal Document Settings.",
				approvedList: "Under Approved Personal Document Email List, choose Add a new e-mail address.",
				add: "Enter {sender} and choose Add Address.",
			},
			helpBefore: "Amazon explains the list on",
			helpLink: "its help page",
			helpAfter: ".",
			cannotSee:
				"Readplace cannot see whether Amazon accepted a document. If a book does not arrive, the sender is not yet approved or the address is wrong.",
		},
	},
	connectedApps: {
		heading: "Connected apps",
		disconnect: "Disconnect",
		cancel: "Cancel",
		signedIn: "Signed in",
		browserOnOs: "{browser} on {os}",
		disconnectTitle: "Disconnect {app}?",
		connectedFromComputer: "Connected from an app on your computer.",
		connectedFromHost: "Connected from {host}.",
		unknownAssistant: "AI assistant",
		builtIn: {
			firefox: { title: "Firefox extension", description: "Save any page to Readplace with one click." },
			chrome: { title: "Chrome extension", description: "Save any page to Readplace with one click." },
			iphone: { title: "iPhone app", description: "Save from any iPhone browser through the share sheet." },
			android: { title: "Android app", description: "Save from any Android browser through the share sheet." },
			obsidian: { title: "Obsidian plugin", description: "Syncs the articles you save into your Obsidian vault as notes." },
		},
		disconnectBody: {
			assistant:
				"Its Readplace connection stops working until you connect it again. Readplace pages opened inside the app may stay signed in. Change your Readplace password to sign them out. Your saved articles stay in your library.",
			contentCapture: "It can't save to Readplace until you sign in to it again. Your saved articles stay in your library.",
			notesSync:
				"It stops syncing your articles into Obsidian until you sign in to it again. Your saved articles stay in your library, and the notes already in your vault stay where they are.",
		},
		empty: {
			title: "No apps connected yet",
			description: "Install {alternatives}, or connect an AI assistant, and it shows up here.",
			seeWaysToSave: "See ways to save",
		},
		summary: {
			title: { one: "{count} app connected", other: "{count} apps connected" },
			description: "Extensions, apps and AI assistants that can reach your Readplace account.",
		},
	},
	billing: {
		freeChip: "Free plan",
		addCard: "Add a card",
		saveCard: "Save card",
		cancelAddCard: "Cancel",
		refreshNotice: "Refresh the page to see the update.",
		history: {
			title: "Billing history",
			description: "View and download your past invoices.",
		},
		sectionHeading: "Subscription & billing",
		sectionHeadingWithoutBilling: "Subscription",
		planFallbackTitle: "Subscription",
		trialTitle: "Free trial",
		founding: {
			title: "Founding member",
			status: "Free for life.",
		},
		actions: {
			cancel: "Cancel subscription",
			cancelling: "Cancelling…",
			reactivate: "Reactivate subscription",
			manage: "Manage subscription",
			updatePayment: "Update payment method",
			viewInvoices: "View invoices",
			done: "Done",
		},
		chips: {
			active: "Active",
			cancelled: "Cancelled",
			primaryCard: "Primary",
		},
		manageBody:
			"Cancelling stops your next payment. You keep full access until the end of the period you've paid for.",
		cancellingNotice: "Cancellation in progress.",
		cancellingStalledNotice: "Cancellation is taking longer than usual. Refresh to check.",
		cardNotices: {
			cardLimit: "You can save up to 3 cards. Remove a backup before adding another.",
			cannotRemovePrimary: "Your primary card can't be removed. Promote a backup to primary first, then remove it.",
			addCardFailed: "We couldn't start adding a card just now. Please try again.",
			cardSetupFailed: "We couldn't verify your new card, so it wasn't saved. Please try adding it again.",
			cardSetupUnverified:
				"We couldn't verify your new card just now. Refresh to check your saved cards, then try again.",
		},
		cardForm: {
			saveFailed: "We couldn't save your card. Please try again.",
			loadFailed:
				"We couldn't load the secure card form. Check your connection or ad blocker, then reload to try again.",
		},
		cardsLoadFailed: "Couldn't load your saved cards. Refresh the page to try again.",
		cardLimitHint: "You've reached the 3-card limit. Remove a backup to add a different card.",
		backupCardHint: "A new card is added as a backup. Make it primary to pay with it from your next payment.",
		noCard: {
			title: "No card on file",
			line: "Add a card to keep your plan running.",
		},
		noPrimaryCard: {
			title: "No primary card",
			line: "Make one of your saved cards primary to keep your plan running.",
		},
		cardActions: {
			makePrimary: "Make primary",
			remove: "Remove",
		},
		cardExpiry: "Expires {expiry}",
		unknownCardBrand: { tile: "CARD", name: "Card" },
		statusNote: {
			trial: "When it ends, your account moves to the free plan: you keep every article you saved and can save up to {limit} new links a day.",
			cancellationScheduled:
				"After that, your account moves to the free plan: you keep every article you saved and can save up to {limit} new links a day.",
			free: "You keep every article you saved and can save up to {limit} new links a day.",
		},
		renewalCancelled: {
			lead: "Renewal cancelled. You have full access until ",
			tail: ".",
		},
		trialEnds: {
			lead: "Your free trial ends on ",
			tail: { one: " — {count} day left.", other: " — {count} days left." },
		},
		nextCharge: {
			lead: "Next payment on ",
			tail: " — {amount}.",
		},
		errors: {
			paidNotApplied: {
				title: "Your payment went through, but your account didn't update",
				before:
					"Your billing history has the receipt. Don't pay again: email",
				after: " and we'll finish updating your plan.",
			},
			reactivateFailed: {
				title: "We couldn't resume your subscription",
				before:
					"Nothing was charged and your access hasn't changed. Try again from your account, and if it keeps happening email",
				after: ".",
			},
			subscribeFailed: {
				title: "We couldn't start your subscription",
				before:
					"Something went wrong on the way to the checkout and nothing was charged. Try again, and if it keeps happening email",
				after: ".",
			},
		},
	},
	plans: {
		heading: "Choose a plan",
		seoTitle: "Choose a plan — Readplace",
		seoDescription: "Choose a Readplace plan.",
		termsNote: {
			chargeToday: "You pay today, when you complete the purchase.",
			cardOnFile: "Choosing a plan charges your card on file today.",
		},
	},
	subscribePlans: {
		title: "Choose your plan",
		body: "Get full access to Readplace. Cancel anytime. {savesStay}",
		cadence: "/month",
		cancel: "Cancel",
		submit: "Upgrade now",
	},
	priceStatement: {
		renewalPrices: "{yearlyPeriod} ({yearlyMonthly} a month, billed yearly) or {monthlyPeriod}.",
		savesStay: "Your saves stay readable and exportable, even if you stop paying.",
	},
	ageLock: {
		paused: {
			seoTitle: "Account paused — Readplace",
			seoDescription: "This Readplace account is paused.",
			title: "This account is paused",
			body: "The Readplace app reported that the person using this account is under 13, and Readplace is for people 13 and over. The account's email address has a link to unlock it. Unless it is unlocked within 30 days of the pause, the account and its data are deleted.",
			export: "Export your data",
			deleteLabel: "To delete the account now, type: {phrase}",
			deleteSubmit: "Delete the account",
			logout: "Sign out",
		},
		unlock: {
			seoTitle: "Unlock your account — Readplace",
			seoDescription: "Confirm that this Readplace account belongs to someone 13 or over.",
			title: "Unlock your account",
			body: "Confirm that this is your account and that you are 13 or over. The account is then unlocked and will not be deleted.",
			confirm: "This is my account and I am 13 or over",
			doneTitle: "Your account is unlocked",
			doneBody: "Sign in again to keep reading.",
			doneLogin: "Sign in",
			invalidTitle: "This link no longer works",
			invalidBody: "It was already used, it has expired, or the account was deleted.",
		},
	},
	accountNotIncluded: {
		heading: "Not included in your plan",
		body: "This isn't included in your plan. Your readlists and saved articles haven't changed.",
		seoTitle: "Not included in your plan — Readplace",
	},
} as const;
