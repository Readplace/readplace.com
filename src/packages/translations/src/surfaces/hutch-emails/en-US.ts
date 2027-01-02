export const enUS = {
	ageLockEmail: {
		subject: "your Readplace account is paused",
		title: "Your Readplace account is paused",
		reported:
			"The Readplace app reported that the person using your account is under 13. Readplace is for people 13 and over, so the account is paused: it is signed out everywhere and cannot use Readplace.",
		deletion:
			"Unless you confirm within 30 days that this is your account and that you are 13 or over, the account and its data are deleted.",
		cta: "This is my account and I am 13 or over",
	},
	trialReminderEmail: {
		subject: "your Readplace trial ends in {days} days",
		noAds: "Readplace has no venture capital and shows no ads in the app. A subscription covers the running expenses.",
		ifNot:
			"If it hasn't, no action needed. Either way, I'd genuinely like to know what would make it worth keeping: just reply. I respond to all replies personally.",
		title: "Your Readplace trial ends soon",
		cta: "Keep using Readplace",
		ctaPlain: "Upgrade: {ctaUrl}",
		upgrade:
			"If Readplace has earned a place in how you read, you can upgrade from your account page. It takes about a minute, and you pay when you complete the purchase.",
		trialEnds:
			"Your trial of Readplace ends in {days} days. I don't ask for a card up front, so nothing gets charged.",
		freePlan: {
			noSaves: "When the trial ends, your account moves to the free plan, and you can keep saving within daily limits.",
			withSaves: {
				one: "When the trial ends, your account moves to the free plan: the {count} article you've saved stays, and you can keep saving within daily limits.",
				other: "When the trial ends, your account moves to the free plan: the {count} articles you've saved stay, and you can keep saving within daily limits.",
			},
		},
	},
	trialNudgeEmail: {
		footerReason: "You're getting this because you started a Readplace trial on {date}.",
		choice: "Your trial ends on {trialEnd}. If you upgrade, you pay when you complete the purchase: {prices}",
		withoutCard: "Without a card, your account moves to the free plan when the trial ends and keeps everything you saved.",
	},
	trialDay3Email: {
		replyInvitation: "If something didn't save the way you expected, reply to this email — it comes straight to me.",
		install: {
			extension: {
				paragraph:
					"On your computer, the browser extension saves the page you're on in one click, so the next one doesn't wait for you to come back here.",
				label: "Add the extension",
				plain: "Add the extension: {url}",
			},
			iphone: {
				paragraph:
					"On your iPhone, the Readplace app adds Readplace to the share sheet, so an article in Safari, Mail or a newsletter app is one tap from your readlist.",
				label: "Get the iPhone app",
				plain: "Get the iPhone app: {url}",
			},
		},
		subject: {
			one: "the article you saved in Readplace",
			other: "the {count} articles you've saved in Readplace",
		},
		heading: {
			one: "Your first save",
			other: "Your first {count} saves",
		},
		intro: {
			one: "You've saved {count} article since {date}. Here it is:",
			other: "You've saved {count} articles since {date}. Here they are:",
		},
		moreLine: "and {count} more in your readlist.",
	},
	trialDay7Email: {
		subject: "Your readlist, a week in",
		waitingLine: "Still waiting for you:",
		continueReading: "Continue reading",
		continueReadingPlain: "Continue reading: {url}",
		savedArticles: {
			one: "{count} article",
			other: "{count} articles",
		},
		introSaved: "In your first week you saved {saved}.",
		introSavedAndRead: "In your first week you saved {saved} and read {read}.",
	},
	gmailNewsletterNoticeEmail: {
		cta: "Choose readlists",
		ctaPlain: "Choose readlists: {ctaUrl}",
		single: {
			subject: "Choose readlists for {label}",
			opening: {
				beforeUnnamed: "Readplace recognizes this newsletter in your Gmail: ",
				beforeNamed: "Readplace recognizes {name} in your Gmail: ",
				after: ". It is ready to connect to your readlists.",
			},
			paragraph:
				"Choose readlists and Save to send its future emails to Readplace. What you choose to save — the issue itself, the articles it links to, or both — goes to All and any readlists you pick. You can also choose to import earlier unread messages from the last {days} days.",
			footer: "You are receiving this email because you haven't chosen readlists for this newsletter. This is a one-time notification for {label}.",
		},
		group: {
			subject: "Choose readlists for {count} newsletters",
			introLine: "Readplace recognizes {count} newsletters in your Gmail that are ready to connect to your readlists:",
			paragraph:
				"Choose readlists for a newsletter and Save to send its future emails to Readplace. What you choose to save — the issue itself, the articles it links to, or both — goes to All and any readlists you pick. You can also choose to import earlier unread messages from the last {days} days.",
			footer: "You are receiving this email because you haven't chosen readlists for these newsletters. This is a one-time notification for each of them.",
		},
		waiting: {
			one: "{count} more newsletter is waiting and will be in your next email in about {days} days.",
			other: "{count} more newsletters are waiting and will be in your next email in about {days} days.",
		},
		waitingOverMax:
			"{count} more newsletters are waiting; up to {max} of them will be in your next email in about {days} days.",
	},
	sendEpubEmail: {
		subject: "Your EPUB of “{title}”",
		title: "Your EPUB from Readplace",
		attached: "The EPUB of “{title}” is attached to this email.",
		kindleReason: "Readplace sent it to your Send to Kindle address because you pressed Send to Kindle.",
		selfReason: "Readplace sent it to you because you pressed Email me the EPUB.",
		weeklyBookName: "Readplace weekly book",
		weeklyBookReason: "Readplace sent it to your Send to Kindle address because you turned on the weekly book.",
		koboHeading: "Getting it onto a Kobo",
		koboSteps: {
			connect: "Connect your Kobo to your computer with its USB cable.",
			copy: "Save the attached EPUB, then copy it into the Kobo's storage, which your computer shows as a drive.",
			eject: "Eject the Kobo before you unplug it. The book then appears in its library.",
		},
		guideBefore: "Other e-readers take the same file: ",
		guideLink: "read your saved articles on a Kindle or Kobo",
		guideAfter: ".",
		guidePlain: "Read your saved articles on a Kindle or Kobo: {guideUrl}",
		signoff: "— Readplace",
	},
	paymentFailedEmail: {
		subject: "your Readplace payment didn't go through",
		cardExpired: "Your Readplace payment didn't go through — usually that means the card on file expired or was replaced.",
		newCard:
			"Add a new card on your account page, then choose “Make primary” on it — only the primary card is charged, so adding one without promoting it leaves the failing card in place. Once it is primary, the next automatic retry uses it.",
		title: "Your Readplace payment didn't go through",
		cta: "Update your card",
		ctaPlain: "Update your card: {ctaUrl}",
		retriesFail:
			"If every retry fails, the subscription cancels and your account moves to the free plan. If something looks wrong on my end, just reply and I'll sort it out personally.",
	},
	trialFeedbackEmail: {
		subject: "your Readplace trial ended: here's what switched off",
		trialEnded:
			"Your {days}-day Readplace trial has ended, and your account is now on the free plan. Nothing was charged.",
		kept: {
			noSaves: "You can keep saving new links within daily limits.",
			withSaves: {
				one: "The article you saved is still yours to read.",
				other: "The {count} articles you saved are still yours to read.",
			},
		},
		switchedOffHeading: "Here's what switched off:",
		switchedOff: {
			newsletters: {
				name: "Newsletters that save themselves.",
				loss: "Links from your Readplace Inbox and Gmail newsletters no longer go into your readlists.",
			},
			smartReadlists: {
				name: "Smart Readlists.",
				loss: "New saves are no longer sorted into the readlists they fit.",
			},
			suggestions: {
				name: "Next read and Past reads.",
				loss: "You no longer see what to read next from your library, or what you've already read on the same topic.",
			},
			dailyLimits: {
				name: "Saving without the free plan's daily limits.",
				loss: "New links now have a daily limit.",
			},
		},
		upgrade:
			"Upgrade and they all switch back on: {yearlyMonthly} a month, billed yearly, or {monthlyPeriod}. You pay when you complete the purchase.",
		cta: "Switch them back on",
		ctaPlain: "Switch them back on: {url}",
		askWhy:
			"Not upgrading? Tell me why in one sentence: a missing feature, the price, or something that didn't work. I read and answer every reply myself.",
		footerReason: "You're getting this because your Readplace trial ended.",
	},
	inboxFirstArrivalEmail: {
		subject: "Your first email landed in your Readplace Inbox",
		cta: "See it in your Inbox",
		ctaPlain: "See it in your Inbox: {ctaUrl}",
		opening: {
			before: "The first email to your custom email ",
			after: " just came through.",
		},
		paragraph: {
			issue: "From here on, every email sent to that custom email shows up in your Inbox, and Readplace saves the issue itself as an article in All, your main readlist, so you can read it later.",
			links: "From here on, every email sent to that custom email shows up in your Inbox, and Readplace saves the articles it links to into All, your main readlist, so you can read them later.",
			both: "From here on, every email sent to that custom email shows up in your Inbox, and Readplace saves both the issue itself and the articles it links to into All, your main readlist, so you can read them later.",
		},
		title: "Your first email landed in your Readplace Inbox",
	},
	automationSavesHeldEmail: {
		title: "Emails sent to your Readplace Inbox are waiting",
		subject: "emails sent to your Readplace Inbox are waiting",
		openingBefore: {
			withAddress: "An email to ",
			noAddress: "An email",
		},
		openingAfter:
			" just arrived in your Readplace Inbox, but nothing from it was saved to All — your account is on the free plan, and the Inbox saves automatically only on a paid plan.",
		reassurancePrefix:
			"Don't worry, you didn't lose anything. The email and its links stay in your Inbox. You can save the links yourself, and new emails go back to saving automatically, once ",
		reassuranceLink: "you upgrade",
		reassurancePlain:
			"Don't worry, you didn't lose anything. The email and its links stay in your Inbox. You can save the links yourself, and new emails go back to saving automatically, once you upgrade: {url}",
		ctaLabel: "See what's waiting",
		ctaPlain: "See what's waiting: {ctaUrl}",
		optOut: {
			before: "If you'd rather not continue, ",
			link: "disable your custom emails",
			after: " and nothing more will be forwarded and you will stop receiving these emails.",
			plain: "If you'd rather not continue, disable your custom emails and nothing more will be forwarded and you will stop receiving these emails: {url}",
		},
	},
	welcomeEmail: {
		heading: "Welcome to Readplace",
		cta: "See the ways to save",
		title: "Welcome to Readplace",
		thanks: "Thanks for joining — really glad you're here.",
		why: "I started Readplace because I wanted a quiet place to keep the things I want to read later, without the noise of a feed or the rot of bookmarks.",
		saveAnywhere: "Save from wherever you read — {surfaces}.",
		feedback: "Your feedback shapes what Readplace builds next.",
	},
	passwordResetEmail: {
		heading: "Reset your password",
		body: "Click the button below to set a new password for your Readplace account. This link expires in one hour.",
		cta: "Reset password",
		ignore: "If you didn't request a password reset, you can ignore this email.",
		title: "Reset your password — Readplace",
		subject: "Reset your password — Readplace",
	},
	verificationEmail: {
		heading: "Verify your email",
		body: "Click the button below to verify your email address and activate your Readplace account.",
		cta: "Verify email",
		ignore: "If you didn't create a Readplace account, you can ignore this email.",
		title: "Verify your email — Readplace",
		subject: "Verify your email — Readplace",
	},
	userDataExportEmail: {
		heading: "Your export is ready",
		body: "Readplace packaged {articles} as a single JSON file. Click the button below to download it. The link expires in {days} days.",
		articleCount: {
			one: "{count} article",
			other: "{count} articles",
		},
		cta: "Download my data",
		fallback: {
			before: "If the button above doesn't work, ",
			link: "use this download link",
			after: ".",
		},
		title: "Your Readplace export is ready",
	},
	chargeReminder: {
		subject: "your Readplace membership starts on {chargeDate}",
		title: "Your Readplace membership starts soon",
		charge: {
			stated:
				"Your free trial ends on {chargeDate}. You added a card when you upgraded, so your membership starts on its own — {amount} charged to the card on file on {chargeDate}, {renewal}.",
			unstated:
				"Your free trial ends on {chargeDate}. You added a card when you upgraded, so your membership starts on its own — the plan you are on is charged to the card on file on {chargeDate}, then renews automatically at the end of each billing period.",
		},
		renewal: {
			unknownPlan: "then renews automatically at the end of each billing period",
			samePrice: {
				monthly: "then once a month after that",
				yearly: "then once a year after that",
				triennial: "then once every 3 years after that",
			},
			atListPrice: {
				monthly: "then {listPrice} once a month after that",
				yearly: "then {listPrice} once a year after that",
				triennial: "then {listPrice} once every 3 years after that",
			},
		},
		cancel:
			"Changed your mind? Cancel any time before {chargeDate} from your account page — the button below takes you there — and nothing is charged.",
		questions: "Questions about the charge or the timing — just reply. I answer everything personally.",
		cta: "Manage your subscription",
		ctaPlain: "Manage your subscription: {ctaUrl}",
		signoff: "— Fayner Brack, Founder & CEO",
	},
	welcomeConnectorEmail: {
		thanks: "Thanks for connecting Readplace to {assistant} — really glad you're here.",
		howItWorks:
			"When you ask {assistant} to save a page, Readplace keeps a clean copy of the article in your readlist. You can ask {assistant} what's waiting there, and the original sources are still in Readplace after the conversation ends.",
		outsideChat:
			"Most of what's worth keeping turns up outside a chat. On your computer, the browser extension saves the page you're on in one click. On your iPhone, the Readplace app adds Readplace to the share sheet.",
		footerReason: "You're getting this because you created a Readplace account from {assistant}.",
	},
	emailCopy: {
		replyBreaks: "If anything breaks or feels off, just reply to this email — it comes straight to me, and I read everything.",
		founderSignoff: "— Fayner Brack, Founder & CEO",
		founderSenderName: "Fayner from Readplace",
		replyInvitation: "If you have any questions, please reply to this email",
	},
	queueDigestEmail: {
		subject: "Waiting in your readlist",
		starterSubject: "Your Hacker News picks are ready",
		continueReading: "Continue reading",
		starterContinue: "Read your Hacker News picks",
		continueReadingPlain: "Continue reading: {url}",
		starterContinuePlain: "Read your Hacker News picks: {url}",
		keepReadplace: "Keep Readplace",
		keepReadplacePlain: "Keep Readplace: {url}",
		unsubscribe: "Stop these emails",
		unsubscribePlain: "Stop these emails: {url}",
		kindleGuide: "How Send to Kindle works",
		kindleGuidePlain: "How Send to Kindle works: {url}",
		footerReason: {
			regular:
				"You're getting this because Readplace sends a one-time reminder for articles that stay unread in your readlist for {days} days.",
			saves: "You're getting this because you save articles to Readplace.",
		},
		intro: {
			regular: {
				one: "This article is ready and has been in your readlist for some time but is still unread. This is a one-time reminder about it.",
				other: "These {count} articles are ready and have been in your readlist for some time but are still unread. This is a one-time reminder about them.",
			},
			pay: {
				one: "{count} article you saved is ready to read.",
				other: "{count} articles you saved are ready to read.",
			},
			starter: {
				one: "Readplace selected ten articles from Hacker News for you once. {count} pick is still unread. They're in All and Hacker News picks; you can read, file, or delete them.",
				other: "Readplace selected ten articles from Hacker News for you once. {count} picks are still unread. They're in All and Hacker News picks; you can read, file, or delete them.",
			},
		},
		attachment: {
			one: "The article above is attached as an EPUB. To read it on a Kindle, forward this email to your Send to Kindle address.",
			other: "The {count} articles above are attached as one EPUB book. To read them on a Kindle, forward this email to your Send to Kindle address.",
		},
	},
	queueDigestUnsubscribe: {
		seoTitle: "{title} — Readplace",
		otherEmailsContinue: "Emails about your account and billing still arrive.",
		confirm: {
			title: "{label}?",
			body: "You'll stop getting \"{subject}\" and Readplace's other check-in emails.",
		},
		done: {
			title: "You've stopped these emails",
			body: "Readplace won't send you \"{subject}\" or other check-in emails again.",
		},
		invalid: {
			title: "Couldn't read this unsubscribe link",
			body: "The link is incomplete or has been changed. Use the \"{label}\" link at the bottom of your latest email from Readplace.",
		},
	},
} as const;
