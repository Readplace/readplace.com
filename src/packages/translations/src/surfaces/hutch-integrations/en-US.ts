export const enUS = {
	gmailReadlistPicker: {
		smartMatchingHint: "Each Smart Readlist automatically adds linked articles that match its preferences, even if you leave it unchecked here.",
	},
	gmailDelivery: {
		issue: "Each issue is saved as one article to All and the destinations you choose. Links that match saved readlist preferences are saved separately.",
		links: "Each linked article is saved to All and checked against your saved readlist preferences. The issue stays in Inbox.",
		both: "The issue is saved to All and the destinations you choose. Each linked article is also saved to All and checked against your saved readlist preferences.",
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
			upgrade: "Upgrade",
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
	},
	upload: {
		heading: "Upload {kinds}",
		unsupportedType: "That file type isn't supported. Upload {formats}.",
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
			},
			audio: {
				noun: "an audio file",
				format: "an MP3 or M4A file",
				description: "Audio: MP3 or M4A, up to {ceiling}.",
			},
			video: {
				noun: "a video",
				format: "an MP4 file",
				description: "Video: MP4, up to {ceiling}.",
			},
		},
		refusal: {
			bookQuota: {
				before: "You've reached today's limit for book uploads. You can upload another book after",
				after: ".",
			},
		},
	},
	mcpConnect: {
		access: "The MCP tools offer no delete action. The connection also gives the assistant access to saved newsletter issues and lets it open a browser session to read your Readplace inbox. A browser session the assistant opened can stay signed in after you disconnect it.",
	},
	developers: {
		createSessionAccess: "This session can open the Readplace inbox and read imported and forwarded message bodies. The token can read saved newsletter issues and summaries. Disconnecting Gmail preserves these copies and your app grant. Disconnecting through Connected apps can leave an existing browser session signed in. Revoking a self-registered app's token also leaves its session signed in. Clear its cookie from your web view when disconnected.",
		browserHandoffSignedIn: "A browser that opens the handoff page with that code is signed in as the reader and can open the Readplace inbox.",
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
} as const;
