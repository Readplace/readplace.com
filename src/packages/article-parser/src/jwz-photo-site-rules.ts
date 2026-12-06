import { noRecovery, noTransform, skipCrawl, type SiteArticleContent, type SiteRules } from "@packages/site-rules";
import { parseHTML } from "linkedom";
import { parse, serialize } from "parse5";

const PUBLISHER = "https://www.jwz.org";
const PHOTO_PAGE = /^\/[a-z]+\/\d+\.html$/;
const PHOTO_ATTRIBUTES = new Set(["alt", "width", "height"]);

export const jwzPhotoSiteRules = {
	matches: ({ url }) => photoPage(url) !== undefined,
	onCrawl: skipCrawl,
	recoverContent: noRecovery,
	transform: noTransform,
	extract: ({ html }, { savedUrl, documentUrl }): SiteArticleContent | undefined => {
		const saved = photoPage(savedUrl);
		const page = photoPage(documentUrl);
		if (!saved || !page || saved.pathname !== page.pathname) return undefined;

		const { document } = parseHTML(serialize(parse(html)));
		const [photo, duplicate] = document.querySelectorAll("body.jwzw > div > a > img.photo");
		const title = document.title.trim();
		if (!photo || duplicate || !title) return undefined;

		const source = photo.getAttribute("src");
		const declared = document.querySelector('head > meta[name="og:image"]')?.getAttribute("content");
		const expected = new URL(page.pathname.replace(/\.html$/, ".jpg"), page).href;
		if (!source || URL.parse(source, page)?.href !== expected ||
			!declared || URL.parse(declared, page)?.href !== expected) return undefined;

		for (const control of document.querySelectorAll("body.jwzw > div > .top > h1 > :is(a, span.navL, span.navR)")) control.remove();
		if (document.body.innerText.trim()) return undefined;

		const image = document.createElement("img");
		image.src = expected;
		for (const { name, value } of photo.attributes) {
			if (PHOTO_ATTRIBUTES.has(name)) image.setAttribute(name, value);
		}
		const paragraph = document.createElement("p");
		paragraph.append(image);
		return { mediaOnly: true, title, bodyHtml: paragraph.outerHTML };
	},
} satisfies SiteRules;

function photoPage(value: string): URL | undefined {
	const url = URL.parse(value);
	return url?.origin === PUBLISHER && PHOTO_PAGE.test(url.pathname) ? url : undefined;
}
