export const enUS = {
	sendEpub: {
		kindle: {
			label: "Send to Kindle",
			ariaLabel: "Send this article to your Kindle by email",
		},
		self: {
			label: "Email me the EPUB",
			ariaLabel: "Email this article's EPUB to yourself",
		},
		ready: {
			title: "Ready to send",
			kindle: "Press Send to Kindle to email this article to your Kindle.",
			self: "Press Email me the EPUB to email this article to yourself.",
		},
		status: {
			sent: {
				kindle: {
					title: "Sent to your Kindle address",
					before: "The email left Readplace. If the book does not arrive, check that readplace@readplace.com is on Amazon's approved list in ",
					link: "Send to Kindle on your Account page",
					after: ".",
				},
				self: {
					title: "EPUB sent",
					body: "Check your inbox for the email with the EPUB attached.",
				},
			},
			rejected: {
				title: "Couldn't send the EPUB",
				before: "The email could not be sent. Check the address on ",
				link: "your Account page",
				after: ".",
			},
			failed: {
				title: "Couldn't send the EPUB",
				body: "Something went wrong sending the email. Try again in a moment.",
			},
			verifyEmail: {
				title: "Verify your email first",
				body: "Readplace sends an EPUB by email only once your address is verified. Open the verification link Readplace emailed you, then try again.",
			},
		},
	},
	readerOffline: {
		banner: {
			unavailable: "Readplace couldn't get this article's content, so it can't be read offline.",
		},
	},
	articleBody: {
		header: {
			details: "Details",
		},
		provenance: {
			hnSuggestion: "Added by Readplace from Hacker News",
		},
		unsavedImage: {
			label: "Image not saved",
			describedLabel: "{description} · Image not saved",
		},
		highlightToolbar: {
			beta: "Beta",
		},
		highlightStatus: {
			saving: "Saving highlight",
			stalled: "Still saving this highlight",
			stopWaiting: "Stop waiting",
			unsure: "Readplace may still have saved this passage:",
			check: "Check highlight",
			checking: "Checking highlight",
			highlighted: "This passage is highlighted:",
			absent: "This passage wasn't highlighted when Readplace checked:",
			unconfirmed: "Readplace couldn't check this highlight. Try again when you're online.",
			retry: "Try again",
			dismiss: "Dismiss",
			refused: {
				passageChanged: "That passage changed; select it again",
				tooLong: "Select a shorter passage",
				notesTooLong: "Joined with the highlights it overlaps, the notes are over {max} characters.",
				cancelled: "That highlight just changed; try again",
			},
		},
		highlightNote: {
			delete: "Delete note",
		},
		highlightPopover: {
			title: "Highlight actions",
			hint: "Opens this highlight's actions",
			copy: "Copy highlight",
			copied: "Highlight copied",
			copyFailed: "Couldn't copy the highlight. Select its text to copy it.",
			share: "Share highlight",
			shareTargets: "Share highlight",
			quote: "“{quote}”",
		},
		highlightsRail: {
			title: "Highlights",
			notFound: "Not found in this version",
			highlightedOn: "Highlighted",
			edited: "Edited in this version. You highlighted: “{quote}”",
			jump: "Jump",
			addNote: "Add note",
			editNote: "Edit note",
			deleteHighlight: "Delete highlight",
			copy: "Copy",
			copyLabel: "Copy highlight",
			copied: "Highlight copied",
			copyFailed: "Couldn't copy. The highlight is selected, so you can copy it from your device's menu.",
			deleteConfirm: {
				title: "Delete this highlight?",
				body: "The passage stays in the article; only your highlight is removed.",
				bodyWithNote: "The passage stays in the article; your highlight and its note are removed.",
			},
		},
		highlightExport: {
			edited: "(edited in the current version; you highlighted “{quote}”)",
			notFound: "(not found in the current version)",
		},
		epubColophon: {
			madeWith: "Made with Readplace",
		},
		readerFailed: {
			title: {
				linkSaved: "Your link is saved",
				notFound: "Link saved, but the article is unavailable",
				captureUnreadable: "Readplace copied the page, but it isn't an article",
				captureMissing: "The copy from your device didn't arrive",
				processingFailed: "We couldn't prepare this upload",
				audioSaved: "Your audio is saved",
				ocrPagesHeld: "This PDF is waiting for today's page allowance",
			},
			explanation: {
				unsupported: "This type of page isn't supported in the Readplace reader yet. You can still open it on the original site.",
				failed: "Readplace couldn't load the full article from this site. You can still read it on the original website, or save the full page using {alternatives}.",
				blocked: "This site blocked Readplace from loading the full article. Use {alternatives} to save the complete page instead.",
				slow: "Reader view is taking longer than usual.",
				originDown: "Readplace couldn't reach this site right now. It may be temporarily unavailable, so you can try again later.",
				notFound: "This page no longer appears to exist, so Readplace couldn't retrieve the article content.",
				notAnArticle: "This link isn't an article, so it can't be shown in reader view.",
				captureUnreadable: "The saved copy of this page has no article in it to show in reader view. You can read it on the original site, or capture it again once the article has loaded.",
				captureMissing: "Readplace didn't receive a copy of this page from your device. You can capture it again, or read it on the original site.",
				processingFailed: "Readplace couldn't finish preparing this file. You can upload it again.",
				noSpeech: "No speech was found in this file, so there's no transcript.",
				transcriptFailed: "Readplace couldn't transcribe this file. You can upload it again.",
				ocrPagesHeld: {
					beforeRetryAt: "This file has {pages} pages, more than your free account has left today, so Readplace has not read it yet. Try again after",
					afterRetryAt: ", or upgrade for no daily limit.",
					overDailyLimit: "This file has {pages} pages, more than a free account can read in a day. Upgrade for no daily limit.",
				},
			},
			cta: {
				readOriginal: "Read original article",
				visitOriginal: "Visit original page",
				uploadAgain: "Upload again",
			},
			captureHere: "Capture it here",
			capturePitch: {
				title: "Want the full article in Readplace? Save it with {alternatives}.",
				link: "See ways to save",
			},
		},
		report: {
			trigger: "Report this article",
			title: "Report this article",
			body: "Tell us what's wrong. Every field is optional.",
			reason: {
				legend: "What's the problem?",
				badSummary: "Bad summary",
				wrongInformation: "Wrong information",
				spamAbuse: "Spam or abuse",
				illegalContent: "Illegal content",
				other: "Other",
			},
			details: "Details",
			email: "Your email (optional)",
			send: "Send report",
			cancel: "Cancel",
			close: "Close",
			sent: "Thanks, your report was sent.",
			failed: "Your report couldn't be sent. Try again in a moment.",
		},
	},
	view: {
		crawlLimit: {
			seoTitle: "Create a free account to keep reading — Readplace",
			seoDescription: "You've reached the daily limit for new links.",
			title: "You've reached the daily limit for new links",
			body: "Create a free account to keep reading. We'll save this article to your readlist so it's waiting for you.",
			signup: "Create a free account",
			login: "Log in",
			wait: "Or come back in about {wait}.",
			minutes: { one: "{count} minute", other: "{count} minutes" },
			hours: { one: "{count} hour", other: "{count} hours" },
		},
		book: {
			seoTitle: "Several links into one EPUB book — Readplace",
			seoDescription: "Paste several article links and download them as one EPUB book.",
			title: "One EPUB book from several links",
			lede: {
				one: "{count} link. Each ready article becomes a chapter.",
				other: "{count} links. Each ready article becomes a chapter.",
			},
			state: {
				reading: "Reading",
				ready: "Ready",
				failed: "Could not be read",
				notEpub: "Cannot go into an EPUB",
				waiting: "Waiting",
				notLink: "Not a link",
				stalled: "Still reading. Open this page again later.",
			},
			waiting: {
				network: "This network has started its free reads for today.",
				retry: "Try again in about {wait}.",
				later: "Open this page again later to start it.",
				signup: "Create a free account",
				login: "Log in",
			},
			download: "Download EPUB book",
			leftOut: {
				one: "{count} link will be left out:",
				other: "{count} links will be left out:",
			},
			imagesNote: "Every article's text goes in. Images are added until the file reaches about 4 MB; the rest are left out.",
			tooLong: "These articles are too long for one file. Split the list into two books.",
			form: {
				label: "Links to articles, one per line",
				placeholder: "https://example.com/first-article\nhttps://example.org/second-article",
				submit: "Make one EPUB book",
			},
			refused: {
				tooMany: "That's more than {cap} links. Split them into several books of up to {cap} links each.",
				tooLong: "Those links are too long to fit in one book. Split them into two books.",
				empty: "Paste at least two links, one per line.",
			},
			epubTitle: {
				one: "Readplace book: {count} article",
				other: "Readplace book: {count} articles",
			},
		},
		highlights: {
			title: "Highlights",
			kept: "Kept in this browser only. Up to {limit}.",
			elsewhere: "On other articles",
			notFound: "Not found in this version",
			jump: "Jump",
			addNote: "Add note",
			editNote: "Edit note",
			noteLabel: "Note",
			saveNote: "Save note",
			popup: {
				title: "Keep your highlights",
				body: "This browser keeps up to {limit} highlights. Create a free account to keep them and add as many as you like.",
				tooLong: "A passage or note longer than {max} characters needs an account.",
			},
			actions: {
				signup: "Create a free account",
				login: "Log in",
				notNow: "Not now",
			},
		},
		highlightsClaim: {
			title: "Keep your highlights",
			body: "Adding the highlights you made in this browser to your account.",
			submit: "Keep my highlights",
		},
		endCta: {
			founderLine:
				"You just read one of my posts in Readplace. I built it so the articles I meant to read would still be there when I had time for them.",
			founderSignOff: "— Fayner Brack, Founder & CEO",
			saveLabel: "Save it to my free account",
			sendHeading: "Send this article",
		},
	},
	articleToEpub: {
		status: {
			reading: "Reading the page…",
			readingDetail: "Readplace is taking the article out of the page. Keep this tab open: the download appears here.",
			preparing: "Preparing EPUB…",
			ready: "The EPUB is ready.",
			download: "Download EPUB",
			openReader: "Open in reader view",
			invalid: "That isn't a link to a web page. Paste an address that starts with https://.",
			noText: "This link has no text to put in an EPUB.",
			signedInLimit: "Too many new links from your network. Try again in about {wait}.",
		},
	},
	reader: {
		nextRead: {
			lock: "Find your next read",
		},
		issueLinks: {
			title: "Links in this issue",
			openInInbox: "Open this email in your inbox",
			lede: {
				extracting: "Still finding the links in this issue. Reload in a moment to see them.",
				failed: "Couldn't read the links in this issue.",
				ready: "Save the ones worth reading. The rest stay with the email.",
				empty: "This issue has no links to articles.",
				checking: "Checking where these links lead…",
			},
			save: {
				unsaved: { label: "Save", ariaLabel: "Save: {title}" },
				saved: { label: "Save again", ariaLabel: "Saved, save again: {title}" },
				failed: { label: "Try again", ariaLabel: "Couldn't save, try again: {title}" },
			},
		},
		dailySaveLimit: {
			title: "You've reached today's limit for new saves",
			body: "Links you already saved still open. You can open new links again after the daily reset.",
			backToReadlist: "Back to Readlist",
		},
		share: {
			lead: "Copy a link to this article or send it to an app.",
			link: {
				readerView: "Reader view",
				original: "Original link",
			},
			copy: {
				readerView: "Copy reader view link",
				original: "Copy original link",
			},
			choice: {
				legend: "Send to an app",
			},
			target: {
				email: "Email",
			},
		},
		sharingOff: {
			privateUpload: {
				title: "Sharing is off",
				body: "This is your private upload, so only you can open it. It has no public link to share.",
			},
		},
	},
} as const;
