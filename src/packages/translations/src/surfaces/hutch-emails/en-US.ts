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
		title: "Your Readplace trial ends soon",
		cta: "Keep using Readplace",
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
		choice: "Your trial ends on {trialEnd}. If you upgrade, you pay when you complete the purchase: {prices}",
		withoutCard: "Without a card, your account moves to the free plan when the trial ends and keeps everything you saved.",
	},
	sendEpubEmail: {
		subject: "Your EPUB of “{title}”",
		title: "Your EPUB from Readplace",
		attached: "The EPUB of “{title}” is attached to this email.",
		kindleReason: "Readplace sent it to your Send to Kindle address because you pressed Send to Kindle.",
		selfReason: "Readplace sent it to you because you pressed Email me the EPUB.",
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
		title: "Your Readplace payment didn't go through",
		cta: "Update your card",
		retriesFail:
			"If every retry fails, the subscription cancels and your account moves to the free plan. If something looks wrong on my end, just reply and I'll sort it out personally.",
	},
	trialFeedbackEmail: {
		title: "Hii Fayner here! So you tried Readplace.. what was missing?",
	},
	inboxFirstArrivalEmail: {
		title: "Your first email landed in your Readplace Inbox",
	},
	automationSavesHeldEmail: {
		title: "Links sent to your Readplace Inbox are waiting",
		openingAfter:
			" just arrived in your Readplace Inbox, but the articles weren't saved to All — your account is on the free plan, and the Inbox saves automatically only on a paid plan.",
		reassurancePrefix:
			"Don't worry, you didn't lose anything. The email and its links stay in your Inbox. You can save them yourself, and new emails go back to saving automatically, once ",
		reassuranceLink: "you upgrade",
		ctaLabel: "See the links waiting",
		optOut: {
			before: "If you'd rather not continue, ",
			link: "disable your custom emails",
			after: " and nothing more will be forwarded and you will stop receiving these emails.",
		},
	},
	welcomeEmail: {
		title: "Welcome to Readplace",
	},
	passwordResetEmail: {
		title: "Reset your password — Readplace",
	},
	verificationEmail: {
		title: "Verify your email — Readplace",
	},
	userDataExportEmail: {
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
} as const;
