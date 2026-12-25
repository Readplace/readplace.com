import { freePriceStatement, savesStayStatement } from "../../price-statement";
import {
	READER_SHOT,
	FREE_PLAN_CLOSE,
	CREATE_FREE_ACCOUNT,
	founderLine,
	SIGNUP_NOTE,
	bodyLink,
} from "./landing-pages.copy";
import { EPUB_STATUS_PATH } from "../view/epub-status/epub-status-path";
import type { LandingPageActionInput, LandingPageContent } from "./landing-pages.types";

const SEVERAL_LINKS: LandingPageActionInput = {
	name: "links",
	label: "Links to articles, one per line",
	placeholder: "https://example.com/first-article\nhttps://example.org/second-article",
};

export const EPUB_SAMPLE = {
	key: "try-epub-sample",
	label: "Try a sample article",
	url: "https://readplace.com/blog/turn-a-web-page-into-an-epub",
} as const;

export const ARTICLE_TO_EPUB_CONTENT: LandingPageContent = {
	lastModified: "2026-12-25",
	title: "Webpage to EPUB: Turn Any Article Into an E-Book File | Readplace",
	description:
		"Paste a link and download the article as an EPUB, with its images and an AI summary on the first page. Copy it to a Kobo or email it to a Kindle.",
	keywords:
		"webpage to epub, convert article to epub, article to epub, save article as epub, web page to ebook, pdf to epub, send article to kobo, send article to kindle, epub from url",
	headline: "Any article, as an EPUB for your e-reader",
	eyebrow: "For readers who'd rather read on e-ink",
	titleLead: "Turn any web page into an ",
	titleHighlight: "EPUB",
	titleTail: ".",
	lede: "Get a free EPUB without signing up.",
	ogImageAlt: "Readplace, turning a web article into an EPUB file for an e-reader.",
	primaryAction: {
		key: "try-epub",
		label: "Convert to EPUB",
		href: "/view?lead=epub",
		input: {
			name: "url",
			label: "Paste a link to an article or PDF",
			showLabel: true,
			placeholder: "https://example.com/article",
		},
		enhance: { statusPath: EPUB_STATUS_PATH, sample: EPUB_SAMPLE },
	},
	secondaryActions: [],
	reassurance: "Keep this page open while Readplace reads the article. The download appears where you pressed the button.",
	formSection: {
		heading: "Several links into one EPUB",
		body: "Paste up to 10 links, one per line, and download one book with a contents page and a chapter for each article. Every chapter starts with the article's title, site and address. No account needed.",
		action: {
			key: "try-epub-book",
			label: "Make one EPUB book",
			href: "/view/book",
			input: SEVERAL_LINKS,
		},
	},
	stepsTitle: "From a link to a file",
	stepsLede: "Three steps, and none of them needs an account.",
	steps: [
		{
			heading: "Paste the link and press Convert to EPUB",
			body: "Readplace fetches the page and pulls out the article, leaving the menus, ads and pop-ups behind.",
		},
		{
			heading: "Press Download EPUB",
			body: "The button you pressed becomes Download EPUB when the text is ready. The file is built from the current copy at that moment, so a page Readplace re-reads later downloads corrected.",
		},
		{
			heading: "Move it to the device",
			body: "A Kobo, Boox or PocketBook takes the file over USB. A Kindle takes it through Amazon's Send to Kindle, by email or the app.",
		},
	],
	proof: {
		title: "The text the file is built from",
		screenshot: {
			...READER_SHOT,
			caption: "The reader view of the same text. The EPUB is built from it.",
		},
		founderLine: founderLine("article-to-epub"),
	},
	mechanismTitle: "What goes in the file",
	mechanismLede: "An article, not a printout.",
	mechanismParagraphs: [
		"The EPUB opens with the article's title, the site it came from and its excerpt. If the AI TL;DR has been written by the time you press the button, it follows as its own section, ahead of the body.",
		`Images are written into the file rather than linked, so they show on a device with no network. They share a size budget, and an image past it is left out, which keeps the file small enough to email. <a href="${bodyLink("article-to-epub", "/blog/read-your-saved-articles-on-a-kindle-or-kobo", "post-kindle-or-kobo")}">How the file is built</a>.`,
		`A PDF link works too. Readplace reads the PDF into text first, so the EPUB reflows on a small screen. <a href="${bodyLink("article-to-epub", "/pdf-reflow", "pdf-reflow")}">Reading a PDF on a phone</a> has its own page.`,
		`An EPUB can also go the other way. <a href="${bodyLink("article-to-epub", "/upload", "upload")}">Upload a DRM-free EPUB</a>, up to 200 MB, and it opens in the same reader, with its chapters in the table of contents. Uploading needs an account; the download doesn't. <a href="${bodyLink("article-to-epub", "/blog/turn-a-web-page-into-an-epub", "post-web-page-to-epub")}">Six ways to turn a web page into an EPUB</a> compares this download with browser extensions, a command-line tool and Calibre.`,
	],
	comparisons: [],
	limitsTitle: "What this does not do",
	limits: [
		"Up to 10 links per book, in the order you paste them. A whole readlist does not go into one book from this page.",
		"No automatic delivery. The file goes to the device by USB or by email, and nothing syncs back.",
		"An uploaded book has to be a DRM-free EPUB, up to 200 MB. MOBI and AZW3 aren't supported.",
		"A download in the first seconds after the text appears can come without the TL;DR, because the summary is written after the article is read.",
		"A page the crawler can't reach, such as one behind a login, has no reader text, so it has no EPUB either.",
	],
	faq: [
		{
			question: "Do I need an account?",
			answer:
				"Not to download. Download EPUB appears on this page, so any link you paste downloads without signing up. Uploading a book of your own does need one.",
		},
		{
			question: "Does it work with a Kindle?",
			answer:
				"Yes, through Amazon's Send to Kindle, which accepts EPUB by email or the app and converts it on the way in. Copying an EPUB onto a Kindle over USB doesn't work.",
		},
		{
			question: "Does it keep the images?",
			answer:
				"Yes, written into the file, up to a size budget. An image past the budget is left out rather than making a file too big to email.",
		},
		{
			question: "Can I put several articles in one book?",
			answer:
				"Yes. Paste up to 10 links, one per line, into the second form. The book opens on a contents page, each article is its own chapter, and every chapter starts with the article's title, site and address. No account needed.",
		},
		{
			question: "Can I turn a PDF into an EPUB?",
			answer:
				"Yes, if the PDF has a link. Readplace reads it into text first, and the EPUB is built from that text.",
		},
		{
			question: "What happens if I stop paying?",
			answer:
				"The account moves to the free plan, and every saved article can still be read, exported and downloaded as an EPUB. Saving keeps working within daily limits.",
		},
	],
	offer: {
		title: "What it costs to keep a library",
		paragraphs: [
			`Downloading an EPUB from a link you paste here costs nothing. Saving articles to a readlist takes an account. ${freePriceStatement()} ${savesStayStatement()}`,
			FREE_PLAN_CLOSE,
		],
		note: SIGNUP_NOTE,
	},
	closeTitle: "Try it on an article you meant to read",
	closeSecondaryAction: CREATE_FREE_ACCOUNT,
	closeNote: "Paste a link, press Convert to EPUB, then Download EPUB. No account required.",
	changelogBanner: "hidden",
};
