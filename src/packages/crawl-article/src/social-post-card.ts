import { clipMetadataExcerpt, contentSavedFromHostExcerpt } from "@packages/domain/article";
import { escapeHtmlText } from "./pdf-html-helpers";

const TITLE_LINE_MAX_LENGTH = 80;
const PART_SEPARATOR = " | ";
const INSTAGRAM_TITLE = /^([\s\S]+?) on Instagram: "(\s*\S[\s\S]*)"$/;

type PageDescription = { title: string; excerpt: string; hostname: string };
type PostText = { author: string; caption: string };

type SocialPostCard = { kind: "video" | "post"; siteName: string; title: string; excerpt: string; wordCount: number; sourceUrl: string; imageUrl: string; html: string };

function instagramPostText({ title }: PageDescription): PostText | undefined {
	const quoted = INSTAGRAM_TITLE.exec(title);
	if (quoted === null) return undefined;
	const [, author, caption] = quoted;
	return { author: author.trim(), caption: caption.trim() };
}

function facebookPostText({ title, excerpt, hostname }: PageDescription): PostText | undefined {
	const captionHead = excerpt.replace(/\.\.\.$/, "").trimEnd();
	if (captionHead === "" || excerpt === contentSavedFromHostExcerpt(hostname)) return undefined;
	if (!title.includes(PART_SEPARATOR)) return { author: title, caption: excerpt };
	const start = title.indexOf(captionHead);
	const end = title.lastIndexOf(PART_SEPARATOR);
	if (start < 0 || end < start + captionHead.length) return undefined;
	return { author: title.slice(end + PART_SEPARATOR.length).trim(), caption: title.slice(start, end).trim() };
}

const SOCIAL_POST_ADDRESSES = [
	{ host: "facebook.com", path: /^\/[^/]+\/videos\/[^/]+/, kind: "video", siteName: "Facebook", postText: facebookPostText },
	{ host: "facebook.com", path: /^\/[^/]+\/posts\/[^/]+/, kind: "post", siteName: "Facebook", postText: facebookPostText },
	{ host: "instagram.com", path: /^\/reel\/[^/]+\/?$/, kind: "video", siteName: "Instagram", postText: instagramPostText },
	{ host: "instagram.com", path: /^\/p\/[^/]+\/?$/, kind: "post", siteName: "Instagram", postText: instagramPostText },
] as const;

function titleLineOf(line: string): string {
	return line.length > TITLE_LINE_MAX_LENGTH ? `${line.slice(0, TITLE_LINE_MAX_LENGTH + 1).replace(/\s+\S*$/, "")}…` : line;
}

export function socialPostCardOf(page: { sourceUrl: string; title: string; excerpt: string; imageUrl: string | undefined }): SocialPostCard | undefined {
	const { imageUrl } = page;
	if (imageUrl === undefined || !URL.canParse(page.sourceUrl)) return undefined;
	const { hostname, pathname, href } = new URL(page.sourceUrl);
	const address = SOCIAL_POST_ADDRESSES.find(({ host, path }) => host === hostname.replace(/^www\./, "") && path.test(pathname));
	const text = address?.postText({ title: page.title.trim(), excerpt: page.excerpt.trim(), hostname });
	if (address === undefined || text === undefined) return undefined;
	const { kind, siteName } = address;
	const lines = text.caption.split("\n").map((line) => line.trim()).filter(Boolean);
	const title = `${text.author}: ${titleLineOf(lines[0])}`;
	const facadeClass = kind === "video" ? ' class="reader-embed-facade"' : "";
	const picture = `<p${facadeClass}><a href="${escapeHtmlText(href)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtmlText(imageUrl)}" alt="${escapeHtmlText(title)}" loading="lazy"></a></p>`;
	return {
		kind,
		siteName,
		title,
		excerpt: clipMetadataExcerpt(text.caption),
		wordCount: text.caption.split(/\s+/).filter(Boolean).length,
		sourceUrl: href,
		imageUrl,
		html: `${picture}${lines.map((line) => `<p>${escapeHtmlText(line)}</p>`).join("")}`,
	};
}
