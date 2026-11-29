import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { labelUnsavedImages } from "./label-unsaved-images";

function browserLink(html: string): {
	href: string | null;
	label: string | null;
} {
	const link = new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document.querySelector("a");
	assert(link, "the labelled page must keep its link");
	return {
		href: link.getAttribute("href"),
		label: link.getAttribute("aria-label"),
	};
}

describe("labelUnsavedImages", () => {
	it("keeps a doubly encoded javascript: href as the inert text the sanitiser left", () => {
		const html = labelUnsavedImages('<a href="&amp;#106;avascript:alert(1)"><img alt="" width="600" /></a>');

		assert.deepEqual(browserLink(html), {
			href: "&#106;avascript:alert(1)",
			label: "Image not saved",
		});
	});

	it("keeps an escaped ampersand in every attribute it serialises", () => {
		const html = labelUnsavedImages(
			'<p title="Fish &amp;amp; chips"><a href="/x?a=1&amp;b=2"><img alt="" width="600" /></a></p>',
		);

		assert.equal(
			html,
			'<p title="Fish &amp;amp; chips"><a aria-label="Image not saved" data-reader-image-unsaved="" href="/x?a=1&amp;b=2"><img alt="" width="600"></a></p>',
		);
	});

	it("labels a link whose image has no alt attribute", () => {
		const html = labelUnsavedImages('<a href="/x"><img width="600" /></a>');

		assert.deepEqual(browserLink(html), {
			href: "/x",
			label: "Image not saved",
		});
	});

	it("returns the page unchanged when it has no unsaved image to label", () => {
		const html = '<p><img src="https://example.com/a.png" alt="" /><img alt="" /></p>';

		assert.equal(labelUnsavedImages(html), html);
	});
});
