export const enUS = {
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
		summary: {
			title: { one: "{count} app connected", other: "{count} apps connected" },
			description: "Extensions, apps and AI assistants that can reach your Readplace account.",
		},
	},
	billing: {
		freeChip: "Free plan",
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
		termsNote: {
			chargeToday: "You pay today, when you complete the purchase.",
			cardOnFile: "Choosing a plan charges your card on file today.",
		},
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
} as const;
