import assert from "node:assert";
import { parseHTML } from "linkedom";

const MAX_ANCHOR_TEXT_LENGTH = 200;

type EmailAnchor = { href: string; text: string };

export function listEmailAnchors(html: string): EmailAnchor[] {
	const { document } = parseHTML(`<html><body>${html}</body></html>`);
	return [...document.querySelectorAll("a[href]")].map((anchor) => {
		const href = anchor.getAttribute("href");
		assert(href !== null, "a[href] selector must only yield anchors with an href");
		return { href, text: anchor.textContent.replace(/\s+/g, " ").trim().slice(0, MAX_ANCHOR_TEXT_LENGTH) };
	});
}

/** The label the newsletter itself gave each link — the strongest
 * classification signal for wrapper URLs whose destination is opaque. */
export function collectEmailAnchors(html: string): Map<string, string> {
	const anchors = new Map<string, string>();
	for (const { href, text } of listEmailAnchors(html)) {
		if (text === "" || anchors.has(href)) continue;
		anchors.set(href, text);
	}
	return anchors;
}
