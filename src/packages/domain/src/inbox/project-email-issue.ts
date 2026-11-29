import assert from "node:assert";
import { parseHTML } from "linkedom";
import { substackLinkDestination } from "./substack-link";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const SHOW_TEXT = 4;

const INVISIBLE = /͏|[­​‌ ⁠﻿]|‍/g;
const PADDING_RUN = /(?:͏|[­​‌ ⁠﻿  ]|‍){20,}/g;
const MIN_INVISIBLE_IN_PADDING = 10;

const DATE = /^\p{L}{2,9}\.? \d{1,2}(, \d{4})?$/u;
const DURATION = /^\d{1,2}:\d{2}(:\d{2})?$/;

const MEDIA = "img, hr, iframe, video, audio, svg, math";
const LEAF_BLOCKS = "p, h2, h3, h4, div, td";
const BYLINE_PARTS = "div, p, td";
const TWEET_AVATAR = 'img[alt^="X avatar for @"]';

const PREHEADER_WINDOW_CHARS = 400;
const PREHEADER_MIN_CHARS = 20;
const PREHEADER_PARTIAL_MIN_CHARS = 40;
const TRACKING_PIXEL_MAX_SIDE = 3;
const AVATAR_MAX_WIDTH = 64;
const FORWARD_LINE_MAX_CHARS = 64;
const PODCAST_CARD_MAX_CHARS = 120;
const ACTION_BAR_MAX_CHARS = 80;
const ACTION_BAR_MIN_LINKS = 3;
const FOOTER_MAX_CHARS = 150;

const ACTION_CAMPAIGNS: ReadonlySet<string | null> = new Set([
	"email-reaction",
	"email-restack-comment",
	"email-read-in-app",
	"email-share",
	"email-half-magic-comments",
]);
const CLONED_LINK_ATTRIBUTES: ReadonlySet<string> = new Set(["href", "target", "rel"]);

type Precedes = (pair: { earlier: Element; later: Element }) => boolean;

interface IssuePage {
	document: Document;
	body: HTMLElement;
	precedes: Precedes;
}

interface SubstackTitle {
	link: Element;
	heading: Element;
}

function rawText(node: Node): string {
	const text = node.textContent;
	assert(text !== null, "an element or text node always has text content");
	return text;
}

function visibleText(text: string): string {
	return text.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
}

function ownText(node: Node): string {
	return visibleText(rawText(node));
}

function withoutWhitespace(text: string): string {
	return text.replace(/\s+/g, "");
}

function textNodes(page: IssuePage): Node[] {
	const walker = page.document.createTreeWalker(page.body, SHOW_TEXT);
	const nodes: Node[] = [];
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node);
	return nodes;
}

function isPadding(run: string): boolean {
	return Array.from(run.matchAll(INVISIBLE)).length >= MIN_INVISIBLE_IN_PADDING;
}

function holdsPadding(text: string): boolean {
	return Array.from(text.matchAll(PADDING_RUN)).some(([run]) => isPadding(run));
}

function isLeaf(element: Element): boolean {
	return element.querySelector(`${LEAF_BLOCKS}, table`) === null;
}

function textLeaves(body: Element): Element[] {
	return [...body.querySelectorAll(LEAF_BLOCKS)].filter(
		(element) => isLeaf(element) && ownText(element) !== "",
	);
}

function isAvatar(image: Element): boolean {
	const width = Number(image.getAttribute("width"));
	return width > 0 && width <= AVATAR_MAX_WIDTH;
}

function leadsTo(link: Element, matches: (destination: URL) => boolean): boolean {
	const href = link.getAttribute("href");
	if (href === null) return false;
	const destination = substackLinkDestination(href);
	return destination !== undefined && matches(destination);
}

function hasCampaign(link: Element, campaign: string): boolean {
	return leadsTo(link, (url) => url.searchParams.get("utm_campaign") === campaign);
}

function isTitleLink(link: Element): boolean {
	return (
		leadsTo(link, (url) => url.searchParams.get("utm_source") === "post-email-title") ||
		hasCampaign(link, "email-post-title")
	);
}

function isActionLink(link: Element): boolean {
	return leadsTo(link, ({ searchParams }) => {
		const content = searchParams.get("utm_content");
		return (
			ACTION_CAMPAIGNS.has(searchParams.get("utm_campaign")) ||
			searchParams.get("redirect") === "app-store" ||
			content === "share" ||
			content === "comment"
		);
	});
}

function isPodcastLink(link: Element): boolean {
	return (
		leadsTo(link, (url) => url.searchParams.get("utm_source") === "podcast-email") ||
		hasCampaign(link, "email-play-on-substack")
	);
}

function isProfileLink(link: Element): boolean {
	return leadsTo(link, (url) => url.host === "substack.com" && url.pathname.startsWith("/@"));
}

function isUnsubscribeLink(link: Element): boolean {
	return leadsTo(link, (url) => url.pathname.endsWith("/action/disable_email"));
}

function isSignupLink(link: Element): boolean {
	return leadsTo(link, (url) => url.host === "substack.com" && url.pathname === "/signup");
}

function cloneLink(page: IssuePage, link: Element): Element {
	const clone = page.document.importNode(link, false);
	for (const name of clone.getAttributeNames()) {
		if (!CLONED_LINK_ATTRIBUTES.has(name)) clone.removeAttribute(name);
	}
	return clone;
}

function removeAndPrune(node: Element): void {
	let parent: Element | null = node.parentElement;
	node.remove();
	while (
		parent !== null &&
		parent.tagName !== "BODY" &&
		ownText(parent) === "" &&
		parent.querySelector(MEDIA) === null
	) {
		const grandparent: Element | null = parent.parentElement;
		parent.remove();
		parent = grandparent;
	}
}

function findPreheader(page: IssuePage): Element | undefined {
	const firstLeaf = textLeaves(page.body).at(0);
	if (firstLeaf === undefined || firstLeaf.querySelector("img, a") !== null) return undefined;
	let reached = false;
	let following = "";
	for (const node of textNodes(page)) {
		if (following.length >= PREHEADER_WINDOW_CHARS) break;
		reached = reached || firstLeaf.contains(node);
		if (reached) following += rawText(node);
	}
	return holdsPadding(following) ? firstLeaf : undefined;
}

function collapsePadding(page: IssuePage): void {
	for (const node of textNodes(page)) {
		node.textContent = rawText(node).replace(PADDING_RUN, (run) => (isPadding(run) ? " " : run));
	}
	for (const block of [...page.body.children]) {
		if (
			block.tagName === "DIV" &&
			ownText(block) === "" &&
			block.querySelector(`${MEDIA}, table`) === null
		) {
			block.remove();
		}
	}
}

function removeSpacers(page: IssuePage): void {
	for (const div of page.body.querySelectorAll("div")) {
		if (div.children.length === 0 && /^\s+$/.test(rawText(div))) removeAndPrune(div);
	}
}

function removeTrackingPixels(page: IssuePage): void {
	for (const image of page.body.querySelectorAll("img:not([src])")) {
		const sides = ["width", "height"].map((side) => Number(image.getAttribute(side)));
		if (sides.every((side) => side > 0 && side <= TRACKING_PIXEL_MAX_SIDE)) removeAndPrune(image);
	}
}

function removeLeakedTitle(page: IssuePage): Element | undefined {
	const headings = [...page.body.querySelectorAll("h1")];
	let titleHeading: Element | undefined;
	for (const node of [...page.body.childNodes]) {
		if (node.nodeType === ELEMENT_NODE) break;
		if (node.nodeType !== TEXT_NODE) continue;
		const text = ownText(node);
		const heading = headings.find((candidate) => text !== "" && ownText(candidate) === text);
		if (heading === undefined) continue;
		titleHeading = heading;
		node.remove();
	}
	return titleHeading;
}

function repeatsPreheader(texts: { preheader: string; leaf: string }): boolean {
	const { preheader, leaf } = texts;
	if (leaf === preheader) return true;
	if (preheader.length < PREHEADER_PARTIAL_MIN_CHARS) return false;
	if (leaf.startsWith(preheader)) return true;
	return leaf
		.replace(/[.!?…]+$/, "")
		.toLowerCase()
		.endsWith(preheader.toLowerCase());
}

function removePreheaderCopy(page: IssuePage, preheader: Element): void {
	assert(preheader.isConnected, "no rule before the preheader rule removes a block that holds text");
	const text = ownText(preheader);
	if (text.length < PREHEADER_MIN_CHARS) return;
	const repeated = textLeaves(page.body).some(
		(leaf) =>
			page.precedes({ earlier: preheader, later: leaf }) &&
			repeatsPreheader({ preheader: text, leaf: ownText(leaf) }),
	);
	if (repeated) removeAndPrune(preheader);
}

function findSubstackTitle(page: IssuePage): SubstackTitle | undefined {
	const titleLinks = [...page.body.querySelectorAll("h1 a[href]")].filter(isTitleLink);
	if (titleLinks.length !== 1) return undefined;
	const [link] = titleLinks;
	const heading = link.closest("h1");
	assert(heading, "a title link is selected inside an h1");
	return { link, heading };
}

function removeForwardLineAndBanner(page: IssuePage, title: SubstackTitle): void {
	for (const link of page.body.querySelectorAll("a[href]")) {
		if (!link.isConnected || !page.precedes({ earlier: link, later: title.heading })) continue;
		if (hasCampaign(link, "email-subscribe")) {
			const block = link.closest("div, p, td");
			if (block !== null && ownText(block).length <= FORWARD_LINE_MAX_CHARS) removeAndPrune(block);
		} else if (
			hasCampaign(link, "email-half-post") &&
			ownText(link) === "" &&
			link.querySelector("img") !== null
		) {
			removeAndPrune(link);
		}
	}
}

function isPodcastCard(table: Element): boolean {
	const links = [...table.querySelectorAll("a[href]")];
	return (
		links.length > 0 &&
		links.every(isPodcastLink) &&
		ownText(table).length <= PODCAST_CARD_MAX_CHARS
	);
}

function outermostPodcastWrapper(card: Element): Element {
	let wrapper = card;
	for (;;) {
		const parent = wrapper.parentElement;
		assert(parent, "a podcast card is inside the body");
		if (parent.tagName !== "A" || !isPodcastLink(parent) || parent.children.length !== 1) {
			return wrapper;
		}
		wrapper = parent;
	}
}

function replacePodcastCards(page: IssuePage, title: SubstackTitle): Element | undefined {
	const podcastLinks = [...page.body.querySelectorAll("a[href]")].filter(isPodcastLink);
	const cards = [...page.body.querySelectorAll("table")]
		.filter(isPodcastCard)
		.filter((card, _index, all) => !all.some((other) => other !== card && other.contains(card)));
	if (cards.length === 0) return undefined;
	const [card, ...repeatedCards] = cards;

	const listen = podcastLinks
		.filter((link) => ownText(link) !== "" && !DURATION.test(ownText(link)))
		.at(-1);
	const duration = podcastLinks
		.map(ownText)
		.filter((text) => DURATION.test(text) && text !== "0:00")
		.at(-1);
	const line = page.document.createElement("p");
	if (listen !== undefined) {
		const listenLink = cloneLink(page, listen);
		listenLink.textContent = ownText(listen);
		line.append(listenLink);
	}
	if (duration !== undefined) line.append(` ${duration}`);

	const replaced = outermostPodcastWrapper(card);
	replaced.replaceWith(line);
	for (const repeated of repeatedCards) removeAndPrune(repeated);
	return page.precedes({ earlier: replaced, later: title.heading }) ? line : undefined;
}

function isActionBar(table: Element): boolean {
	const links = [...table.querySelectorAll("a[href]")];
	return (
		links.length >= ACTION_BAR_MIN_LINKS &&
		links.every(isActionLink) &&
		ownText(table).length <= ACTION_BAR_MAX_CHARS
	);
}

function removeActionBars(page: IssuePage): void {
	for (const bar of [...page.body.querySelectorAll("table")].filter(isActionBar)) {
		if (bar.isConnected) removeAndPrune(bar);
	}
}

function isProfileAvatar(media: Element): boolean {
	const link = media.closest("a");
	return link !== null && isProfileLink(link) && isAvatar(media);
}

function inlineAuthorByline(
	page: IssuePage,
	byline: Element,
	titleLink: Element | undefined,
): Element | undefined {
	const media = [...byline.querySelectorAll(MEDIA)];
	const parts = [...byline.querySelectorAll(BYLINE_PARTS)].filter(
		(part) => isLeaf(part) && ownText(part) !== "",
	);
	const partsCover =
		withoutWhitespace(parts.map(ownText).join("")) === withoutWhitespace(ownText(byline));
	if (!media.every(isProfileAvatar) || !partsCover) return undefined;

	for (const avatar of media) avatar.remove();
	const line = page.document.createElement("p");
	for (const [index, part] of parts.entries()) {
		if (index > 0) line.append(" ");
		if (
			titleLink !== undefined &&
			part.querySelector("a") === null &&
			DATE.test(ownText(part))
		) {
			const dateLink = cloneLink(page, titleLink);
			dateLink.append(...part.childNodes);
			line.append(dateLink);
		} else {
			line.append(...part.childNodes);
		}
	}
	byline.replaceWith(line);
	return line;
}

function linkDateByline(page: IssuePage, byline: Element, titleLink: Element): void {
	if (byline.querySelector(`a, ${MEDIA}`) !== null || !DATE.test(ownText(byline))) return;
	const line = page.document.createElement("p");
	const dateLink = cloneLink(page, titleLink);
	dateLink.textContent = ownText(byline);
	line.append(dateLink);
	byline.replaceWith(line);
}

function inlineByline(
	page: IssuePage,
	header: {
		byline: Element;
		titleLink: Element | undefined;
		podcastLineBeforeTitle: Element | undefined;
	},
): void {
	const { byline, titleLink, podcastLineBeforeTitle } = header;
	if ([...byline.querySelectorAll("a[href]")].some(isProfileLink)) {
		const line = inlineAuthorByline(page, byline, titleLink);
		if (line !== undefined && podcastLineBeforeTitle?.isConnected) {
			line.after(podcastLineBeforeTitle);
		}
	} else if (titleLink !== undefined) {
		linkDateByline(page, byline, titleLink);
	}
}

function removeTitleHeader(
	page: IssuePage,
	header: {
		heading: Element;
		titleLink: Element | undefined;
		podcastLineBeforeTitle: Element | undefined;
	},
): void {
	const { heading, titleLink, podcastLineBeforeTitle } = header;
	if (!heading.isConnected) return;
	const next = heading.nextElementSibling;
	const subtitle = next?.tagName === "H3" ? next : undefined;
	const byline = subtitle === undefined ? next : subtitle.nextElementSibling;
	if (byline?.tagName === "TABLE") {
		inlineByline(page, { byline, titleLink, podcastLineBeforeTitle });
	}
	if (subtitle !== undefined && titleLink !== undefined) {
		const lead = page.document.createElement("p");
		lead.append(...subtitle.childNodes);
		subtitle.replaceWith(lead);
	}
	removeAndPrune(heading);
}

function removeFooter(page: IssuePage): void {
	const links = [...page.body.querySelectorAll("a[href]")];
	for (const unsubscribe of links.filter(isUnsubscribeLink)) {
		const footer = unsubscribe.closest("p");
		if (footer === null) continue;
		const text = ownText(footer);
		if (text.length > FOOTER_MAX_CHARS || !text.includes("©")) continue;
		const textFollows = textLeaves(page.body).some(
			(leaf) => page.precedes({ earlier: footer, later: leaf }) && !footer.contains(leaf),
		);
		if (textFollows) continue;
		const signupLinks = [...page.body.querySelectorAll("a[href]")].filter(
			(link) =>
				isSignupLink(link) &&
				ownText(link) === "" &&
				page.precedes({ earlier: footer, later: link }),
		);
		for (const signup of signupLinks) removeAndPrune(signup);
		removeAndPrune(footer);
	}
}

function quoteTweetEmbeds(page: IssuePage): void {
	const tweets = [...page.body.querySelectorAll("a[href]")].filter(
		(link) => link.querySelector(`table ${TWEET_AVATAR}`) !== null,
	);
	for (const tweet of tweets) {
		if (tweets.some((other) => other !== tweet && other.contains(tweet))) continue;
		const avatars = [...tweet.querySelectorAll(TWEET_AVATAR)].filter(isAvatar);
		if (avatars.length === 0) continue;
		for (const avatar of avatars) removeAndPrune(avatar);
		const quote = page.document.createElement("blockquote");
		tweet.replaceWith(quote);
		quote.append(tweet);
	}
}

function parseIssue(html: string): IssuePage {
	const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
	const { body } = document;
	const positions = new Map<Element, number>(
		[...body.querySelectorAll("*")].map((element, index) => [element, index]),
	);
	const positionOf = (element: Element): number => positions.get(element) ?? Number.NaN;
	return {
		document,
		body,
		precedes: ({ earlier, later }) => positionOf(earlier) < positionOf(later),
	};
}

export function projectEmailIssueHtml(html: string): string {
	const page = parseIssue(html);
	const preheader = findPreheader(page);
	collapsePadding(page);
	removeSpacers(page);
	removeTrackingPixels(page);
	const leakedHeading = removeLeakedTitle(page);
	if (preheader !== undefined) removePreheaderCopy(page, preheader);

	const title = findSubstackTitle(page);
	if (title !== undefined) {
		removeForwardLineAndBanner(page, title);
		const podcastLineBeforeTitle = replacePodcastCards(page, title);
		removeActionBars(page);
		removeTitleHeader(page, {
			heading: title.heading,
			titleLink: title.link,
			podcastLineBeforeTitle,
		});
		removeFooter(page);
	} else if (leakedHeading !== undefined) {
		removeTitleHeader(page, {
			heading: leakedHeading,
			titleLink: undefined,
			podcastLineBeforeTitle: undefined,
		});
	}
	quoteTweetEmbeds(page);
	return page.body.innerHTML;
}
