import assert from "node:assert/strict";
import { METADATA_EXCERPT_MAX_LENGTH, sanitizeArticleHtml } from "@packages/domain/article";
import { socialPostCardOf } from "./social-post-card";

const PICTURE = "https://images.example-cdn.test/harbour.jpg";
const FACEBOOK_VIDEO = "https://www.facebook.com/riversiderowing/videos/1234567890/";
const FACEBOOK_POST = "https://www.facebook.com/riversiderowing/posts/harbour-clean-up/1234567890/";
const INSTAGRAM_REEL = "https://www.instagram.com/reel/AbC123xyz/";
const INSTAGRAM_POST = "https://www.instagram.com/p/AbC123xyz/";

const facebookVideo = {
	sourceUrl: FACEBOOK_VIDEO,
	title: "15K views · 632 reactions | Harbour clean-up | 40 volunteers\nWe filled two skips. | Riverside Rowing Club",
	excerpt: "Harbour clean-up | 40 volunteers\nWe filled...",
	imageUrl: PICTURE,
};
const facebookPost = {
	sourceUrl: FACEBOOK_POST,
	title: "Riverside Rowing Club",
	excerpt: "The boathouse opens on Sunday.\nBring a towel and...",
	imageUrl: PICTURE,
};
const instagramReel = {
	sourceUrl: INSTAGRAM_REEL,
	title: 'Maple Street Bakery on Instagram: "Rye is back.\nDoors at 8 | "cash only" today"',
	excerpt: '214 likes, 17 comments - maplestreetbakery on March 3, 2026: "Rye is back.…',
	imageUrl: PICTURE,
};

function cardOf(post: Parameters<typeof socialPostCardOf>[0]) {
	const card = socialPostCardOf(post);
	assert(card, "the post must give a card");
	return card;
}

describe("socialPostCardOf", () => {
	it("reads an Instagram author and the caption between the first and the last quote", () => {
		expect(cardOf(instagramReel)).toEqual({
			kind: "video",
			siteName: "Instagram",
			title: "Maple Street Bakery: Rye is back.",
			excerpt: 'Rye is back.\nDoors at 8 | "cash only" today',
			wordCount: 10,
			sourceUrl: INSTAGRAM_REEL,
			imageUrl: PICTURE,
			html: `<p class="reader-embed-facade"><a href="${INSTAGRAM_REEL}" target="_blank" rel="noopener noreferrer"><img src="${PICTURE}" alt="Maple Street Bakery: Rye is back." loading="lazy"></a></p><p>Rye is back.</p><p>Doors at 8 | &quot;cash only&quot; today</p>`,
		});
	});

	it.each([
		{ name: "views and reactions", prefix: "15K views · 632 reactions | " },
		{ name: "another count format", prefix: "1.2K views, 48 shares | " },
		{ name: "no prefix", prefix: "" },
	])("reads a Facebook video's whole caption and page name after $name", ({ prefix }) => {
		const card = cardOf({ ...facebookVideo, title: `${prefix}Harbour clean-up | 40 volunteers\nWe filled two skips. | Riverside Rowing Club` });

		expect(card).toMatchObject({
			kind: "video",
			siteName: "Facebook",
			title: "Riverside Rowing Club: Harbour clean-up | 40 volunteers",
			excerpt: "Harbour clean-up | 40 volunteers\nWe filled two skips.",
			wordCount: 9,
			sourceUrl: FACEBOOK_VIDEO,
		});
	});

	it("reads a Facebook video whose excerpt holds the whole caption", () => {
		const card = cardOf({ ...facebookVideo, title: "9 views | Harbour clean-up | Riverside Rowing Club", excerpt: "Harbour clean-up" });

		expect(card).toMatchObject({ title: "Riverside Rowing Club: Harbour clean-up", excerpt: "Harbour clean-up" });
	});

	it("reads a Facebook post's page name from the title and its caption from the excerpt, with the site's own cut mark", () => {
		expect(cardOf(facebookPost)).toEqual({
			kind: "post",
			siteName: "Facebook",
			title: "Riverside Rowing Club: The boathouse opens on Sunday.",
			excerpt: "The boathouse opens on Sunday.\nBring a towel and...",
			wordCount: 9,
			sourceUrl: FACEBOOK_POST,
			imageUrl: PICTURE,
			html: `<p><a href="${FACEBOOK_POST}" target="_blank" rel="noopener noreferrer"><img src="${PICTURE}" alt="Riverside Rowing Club: The boathouse opens on Sunday." loading="lazy"></a></p><p>The boathouse opens on Sunday.</p><p>Bring a towel and...</p>`,
		});
	});

	it.each([
		{ name: "a Facebook video", post: facebookVideo },
		{ name: "a Facebook post", post: facebookPost },
		{ name: "an Instagram reel", post: instagramReel },
		{ name: "an Instagram post", post: { ...instagramReel, sourceUrl: INSTAGRAM_POST } },
	])("shows no count, handle or date for $name", ({ post }) => {
		const { title, excerpt, html } = cardOf(post);

		expect(`${title} ${excerpt} ${html}`).not.toMatch(/views|reactions|likes|comments|maplestreetbakery|March|15K|632|214/);
	});

	it.each([
		{ name: "a Facebook video", first: facebookVideo, second: { ...facebookVideo, title: facebookVideo.title.replace("15K views · 632", "16K views · 701") } },
		{ name: "an Instagram reel", first: instagramReel, second: { ...instagramReel, excerpt: instagramReel.excerpt.replace("214 likes, 17", "220 likes, 19") } },
	])("gives the same card for two fetches of $name whose counts differ", ({ first, second }) => {
		expect(second).not.toEqual(first);
		expect(cardOf(second)).toEqual(cardOf(first));
	});

	it("cuts a caption's long first line at a word in the title", () => {
		const line = "The boathouse opens on Sunday for every rower who signed up for the spring regatta this year";
		const card = cardOf({ ...facebookPost, excerpt: line });

		expect(card.title).toBe("Riverside Rowing Club: The boathouse opens on Sunday for every rower who signed up for the spring…");
		expect(card.excerpt).toBe(line);
	});

	it("shows a picture with the play mark for a video and a plain linked picture for a post, over one paragraph per caption line", () => {
		const caption = 'Maple Street Bakery on Instagram: "Rye & oats\n\n  <fresh> "daily"  "';
		const picture = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer"><img src="${PICTURE}" alt="Maple Street Bakery: Rye &amp; oats" loading="lazy"></a>`;
		const words = "<p>Rye &amp; oats</p><p>&lt;fresh&gt; &quot;daily&quot;</p>";

		expect(cardOf({ ...instagramReel, title: caption }).html).toBe(`<p class="reader-embed-facade">${picture(INSTAGRAM_REEL)}</p>${words}`);
		expect(cardOf({ ...instagramReel, title: caption, sourceUrl: INSTAGRAM_POST }).html).toBe(`<p>${picture(INSTAGRAM_POST)}</p>${words}`);
	});

	it.each([
		{ name: "a video", post: facebookVideo },
		{ name: "a post", post: facebookPost },
	])("survives the reader's sanitiser for $name", ({ post }) => {
		const { html } = cardOf(post);

		expect(sanitizeArticleHtml(html)).toBe(html.replace('loading="lazy">', 'loading="lazy" />'));
	});

	it("clips a long caption in the excerpt and keeps it whole in the body and the word count", () => {
		const caption = Array.from({ length: 60 }, (_, index) => `rower${index}`).join(" ");
		const card = cardOf({ ...instagramReel, title: `Maple Street Bakery on Instagram: "${caption}"` });

		expect(card.wordCount).toBe(60);
		expect(card.html.endsWith(`<p>${caption}</p>`)).toBe(true);
		expect(card.excerpt).toBe(`${caption.slice(0, caption.lastIndexOf(" ", METADATA_EXCERPT_MAX_LENGTH))}…`);
	});

	it.each([
		{ name: "a post without a picture", post: { ...facebookPost, imageUrl: undefined } },
		{ name: "a page that described nothing", post: { ...facebookPost, excerpt: "Content saved from www.facebook.com." } },
		{ name: "a video whose excerpt is only a cut mark", post: { ...facebookVideo, excerpt: "..." } },
		{ name: "an Instagram title without the quoted form", post: { ...instagramReel, title: "Maple Street Bakery on Instagram" } },
		{ name: "an Instagram title with nothing between the quotes", post: { ...instagramReel, title: 'Maple Street Bakery on Instagram: " "' } },
		{ name: "a Facebook title in parts that does not repeat the excerpt", post: { ...facebookVideo, excerpt: "Log in to continue" } },
		{ name: "a Facebook title with no page name after the excerpt", post: { ...facebookVideo, title: "9 views | Harbour clean-up", excerpt: "Harbour clean-up" } },
		{ name: "a Facebook profile", post: { ...facebookPost, sourceUrl: "https://www.facebook.com/riversiderowing" } },
		{ name: "a Facebook login page", post: { ...facebookPost, sourceUrl: "https://www.facebook.com/login/?next=%2Friversiderowing%2Fposts%2F1" } },
		{ name: "a Facebook watch address", post: { ...facebookVideo, sourceUrl: "https://www.facebook.com/watch/?v=1234567890" } },
		{ name: "a Facebook reel", post: { ...facebookVideo, sourceUrl: "https://www.facebook.com/reel/1234567890" } },
		{ name: "an Instagram profile", post: { ...instagramReel, sourceUrl: "https://www.instagram.com/maplestreetbakery/" } },
		{ name: "an Instagram login page", post: { ...instagramReel, sourceUrl: "https://www.instagram.com/accounts/login/" } },
		{ name: "a look-alike host", post: { ...instagramReel, sourceUrl: "https://notinstagram.com/p/AbC123xyz/" } },
		{ name: "a string that is not an address", post: { ...instagramReel, sourceUrl: "instagram.com/p/AbC123xyz" } },
	])("gives no card for $name", ({ post }) => {
		expect(socialPostCardOf(post)).toBeUndefined();
	});
});
