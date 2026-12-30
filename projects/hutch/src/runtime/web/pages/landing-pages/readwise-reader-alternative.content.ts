import { pricingPlans, withInternalTracking } from "@packages/web-shell";
import { freePriceStatement, savesStayStatement } from "../../price-statement";
import {
	PASTE_A_LINK,
	PLAN_CHOICES,
	READER_SHOT,
	FREE_PLAN_CLOSE,
	CREATE_FREE_ACCOUNT,
	founderLine,
	SIGNUP_NOTE,
	bodyLink,
} from "./landing-pages.copy";
import type { LandingPageContent } from "./landing-pages.types";

export const READWISE_READER_ALTERNATIVE_CONTENT: LandingPageContent = {
	lastModified: "2026-12-27",
	title: "Readwise Reader Alternative, With the Gaps Listed | Readplace",
	description:
		"Readplace next to Readwise Reader, row by row: what it does for less, and the RSS and podcast subscriptions, YouTube and listening features it doesn't have.",
	keywords:
		"readwise reader alternative, cheaper readwise reader, read it later app with ai summaries",
	headline: "A Readwise Reader alternative, with the gaps listed",
	eyebrow: "For readers pricing out Readwise Reader",
	titleLead: "What Reader does that this ",
	titleHighlight: "doesn't",
	titleTail: ", in one table.",
	lede: `Readplace saves articles, PDFs and newsletter links, writes an AI TL;DR for each, and costs ${pricingPlans().yearly.periodDisplay}, or ${pricingPlans().monthly.totalDisplay} month to month. Readwise Reader does much more. The table lists what Reader has that Readplace doesn't, so you can check the rows you'd miss.`,
	ogImageAlt: "Readplace and Readwise Reader compared row by row, gaps included.",
	primaryAction: {
		key: "try-reader",
		label: "Open in reader view",
		href: "/view",
		input: PASTE_A_LINK,
	},
	secondaryActions: [],
	reassurance: "Paste any article or PDF link and read it. No account.",
	stepsTitle: "Try it against your own reading",
	stepsLede: "Three steps, and the first needs no account.",
	steps: [
		{
			heading: "Paste a link you saved in Reader",
			body: "It opens in the Readplace reader with its AI TL;DR on top, so you can compare the two on the same article.",
		},
		{
			heading: "Make a free account when it's worth it",
			body: `An account is free, with no card and daily limits on new saves. Save from the Chrome or Firefox extension, the iPhone share sheet, or an AI assistant.`,
		},
		{
			heading: "Bring the links across",
			body: "Any export file with links in it goes through the import page, which lists every link for you to keep or drop before anything is saved.",
		},
	],
	proof: {
		title: "The reader you'd be switching to",
		screenshot: {
			...READER_SHOT,
			caption: "The reader a pasted link opens into, with its TL;DR expanded.",
		},
		founderLine: founderLine("readwise-reader-alternative"),
	},
	mechanismTitle: "Readplace and Readwise Reader, row by row",
	mechanismLede: "It's a narrower product, and the narrow part is the point.",
	mechanismParagraphs: [
		`Price. Free, with daily limits on new saves; the paid plan is ${pricingPlans().yearly.monthlyDisplay}/month billed yearly, or ${pricingPlans().monthly.totalDisplay} month to month. <a href="${bodyLink("readwise-reader-alternative", "/blog/readwise-reader-pricing", "readwise-reader-pricing")}">What each Readwise plan costs</a>.`,
		`Scanned PDFs. A scanned page with no text of its own is read from its pixels, and a cleanup pass that changes a number is discarded. <a href="${bodyLink("readwise-reader-alternative", "/pdf-ocr", "pdf-ocr")}">How the checks work</a>.`,
		`Leaving. If you stop paying, the account moves to the free plan rather than being locked, and export needs only a sign-in. <a href="${bodyLink("readwise-reader-alternative", "/read-it-later-that-wont-die", "free-plan")}">What happens when a subscription ends</a>.`,
		`AI assistants. ChatGPT, Claude and Gemini can save to and read from a readlist. <a href="${bodyLink("readwise-reader-alternative", "/ai-reading-list", "ai-reading-list")}">How the assistant connection works</a>.`,
	],
	comparisons: [
		{
			title: "Readplace and Readwise Reader",
			competitorName: "Readwise Reader",
			note: "Readwise Reader's column comes from readwise.io on Oct 1, 2026, and its price from readwise.io on Dec 25, 2026. Check it there before you decide.",
			rows: [
				{
					feature: "Price",
					readplace: `${pricingPlans().yearly.periodDisplay}, or ${pricingPlans().monthly.totalDisplay} month to month`,
					competitor: "$119.88/year with Highlights ($9.99/month billed annually, $12.99 month to month). Reader alone is $95.88/year",
				},
				{
					feature: "Free use",
					readplace: "Free plan, with daily limits on new saves",
					competitor: "30-day trial, no card",
				},
				{ feature: "AI summaries", readplace: "TL;DR on every save", competitor: "Ghostreader" },
				{
					feature: "PDFs",
					readplace: "Link, extension or iPhone share sheet, scans read by OCR",
					competitor: "Upload, up to 500 MB",
				},
				{ feature: "EPUB", readplace: "Download any article as an EPUB, or upload your own, DRM-free, up to 200 MB", competitor: "Upload EPUB books" },
				{
					feature: "Newsletters",
					readplace: "One address per newsletter, article links saved. A Gmail sender can save the whole issue",
					competitor: "Email address, issues saved in Reader",
				},
				{
					feature: "Highlights and notes",
					readplace: "One colour, a note on each, in your markdown and EPUB downloads",
					competitor: "Yes, exported to Notion, Obsidian and more",
				},
				{ feature: "RSS subscriptions", readplace: "No", competitor: "Yes" },
				{ feature: "YouTube", readplace: "No", competitor: "Watch and highlight the transcript" },
				{
					feature: "Podcasts",
					readplace: "MP3, M4A or M4B files you upload, with a timestamped transcript",
					competitor: "Episodes from Spotify, Overcast and Apple Podcasts",
				},
				{ feature: "Video files", readplace: "MP4 or M4V files you upload, with a timestamped transcript", competitor: "Not reported" },
				{ feature: "Listening", readplace: "No", competitor: "Yes, AI voices" },
				{
					feature: "Kindle",
					readplace: "Send to Kindle emails an article's EPUB",
					competitor: "Sends documents to a Kindle",
				},
				{ feature: "Offline reading", readplace: "Yes, web and iPhone", competitor: "Yes" },
				{
					feature: "Apps",
					readplace: "iPhone, Mac and Android, Chrome and Firefox extensions",
					competitor: "iOS, Android, Mac, Windows, Chrome, Firefox and Safari extensions",
				},
				{
					feature: "After you stop paying",
					readplace: "Free plan: reading, saving within daily limits, and export keep working",
					competitor: "Not reported",
				},
				{ feature: "Hosting", readplace: "Sydney, Australia", competitor: "Not reported" },
			],
		},
	],
	limitsTitle: "What this does not do",
	limits: [
		"No highlight sync to Notion or Logseq. The Obsidian plugin copies highlights in with the article, but a new highlight alone doesn't update a note already there.",
		"No RSS or podcast subscriptions.",
		"No listening or text-to-speech.",
		"No full-text search across saved articles.",
		"A newsletter address brings the article links across, not the email body as an article. Saving a whole issue takes a connected Gmail account, which needs the paid plan.",
	],
	faq: [
		{
			question: "Is Readplace cheaper than Readwise Reader?",
			answer: `Yes. Readplace has a free plan with daily limits on new saves, and its paid plan is ${PLAN_CHOICES}. On Dec 25, 2026, Readwise listed Reader at $119.88/year with Highlights ($9.99/month billed annually, or $12.99 month to month), or $95.88/year on its own.`,
		},
		{
			question: "Can I move my Reader library across?",
			answer:
				"The links, yes. Upload any export file with links in it on the import page and pick what to keep. Highlights and notes don't come across; highlight again as you read.",
		},
		{
			question: "Does Readplace have highlights?",
			answer:
				"Yes: one colour and a note per highlight. When a re-crawl changes the article, a highlight follows its passage or is listed as not found, never moved.",
		},
		{
			question: "Is there an Android app?",
			answer: "Yes. The Readplace Android app is on Google Play and saves from the share sheet.",
		},
		{
			question: "Do I need an account to try it?",
			answer: "No. Paste any article or PDF link above and read it in the reader.",
		},
		{
			question: "What happens if I stop paying?",
			answer:
				"You keep reading everything you saved. The account moves to the free plan: the readlist, the reader and export keep working, and saving new links and importing keep working within daily limits.",
		},
	],
	offer: {
		title: "What it costs",
		paragraphs: [
			`Reading a link you paste here costs nothing. Keeping a library takes an account. ${freePriceStatement()} ${savesStayStatement()}`,
			`Both paid prices buy the same plan: ${PLAN_CHOICES}.`,
			FREE_PLAN_CLOSE,
		],
		note: SIGNUP_NOTE,
	},
	closeTitle: "Compare them on an article you saved",
	closeSecondaryAction: CREATE_FREE_ACCOUNT,
	closeNote: `Paste a link and read it. No account required. <a href="${withInternalTracking("/blog/readplace-vs-readwise-reader", { source: "lp-readwise-reader-alternative-close", content: "post-readplace-vs-readwise-reader" })}">The longer comparison</a> covers each row in prose.`,
};
