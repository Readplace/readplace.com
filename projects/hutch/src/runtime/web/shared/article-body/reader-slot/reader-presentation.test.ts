import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { HighlightIdSchema } from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { articleBody } from "@packages/test-fixtures";
import { renderReaderReady } from "./reader-ready.component";
import { type ReaderPresentation, readerPresentationFor } from "./reader-presentation";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "./section-pages";

const READER_SECTION = { requested: undefined, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };
const ICON_SRC = "https://cdn.readplace.test/email-images/icon.png";
const ILLUSTRATION_SRC = "https://cdn.readplace.test/email-images/illustration.png";

const FOOTER = `<p>The last recommendation.</p>
<table><tbody><tr><td><table><tbody><tr>
<td><a href="https://tracking.readplace.test/CL0/opaque/1" target="_blank" rel="noopener noreferrer"><img src="${ICON_SRC}" alt="in" width="22" height="22"></a></td>
</tr></tbody></table></td></tr></tbody></table>
<img alt="" width="1" height="1">
<p>Unsubscribe from this list.</p>`;

function parse(html: string): Document {
	return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function renderContent(input: { html: string; presentation: ReaderPresentation }): Element {
	const doc = parse(
		renderReaderReady({
			readerSection: READER_SECTION,
			url: "https://manager.readplace.test/p/issue",
			appOrigin: "https://readplace.com",
			content: articleBody(input.html),
			presentation: input.presentation,
			offersFeedLinks: false,
		}).html,
	);
	const content = doc.querySelector("[data-test-reader-content]");
	assert(content, "reader content must be rendered");
	return content;
}

function imageBy(content: Element, selector: string): Element {
	const image = content.querySelector(selector);
	assert(image, `image ${selector} must be rendered`);
	return image;
}

function declaredBox(image: Element): { size: string | null; style: string | null } {
	return { size: image.getAttribute("data-reader-declared-size"), style: image.getAttribute("style") };
}

function footerLink(content: Element): Element {
	const link = content.querySelector('a[href^="https://tracking.readplace.test"], a[href*="linkedin"], a[href^="/"]');
	assert(link, "the footer link must be rendered");
	return link;
}

function linkLabel(link: Element) {
	return {
		title: link.getAttribute("title"),
		ariaLabel: link.getAttribute("aria-label"),
		marked: link.hasAttribute("data-reader-image-link"),
	};
}

function emailIssueContent(html: string): Element {
	return renderContent({ html, presentation: "email-issue" });
}

function iconLink(input: { href: string; alt: string }): string {
	return `<p><a href="${input.href}"><img src="${ICON_SRC}" alt="${input.alt}" width="22" height="22"></a></p>`;
}

describe("readerPresentationFor", () => {
	it("chooses the email-issue presentation for a saved newsletter issue", () => {
		const url = emailIssueArticleUrl({ userId: UserIdSchema.parse("user-1"), receivedAtMessageId: "2026-11-24T10:00:00.000Z#m1" });

		expect(readerPresentationFor(url)).toBe("email-issue");
	});

	it("keeps the article presentation for an article saved from a newsletter link", () => {
		expect(readerPresentationFor("https://manager.readplace.test/p/nobody-asked")).toBe("article");
	});
});

describe("renderReaderReady email-issue presentation", () => {
	it("marks the content as an email issue so the newsletter layout applies, and leaves an article unmarked", () => {
		expect(Array.from(renderContent({ html: FOOTER, presentation: "email-issue" }).classList)).toEqual([
			"article-body__content",
			"article-body__content--email-issue",
		]);
		expect(Array.from(renderContent({ html: FOOTER, presentation: "article" }).classList)).toEqual(["article-body__content"]);
	});

	it("gives the footer icon inside its nested table the sender's declared 22 × 22 box", () => {
		const icon = imageBy(emailIssueContent(FOOTER), `img[src="${ICON_SRC}"]`);

		expect(declaredBox(icon)).toEqual({
			size: "22x22",
			style: "--reader-declared-width:22px;--reader-declared-ratio:22 / 22",
		});
	});

	it("leaves the same markup saved as a web article to its responsive intrinsic size", () => {
		const icon = imageBy(renderContent({ html: FOOTER, presentation: "article" }), `img[src="${ICON_SRC}"]`);

		expect(declaredBox(icon)).toEqual({ size: null, style: null });
	});

	it("leaves a tracking pixel whose source was stripped without a box", () => {
		const pixel = imageBy(emailIssueContent(FOOTER), 'img[width="1"]');

		expect(declaredBox(pixel)).toEqual({ size: null, style: null });
	});

	it.each([
		['width="600" height="1200"', { size: "600x1200", style: "--reader-declared-width:600px;--reader-declared-ratio:600 / 1200" }],
		['width="600"', { size: "600x", style: "--reader-declared-width:600px" }],
		['width="600" height="auto"', { size: "600x", style: "--reader-declared-width:600px" }],
		['height="40"', { size: "x40", style: "--reader-declared-height:40px" }],
		['width="0" height="40"', { size: "x40", style: "--reader-declared-height:40px" }],
		['width="1" height="99999"', { size: null, style: null }],
		['height="300"', { size: null, style: null }],
		['width="100%" height="auto"', { size: null, style: null }],
		['width="0" height="0"', { size: null, style: null }],
		['width="6OO" height="40O"', { size: null, style: null }],
		["", { size: null, style: null }],
	])("reads the hint %s as %j", (hint, expected) => {
		const image = imageBy(emailIssueContent(`<p><img src="${ILLUSTRATION_SRC}" alt="Illustration" ${hint}></p>`), "img");

		expect(declaredBox(image)).toEqual(expected);
	});

	it("names the image-only footer link with its surviving alt and keeps its destination", () => {
		const link = footerLink(emailIssueContent(FOOTER));

		expect(linkLabel(link)).toEqual({ title: "in", ariaLabel: "in", marked: true });
		expect({ href: link.getAttribute("href"), target: link.getAttribute("target"), rel: link.getAttribute("rel") }).toEqual({
			href: "https://tracking.readplace.test/CL0/opaque/1",
			target: "_blank",
			rel: "noopener noreferrer",
		});
	});

	it.each([
		[{ href: "https://tracking.readplace.test/CL0/opaque/1", alt: "LinkedIn" }, "LinkedIn"],
		[{ href: "https://tracking.readplace.test/CL0/opaque/1", alt: " linkedin " }, "LinkedIn"],
		[{ href: "https://www.linkedin.com/company/readplace", alt: "in" }, "LinkedIn"],
		[{ href: "https://linkedin.com/in/readplace", alt: "in" }, "LinkedIn"],
		[{ href: "https://linkedin.com.readplace.test/in/readplace", alt: "in" }, "in"],
		[{ href: "https://notlinkedin.com/in/readplace", alt: "in" }, "in"],
		[{ href: "/relative/linkedin.com", alt: "in" }, "in"],
	])("labels %j as %s", (link, expected) => {
		expect(linkLabel(footerLink(emailIssueContent(iconLink(link))))).toEqual({
			title: expected,
			ariaLabel: expected,
			marked: true,
		});
	});

	it.each([
		["a text link", '<p><a href="https://manager.readplace.test/a">Read the essay</a></p>'],
		["a linked editorial illustration", `<p><a href="https://manager.readplace.test/a"><img src="${ILLUSTRATION_SRC}" alt="Illustration" width="600" height="400"></a></p>`],
		["an icon with no alt", `<p><a href="https://manager.readplace.test/a"><img src="${ICON_SRC}" alt=" " width="22" height="22"></a></p>`],
		["an icon with only a width", `<p><a href="https://manager.readplace.test/a"><img src="${ICON_SRC}" alt="in" width="22"></a></p>`],
		["an icon beside text", `<p><a href="https://manager.readplace.test/a"><img src="${ICON_SRC}" alt="in" width="22" height="22"> Follow</a></p>`],
		["two icons", `<p><a href="https://manager.readplace.test/a"><img src="${ICON_SRC}" alt="in" width="22" height="22"><img src="${ICON_SRC}" alt="x" width="22" height="22"></a></p>`],
		["a pixel without a source", '<p><a href="https://manager.readplace.test/a"><img alt="in" width="1" height="1"></a></p>'],
	])("leaves %s as it was", (_case, html) => {
		const link = emailIssueContent(html).querySelector("a");
		assert(link, "the link must be rendered");

		expect(linkLabel(link)).toEqual({ title: null, ariaLabel: null, marked: false });
	});

	it("adds no text to the article, so quotes and highlights keep their offsets", () => {
		expect(emailIssueContent(FOOTER).textContent).toBe(renderContent({ html: FOOTER, presentation: "article" }).textContent);
	});

	it("places a highlight after the icon at the same passage under either presentation", () => {
		const highlight = {
			highlightId: HighlightIdSchema.parse("0b8f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e"),
			highlightOf: "https://manager.readplace.test/p/issue",
			exact: "Unsubscribe",
			prefix: "",
			suffix: " from this list.",
			start: 0,
			end: 0,
			anchoredContentHash: "hash",
			anchorState: "anchored" as const,
			orderKey: 0,
			createdAt: new Date("2026-11-01T00:00:00.000Z"),
			updatedAt: new Date("2026-11-01T00:00:00.000Z"),
			anchorRevision: 0,
		};
		const render = (presentation: ReaderPresentation) =>
			renderReaderReady({
				readerSection: READER_SECTION,
				url: "https://manager.readplace.test/p/issue",
				appOrigin: "https://readplace.com",
				content: articleBody(FOOTER),
				presentation,
				offersFeedLinks: false,
				highlights: { rows: [highlight], canonicalContentHash: "hash", scope: undefined, share: undefined },
			});

		const article = render("article");
		const issue = render("email-issue");

		expect(issue.states).toEqual(article.states);
		expect(parse(issue.html).querySelector(`#highlight-${highlight.highlightId}`)?.textContent).toBe("Unsubscribe");
	});

	it("renders identical stored HTML under each presentation in turn without carrying one into the other", () => {
		const render = (presentation: ReaderPresentation) =>
			declaredBox(imageBy(renderContent({ html: FOOTER, presentation }), `img[src="${ICON_SRC}"]`));

		expect([render("email-issue"), render("article"), render("email-issue"), render("article")]).toEqual([
			{ size: "22x22", style: "--reader-declared-width:22px;--reader-declared-ratio:22 / 22" },
			{ size: null, style: null },
			{ size: "22x22", style: "--reader-declared-width:22px;--reader-declared-ratio:22 / 22" },
			{ size: null, style: null },
		]);
	});

	it("ignores a declared size or link label the stored markup claims for itself", () => {
		const content = emailIssueContent(
			`<p><a href="https://manager.readplace.test/a" title="Pay" aria-label="Pay" data-reader-image-link=""><img src="${ILLUSTRATION_SRC}" alt="Illustration" data-reader-declared-size="4x4" style="--reader-declared-width:4px"></a></p>`,
		);
		const link = content.querySelector("a");
		assert(link, "the link must be rendered");

		expect(linkLabel(link)).toEqual({ title: "Pay", ariaLabel: null, marked: false });
		expect(declaredBox(imageBy(content, "img"))).toEqual({ size: null, style: null });
	});

	it("keeps boosted section navigation and declared sizes on a paged issue's cross-section links", () => {
		const html = `<p><a href="#section-chapter-2">Jump to chapter 2</a></p>
<h2>Chapter 1</h2><p>${"word ".repeat(60)}</p><p><img src="${ICON_SRC}" alt="Logo" width="22" height="22"></p>
<h2>Chapter 2</h2><p>${"word ".repeat(60)}</p>`;
		const content = parse(
			renderReaderReady({
				readerSection: { ...READER_SECTION, thresholdBytes: 600 },
				url: "https://manager.readplace.test/p/issue",
				appOrigin: "https://readplace.com",
				content: articleBody(html),
				presentation: "email-issue",
				offersFeedLinks: false,
			}).html,
		).querySelector("[data-test-reader-content]");
		assert(content, "reader content must be rendered");
		const jump = content.querySelector('a[href*="section=2"]');
		assert(jump, "the jump link must point at the second section page");

		expect({
			boost: jump.getAttribute("hx-boost"),
			target: jump.getAttribute("hx-target"),
			select: jump.getAttribute("hx-select"),
			swap: jump.getAttribute("hx-swap"),
		}).toEqual({ boost: "true", target: "main", select: "main", swap: "outerHTML show:none" });
		expect(declaredBox(imageBy(content, `img[src="${ICON_SRC}"]`)).size).toBe("22x22");
	});
});
