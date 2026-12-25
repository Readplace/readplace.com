import { STRIPE_TRIAL_PERIOD_DAYS } from "../../../domain/stripe/stripe-trial-config";
import {
	firstDaysStatement,
	freePlanStatement,
	freePriceStatement,
	savesStayStatement,
	upgradeStatement,
} from "../../price-statement";
import { CREATE_FREE_ACCOUNT, FREE_PLAN_CLOSE, founderLine, SIGNUP_NOTE } from "./landing-pages.copy";
import type { LandingPageContent } from "./landing-pages.types";

export const FREE_READ_IT_LATER_APP_CONTENT: LandingPageContent = {
	lastModified: "2026-12-25",
	title: "Free Read-It-Later App: What the Free Plan Includes | Readplace",
	description:
		"Readplace is a free read-it-later app with no card and no in-app ads. See what the free plan includes, where its daily limits are, and what the paid plan adds.",
	keywords:
		"free read it later app, free read-it-later app, read it later free, free Pocket alternative, free reading list app, read it later app without a subscription",
	headline: "A free read-it-later app, and what its free plan includes",
	eyebrow: "The free plan",
	titleLead: "The #1 free ",
	titleHighlight: "read-it-later app",
	titleTail: ".",
	lede: "Save articles from your browser, your phone or an AI chat, and read them on a clean page with an AI TL;DR at the top. An account costs nothing and no card is asked for. New saves have daily limits on the free plan; reading what you saved has none.",
	ogImageAlt: "Readplace — a free read-it-later app, with what its free plan includes.",
	primaryAction: CREATE_FREE_ACCOUNT,
	secondaryActions: [],
	reassurance: "No card. Google, Apple, or an email address — about twenty seconds.",
	stepsTitle: "What a free account does",
	stepsLede: "Everything here works without paying.",
	steps: [
		{
			heading: "Save from anywhere",
			body: "The Chrome or Firefox extension, the iPhone or Android share sheet, an AI assistant, an import of an old export file, or a pasted link.",
		},
		{
			heading: "Read on a clean page",
			body: "Every saved article opens in a reader view with its reading time and an AI TL;DR at the top. Your copy stays readable even if the original goes down.",
		},
		{
			heading: "Highlight, note and export",
			body: "Highlights and notes have no limit. A list of everything you saved exports as one JSON file.",
		},
	],
	proof: {
		title: "Who you are trusting with it",
		founderLine: founderLine("free-read-it-later-app"),
	},
	mechanismTitle: "Why new saves have a daily limit",
	mechanismLede: "A save is more than a bookmark.",
	mechanismParagraphs: [
		"Readplace fetches every new save, cleans it into a reader view and writes its TL;DR. The free plan takes a limited number of new saves a day, and the paid plan lifts that limit.",
		"Opening an article you already saved does none of that work again, so reading is never limited.",
		"No in-app ads or data resale on any plan.",
	],
	comparisons: [],
	limitsTitle: "What the free plan doesn't include",
	limits: [
		"The Inbox, Next read, Past reads, readlist purpose filtering and Gmail need the paid plan.",
		"New saves have a daily limit, whichever way you save: the extension, the apps, an import or an AI assistant.",
		"Pages read by OCR, book uploads, AI assistant tool calls and exports have daily limits too.",
		"Readplace tells you when you reach a limit, and everything you already saved still opens.",
	],
	faq: [
		{
			question: "Is Readplace really free?",
			answer: `Yes. ${freePlanStatement()} An account that never upgrades stays on the free plan.`,
		},
		{
			question: "Do I need a credit card?",
			answer: "No. A card is asked for only when you upgrade.",
		},
		{
			question: "What are the daily limits?",
			answer:
				"On the free plan, new saves have a daily limit, and so do pages read by OCR, book uploads, AI assistant tool calls and exports. Reading, highlights and notes have none. When you reach a limit Readplace says so, and everything you already saved still opens.",
		},
		{
			question: "What does the paid plan add?",
			answer: upgradeStatement(),
		},
		{
			question: `What happens in the first ${STRIPE_TRIAL_PERIOD_DAYS} days?`,
			answer: `${firstDaysStatement()} No card is asked for, and when the ${STRIPE_TRIAL_PERIOD_DAYS} days end the account stays on the free plan unless you upgrade.`,
		},
		{
			question: "Can I import my Pocket export for free?",
			answer: `Yes. Upload the file on the import page and review it before you make an account. In a new account's first ${STRIPE_TRIAL_PERIOD_DAYS} days the whole import is saved. On the free plan, the links over the day's allowance stay selected so you can save them the next day.`,
		},
		{
			question: "Does the free plan show ads or sell my data?",
			answer: "No. Readplace doesn't show ads in the app or sell your data. If your first visit to Readplace starts on the EPUB converter or the EPUB guide in Australia, Readplace may automatically share that visit with Meta to measure and show ads on Facebook and Instagram. For up to 7 days after that visit, Readplace may also tell Meta each time you open a Readplace page while signed out, but not which page. You can turn off sharing on the privacy policy page.",
		},
	],
	offer: {
		title: "Free, with a paid plan when you want more",
		paragraphs: [`${freePriceStatement()} ${savesStayStatement()}`, FREE_PLAN_CLOSE],
		note: SIGNUP_NOTE,
	},
	closeTitle: "Save the next article you mean to read",
	closeNote: "No card, and every article you save stays readable.",
};
