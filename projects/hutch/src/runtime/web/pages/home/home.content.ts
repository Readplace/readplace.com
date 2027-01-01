import { MAX_PDF_PAGES } from "@packages/crawl-article";
import { pricingPlans } from "@packages/web-shell";
import type { AdvertisedClientNameInGroup } from "@packages/supported-clients";
import type { IconName } from "@packages/ui-icons";

import { STRIPE_TRIAL_PERIOD_DAYS } from "../../../domain/stripe/stripe-trial-config";
import { aiAssistantsOr } from "../../shared/client-enumerations";
import { freePriceStatement, renewalPrices, savesStayStatement } from "../../price-statement";
import { canonicalSlogan } from "../../slogans";

export interface HomeWayLink {
	readonly label: string;
	readonly href: string;
	readonly trackContent: string;
	/** Where this link sits in its row, so the busiest install lands first
	 * regardless of the roster's own order. */
	readonly order: number;
}

export interface HomeWayBody {
	readonly name: string;
	readonly bodyLead: string;
	readonly bodyIcon?: IconName;
	readonly bodyMid?: string;
	readonly bodyLink?: {
		readonly label: string;
		readonly href: string;
		readonly trackContent: string;
	};
	readonly examples?: readonly string[];
	readonly bodyTail?: string;
}

export interface HomeFaqEntry {
	readonly question: string;
	readonly answer: string;
}

const TRIAL_DAYS = STRIPE_TRIAL_PERIOD_DAYS;

/**
 * 1. Keyed by the ADVERTISED install-row roster: a browser extension or phone
 *    app cannot start being advertised without somebody writing how the
 *    homepage sends people to it, and a client that stops being advertised
 *    leaves an excess key the compiler rejects — an entry for an unshipped
 *    client once sat here as dead copy that would have started rendering,
 *    status wording and all, the day its flag flipped. Assistants have no entry
 *    because their section derives its names and link elsewhere.
 */
export const HOME_WAY_LINK_BY_CLIENT = {
	chrome: {
		label: "Install for Chrome, Edge or Brave",
		href: "/install?client=chrome",
		trackContent: "chrome",
		order: 1,
	},
	firefox: {
		label: "Install for Firefox",
		href: "/install?client=firefox",
		trackContent: "firefox",
		order: 2,
	},
	iphone: {
		label: "Get the iPhone app",
		href: "/install?client=iphone",
		trackContent: "iphone",
		order: 1,
	},
	android: {
		label: "Get the Android app",
		href: "/install?client=android",
		trackContent: "android",
		order: 1,
	},
} as const satisfies Record<
	AdvertisedClientNameInGroup<"browserExtension"> | AdvertisedClientNameInGroup<"nativeApp">,
	HomeWayLink
>; /* 1 */

/**
 * The heading fragment each advertised browser extension contributes to the one
 * merged row (they genuinely share the copy below it). Chrome's fragment carries
 * the Chromium family the one store listing serves. Keyed per advertised client
 * so a new or newly advertised extension is a compile error until the heading
 * names it.
 */
export const HOME_BROWSER_EXTENSION_HEADING_BY_CLIENT = {
	firefox: "Firefox",
	chrome: "Chrome, Edge, or Brave",
} as const satisfies Record<AdvertisedClientNameInGroup<"browserExtension">, string>;

export const HOME_BROWSER_EXTENSION_ROW: HomeWayBody = {
	name: `Browser Extension: ${Object.values(HOME_BROWSER_EXTENSION_HEADING_BY_CLIENT).join(", ")}`,
	bodyLead:
		"One click. Full-page capture. Also, Ctrl/Cmd+D, or click to save ALL open tabs at once.",
};

/**
 * One row per ADVERTISED phone app, with copy written for that app — a shared
 * "Your phone" row once narrated the App Store to Android readers. Flipping a
 * native client's advertised flag is a compile error here until its row exists
 * (or stops existing).
 */
export const HOME_NATIVE_APP_ROW_BY_CLIENT = {
	iphone: {
		name: "Your iPhone",
		bodyLead: "Open an article anywhere, tap Share",
		bodyIcon: "share",
		bodyMid: ", choose Readplace. The app is on the",
		bodyLink: {
			label: "App Store",
			href: "/install?client=iphone",
			trackContent: "iphone-app-store",
		},
		bodyTail:
			", and it opens your saved copy with its one line summary and TL;DR without leaving the phone.",
	},
	android: {
		name: "Your Android phone",
		bodyLead: "Open an article anywhere, tap Share",
		bodyIcon: "share",
		bodyMid: ", choose Readplace. The app is on",
		bodyLink: {
			label: "Google Play",
			href: "/install?client=android",
			trackContent: "android-google-play",
		},
		bodyTail:
			", and it opens your saved copy with its one line summary and TL;DR without leaving the phone.",
	},
} as const satisfies Record<AdvertisedClientNameInGroup<"nativeApp">, HomeWayBody>;

export interface HomeWayRow extends HomeWayBody {
	readonly links: readonly HomeWayLink[];
}

/** The ways in that are not a client: no roster row, so they are written here. */
export const HOME_WAYS_WITHOUT_A_CLIENT: readonly HomeWayRow[] = [
	{
		name: "A file, or a page full of links",
		bodyLead:
			"Upload a Pocket, Instapaper, or bookmark export — anything text-shaped — or paste a newsletter or index URL, and Readplace pulls every link out for you to review. All of that works without an account, so you can watch Readplace extract the links first.",
		links: [
			{ label: "Import your links", href: "/import", trackContent: "import", order: 1 },
			{ label: "Moving from Pocket", href: "/pocket-alternative", trackContent: "pocket-alternative", order: 2 },
		],
	},
	{
		name: "Your newsletters to your readlist",
		bodyLead: "On the paid plan, every account gets its own address at read.place, shaped like",
		examples: ["my-tech-newsletter@read.place", "my-other-newsletter@read.place"],
		bodyTail:
			"Subscribe with your Readplace email, or forward an issue to it, and it automatically saves the issue itself, the articles it links to, or both.",
		links: [
			{
				label: "How that works",
				href: "/blog/save-newsletter-links-to-your-readlist",
				trackContent: "inbox",
				order: 1,
			},
			{
				label: "Newsletters in Readplace",
				href: "/save-newsletter-links",
				trackContent: "save-newsletter-links",
				order: 2,
			},
		],
	},
];

/** How the what-is answer names each advertised phone app's save surface, so
 * the answer cannot keep naming a surface nobody can install. */
const HOME_SHARE_SHEET_BY_CLIENT = {
	iphone: "the iPhone share sheet",
	android: "the Android share sheet",
} as const satisfies Record<AdvertisedClientNameInGroup<"nativeApp">, string>;

/** The mobile-app FAQ answer, one sentence per advertised phone app, so the
 * answer cannot keep promising an app nobody can install — or omit one people
 * can. */
const HOME_MOBILE_APP_FAQ_BY_CLIENT = {
	iphone:
		"An iPhone app on the App Store that saves from the share sheet, and it runs on Mac too.",
	android: "An Android app on Google Play that saves from the share sheet.",
} as const satisfies Record<AdvertisedClientNameInGroup<"nativeApp">, string>;

export function homeContent() {
	return {
		hero: {
			arrivalEyebrow: "You just read that in Readplace.",
			positioningEyebrow: "The #1 free read-it-later app",
			title: "Save anything to read later. Read only what's worth it.",
			subhead:
				"Readplace is a free read-it-later app. Save any article, newsletter, or PDF in one click — from your browser, your phone, or an AI chat — and it opens on a clean page with the reading time and an AI TL;DR at the top, so forty saved links become the four worth reading tonight. Your copy stays readable even if the original goes down.",
			pasteLabel: "Article URL",
			pastePlaceholder: "https://example.com/article",
			pasteCtaLabel: "Open in reader view",
			reassurance: "Free. No account. Articles and PDFs.",
			saveLastViewLabel: "Save the {host} article",
			saveLastViewFallbackLabel: "Save that article",
			saveLastViewLead: "Or paste another link",
		},
		ways: {
			title: "Every way to save.",
			noteLead: `Readplace's PDF extraction doesn't hallucinate the way an LLM can — a page's own text is copied from the file, and Tesseract reads any other page off its pixels, up to ${MAX_PDF_PAGES} pages.`,
			noteLink: {
				label: "How PDF extraction works",
				href: "/pdf-ocr",
				content: "pdf",
			},
		},
		assistant: {
			title: "Or let your AI assistant do it.",
			bodyLead: "Ask",
			bodyTail:
				"to save the original sources of your research to readplace.com. Sign in once, and your assistant can save links to your readlist and read the list back inside the conversation — no extension, no app, no tab switch.",
			linkLabel: "Connect your assistant",
			linkHref: "/mcp",
			trackContent: "mcp",
		},
		proof: {
			title: "Save an article. Read it later.",
			videoAriaLabel:
				"Pinning Readplace to the Chrome toolbar, then saving the page in one click",
			quote:
				"The app works really well. It has really made it easier to save articles, and I haven't experienced any issues at all — it just works.",
			quoteAttribution: "Matthew Motz, early user",
			founderLead: "Fayner Brack is the Founder & CEO of Readplace. She wrote",
			founderJsCookieLink: {
				label: "js-cookie",
				href: "https://www.jsdelivr.com/package/npm/js-cookie",
			},
			founderMid:
				"which browsers download about 1.5 billion times a month, and ran her own reading on Gmail filters and Reddit automations for ten years before turning it into Readplace. That decade showed the bottleneck was never saving. It was",
			founderLink: {
				label: "deciding what NOT to read",
				href: "/view?url=https://fagnerbrack.com/whats-the-point-to-save-articles-youll-never-read-22d07f6609ad",
				content: "what-not-to-read",
			},
			founderClose:
				"Omnivore shut down in November 2024, and Pocket followed on July 8, 2025. Readplace is built in public, one feature at a time, and this page says what works today rather than promising what doesn't exist yet.",
		},
		principle: {
			title: "My personal promise to you",
			avatarAlt: "Fayner Brack",
			body: "It will not grow social feeds, public collections, or silent browsing-history capture. Those apps grow daily active users by encouraging saving. Readplace is for reading what matters, not saving more.",
			signature: "— Fayner Brack, Founder & CEO",
		},
		pricing: {
			titleBefore: "Free within daily limits, with no card. Or upgrade for",
			priceAmount: pricingPlans().yearly.periodDisplay,
			titleAfter: `(${pricingPlans().yearly.monthlyDisplay} a month, billed yearly) or ${pricingPlans().monthly.periodDisplay}.`,
			savesStay: savesStayStatement(),
			panelCtaLabel: `Try Readplace free for ${TRIAL_DAYS} days`,
			ctaNote: "Google, Apple, or an email address — about twenty seconds. No card unless you upgrade.",
			freePanel: {
				name: "Free",
				monthlyDisplay: "$0",
				billedNote: "No card. New saves within daily limits.",
				ctaLabel: "Create a free account",
			},
			freePlanLink: { label: "What the free plan includes", href: "/free-read-it-later-app" },
			assurances: [
				"Export a list of every article you saved, as JSON, anytime — even after you cancel.",
				"Stop paying and the account moves to the free plan instead of going dark — every saved article stays readable, and saving keeps working within daily limits.",
				"Subscriptions fund Readplace. No venture capital or in-app ads.",
				"Readplace stores accounts and saved articles in Sydney and never sells your data.",
			],
			sourceLead: "The code is",
			sourceLink: {
				label: "source-available on GitHub",
				href: "https://github.com/Readplace/readplace.com",
			},
			sourceClose:
				"— the branch that moves a cancelled account to the free plan, and the export route with no subscription gate, are there to read. No licence grants reuse rights.",
		},
		faq: {
			title: "Questions",
			items: [
				{
					question: "What is Readplace?",
					answer: `A free read-it-later app built from a ten-year personal reading system. Save an article from a browser extension, ${Object.values(HOME_SHARE_SHEET_BY_CLIENT).join(", ")}, an AI assistant like ${aiAssistantsOr()}, a bulk import of an old export file, or by pasting the link on this page — then read it in a clean reader view, with an AI TL;DR on every article to help you choose what is worth your time.`,
				},
				{
					question: "Is Readplace free?",
					answer: `Yes. ${freePriceStatement()}`,
				},
				{
					question: "Do I need a credit card to start?",
					answer: `No. An account is free, within daily limits on new saves, and no card is asked for, in the first ${TRIAL_DAYS} days or after them. A card is asked for only when you upgrade: ${renewalPrices()}`,
				},
				{
					question: "What happens to my articles if I stop paying?",
					answer:
						"You keep every one of them, and the account moves to the free plan: you can keep saving, reading, highlighting and importing within daily limits, and export a list of every article as JSON. The Inbox, Next read, Past reads, readlist purpose filtering and Gmail need a paid plan.",
				},
				{
					question: "How do I get my readlist out?",
					answer:
						"Request an export from the account page, paying or not. You get one JSON file listing every article you saved — URL, title, site, excerpt, read status and dates — with each article's highlights and notes, by an emailed link that works for 7 days. It does not include article text.",
				},
				{
					question: "Can I bring my Pocket export?",
					answer:
						"Yes, and you can do it before making an account. Upload the file on the import page; the account comes at the end.",
				},
				{
					question: "Is there a mobile app?",
					answer: Object.values(HOME_MOBILE_APP_FAQ_BY_CLIENT).join(" "),
				},
				{
					question: "Does Readplace hallucinate text when extracting PDFs?",
					answer:
						"A page that holds its own text is read straight from the file. On a scan with no text of its own, Tesseract OCR does the recognition deterministically, character by character, on the actual pixels of the page. AI passes then fix OCR noise and restore paragraphs, headings and lists. A cleanup pass that changes a number is thrown away, but a word can still change.",
				},
				{
					question: "Where does my data live?",
					answer:
						"Accounts and saved articles are stored on AWS in Sydney, under the Australian Privacy Act. Article text is sent to an AI provider to write summaries. In Australia, Readplace may automatically tell Meta about a first visit to Readplace that starts on the EPUB converter or the EPUB guide. For up to 7 days after that visit, Readplace may also tell Meta each time you open a Readplace page while signed out, but not which page. Meta may process those reports overseas. You can turn off sharing on the privacy policy page.",
				},
				{
					question: "Who runs Readplace?",
					answer:
						"Fayner Brack is the Founder & CEO. Subscriptions fund Readplace. It has no venture capital, shows no ads in the app and doesn't sell your data. The code is source-available on GitHub.",
				},
			] as const satisfies readonly HomeFaqEntry[],
		},
		close: {
			title: "Your own reading answers this better than this page can.",
			installLabel: "Every way to save",
			installHref: "/install",
			importLabel: "Import your links",
			importHref: "/import",
			signoff: `Built in Australia, one feature at a time. ${canonicalSlogan()}`,
		},
	} as const;
}
