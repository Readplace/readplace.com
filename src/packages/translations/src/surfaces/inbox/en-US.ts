export const enUS = {
	senderFilter: { label: "Sender", filter: "Filter senders", all: "All senders", unavailable: "No received issues from this sender" },
	emailDetail: {
		savesHeld: {
			readlist: "No articles were saved to {label}: saving from the Inbox is part of a paid plan.",
			issue: "This issue wasn't saved: saving from the Inbox is part of a paid plan.",
			links: "No links from this email were saved: saving from the Inbox is part of a paid plan.",
		},
		issueSaved: "Saved this issue to {readlists}.",
		paidPlanLocked: "Saving links from the Inbox is part of a paid plan.",
		readlistLine: {
			failed: "Couldn't choose articles for {label}. Its links were saved to All. Use Keep in {label} on any article you want there.",
			choosing: "Choosing articles for {label}…",
			stillChoosing: "Still choosing articles for {label}. Reload later to see the result.",
			savedDropped: {
				one: "{count} article saved to {label}; {dropped} didn't fit.",
				other: "{count} articles saved to {label}; {dropped} didn't fit.",
			},
			noneFit: "Nothing in this issue fit {label}.",
			allFit: "All {total} also fit {label}.",
			someFit: "{fit} of {total} also fit {label}.",
			showFit: "Show the {count} that fit",
			showRest: "Show the {count} that didn't",
		},
		back: "Inbox",
		appBack: "Back",
		recipient: {
			title: "Sent to {recipient}",
			label: "to {recipient}",
		},
		tabs: {
			ariaLabel: "Email views",
			view: "View",
			articles: "Extracted Articles",
			excluded: "Skipped",
		},
		seo: {
			title: "Email — Readplace",
			description: "A newsletter forwarded to your Readplace inbox.",
		},
		viewPanel: { iframeTitle: "Email content" },
		articles: { showMore: "Show {count} more" },
		emptyStates: {
			noLinks: "No links found in this email",
			allSkipped: {
				title: "Every link in this email was skipped",
				body: "See the Skipped tab.",
			},
			nothingSkipped: "Nothing was skipped in this email",
		},
		extracting: "Looking for links…",
		staleAlert: {
			title: "Couldn't scan this email for links",
			body: "The original message is still on the View tab.",
		},
		skippedNote: "These looked like unsubscribe, ad, or menu links — not articles — so they weren't fetched or added.",
		savedToAll: "Saved to All.",
		unavailable: {
			title: "Couldn't display this email",
			body: "The original email is preserved.",
		},
		toast: {
			saved: "Adding to All…",
			feedback: "Thanks — your report was logged",
			fitKeep: "Adding to {label}…",
			fitDrop: "Removed from {label}",
			undo: "Undo",
		},
		truncated: "Showing the first {count} links found in this email.",
		countLabel: {
			articles: {
				one: "{count} Extracted Article",
				other: "{count} Extracted Articles",
			},
			excluded: "{count} Skipped",
		},
	},
	excludedLink: {
		reason: {
			paidPlan: "Not checked: email triage is part of a paid plan.",
			listUnsubscribe: "Unsubscribe link",
			actionLink: "Unsubscribe or account link",
			notAnArticle: "Not an article",
			ad: "Advertisement",
			menu: "Site navigation",
			subscription: "Subscription management",
			socialHost: "Social link — not saved automatically",
			repeatedLink: "Same page as another link in this email",
		},
		save: {
			label: "Save as article",
			ariaLabel: "Save as article: {url}",
		},
		moved: {
			notice: "Saved as article.",
			link: "View in Articles",
		},
	},
	inboxDelivery: {
		emails: "Newsletters sent to your custom emails or forwarded from enabled Gmail senders appear here. Your choice for each custom email or Gmail sender controls whether Readplace saves the issue itself, every article link or both. It checks what it saves against your saved readlist preferences.",
		addresses: "Subscribe with one of these custom emails or forward an issue to it. The issue stays in Inbox. Your choice for each custom email controls whether Readplace saves the issue itself, every article link or both to All. It checks what it saves against your saved readlist preferences.",
	},
	customEmails: {
		notIncluded: {
			title: "Custom emails aren't included in your plan",
		},
		paidPlanLocked: {
			title: "Custom emails are part of a paid plan",
			body: "Emails already sent to your custom emails stay in your Inbox, but nothing from them is saved to All on the free plan.",
			link: "See plans",
		},
		page: {
			seo: {
				title: "From My Custom Emails — Readplace",
				description: "Your custom emails for forwarding newsletters to Readplace.",
			},
			title: "From My Custom Emails",
			back: {
				inbox: "Inbox",
				newsletters: "Connectors",
			},
			steps: {
				title: "How it works",
				create: "Create a custom email and copy it.",
				forward: "In your email app, forward a newsletter (or set up forwarding) to it.",
				confirm: "If a newsletter sends a confirmation email, open it in Inbox and click its confirm link on the View tab.",
				showUp: {
					before: "New issues show up in your",
					link: "Inbox",
					after: "automatically.",
				},
			},
			create: {
				label: "Name this custom email",
				placeholder: "e.g. my-newsletter",
				submit: "Create custom email",
			},
			empty: {
				title: "You don't have a custom email yet",
				body: "Create one to get started.",
			},
			status: {
				active: "Active",
				disabled: "Disabled",
			},
			edit: {
				open: "Edit",
				ariaLabel: "Edit custom email: {name}",
				title: "Edit {name}",
				body: "Your choice applies to emails that arrive from now on. Emails already in your Inbox don't change.",
				cancel: "Cancel",
				save: "Save",
				savedToast: "Updated what \"{name}\" saves",
			},
			disable: "Disable",
			enable: "Enable",
			disabledGroup: "Disabled custom emails ({count})",
			copy: "Copy",
			addressAriaLabel: "Custom email: {name}",
			copyAriaLabel: "Copy custom email: {name}",
			disableAriaLabel: "Disable custom email: {name}",
			createdToast: "Created the custom email \"{name}\" — it's live in the list below",
			alerts: {
				createFailed: {
					title: "Couldn't create a custom email",
					body: "Try again in a moment.",
				},
				limit: {
					title: "Custom email limit reached",
					body: "You've reached the maximum of {max} custom emails. Disable any you no longer need before enabling or creating more.",
				},
			},
			nameErrors: {
				invalid: "Give the custom email a name using letters, numbers, and hyphens — for example, my-newsletter.",
				taken: "You already have an active custom email with that name. Pick a different one.",
			},
		},
	},
	inboxEmails: {
		seo: {
			title: "Inbox — Readplace",
			description: "Newsletters forwarded to your Readplace inbox.",
		},
		title: "Inbox",
		manageAddresses: "My Custom Emails",
		pagination: "Pagination",
		pager: {
			newer: "Newer",
			older: "Older",
		},
		empty: {
			title: "No emails yet",
			noAddress: {
				body: "Create a custom email and subscribe to a newsletter with it. Each issue appears here, and Readplace saves the issue, the articles it links to or both to All, whichever you choose.",
				create: "Create my first custom email",
			},
			noMail: {
				body: "Subscribe to a newsletter with one of these custom emails, or forward an issue to it. Each issue appears here, and Readplace saves the issue, the articles it links to or both to All, whichever you chose.",
			},
		},
		status: {
			received: "Received",
			rejected: "Rejected",
			unparsed: "Couldn't render",
		},
		noSubject: "(no subject)",
		unknownSender: "(unknown sender)",
		linkCount: {
			exact: { one: "{count} link", other: "{count} links" },
			truncated: "{count}+ links",
		},
		countLabel: {
			exact: { one: "{count} Email", other: "{count} Emails" },
			paged: "Emails",
		},
	},
	inboxArticleCard: {
		menuLabel: "More options for {subject}",
		chosenOn: {
			before: "You chose this on",
			after: ".",
		},
	},
	inboxSaveButton: {
		saved: "Save again",
		saving: "Saving…",
		unsaved: "Save to All",
		ariaLabel: {
			saved: "Saved to All — save again: {url}",
			saving: "Saving to All: {url}",
			unsaved: "Save to All: {url}",
		},
	},
	inboxLinkCard: {
		status: {
			working: "Fetching preview…",
			stalled: "Preview didn't arrive",
			failed: "No preview available",
		},
		fit: {
			fits: "Fits {label}",
			notFor: "Not for {label}",
			keep: "Keep in {label}",
			doesntFit: "Doesn't fit {label}",
			keepAriaLabel: "Keep in {label}: {url}",
			doesntFitAriaLabel: "Doesn't fit {label}: {url}",
			kept: "Kept in {label}",
			notIn: "Not in {label}",
		},
		menu: {
			report: "Not an article (report)",
			reportAriaLabel: "Not an article (report): {url}",
		},
	},
	liveStatus: {
		savedAsArticle: "Saved as article: {url}",
		preview: {
			failed: "No preview available for {url}",
			readyUrl: "Preview ready for {url}",
			readyTitle: "Preview ready: {title}",
		},
		saveSettled: {
			saved: "Saved to All: {url}",
			failed: "Couldn't save {url}",
		},
	},
	newsletterLinks: {
		line: {
			offerHeld: "Newsletter links and issues you removed can be restored for 30 days.",
			removeButton: "Newsletter Links Removal",
			restoreButton: "Restore removed links",
			working: {
				remove: "Removing newsletter links and issues from All, your readlists and the Inbox…",
				restore: "Restoring removed links and issues…",
			},
			result: {
				removed: {
					one: "Removed {count} newsletter link from All and your readlists.",
					other: "Removed {count} newsletter links from All and your readlists.",
				},
				removedIssues: {
					one: "Removed {count} newsletter issue from the Inbox, All and your readlists.",
					other: "Removed {count} newsletter issues from the Inbox, All and your readlists.",
				},
				skipped: {
					one: "{count} link stayed, because you read, highlighted or saved it again, or it couldn't be read.",
					other: "{count} links stayed, because you read, highlighted or saved them again, or they couldn't be read.",
				},
				restored: {
					one: "Restored {count} link to All and its readlists.",
					other: "Restored {count} links to All and their readlists.",
				},
				restoredIssues: {
					one: "Restored {count} issue to the Inbox, All and its readlists.",
					other: "Restored {count} issues to the Inbox, All and their readlists.",
				},
				unrestorable: {
					one: "{count} link couldn't be restored, because its article is no longer stored.",
					other: "{count} links couldn't be restored, because their articles are no longer stored.",
				},
			},
			failed: {
				remove: "Couldn't finish removing newsletter links and issues. What was already removed can be restored for 30 days.",
				restore: "Couldn't finish restoring removed links. Restore again to finish the rest.",
			},
			laterEmails:
				"Later emails from these newsletters still save what you chose to All. To change that, edit “What to save” for the newsletter's custom email or Gmail sender, stop forwarding the newsletter, or disable its custom email.",
		},
		confirm: {
			title: "Newsletter Links Removal",
			counting: "Counting the newsletter links in All…",
			countingLink: "Check again",
			none: "Count the newsletter links and issues to see what would be removed.",
			failed: "Couldn't count the newsletter links in All.",
			countButton: "Count newsletter links",
			tryAgain: "Try again",
			total: {
				one: "{count} newsletter link will be removed.",
				other: "{count} newsletter links will be removed.",
			},
			decision: "Remove these links and issues from every readlist?",
			scopeLegend: "Which links and issues to remove:",
			sendersLegend: "Newsletters with the most links and issues",
			allSenders: "From every newsletter",
			chosenSenders: "Only from the newsletters selected below",
			senderCount: {
				one: "{count} link",
				other: "{count} links",
			},
			senderIssueCount: {
				one: "{count} issue",
				other: "{count} issues",
			},
			senderLinksAndIssues: "{links}, {issues}",
			skipped: "These stay:",
			skippedIssueReason: {
				read: {
					one: "{count} issue you marked as read",
					other: "{count} issues you marked as read",
				},
				highlighted: {
					one: "{count} issue you highlighted",
					other: "{count} issues you highlighted",
				},
			},
			skippedReason: {
				read: {
					one: "{count} link you marked as read",
					other: "{count} links you marked as read",
				},
				highlighted: {
					one: "{count} link you highlighted",
					other: "{count} links you highlighted",
				},
				changed: {
					one: "{count} link saved again or changed",
					other: "{count} links saved again or changed",
				},
				unreadable: {
					one: "{count} link that couldn't be read",
					other: "{count} links that couldn't be read",
				},
			},
			issues: {
				one: "{count} newsletter issue will be removed from the Inbox, All and every readlist.",
				other: "{count} newsletter issues will be removed from the Inbox, All and every readlist.",
			},
			everyReadlist: "They are removed from All and from every readlist they were saved to.",
			keptStay: "Links and issues you marked as read or highlighted stay.",
			restoreWindow: "Removed links can be restored for 30 days.",
			restoreReadlists: "Restore puts each one back in All and in the readlists it was in.",
			submit: "Remove newsletter links",
			popover: {
				title: "Remove from every readlist?",
				body: "This removes these newsletter links and issues from All and from every readlist they were saved to. Links and issues you marked as read or highlighted stay. You can restore what was removed for 30 days.",
				cancel: "Cancel",
			},
			back: "Inbox",
		},
		restore: {
			title: "Restore removed links",
			counting: "Counting the links you removed…",
			none: "Count the links you removed to see what can be restored.",
			failed: "Couldn't count the links you removed.",
			countButton: "Count removed links",
			total: {
				one: "{count} removed link can be restored to All and to the readlists it was in.",
				other: "{count} removed links can be restored to All and to the readlists they were in.",
			},
			sendersLegend: "Newsletters the links and issues came from",
			issues: {
				one: "{count} removed issue can be restored to the Inbox, All and the readlists it was in.",
				other: "{count} removed issues can be restored to the Inbox, All and the readlists they were in.",
			},
			unrestorable: {
				one: "{count} removed link can't be restored, because its article is no longer stored. To keep it, save it again:",
				other: "{count} removed links can't be restored, because their articles are no longer stored. To keep one, save it again:",
			},
			submit: "Restore links",
		},
	},
} as const;
