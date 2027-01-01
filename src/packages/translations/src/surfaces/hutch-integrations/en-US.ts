export const enUS = {
	gmailReadlistPicker: {
		smartMatchingHint: "Each Smart Readlist automatically adds what matches its preferences, even if you leave it unchecked here. Your choice under What to save decides whether it checks the issue, its linked articles or both.",
		label: "Readlists",
		alwaysIncluded: "Always included",
		newReadlistPlaceholder: "New readlist",
		newReadlistName: "New readlist name",
		createReadlist: "Create readlist",
	},
	gmailSenderChecklist: {
		removeSender: "{label} {email} from added senders",
		intro: "These are the known newsletters in your Gmail. Tick the ones to send to your readlists. Looking for a sender that isn't listed? Search all your senders below and it joins this list.",
		messages: {
			catalogUnavailable: "Newsletter suggestions are unavailable right now. Try again, or search all your senders below.",
			noDiscoveredSenders: "No senders discovered yet.",
			noKnownNewsletters: "None of your senders is a known newsletter yet. Search all your senders below to add one.",
			allKnownMapped: "Every known newsletter in your Gmail is already in your newsletters. Search all your senders below to add another.",
		},
		titles: {
			editing: "Editing",
			known: "Known newsletters",
			added: "Senders you added",
		},
		selectAll: "Select all",
		clearSelection: "Clear selection",
		tryAgain: "Try again",
		remove: "Remove",
		selectedOfTotal: "of {total} selected",
	},
	gmailSenderPicker: {
		noDiscoveredSenders: "No senders discovered yet.",
		noMatches: "No discovered senders match “{search}”.",
		limited: "Showing {limit} of {total} senders. Refine your search to find another sender.",
	},
	gmailSenderStatus: {
		reconnectToContinue: "Reconnect Gmail to continue loading senders. The newsletters you set up stay in place.",
		stillChecking: "Still checking.",
		checkingForNewMessages: "Checking for new messages",
		checking: "Checking…",
		idle: "Load senders from your Gmail account to choose one.",
		failed: "I couldn't finish loading your Gmail senders. Your saved choices are still available. Try Load senders again.",
		reconnect: "Reconnect Gmail",
		checkingForNewMessagesEllipsis: "Checking for new messages…",
		loadSenders: "Load senders",
		checked: {
			one: "Checked {formatted} message",
			other: "Checked {formatted} messages",
		},
		checkedSoFar: {
			one: "Checked {formatted} message so far…",
			other: "Checked {formatted} messages so far…",
		},
		discovered: {
			one: "{formatted} sender discovered",
			other: "{formatted} senders discovered",
		},
		showNewlyFound: {
			one: "Show {formatted} newly found newsletter",
			other: "Show {formatted} newly found newsletters",
		},
	},
	gmailSenderSelection: {
		addAnotherSender: "Add another sender",
		searchAllSenders: "Search all senders",
		searchLabel: "Search newsletters and senders",
		searchPlaceholder: "Search newsletter or email",
		search: "Search",
	},
	gmailPage: {
		back: "Connectors",
		title: "From Gmail",
		lede: {
			before: "Readplace sets Gmail to forward copies of the newsletters you add, and nothing else. Each issue appears in your",
			link: "Inbox",
			after: ", and what you choose to save — the issue itself, the articles it links to, or both — goes to All and any readlists you pick.",
		},
		step: {
			title: "Add the forwarding address",
			openGear: "Open Gmail and click the gear icon",
			choose: "Choose",
			seeAllSettings: "See all settings",
			open: "Open",
			forwardingAndPop: "Forwarding and POP/IMAP",
			click: "Click",
			addForwardingAddress: "Add a forwarding address",
			pasteAddress: ", paste the address below, then Next and Proceed",
			confirmsForYou: "Readplace confirms it for you — you never need the code Gmail mentions.",
			copyAddress: "Copy the forwarding address",
			copy: "Copy",
			openGmail: "Open Gmail",
		},
		disconnect: "Disconnect Gmail",
		meta: {
			title: "From Gmail — Readplace",
			description: "Send newsletters from Gmail to your Readplace readlists.",
		},
		shots: {
			seeAllSettings: "Gmail's toolbar with the gear icon circled, and the Quick settings panel below it with See all settings circled",
			addForwardingAddress: "Gmail's settings tabs with Forwarding and POP/IMAP circled, and the Add a forwarding address button circled",
		},
		poll: {
			awaitingConfirmation: {
				watching: "Watching for Gmail to confirm the forwarding address.",
				exhausted: "Still waiting. If you haven't added the address in Gmail yet, add it and refresh this page. If you added it more than a few minutes ago, remove it in Gmail and add it again so Google sends a new confirmation.",
			},
			confirmFailed: {
				watching: "Watching for Gmail to send a new confirmation.",
				exhausted: "Still waiting. Once you've added the address again in Gmail, refresh this page.",
			},
		},
		confirmReadlists: "Confirm readlists",
		applyReadlists: "Apply readlists",
		dialogTitle: {
			add: "Add newsletters",
			edit: "Edit {sender}",
		},
		reconnect: {
			revoked: "Google ended the connection. Reconnect to keep forwarding newsletters.",
			senderAccess: "Reconnect Gmail to choose senders from your mailbox. The newsletters you set up stay in place.",
			action: "Reconnect Gmail",
		},
		addNewsletters: "Add newsletters",
		status: {
			notConnected: "Not connected",
			disconnecting: "Disconnecting…",
			reconnectNeeded: "Reconnect needed",
			stepTwoOfTwo: "Step 2 of 2",
			notForwardingYet: "Not forwarding yet",
			forwarding: "Forwarding",
			needsAttention: "Needs attention",
		},
		errors: {
			senderInvalid: "Tick at least one newsletter to save.",
			senderUnknown: "I couldn't find one of those senders. Load your Gmail senders and try again.",
			metadataRequired: "Reconnect Gmail to choose senders from your mailbox.",
			readlistInvalid: "Choose your readlists. All is always included.",
			readlistChoiceRequired: "Confirm the readlists for this newsletter before saving.",
			importInProgress: "An import for this newsletter is already underway. Wait for it to finish, or cancel it first.",
			importUnavailable: "Unread messages can't be imported for this newsletter yet. Choose a readlist for it, then try again.",
			importReconnectRequired: "Readplace doesn't know which Gmail account this connection belongs to, so it can't import unread messages. Disconnect Gmail below and connect it again to import them.",
			importRevoked: "Google ended the connection, so Readplace can't import unread messages. Reconnect Gmail to import them.",
			readlistNameInvalid: "Give the readlist a name of up to {max} characters.",
			readlistLimit: "You can keep up to {max} readlists. Choose an existing readlist.",
		},
		confirmFailed: {
			tokenRejected: "Google's confirmation link had already been used or had expired by the time I opened it. In Gmail, remove the forwarding address and add it again, and Google will send a fresh one. I'll confirm it as soon as it arrives.",
			notConfirmed: "I opened Google's confirmation link, but Google didn't finish confirming the address. In Gmail, remove the forwarding address and add it again so Google sends a new link.",
			invalidUrl: "Google's confirmation email arrived without a link I could use. In Gmail, remove the forwarding address and add it again. If that doesn't help, disconnect Gmail below and connect again.",
		},
		gatewayDisabled: "This forwarding address has been switched off, so Gmail can't deliver to it. Disconnect Gmail below, then connect again to get a working one.",
		notices: {
			connected: "Gmail is connected.",
			confirmed: "Forwarding confirmed.",
			senderRemoved: "Newsletter removed. Articles you already saved stay in your readlists.",
			senderMapped: {
				message: "Newsletter added. Gmail will forward its new issues, and what you chose to save goes to All and any readlists you picked.",
				awaitingConfirmation: "Newsletter added. Its new issues will be forwarded once Gmail confirms the forwarding address.",
			},
			senderRemapped: {
				message: "Newsletter updated. From its next issue, what you chose to save goes to All and any readlists you picked.",
				awaitingConfirmation: "Newsletter updated. Its new issues will be forwarded once Gmail confirms the forwarding address.",
			},
			sendersSaved: {
				message: "{count} newsletters saved. Gmail will forward their new issues, and what you chose to save goes to All and any readlists you picked.",
				awaitingConfirmation: "{count} newsletters saved. Their new issues will be forwarded once Gmail confirms the forwarding address.",
			},
			readlistCreated: "Readlist created. Save the newsletter to use it.",
			readlistReused: "You already have a readlist with that name, so I chose it.",
			importStarted: "Importing unread messages from the last 30 days.",
			importPermissionNeeded: "To import unread messages, give Readplace permission to read them in Gmail.",
			importPermissionRefused: "Google didn't grant permission to read your messages, so the import is waiting. New mail still forwards.",
			importPermissionGranted: "Readplace can now read your Gmail messages. Start the import from the newsletter below.",
			markPermissionRefused: "Google didn't grant permission to change your Gmail messages, so imported emails stay unread. Newsletters still save to Readplace.",
			importCancelled: "Import cancelled. Messages already imported stay in your readlists.",
			filterRetryRequested: "Updating Gmail. Refresh in a moment.",
		},
	},
	integrationsIndex: {
		title: "Connectors",
		createReadlist: {
			title: "Create a readlist",
		},
		lead: "Choose where your articles come from.",
		beta: "Beta",
		meta: {
			title: "Connectors — Readplace",
			description: "Choose where your articles come from.",
		},
		status: {
			notSetUp: "Not set up",
			disconnecting: "Disconnecting…",
			reconnectNeeded: "Reconnect needed",
			needsAttention: "Needs attention",
			stepTwoOfTwo: "Step 2 of 2",
			notForwardingYet: "Not forwarding yet",
			connected: "Connected",
			activeCount: "{count} active",
			connectedCount: "{count} connected",
		},
		actions: {
			finishSetup: "Finish setup",
			manage: "Manage",
			connectGmail: "Connect Gmail",
			reconnectGmail: "Reconnect Gmail",
			setUp: "Set up",
			seeGuide: "See guide",
			keepGmailConnected: "Keep Gmail connected",
		},
		connectErrors: {
			denied: "You cancelled the Gmail connection, so nothing changed.",
			state: "That Gmail connection link expired. Start again.",
			scope: "Readplace needs permission to manage forwarding rules. Connect again and leave that permission ticked.",
			metadataScope: "Reconnect Gmail and allow Readplace to read message headers so you can choose senders from your mailbox. The newsletters you set up stay in place.",
			metadataScopeFirstConnect: "Readplace needs permission to read message headers so you can choose senders from your mailbox. Connect again and leave that permission ticked.",
			accountChanged: "Disconnect your current Gmail account before connecting a different one.",
			exchange: "Google couldn't complete the connection. Try again in a moment.",
			signedOut: "You were signed out before Google sent you back, so nothing was connected. Connect Gmail again.",
			otherReader: "Gmail wasn't connected because this browser is signed in to a different Readplace account.",
		},
		gmailDisconnectedNotice: "Gmail is disconnecting. I'm removing the Readplace filter and Readplace's access to your Google account. I can't remove the forwarding address, so in Gmail open Settings, See all settings, then Forwarding and POP/IMAP, and remove the address that starts with gmail-. If a filter forwarding to that address is still listed under Filters and Blocked Addresses, delete it too. Readplace keeps the newsletters you set up for this Gmail account, so they come back when you connect it again.",
		rows: {
			gmail: {
				name: "Newsletters from Gmail",
				description: "Choose which newsletters Gmail forwards to Readplace and the readlists each one goes to.",
			},
			customEmails: {
				name: "My Custom Emails",
				description: "Sign up for newsletters with your own Readplace emails.",
			},
			kindle: {
				name: "Kindle",
				description: "Send saved articles to your Kindle by email.",
			},
			aiAssistant: {
				name: "AI assistant",
				description: "Let {assistants} save links, mark articles read, and file them into readlists for you.",
			},
		},
	},
	gmailConnectionAccess: {
		upgradeMessage: "Gmail integration is only available with an active paid subscription.",
		notIncludedMessage: "Connecting Gmail isn't included in your plan.",
	},
	gmailDelivery: {
		issue: "Each issue is saved as one article to All and the destinations you choose, and checked against your saved readlist preferences. Its links are not checked.",
		links: "Each linked article is saved to All and checked against your saved readlist preferences. The issue stays in Inbox.",
		both: "The issue is saved to All and the destinations you choose. Each linked article is also saved to All. Both are checked against your saved readlist preferences.",
	},
	gmailDeliveryOption: {
		issue: "The issue itself",
		links: "The articles it links to",
		both: "Both",
	},
	gmailDeliveryRow: {
		issue: "Saves each issue",
		links: "Saves the linked articles",
		both: "Saves each issue and its linked articles",
	},
	gmailMappingChoice: {
		whatToSave: "What to save",
		importUnread: "Import unread messages from the last 30 days",
		cancel: "Cancel",
		save: "Save",
	},
	gmailMappingRow: {
		savedTo: "Saved to",
	},
	gmailMappings: {
		title: "Your newsletters",
		stillImporting: "Still importing. Refresh to check again.",
		empty: "No newsletters yet.",
		forwarding: {
			pending: "Waiting for Gmail",
			live: "Forwarding",
			failed: "Not forwarding",
			confirmationRequired: "Waiting for forwarding confirmation",
		},
		unresolved: {
			legacy: "No readlist yet.",
			missing: "Its destination no longer exists.",
			disabled: "Its destination was switched off.",
			editToChoose: "Edit it to choose a readlist.",
			reconnectToChoose: "Reconnect Gmail to choose one.",
		},
		chooseReadlist: "Choose a readlist",
		importFailure: {
			gmailRejected: "Gmail refused the import.",
			permissionRevoked: "Readplace lost permission to read your Gmail messages.",
			deadLettered: "The import stopped after repeated errors.",
		},
		importStatus: {
			inboxNote: "The imported emails are in your Inbox; their article links may still be processing.",
			awaitingPermission: "Waiting for permission to read your Gmail messages.",
			queued: "Import queued.",
			running: "Importing unread messages from the last 30 days…",
			noUnread: "No unread messages from the last 30 days.",
			complete: "Import complete.",
			partialFailure: "Import finished, but some messages failed.",
			cancelled: "Import cancelled.",
		},
		importCounts: {
			imported: "{count} imported",
			alreadyImported: "{count} already imported",
			skippedNoMessageId: "{count} skipped (no message ID)",
			skippedSenderMismatch: "{count} skipped (different sender)",
			failed: "{count} failed",
			cancelled: "{count} cancelled",
		},
		actions: {
			edit: "Edit",
			startImport: "Import unread messages",
			retryImport: "Retry import",
			cancelImport: "Cancel import",
			remove: "Remove",
			grantPermission: "Grant permission",
			tryAgain: "Try again",
			addNewsletters: "Add newsletters",
		},
		importConsent: "To import unread messages, Readplace needs permission to read Gmail. It downloads unread mail from this sender from the past 30 days. With permission to change Gmail messages, Readplace labels originals {label} and marks them as read after saving, if they are still unread.",
		filter: {
			waitingConfirmation: "Forwarding starts once Gmail confirms the forwarding address.",
			reconnect: "Reconnect Gmail to update the forwarding rule.",
			updating: "Gmail hasn't accepted the latest change yet. Refresh in a moment, or try again.",
			none: "No forwarding rule in Gmail yet.",
			sendersWithoutReadlist: "senders without a readlist",
			rejected: "Gmail didn't accept the forwarding rule ({message}). Try again.",
			outOfRoom: "Gmail's forwarding rule for {label} ran out of room at {capacity} of its {count} senders. Remove some newsletters, or move some to another readlist, then try again.",
			live: {
				one: "Gmail is forwarding {count} sender.",
				other: "Gmail is forwarding {count} senders.",
			},
		},
	},
	importReviewDailyLimit: {
		one: "Saved {count} link. You've reached today's limit for new saves; the rest stay selected here so you can save them tomorrow.",
		other: "Saved {count} links. You've reached today's limit for new saves; the rest stay selected here so you can save them tomorrow.",
	},
	connectors: {
		api: {
			name: "Readplace API",
			description: "Build your own app or script that saves, lists, reads and files articles for you.",
			action: "Read the docs",
		},
		customEmails: {
			locked: "Custom emails are part of a paid plan.",
			lock: "Set up custom emails",
			notIncluded: "Creating email addresses isn't included in your plan.",
		},
		gmailDisclaimer: {
			title: "Gmail integration is experimental",
			body: "Readplace never sends or deletes your email. It adds one filter to forward the senders you choose, replacing any filter that already forwards to a Gmail forwarding address Readplace gave you. To list your senders, it reads only the sender, labels and date of your emails, including new ones while Gmail stays connected. It downloads past emails when you choose Import unread messages. After Readplace finishes saving content from a sender you chose, it labels the original imported-to-readplace and marks it as read if it is still unread. DeepSeek receives newsletter subjects, senders, links and link text to identify articles. It can receive saved issue text for summaries. For eligible Smart Readlists, it receives details such as the issue excerpt and a Readplace link containing your reader and message identifiers. Before you open an issue, Readplace may fetch images and article previews. Hosts receive the requested address, which can identify you. A saved article fetch may retry through a proxy. Resend receives your email address, newsletter names and sender-specific links to deliver suggestions.",
			ok: "OK",
		},
		gmailModifyReconnect: {
			message: "Newsletters still save to Readplace. Reconnect Gmail to let Readplace mark and label originals that are still unread after saving.",
			action: "Reconnect Gmail",
		},
	},
	saveTip: {
		continue: "Continue here",
		proceedAnyway: "Save the link anyway",
		explore: "Explore saving options",
		article: {
			title: "Save articles the better way",
			body: {
				chrome: "Use the Readplace browser extension or other supported options to save articles in one click and get a cleaner reading experience.",
				firefox: "Use the Readplace browser extension or other supported options to save articles in one click and get a cleaner reading experience.",
				iphone: "Use the Readplace iPhone app or other supported options to save articles in one tap and get a cleaner reading experience.",
				android: "Use the Readplace Android app or other supported options to save articles in one tap and get a cleaner reading experience.",
				otherPlatform: "Use one of Readplace's supported options to save articles in one click and get a cleaner reading experience.",
				shareSheet: "Use the Readplace share sheet to save articles in one tap and get a cleaner reading experience.",
			},
		},
		import: {
			title: "Some of these may arrive as links only",
			blocked: "Some sites block Readplace from fetching article text.",
			advice: {
				extension: "For individual articles, the extension can save the full page.",
				app: "For individual articles, the Readplace share sheet can save the full page.",
				none: "For individual articles, {clients} can save the full page.",
			},
		},
	},
	upload: {
		heading: "Upload {kinds}",
		unsupportedType: "That file type isn't supported. Upload {formats}.",
		openItem: "Open it",
		transcriptAllowance: {
			audio:
				"Audio files get a timestamped transcript, up to {minutes} minutes a day.",
			audioAndVideo:
				"Audio and video files get a timestamped transcript, up to {minutes} minutes a day.",
		},
		kinds: {
			book: {
				noun: "a book",
				format: "a DRM-free EPUB",
				description:
					"Book: EPUB, DRM-free, up to {ceiling}. MOBI and AZW3 are not supported.",
				tooLarge: "That book is too large. The limit is {ceiling}.",
			},
			audio: {
				noun: "an audio file",
				format: "an MP3, M4A or M4B file",
				description: "Audio: MP3, M4A or M4B, up to {ceiling}.",
				tooLarge: "That audio is too large. The limit is {ceiling}.",
			},
			video: {
				noun: "a video",
				format: "an MP4 or M4V file",
				description: "Video: MP4 or M4V, up to {ceiling}.",
				tooLarge: "That video is too large. The limit is {ceiling}.",
			},
		},
		refusal: {
			bookQuota: {
				before: "You've reached today's limit for book uploads. You can upload another book after",
				after: ".",
			},
			transcriptQuota: "You've used your {minutes} minutes of transcript for today. It resets at 00:00 UTC.",
			transcriptTooLong:
				"This file is longer than your {minutes} minutes of transcript a day. Split it into parts of {minutes} minutes or less.",
			unreadableAudio: "Readplace couldn't read this audio file. Upload an MP3, M4A or M4B that plays on your device.",
			noAudioTrack: "This video has no sound, so there's nothing to transcribe.",
		},
		errors: {
			tooLarge: "That file is over the upload limit.",
			notReceived: "We didn't receive your file. Choose it and upload it again.",
			sessionNotFound: "We couldn't find that upload. Start a new one.",
			failed: "We couldn't open that upload. Check your readlist for the reason, or upload the file again.",
		},
	},
	mcpConnect: {
		setup: {
			chatgpt: {
				requirement: "Readplace is an official ChatGPT plugin, so there is no custom connector to configure and no Developer Mode to turn on.",
				steps: {
					s0: "Open the Readplace plugin in ChatGPT and choose Add.",
					s1: "Complete the OAuth sign-in to authorize ChatGPT.",
					s2: "Ask ChatGPT to save a link, or to list what you have saved.",
				},
			},
			gemini: {
				requirement: "No paid plan required — the Gemini CLI connects for free. The Gemini app only takes custom connectors inside Gemini Spark, which needs a Google AI Ultra subscription.",
				steps: {
					s0: "Install the Gemini CLI and sign in with your Google account.",
					s1: "Run “{command}”.",
					s2: "Start Gemini and run “/mcp auth readplace”. The CLI discovers the OAuth login and registers itself, so there is no client ID or secret to configure.",
					s3: "Complete the browser sign-in to authorize Gemini, then run “/mcp list” to confirm Readplace is connected.",
				},
			},
			claude: {
				requirement: "Readplace is listed in Claude's connector directory, so there is no custom connector to configure.",
				steps: {
					s0: "Open the Readplace listing in Claude's connector directory and choose Connect.",
					s1: "Complete the one-time OAuth sign-in to authorize Claude.",
					s2: "Ask Claude to save a link, or to list what you have saved.",
				},
			},
			perplexity: {
				steps: {
					s0: "On Perplexity for web, open Settings → Connectors.",
					s1: "Choose “+ Custom connector”, then “Remote”.",
					s2: "Enter the Readplace server URL and select OAuth.",
					s3: "Authorize Readplace when you are redirected to the sign-in screen.",
				},
				requirement: "Needs a Pro, Max, or Enterprise plan.",
			},
			otherClients: {
				name: "Claude Code, Cursor, VS Code, and other MCP clients",
				requirement: "No paid plan required. Point the client at the URL over the HTTP (Streamable HTTP) transport — it discovers the OAuth login and registers itself automatically. The same recipe covers any assistant that takes custom MCP connectors, even one not listed on this page.",
				steps: {
					s0: "Claude Code: run “claude mcp add --transport http readplace https://readplace.com/mcp”, then “/mcp” to sign in.",
					s1: "Cursor or VS Code: add a server with the Readplace URL and transport type “http” to your MCP config; the editor runs the OAuth flow.",
					s2: "Any other assistant: open its connector or MCP settings, add the Readplace server URL as a custom connector, and complete the OAuth sign-in in your browser.",
					s3: "Then say “Save this research to my readplace.” — the assistant maps it onto the tools for you.",
				},
			},
		},
		title: "Connect Readplace to your AI assistant",
		sourcesLine: "Keep the original sources after the AI conversation ends.",
		lead: "Readplace runs an MCP server. Connect it once and your assistant can save pages to your readlist and read your list back — right inside the conversation. From then on, “Save this research to my readplace” is all it takes.",
		serverUrl: "Server URL",
		copyServerUrl: "Copy the Readplace server URL",
		copy: "Copy",
		copyPrompt: "Copy this prompt",
		note: {
			before: "Paste that URL into your assistant’s connector settings. You sign in once with OAuth — your assistant never sees your password, and you can sign it out at any time under",
			link: "Connected apps",
			after: "in your account, or in the assistant’s settings.",
		},
		gettingStarted: {
			title: "Getting started",
			text: "If your assistant supports MCP, just ask it to connect — it walks you through the rest. After that, saving is one sentence.",
			once: "Ask your assistant once",
			afterwards: "Then, in any conversation",
		},
		examples: {
			title: "Once connected, ask away",
			text: "Talk to your assistant in plain language — it maps your request onto the tools for you.",
		},
		capabilities: {
			title: "What your assistant can do",
			text: "Every page it saves gets the same reader view and summary as one you save yourself.",
		},
		access: "The MCP tools offer no delete action. The connection also gives the assistant access to saved newsletter issues and lets it open a browser session to read your Readplace inbox. A browser session the assistant opened can stay signed in after you disconnect it.",
		back: "Connectors",
		meta: {
			title: "Connect Readplace to your AI assistant (MCP) — Readplace",
			description:
				"Readplace runs an MCP server. Connect ChatGPT, Gemini, Claude, Perplexity, or any MCP client and your assistant can save pages to your readlist and list back what you have saved.",
		},
		structuredData: {
			howToName: "Connect Readplace to {name}",
			breadcrumb: {
				home: "Home",
				page: "Connect your AI assistant",
			},
		},
	},
	developers: {
		createSessionAccess: "This session can open the Readplace inbox and read imported and forwarded message bodies. The token can read saved newsletter issues and summaries. Disconnecting Gmail preserves these copies and your app grant. Disconnecting through Connected apps can leave an existing browser session signed in. Revoking a self-registered app's token also leaves its session signed in. Clear its cookie from your web view when disconnected.",
		browserHandoffSignedIn: "A browser that opens the handoff page with that code is signed in as the reader and can open the Readplace inbox.",
		plainHrefBefore: "On a search or filter answer, each readlist entry also carries",
		plainHrefAfter: ": the same readlist with nothing searched or filtered.",
		findArticlesRows: "An action on a row of a search or filter answer redirects back to the same search and filters.",
		saveIntoClosingReadlist: "A readlist that is being deleted is left out: the article is still saved in All, and the answer names only the readlists it was filed in.",
		addToClosingReadlist: "A readlist that is being deleted is left out. If no other was sent, the answer is",
		pastLastSearch: "A search or filter answer redirects to its last page instead.",
		findArticlesPaging: "Follow the next and previous page links exactly as given. They keep a saved-date filter measured from one moment on every page. Never build or edit a page link.",
		readlistDefinition: "A readlist is a named list of the reader's articles. Every new save goes to All, and the reader can create up to {limit} named readlists besides it.",
	},
	exportLimitReached: {
		title: "Export limit reached",
		limit: "You've reached today's limit for exports.",
		retry: {
			one: "You can request another export in about {count} hour.",
			other: "You can request another export in about {count} hours.",
		},
		linkStillWorks: "The download link in your latest export email stays valid for {ttlDays} days.",
		backToReadlist: "Back to Readlist",
	},
	exportResult: {
		failed: "Your last export failed. You can request a new one below.",
		delivered: "Your export email was sent. Check your inbox for the download link.",
	},
	importAcquire: {
		title: "Import links to your readlist",
		meta: {
			title: "Import Links into Your Readlist — Readplace",
			description:
				"Paste a link or upload a bookmark, Pocket, or newsletter export and Readplace lists every URL for your reading readlist. No account needed to start.",
		},
		structuredData: {
			name: "Import Links into Your Readlist",
		},
		intro: "Paste a page link or upload a bookmarks file. Readplace finds the links and lets you review them before saving.",
		guestIntro: "Paste a page link or upload a bookmarks file. Readplace finds the links and lets you review them before saving. No account needed until you save.",
		howItWorks: {
			title: "How it works",
			paste: {
				title: "Paste a link or upload a file",
				text: "Any page URL works — a newsletter issue, a blogroll, a link roundup — as does any text-shaped file: HTML, JSON, CSV, or plain text.",
			},
			review: {
				title: "Review the extracted links",
				text: "Readplace lists every URL it found; untick the ones you don't want.",
			},
			signIn: {
				title: "Sign in to save",
				text: "Saving the selection to your reading readlist is the only step that asks for an account.",
			},
		},
		sources: {
			title: "What you can import",
			newsletters: {
				title: "Newsletters and blogrolls",
				text: "Paste the page URL and Readplace collects every link it points to.",
			},
			bookmarks: {
				title: "Browser bookmarks",
				text: "Upload the HTML file Chrome, Firefox, Safari, or Edge exports.",
			},
			pocket: {
				title: "Pocket exports",
				before: "Upload the CSV file Pocket produced. Lost it? The",
				link: "Pocket recovery guide",
				after: "covers getting your list back.",
			},
			text: {
				title: "Anything text-shaped",
				text: "OPML, CSV, Markdown, notes; any file with http(s):// URLs in it.",
			},
		},
		faq: {
			title: "Frequently asked questions",
		},
	},
	importTabs: {
		label: "Import source",
		fromUrl: "Paste a link",
		upload: "Upload a file",
	},
	importFromUrl: {
		title: "Import from a link",
		description: "Paste a newsletter, index page or feed link, and Readplace finds all the links for you to review.",
		submit: "Fetch link",
		placeholder: "https://newsletter.example/issue-42",
		meta: "On a page, Readplace lists every link to another site. In an RSS or Atom feed, it lists every post.",
	},
	importUpload: {
		title: "Upload a file",
		description: "Upload a file containing links, and Readplace extracts them for you to review before saving.",
	},
	importReview: {
		title: "Review imported links",
		subtitle: "Pick the ones you want to save. Everything else will be discarded.",
		toolbarLabel: "Import selection",
		toggleAll: "Toggle all",
		commit: "Import {count} selected",
		toggle: "Toggle",
		truncated: "We found {found} links. The first {imported} were imported.",
		selectedOfTotal: "of {total} selected",
		pagination: {
			label: "Pagination",
			position: {
				lead: "Page ",
				tail: " of {total}",
			},
			previous: "Previous",
			next: "Next",
		},
		meta: {
			title: "Review imported links — Readplace",
			description: "Review and confirm imported links.",
		},
	},
	importErrors: {
		tooLarge: "That file is too large. The limit is {limit} — split the export into smaller files and import them one at a time.",
		noUrls: "We couldn't find any links in that file.",
		isBook: "That file is an EPUB book, not a list of links. Upload it from the book upload page.",
		sessionNotFound: "That import session has expired. Please upload the file again.",
		urlInvalid: "That URL can't be crawled — Readplace blocks private-network and non-http(s) addresses.",
		urlFetchFailed: "Readplace couldn't fetch that link. The site returned an error, or it might be down, slow or blocking automated requests. Check the link and try again. If it's a web page, you can also save its HTML and use the upload tab.",
		urlUnsupported: "Readplace couldn't read that link as a web page or a feed. Paste a link to an article index, a newsletter web view, or an RSS or Atom feed.",
		urlTooLarge: "That page or feed is too large to scan for links. The limit is {limit}. Paste a link to a smaller page or feed.",
		urlNoLinks: "Readplace found no links to save on that page or in that feed. Paste a link to another page or feed.",
	},
	exportPage: {
		title: "Export your data",
		subtitle: "Your data belongs to you. Download a list of the articles you saved, anytime.",
		included: {
			title: "What's included",
			entries: "An entry for every saved article (unread and read)",
			urls: "Original URLs and article metadata",
			readTimestamps: "Read timestamps",
			wordCounts: "Word counts and estimated read times",
			highlights: "Highlights and notes, with the passage and your note",
			readingPlace: "Your place in an article, as the first words of the paragraph",
			highlightsDeleted: "Highlights and notes are deleted with the article, and with your account. When you remove articles with Bulk Action, they are kept for 30 days so you can restore the articles, and are then deleted unless one of your readlists holds the article, or holds a link Readplace has not been able to open yet that may lead to it.",
		},
		format: {
			title: "Format",
			before: "Your data is exported as a single",
			strong: "JSON file",
			after: "— a standard, open format that can be read by any programming language or text editor.",
		},
		howItWorks: {
			title: "How it works",
			before: "Readplace prepares your export in the background and emails you a download link when it's ready. The link is valid for",
			strong: "{ttlDays} days",
			after: ".",
		},
		start: "Email me my data",
		meta: {
			title: "Export your data — Readplace",
			description: "Download a list of the articles you saved on Readplace.",
		},
	},
	exportPreparing: {
		title: "Preparing your export",
		subtitle: "Check your inbox shortly.",
		building: "Building your archive can take a few minutes if you have a lot of saved articles. Readplace emails you a link as soon as it's ready.",
		validity: {
			before: "The download link will be valid for",
			strong: "{ttlDays} days",
			after: ".",
		},
		backToReadlist: "Back to Readlist",
	},
	installPage: {
		groups: {
			browsers: "Browsers & Devices",
			ai: "AI Assistants",
			notes: "Notes Apps",
		},
		browser: {
			outro: "You sign in once and your readlist syncs across every browser and device. Right-click to save all your open tabs, or a link you haven't opened yet.",
			firefox: {
				intro: "The extension saves the full page you're reading — the rendered article, not just what a link-only fetch would see.",
				cta: "Install Readplace for Firefox",
				demoAriaLabel: "Pinning Readplace to the Firefox toolbar from the extensions menu, then saving the page in one click",
			},
			chrome: {
				intro: "Works in Chrome, Edge, Brave, and other Chromium browsers.",
				cta: "Install Readplace for Chrome",
				demoAriaLabel: "Pinning Readplace to the Chrome toolbar from the extensions menu, then saving the page in one click",
			},
			demoCaption: "Pin Readplace once, then one click saves whatever you're reading.",
			title: "Readplace for {name}",
			unavailable: "The {name} extension is not available for download yet. Please check back soon.",
		},
		nativeApp: {
			outro: "Save what you want to read while you're out, then read it in the app or at readplace.com when you have the time. Any feedback is welcome in-app.",
			iphone: {
				demoAriaLabel: "Saving a page to Readplace from the iOS share sheet, and the article arriving at the top of the reading list",
				title: "Readplace on iPhone",
				lead: "Save links from any browser on your iPhone — no copy-paste, and no need to open the app to save. The same app runs on your Mac.",
				cta: "Install Readplace for iPhone",
			},
			android: {
				demoAriaLabel: "Saving a page to Readplace from the Android share sheet, and the article arriving at the top of the reading list",
				title: "Readplace on Android",
				lead: "Save links from any browser on your Android phone — no copy-paste, and no need to open the app to save.",
				cta: "Install Readplace for Android",
			},
			demoCaption: "Tap Share in any browser, choose Readplace, and the page is in your readlist.",
		},
		ai: {
			chatgpt: {
				intro: "Readplace is an official ChatGPT plugin. Add it in one click and ChatGPT can read your list and save links for you — the same MCP server, with no connector to configure.",
				promptLabel: "Or just ask ChatGPT",
				requirement: "You sign in to Readplace once when you add the plugin. The server URL above still works if you would rather add it as a custom connector yourself.",
			},
			gemini: {
				intro: "The same MCP server connects from the Gemini CLI. Add it once and Gemini can save pages to your readlist and read your list back, right inside the conversation.",
				promptLabel: "Run this once",
				requirement: "Free from the Gemini CLI — no paid plan. Connecting inside the Gemini app instead needs Google AI Ultra, where custom connectors live in Gemini Spark.",
			},
			claude: {
				intro: "Readplace is listed in Claude's connector directory. Add it in one click and Claude can save pages to your readlist and read your list back — the same MCP server, with no connector to configure.",
				promptLabel: "Or just ask Claude",
				requirement: "You sign in to Readplace once when you add the connector. The server URL above still works if you would rather add it as a custom connector yourself.",
			},
			directInstall: "Add Readplace to {name}",
			title: "Connect Readplace to {name}",
			serverUrl: "Server URL",
			copy: "Copy",
			afterConnect: "Once connected, saving is one sentence: “{prompt}”",
			oauthNote: "You sign in once with OAuth — {name} never sees your password, and you can revoke access at any time.",
			fullGuide: "Full setup guide",
			otherClients: "Perplexity, Claude Code, Cursor, VS Code, and other MCP clients connect the same way: paste the server URL above and sign in once.",
			seeFullGuide: "See the full guide",
		},
		obsidian: {
			title: "Readplace in Obsidian",
			lead: "Syncs the articles you save into your Obsidian vault as Markdown notes.",
			cta: "Add Readplace to Obsidian",
			setup: "Install and enable Readplace from Community plugins. In Settings → Readplace, sign in, approve the connection in your browser, then choose Return to Obsidian and run Sync now.",
		},
		meta: {
			title: "Install Readplace — Browser, Phone, AI & Obsidian",
			description:
				"Install the Readplace browser extension for {browsers}, {appPitches}, connect your AI assistant, or sync saved articles into Obsidian.",
			appPitches: {
				iphone: "get the iPhone app on the App Store",
				android: "get the Android app on Google Play",
			},
			ogImageAlt: "The Readplace readlist listing saved articles with thumbnails and short previews",
		},
		title: "Install Readplace",
		subtitle: "Save articles from your browser, phone or AI assistant, and sync them into your Obsidian vault.",
		groupsLabel: "Platform",
		structuredData: {
			description:
				"Save articles from the {browsers} browser extension, {shareSheets}, or a connected AI assistant, and sync them into Obsidian.",
			shareSheets: {
				iphone: "the iPhone share sheet",
				android: "the Android share sheet",
			},
			apps: {
				iphone: {
					name: "Readplace for iPhone",
					description:
						"Save any page to your Readplace reading list from the iPhone share sheet, then read it in the app with its TL;DR.",
				},
				android: {
					name: "Readplace for Android",
					description:
						"Save any page to your Readplace reading list from the Android share sheet, then read it in the app with its TL;DR.",
				},
			},
			breadcrumb: {
				home: "Home",
				install: "Install",
			},
		},
	},
	uploadPage: {
		meta: {
			title: "Upload — Readplace",
			description: "Upload a file to read or listen to in Readplace.",
		},
		heading: "Upload",
		guestNotice: "You can upload now and sign up when you save it.",
		chooseFile: "Choose a file",
		upload: "Upload",
		uploaded: "Your file is uploaded.",
		continue: "Continue",
		review: {
			stillChecking: "Still checking your book…",
			checkAgain: "Check again",
			overrun: "Readplace couldn't finish checking this book. Upload it again.",
			uploadAgain: "Upload again",
			save: "Save to my library",
			transcriptMinutes: "Uses {used} of your {allowance} transcript minutes today",
			duration: "{minutes} min",
			meta: {
				title: "{heading} — Readplace",
				description: {
					book: "Review an uploaded book before saving it to Readplace.",
					audio: "Review an uploaded audio file before saving it to Readplace.",
					video: "Review an uploaded video before saving it to Readplace.",
				},
			},
		},
	},
	uploadDropzone: {
		primary: "Choose a file or drag it here",
		upload: "Upload",
		preparing: "Preparing upload…",
		progress: {
			uploading: "Uploading {loaded} of {total} ({percent})",
			kilobytes: "{size} KB",
			megabytes: "{size} MB",
		},
		bookFallback: {
			before: "Reading a book? Use the",
			link: "book upload page",
			after: ".",
		},
		meta: {
			linkFormats: "HTML, JSON, or plain text",
			maxSize: {
				lead: "Max ",
			},
			maxLinks: "Up to {count} links",
			orKind: {
				lead: "or {format} up to ",
			},
		},
		messages: {
			unsupported:
				"That file type isn't supported. Choose a list of links (HTML, JSON, CSV, or plain text) or {formats}.",
			failed: "The upload didn't go through. Try again.",
		},
	},
	downloadGuide: {
		cancel: "Cancel",
		download: "Download EPUB",
		otherDevices: "The file also reads on a Kindle, through Send to Kindle, or on a Kobo over USB.",
		learnMore: "Learn more",
	},
	byteSize: {
		megabytes: "{megabytes} MB",
	},
} as const;
