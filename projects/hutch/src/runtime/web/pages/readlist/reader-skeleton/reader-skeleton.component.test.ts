import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { generateCspNonce } from "@packages/web-shell";
import { WebReader } from "../../../shared/article-body/reader-actions/reader-actions.component";
import {
	renderReaderSkeleton,
	VIEW_BACK_LINK,
} from "./reader-skeleton.component";

const UNSTYLED_HOOK_CLASSES = new Set([
	"reader__article-body",
	"article-body__back-slot",
	"article-body__readlists-slot",
	"article-body__mark-read-slot",
	"article-body__downloads-slot",
	"article-body__reader-slot",
	"reader-skeleton",
]);
const SHELL_BUTTON_CLASSES = new Set(["btn", "btn--secondary", "btn--neutral", "btn--icon"]);
const SHELL_UTILITY_CLASSES = new Set(["sr-only"]);

function templateContent(): DocumentFragment {
	const html = renderReaderSkeleton({ cspNonce: generateCspNonce() });
	const template = new JSDOM(html).window.document.querySelector("template");
	assert(template, "the skeleton must render a single <template>");
	return template.content;
}

describe("renderReaderSkeleton", () => {
	it("marks the template with the classes the client applies at paint", () => {
		const html = renderReaderSkeleton({ cspNonce: generateCspNonce() });
		const template = new JSDOM(html).window.document.querySelector("template");
		assert(template, "the skeleton must render a single <template>");
		expect(template.hasAttribute("data-reader-skeleton")).toBe(true);
		expect(template.getAttribute("data-main-class")).toBe("reader");
		expect(template.getAttribute("data-body-class")).toBe(
			WebReader({ actionBtns: { readlistPicker: undefined } }).bodyClass,
		);
		expect(template.getAttribute("data-body-class-from")).toBe("page-readlist");
	});

	it("shows every toolbar slot the real reader shows, so the row does not reflow at the swap", () => {
		const content = templateContent();
		const slots = [
			".article-body__back-slot",
			".article-body__readlists-slot",
			".article-body__mark-read-slot",
			".article-body__downloads-slot",
		].map((selector) => {
			const slot = content.querySelector(selector);
			assert(slot, `${selector} must be present`);
			return slot.classList.contains(`${selector.slice(1)}--visible`);
		});
		expect(slots).toEqual([true, true, true, true]);
		const toolbarOrder = Array.from(content.querySelectorAll(".article-body__actions--top > div")).map((slot) =>
			slot.classList.item(0),
		);
		expect(toolbarOrder).toEqual([
			"article-body__back-slot",
			"article-body__readlists-slot",
			"article-body__mark-read-slot",
			"article-body__share-slot",
			"article-body__downloads-slot",
			"article-body__more-slot",
		]);
		expect(content.querySelector(".article-body__actions--top")?.classList.contains("article-body__actions--with-menu")).toBe(
			true,
		);
		expect(content.querySelector(".article-body__actions--top")?.parentElement?.className).toBe(
			"article-body__toolbar",
		);
	});

	it("paints the real reader's layout: the toolbar row and the article card in the main track, with the rail's track reserved and no rail element", () => {
		const content = templateContent();

		const layout = content.querySelector(".reading-layout");
		assert(layout, "the skeleton must paint the reading layout");
		expect(layout.className).toBe("reading-layout reading-layout--with-rail-card");
		expect(Array.from(layout.children, (child) => child.className)).toEqual(["reading-layout__main"]);
		const card = content.querySelector(".reading-layout__main [data-article-body] > article");
		assert(card, "the skeleton must paint the article card inside the article column");
		expect(card.className).toBe("article-body__card article-body__card--article");
		expect(Array.from(card.children, (child) => child.className)).toEqual([
			"article-body__header",
			"article-body__reader-slot article-body__reader-slot--loading reader-skeleton",
		]);
		expect(card.previousElementSibling?.className).toBe("article-body__toolbar");
	});

	it("makes the dummy controls inert so the skeleton cannot be interacted with", () => {
		const content = templateContent();
		expect(content.querySelector(".article-body__readlists-slot")?.hasAttribute("inert")).toBe(true);
		expect(content.querySelector(".article-body__mark-read-slot")?.hasAttribute("inert")).toBe(true);
		expect(content.querySelector(".article-body__share-slot")?.hasAttribute("inert")).toBe(true);
		expect(content.querySelector(".article-body__downloads-slot")?.hasAttribute("inert")).toBe(true);
	});

	it("holds a placeholder for Download, Send to Kindle and Email me the EPUB in the downloads slot", () => {
		const slot = templateContent().querySelector(".article-body__downloads-slot");
		expect(Array.from(slot?.querySelectorAll(".sr-only") ?? [], (label) => label.textContent)).toEqual([
			"Download EPUB",
			"Send to Kindle",
			"Email me the EPUB",
		]);
	});

	it("gives the back link the reader's own back destination", () => {
		const back = templateContent().querySelector(".article-body__back");
		assert(back, "the skeleton toolbar must carry a back link");
		expect(back.getAttribute("href")).toBe(VIEW_BACK_LINK.topHref);
		expect(back.textContent).toContain(VIEW_BACK_LINK.label);
	});

	it("names the header fields the client fills from the card", () => {
		const content = templateContent();
		const textTargets = Array.from(content.querySelectorAll("[data-reader-field-text]")).map((el) =>
			el.getAttribute("data-reader-field-text"),
		);
		expect(textTargets).toEqual(["title", "site", "saved", "read-time"]);
		const hrefTargets = Array.from(content.querySelectorAll("[data-reader-field-href]")).map((el) =>
			el.getAttribute("data-reader-field-href"),
		);
		expect(hrefTargets).toEqual(["site"]);
		const emptyClasses = Array.from(content.querySelectorAll("[data-reader-field-empty-class]")).map((el) => [
			el.getAttribute("data-reader-field-text"),
			el.getAttribute("data-reader-field-empty-class"),
		]);
		expect(emptyClasses).toEqual([
			["saved", "article-body__fact-label--empty"],
			["read-time", "article-body__fact-label--empty"],
		]);
	});

	it("paints the Details toggle as an inert copy htmx has nothing to preserve from", () => {
		const meta = templateContent().querySelector(".article-body__meta");
		assert(meta, "the skeleton must paint the facts row");
		expect(Array.from(meta.children, (child) => child.className)).toEqual([
			"article-body__fact article-body__site",
			"article-body__facts-disclosure",
			"article-body__fact article-body__saved",
			"article-body__fact article-body__read-time",
			"article-body__fact article-body__original",
		]);
		const disclosure = meta.querySelector(".article-body__facts-disclosure");
		assert(disclosure, "the skeleton must paint the facts disclosure");
		expect(disclosure.tagName.toLowerCase()).toBe("details");
		expect(disclosure.getAttributeNames()).toEqual(["class", "inert"]);
		expect(Array.from(disclosure.children, (child) => [child.tagName.toLowerCase(), child.className, child.textContent])).toEqual([
			["summary", "article-body__facts-toggle", "Details"],
		]);
	});

	it("labels the saved fact the way the header does, so the copied time does not flash unlabelled", () => {
		const saved = templateContent().querySelector(".article-body__saved");
		assert(saved, "the skeleton must carry a saved fact");
		expect(saved.textContent?.trim()).toBe("Saved");
	});

	it("renders the loading reader slot with static placeholder lines and no live progress bar", () => {
		const content = templateContent();
		const slot = content.querySelector("[data-test-reader-skeleton]");
		assert(slot, "the skeleton must render its loading reader slot");
		expect(slot.getAttribute("data-reader-status")).toBe("loading");
		expect(content.querySelectorAll(".reader-skeleton__line").length).toBe(9);
		expect(content.querySelectorAll("[data-test-progress-bar]").length).toBe(0);
	});

	it("carries no ids, so htmx never id-matches the skeleton against the reader it replaces", () => {
		expect(templateContent().querySelectorAll("[id]").length).toBe(0);
	});

	it("ships the reader's frame and placeholder CSS in a nonce'd style tag", () => {
		const nonce = generateCspNonce();
		const template = new JSDOM(renderReaderSkeleton({ cspNonce: nonce })).window.document.querySelector(
			"template",
		);
		assert(template, "the skeleton must render a single <template>");
		const style = template.content.querySelector("style");
		assert(style, "the skeleton must ship its own style tag inside the template");
		expect(style.getAttribute("nonce")).toBe(nonce);
		expect(style.textContent).toContain(".article-body__title");
		expect(style.textContent).toContain(".reader-skeleton__line");
	});

	it("styles every class the template paints from its own stylesheet, so the queue never needs the reader's CSS", () => {
		const content = templateContent();
		const style = content.querySelector("style");
		assert(style, "the skeleton must ship its own style tag inside the template");
		const css = style.textContent ?? "";
		const painted = new Set<string>();
		for (const element of content.querySelectorAll("[class]")) {
			for (const name of element.classList) painted.add(name);
		}
		const styled = Array.from(painted).filter(
			(name) =>
				!UNSTYLED_HOOK_CLASSES.has(name) && !SHELL_BUTTON_CLASSES.has(name) && !SHELL_UTILITY_CLASSES.has(name),
		);
		expect(styled.length).toBeGreaterThan(10);
		const unstyled = styled.filter((name) => !new RegExp(`\\.${name}(?![\\w-])`).test(css));
		expect(unstyled).toEqual([]);
	});
});
