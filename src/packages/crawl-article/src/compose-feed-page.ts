import { clipMetadataExcerpt } from "@packages/domain/article";
import { escapeHtmlText } from "./pdf-html-helpers";
import type { Feed, FeedPost } from "./read-feed";

export const FEED_LINKS_OPENING_TAG = '<div data-feed-links="true">';

function composePost(post: FeedPost): string[] {
	const words = post.title ?? (post.text === undefined ? undefined : clipMetadataExcerpt(post.text));
	if (post.address === undefined) return words === undefined ? [] : [`<li>${escapeHtmlText(words)}</li>`];
	return [`<li><a href="${escapeHtmlText(post.address)}">${escapeHtmlText(words ?? post.address)}</a></li>`];
}

export function composeFeedPage(feed: Feed): string {
	const description = feed.description === undefined ? undefined : escapeHtmlText(feed.description);
	const items = feed.posts.flatMap(composePost);
	const list = [
		...(description === undefined ? [] : [`<p>${description}</p>`]),
		...(items.length === 0 ? [] : ["<ol>", ...items, "</ol>"]),
	];
	const offersLinks = feed.posts.some((post) => post.address !== undefined);
	return [
		"<!DOCTYPE html>",
		"<html><head>",
		...(feed.title === undefined ? [] : [`<title>${escapeHtmlText(feed.title)}</title>`]),
		...(description === undefined ? [] : [`<meta name="description" content="${description}">`]),
		"</head><body>",
		...(offersLinks ? [FEED_LINKS_OPENING_TAG, ...list, "</div>"] : list),
		"</body></html>",
	].join("\n");
}
