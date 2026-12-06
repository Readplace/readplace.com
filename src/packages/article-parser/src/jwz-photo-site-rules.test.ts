import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { initArticleSiteRules } from "./article-site-rules";
import { jwzPhotoSiteRules } from "./jwz-photo-site-rules";
import { readabilityAdditions } from "./readability-additions";
import { initReadabilityParser } from "./readability-parser";

const documentUrl = "https://www.jwz.org/examplealbum/123.html";
const photoUrl = "https://www.jwz.org/examplealbum/123.jpg";
const title = "Sample Album – Hill & Harbour, Photo 123";
const html = `<!DOCTYPE HTML>
<HTML><HEAD><TITLE>Sample Album – Hill &amp; Harbour, Photo 123</TITLE>
<META NAME="og:image" CONTENT="123.jpg">
</HEAD><BODY CLASS="jwzw"><DIV ALIGN="CENTER">
<DIV CLASS="top"><H1><A CLASS="navL" HREF="122.html">Previous</A>
<A HREF="index.html">Sample Album</A> <SPAN CLASS="navR">Next</SPAN></H1></DIV>
<A HREF="124.html"><IMG CLASS="photo" SRC="123.jpg" ALT="Harbour at dusk" WIDTH="683" HEIGHT="1024"></A>
</DIV></BODY></HTML>`;

describe("JWZ numbered photo pages", () => {
	it.each([
		[null, ' ALT="Harbour at dusk"', "Harbour at dusk"],
		["https://cdn.example/thumbnail.jpg", "", null],
	])("keeps the published photo and page title with thumbnail %s", (thumbnailUrl, alt, expectedAlt) => {
		const unavailable = () => { throw new Error("Already fetched"); };
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: unavailable, logError: unavailable });
		const { parseHtml } = initReadabilityParser({ logWarn: jest.fn(), coverageRules: { inspect: () => [] }, siteRules, readabilityAdditions, logError: unavailable });

		const result = parseHtml({ url: `${documentUrl}?utm_source=feed`, documentUrl, html: html.replace(' ALT="Harbour at dusk"', alt), thumbnailUrl });

		assert(result.ok);
		const { document } = parseHTML(result.article.content);
		expect([...document.querySelectorAll("img")].map((photo) => ["src", "alt", "width", "height"].map((name) => photo.getAttribute(name)))).toEqual([
			[photoUrl, expectedAlt, "683", "1024"],
		]);
		expect(result.article.title).toBe(title);
		expect(result.article.wordCount).toBe(0);
		expect(result.article.imageUrl).toBe(thumbnailUrl ?? undefined);
		expect([...document.querySelectorAll("a")]).toHaveLength(0);
		expect(document.querySelector("p")?.textContent).toBe("");
	});

	it.each([
		["another publisher", "https://example.com/examplealbum/123.html", documentUrl, html],
		["the album index", documentUrl.replace("123.html", "index.html"), documentUrl, html],
		["a different numbered page", documentUrl, documentUrl.replace("123.html", "124.html"), html],
		["a redirected publisher", documentUrl, "https://example.com/examplealbum/123.html", html],
		["an unrelated layout", documentUrl, documentUrl, html.replace('CLASS="jwzw"', 'CLASS="blog"')],
		["a missing title", documentUrl, documentUrl, html.replace(/<TITLE>.*?<\/TITLE>/, "")],
		["an ambiguous photo", documentUrl, documentUrl, html.replace("</DIV></BODY>", '<A HREF="124.html"><IMG CLASS="photo" SRC="124.jpg"></A></DIV></BODY>')],
		["a missing image source", documentUrl, documentUrl, html.replace(' SRC="123.jpg"', "")],
		["an adjacent image source", documentUrl, documentUrl, html.replace(' SRC="123.jpg"', ' SRC="124.jpg"')],
		["missing publisher confirmation", documentUrl, documentUrl, html.replace('NAME="og:image"', 'NAME="description"')],
		["a declared adjacent image", documentUrl, documentUrl, html.replace('CONTENT="123.jpg"', 'CONTENT="124.jpg"')],
		["a photo with a visible caption", documentUrl, documentUrl, html.replace("</DIV></BODY>", "<P>The harbour at low tide.</P></DIV></BODY>")],
	])("leaves %s to the default parser", (_case, savedUrl, landedUrl, markup) => {
		expect(jwzPhotoSiteRules.extract({ html: markup }, { savedUrl, documentUrl: landedUrl })).toBeUndefined();
	});
});
