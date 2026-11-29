import assert from "node:assert";
import {
	declaredNewsletterImageSize,
	isCompactNewsletterImage,
	NEWSLETTER_IMAGE_LINK_ATTRIBUTE,
	NEWSLETTER_IMAGE_SIZE_ATTRIBUTE,
	sanitizeNewsletterReaderHtml,
} from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import { parseFragmentRoot } from "../parse-fragment-root";

export type ReaderPresentation = "article" | "email-issue";

const LINKEDIN = "LinkedIn";

export function readerPresentationFor(savedArticleUrl: string): ReaderPresentation {
	return parseEmailIssueArticleUrl(savedArticleUrl) === undefined ? "article" : "email-issue";
}

function isLinkedInHost(href: string): boolean {
	const hostname = URL.parse(href)?.hostname ?? "";
	return hostname === "linkedin.com" || hostname.endsWith(".linkedin.com");
}

function compactImageLinkLabel(anchor: Element): string | undefined {
	const [image, ...others] = Array.from(anchor.children);
	if (image?.tagName !== "IMG" || others.length > 0 || String(anchor.textContent).trim() !== "") return undefined;
	if (!isCompactNewsletterImage(image.getAttribute(NEWSLETTER_IMAGE_SIZE_ATTRIBUTE) ?? undefined)) return undefined;
	const alt = (image.getAttribute("alt") ?? "").trim();
	if (alt === "") return undefined;
	const href = anchor.getAttribute("href");
	assert(href !== null, "the a[href] selector guarantees an href attribute");
	return alt.toLowerCase() === LINKEDIN.toLowerCase() || isLinkedInHost(href) ? LINKEDIN : alt;
}

export function presentEmailIssue(html: string): string {
	const root = parseFragmentRoot(html);
	for (const image of Array.from(root.querySelectorAll("img[src]"))) {
		const size = declaredNewsletterImageSize({
			width: image.getAttribute("width"),
			height: image.getAttribute("height"),
		});
		if (size !== undefined) image.setAttribute(NEWSLETTER_IMAGE_SIZE_ATTRIBUTE, size);
	}
	for (const anchor of Array.from(root.querySelectorAll("a[href]"))) {
		const label = compactImageLinkLabel(anchor);
		if (label === undefined) continue;
		anchor.setAttribute("title", label);
		anchor.setAttribute("aria-label", label);
		anchor.setAttribute(NEWSLETTER_IMAGE_LINK_ATTRIBUTE, "");
	}
	return sanitizeNewsletterReaderHtml(root.innerHTML);
}
