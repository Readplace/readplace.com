import assert from "node:assert";
import { noExtract, noRecovery, skipCrawl, type SiteRules } from "@packages/site-rules";

const PUBLISHER_ORIGIN = "https://www.manager.dev";
const POST_PATH = /^\/newsletter\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/;

export const managerDevSiteRules = {
	matches: ({ url }) => postPath(url) !== undefined,
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	extract: noExtract,
	transform: ({ document }, { documentUrl }) => {
		if (postPath(documentUrl) === undefined) return;
		const [postBody, duplicate] = document.querySelectorAll("#post-body");
		if (!postBody || duplicate) return;

		const article = document.createElement("article");
		article.append(postBody.cloneNode(true));
		const post = article.firstElementChild;
		assert(post, "a cloned post body is an element");
		for (const sponsor of post.querySelectorAll(".sponsor-block, .cta-button")) sponsor.remove();
		if (!post.textContent?.trim()) return;
		for (const block of [...post.querySelectorAll("div")].reverse()) {
			if (block.attributes.length === 0) block.replaceWith(...block.childNodes);
		}

		const [heading, otherHeading] = document.querySelectorAll("h1");
		if (heading && !otherHeading && !postBody.contains(heading)) article.prepend(heading);
		document.body.replaceChildren(article);
	},
} satisfies SiteRules;

function postPath(value: string): string | undefined {
	const url = URL.parse(value);
	if (!url || url.origin !== PUBLISHER_ORIGIN || !POST_PATH.test(url.pathname)) return undefined;
	return url.pathname;
}
