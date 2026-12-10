export const enUS = {
	smartReadlist: {
		title: "Create a Smart Readlist",
		create: "Create a readlist",
		name: "Readlist name",
		preferences: "Set preferences",
		open: "Open Smart Readlist",
		all: "Open All",
		start: "Create a readlist, then make it smart in Preferences.",
		configure: "Open a custom readlist’s Preferences and choose “Make this a Smart Readlist”.",
		file: "Save articles that fit its purpose and Readplace adds them to your Smart Readlist. You can also open the “All” readlist and use Add to file one yourself.",
		progress: "{count}/10 articles saved to Smart Readlists",
		unavailable: "Progress unavailable",
	},
	manage: {
		title: "Bulk Action",
		source: "Sources",
		clear: "Clear all",
		newsletterFrom: "Newsletter from {sender}",
		newslettersFrom: "Newsletters from {count} senders",
		allSenders: "All newsletter senders",
		newsletters: "Newsletters",
		senders: "Newsletter senders",
		selectAllSenders: "Select all",
		sendersSelected: "of {total} selected",
		sender: "Newsletter sender",
		noSenders: "No received newsletters",
		chooseSender: "Choose a sender",
		all: "All sources",
		picked: "Hand Picked",
		bulk: "Bulk import",
		unknown: "Unknown source",
		selection: "Select articles",
		extent: {
			page: "This page",
			all: "All matching articles",
		},
		action: {
			file: "Add to readlist",
			pick: "Add to Hand Picked",
			read: "Mark as read in “All”",
			"read-everywhere": "Mark as read in every readlist",
			remove: "Remove from “All”",
		},
		staleForm: "This form is out of date. Refresh the page and choose the action again.",
		confirmBy: "Confirm by",
		restoreBy: "Restore by",
		retry: "Retry unfinished work",
		preview: "Preview an action",
		confirm: "Confirm",
		readIn: "Mark as read in “{list}”",
		removeFrom: "Remove from “{list}”",
		returnTo: "Back to {list}",
		overlap: "Also hand-picked: {count}. The original emails remain in Inbox.",
		restore: "Restore removed articles",
		refresh: "Refresh progress",
		back: "Back to All",
		count: {
			selected: "Selected",
			completed: "Completed",
			skipped: "Skipped",
			failed: "Failed",
			unfinished: "Unfinished articles",
			restorable: "Restorable",
			restoredCount: "Restored",
		},
		state: {
			preparing: "Preparing selection",
			preview: "Ready to confirm",
			running: "Applying changes",
			completed: "Finished",
			restoring: "Restoring articles",
			restored: "Restore finished",
			failed: "Couldn’t finish",
		},
	},
	handPicked: {
		label: "Hand Picked",
		caption: "Everything you save yourself is added here",
		allCaption: "Every save is here, including newsletter links and imports",
		browse: "Browse All",
		addOlder: "Add older saves from All",
		added: "Added to Hand Picked",
		empty: "No hand-picked articles here yet",
		emptyText: "Saves from the web, browser extensions and mobile apps appear here. You can also add articles from All.",
		remove: "Remove from Hand Picked",
	},
	readlistPicker: {
		filter: {
			label: "Filter readlists",
			noMatch: "No readlists match",
		},
		addSelected: "Add",
		added: {
			one: "Added to {count} readlist",
			other: "Added to {count} readlists",
		},
	},
	readlistAddArticle: {
		trigger: "Upload",
		body: {
			link: "Paste a link.",
			file: "Drop a file: a bookmarks export to review, or a book, audio file, or video to read.",
		},
		fallback: {
			upload: "Upload a file",
		},
	},
	readlistEmpty: {
		nothingSaved: {
			invite: {
				extension: "Save your first article with the {button} button, or use the Readplace browser extension to save it in one click.",
				iphone: "Save your first article with the {button} button, or use the Readplace iPhone app to save it from the share sheet.",
				android: "Save your first article with the {button} button, or use the Readplace Android app to save it from the share sheet.",
				other: "Save your first article with the {button} button, or set up one-tap saving from {surfaces}.",
			},
		},
	},
	readlistSearch: {
		label: "Search this readlist tab by title or site",
		placeholder: "Search by title or site",
		allSources: "Submit to search all sources in this tab by title or site",
		shownFrom: "Results shown from {source}.",
		sourceEmpty: {
			title: "No articles from {source} in {tab}",
			text: "Choose another source in Filters.",
			noSender: "No senders selected",
			noSenderText: "Choose newsletter senders in Filters to see their articles in {tab}.",
		},
		sourceNoMatches: {
			search: "Nothing from {source} in {tab} matches your search.",
			filters: "Nothing from {source} in {tab} matches your filters: ",
			searchAndFilters: "Nothing from {source} in {tab} matches your search and filters: ",
			tail: ". Your filters stay on as you browse until you clear them.",
		},
	},
	readlistOffline: {
		banner: {
			processing: "Some of these articles weren't downloaded with their content. Open them when you're back online to read them.",
			unavailable: "Readplace couldn't get the content of some of these articles, so they can't be read offline.",
		},
	},
	readlistPreferences: {
		save: "Save",
	},
	readlistGmail: {
		enabled: "Enable senders here to receive new issues in Inbox. Your delivery choice controls what is saved to All and {readlist}. Readplace checks linked articles from every enabled sender against all your saved readlist preferences.",
	},
	readlistInboxes: {
		delivery: "Each email stays in your Inbox. Readplace saves its article links to All and checks them against all your saved readlist preferences.",
		locked: {
			note: "Readlist inbox emails are part of a paid plan.",
		},
		create: {
			label: "Name a new custom email",
			placeholder: "e.g. my-newsletter",
			submit: "Create custom email",
			created: "Created the custom email \"{name}\" for this readlist",
			errors: {
				invalidName: "Give the custom email a name using letters, numbers, and hyphens — for example, my-newsletter.",
				nameTaken: "You already have an active custom email with that name. Pick a different one.",
			},
			alerts: {
				limit: {
					title: "Custom email limit reached",
					body: "You've reached the maximum of {max} custom emails. Disable any you no longer need before enabling or creating more.",
				},
				failed: {
					title: "Couldn't create a custom email",
					body: "Try again in a moment.",
				},
			},
		},
	},
	readlistNav: {
		title: "Readlists",
		currentLabel: "Current readlist:",
		more: {
			label: "More readlists",
			count: "({count})",
			close: "Close",
			create: "Create a readlist",
			createSubmit: "Create readlist",
		},
		home: {
			badge: "Home",
			linkLabel: "{title}, Home",
			set: "Set as home readlist",
			saved: "{label} is now your home readlist.",
		},
		pin: {
			pin: "Pin",
			unpin: "Unpin",
			alerts: {
				limit: {
					title: "Pin limit reached",
					body: "You can pin up to {max} readlists. Unpin one before pinning another.",
				},
			},
		},
	},
	readlistMarkStatus: {
		title: "Read status is shared across readlists",
		body: {
			read: "When you mark this article as read, it’s marked as read in every readlist where you’ve saved it.",
			unread: "When you mark this article as unread, it’s marked as unread in every readlist where you’ve saved it.",
		},
		acknowledge: "Got it",
	},
	readlistDelete: {
		label: "Delete from this readlist",
		confirm: {
			title: "Remove this article from this readlist?",
			body: "Removing your last saved copy can permanently delete its highlights and notes. Saving the article again won't restore them.",
			never: "Delete and skip future confirmations",
			neverHelp: "This also skips the question when you delete other articles from a readlist or the reader.",
		},
	},
	readlistSaveLimit: {
		formError: "You've reached today's limit for new saves.",
	},
	readlistSubscription: {
		trialStatus: {
			one: "Trial · {count} day left · then the free plan unless you upgrade",
			other: "Trial · {count} days left · then the free plan unless you upgrade",
		},
		renewalCancelled: {
			before: "Renewal cancelled. You have full access until",
			after: ".",
		},
		free: {
			chip: "Free plan",
			title: "You're on the free plan",
			body: "Your saved articles are all here, and you can keep saving new links within a daily limit. Upgrade for the Inbox, Next read, Past reads, Gmail and no daily limits.",
			dismiss: "Dismiss the free plan banner",
		},
	},
	readlistChoices: {
		info: {
			button: "What are your choices?",
			title: "About your choices",
			body: "Readplace checks article links from your inboxes and enabled Gmail newsletters against this readlist’s saved preferences. Each time you tap Keep or Doesn't fit on an email, Readplace saves your call here. The next time it sorts an issue, the AI reads your 20 newest choices as examples of what you keep and skip. Remove a choice to stop it counting.",
		},
	},
	readlistKeepOffer: {
		withoutCard: "Without a card, your account moves to the free plan when the trial ends and keeps everything you saved.",
	},
	readlistSmart: {
		typeLabel: "Smart Readlist",
		accessibleName: "{name}, Smart Readlist",
		create: {
			toggle: "Make this a Smart Readlist",
			help: "Readplace automatically adds new saves that match this readlist’s purpose.",
			purposeLabel: "Purpose",
			purposePlaceholder: "What should this readlist collect?",
			submit: "Create Smart Readlist",
		},
		convert: {
			title: "Make this a Smart Readlist",
			body: "Readplace will check new saves from all your sources.",
			purposeLabel: "Purpose",
			purposePlaceholder: "What should this readlist collect?",
			submit: "Make this a Smart Readlist",
		},
		toggle: {
			apply: "Update",
		},
		rule: {
			body: "Readplace checks each new save from all your sources against this readlist’s purpose.",
		},
		sources: {
			title: "Sources",
			body: "This readlist checks every new save, including newsletters and Gmail. Manage those sources on their own pages.",
			newsletters: "Newsletters",
			gmail: "Gmail",
		},
		turnOff: {
			title: "Remove purpose",
			body: "This becomes a regular readlist. The articles already in it and their read status stay. Readplace stops checking new saves and emails against it.",
			submit: "Remove purpose",
		},
		paused: {
			title: "Smart matching is paused",
			body: "Smart Readlists are part of a paid plan. Upgrade to match new saves again, or remove the purpose.",
		},
	},
} as const;
