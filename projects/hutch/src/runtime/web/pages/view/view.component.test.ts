import assert from "node:assert/strict";
import { generateCspNonce } from "@packages/web-shell";
import { toAbsoluteDate, toAbsoluteTime } from "@packages/web-shell/local-time.format";
import { JSDOM } from "jsdom";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { calculateReadTime } from "@packages/domain/article";
import { Base } from "../../base.component";
import { destinationUrl, siteLabel } from "../../test-helpers/article-fixtures";
import {
	ViewPage,
	renderViewCtaActionOob,
	type ViewAction,
	type ViewEndCta,
	type ViewPageInput,
} from "./view.component";
import { firstDaysStatement, freePlanStatement } from "../../price-statement";
import { articleBody } from "@packages/test-fixtures";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "../../shared/article-body/reader-slot/section-pages";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const TEST_READER_SECTION = { requested: undefined, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };

const baseInput: ViewPageInput = {
	readerSection: TEST_READER_SECTION,
	now: new Date("2026-11-05T10:00:00.000Z"),
	signedIn: false,
	epubDownloadEmphasis: "icon",
	sendNoticeHtml: "",
	articleUrl: "https://example.com/post",
	destinationUrl: destinationUrl("https://example.com/post"),
	appOrigin: "http://localhost:3000",
	metadata: {
		title: "Hello World",
		siteName: siteLabel("example.com"),
		excerpt: "A lovely article.",
		wordCount: 500,
		imageUrl: "https://cdn.example.com/hero.jpg",
	},
	estimatedReadTime: calculateReadTime(500),
	saveTip: { state: "due", html: "" },
	content: articleBody("<p>Body copy.</p>"),
	summary: { status: "skipped" },
	actions: [
		{
			key: "save",
			name: "Save to My Readlist",
			shortName: "Save",
			href: "/save?url=https%3A%2F%2Fexample.com%2Fpost",
			variant: "primary",
		},
	],
	backLink: undefined,
	endCta: undefined,
	offersLocalHighlights: false,
};

const endCta: ViewEndCta = {
	heading: "Keep this one",
	signedByFounder: false,
	lines: [freePlanStatement(), firstDaysStatement()],
	actions: [
		{
			kind: "form",
			key: "save",
			label: t("view.endCta.saveLabel"),
			href: "/save",
			variant: "primary",
			hidden: [
				{ name: "url", value: "https://example.com/post" },
				{ name: "save_surface", value: "reader_view_end" },
			],
		},
		{
			kind: "form",
			key: "download-epub",
			label: "Download EPUB",
			href: "/view/example.com/post",
			variant: "secondary",
			hidden: [{ name: "format", value: "epub" }],
		},
	],
};

const CSP_NONCE = generateCspNonce();

function render(input = baseInput) {
	const html = Base(ViewPage(input), { isAuthenticated: false, emailVerified: undefined, cspNonce: CSP_NONCE }).to("text/html").body;
	return new JSDOM(html).window.document;
}

describe("ViewPage", () => {
	it("leaves the meta row free of a saved time and provenance: a shared article belongs to no one reading it", () => {
		const facts = Array.from(render().querySelectorAll("[data-test-reader-fact]"), (fact) => [
			fact.getAttribute("data-test-reader-fact"),
			fact.textContent?.trim(),
		]);

		expect(facts).toEqual([
			["site", "example.com"],
			["read-time", "3 min read"],
			["original", "Original article"],
		]);
	});

	it("shows the article's publish date, still with no saved time or provenance", () => {
		const facts = Array.from(
			render({ ...baseInput, metadata: { ...baseInput.metadata, publishedOn: "2025-10-08" } }).querySelectorAll("[data-test-reader-fact]"),
			(fact) => [fact.getAttribute("data-test-reader-fact"), fact.textContent?.trim()],
		);

		expect(facts).toEqual([
			["site", "example.com"],
			["published", "Published Oct 8, 2025"],
			["read-time", "3 min read"],
			["original", "Original article"],
		]);
	});

	it("renders the article body via the shared renderer", () => {
		const doc = render();

		expect(doc.querySelector("[data-test-reader-title]")?.textContent).toBe(
			"Hello World",
		);
		expect(doc.querySelector("[data-test-reader-site]")?.textContent).toBe(
			"example.com",
		);
		const content = doc.querySelector("[data-test-reader-content]");
		assert(content, "reader content must be rendered");
		expect(content.innerHTML.trim()).toBe("<p>Body copy.</p>");
	});

	it("points the Original link at the redirect destination for a merged article", () => {
		const doc = render({
			...baseInput,
			articleUrl: "https://example.com/post.html",
			destinationUrl: destinationUrl("https://example.com/post"),
		});

		const link = doc.querySelector("[data-test-original-link]");
		assert(link, "header must render an Original link");
		assert.equal(link.getAttribute("href"), "https://example.com/post");
	});

	it("marks the back slot as hidden on the view page", () => {
		const doc = render();

		const slot = doc.querySelector("[data-test-back-slot]");
		assert(slot, "back slot must be rendered");
		expect(slot.classList.contains("article-body__back-slot--hidden")).toBe(
			true,
		);
	});

	it("renders the toolbar only, with no bottom bar", () => {
		const doc = render();

		expect(Array.from(doc.querySelectorAll(".article-body__actions"), (bar) => bar.className)).toEqual([
			"article-body__actions article-body__actions--top",
		]);
	});

	it("gives a signed-in viewer a Back to readlist link", () => {
		const doc = render({
			...baseInput,
			backLink: { topHref: "/queue?utm_source=view-article&utm_content=back-to-queue", label: "Back to readlist" },
		});

		const slot = doc.querySelector("[data-test-back-slot]");
		assert(slot, "back slot must be rendered");
		expect(slot.classList.contains("article-body__back-slot--visible")).toBe(true);
		const link = slot.querySelector("[data-test-back-link]");
		assert(link, "a signed-in viewer's back slot must hold the back link");
		expect([link.getAttribute("href"), link.textContent?.trim()]).toEqual([
			"/queue?utm_source=view-article&utm_content=back-to-queue",
			"Back to readlist",
		]);
	});

	it("renders each action as an anchor with name and href from the model", () => {
		const doc = render({
			...baseInput,
			actions: [
				{ key: "save", name: "Save to My Readlist", shortName: "Save", href: "/save?url=x", variant: "primary" },
			],
		});

		const links = doc.querySelectorAll("[data-test-view-cta-action]");
		expect(links.length).toBe(1);
		const link = links[0];
		assert(link, "cta action link must be rendered");
		expect(link.tagName).toBe("A");
		expect(link.getAttribute("href")).toBe("/save?url=x");
		expect(link.querySelector(".view__cta-label")?.textContent).toBe("Save to My Readlist");
		expect([link.classList.contains("btn--primary"), link.classList.contains("btn--xl")]).toEqual([true, true]);
	});

	it("gives each action a stable id derived from its key so an OOB swap can target it", () => {
		const doc = render({
			...baseInput,
			actions: [
				{ key: "save", name: "Save to My Readlist", shortName: "Save", href: "/save?url=x", variant: "primary" },
			],
		});

		const link = doc.querySelector("[data-test-view-cta-action]");
		assert(link, "cta action link must be rendered");
		expect(link.id).toBe("view-cta-save");
	});

	it("renders multiple actions when the model has more than one, and nothing else in the bar", () => {
		const doc = render({
			...baseInput,
			actions: [
				{
					key: "paste-another-link",
					name: "Paste another link",
					shortName: "Paste",
					href: "/?utm_source=view-article",
					variant: "neutral",
				},
				{
					key: "save",
					name: "Save to My Readlist",
					shortName: "Save",
					href: "/save?url=x",
					variant: "primary",
				},
			],
			epubDownloadHref: "/view/example.com/a?format=epub",
		});

		expect(
			Array.from(doc.querySelectorAll("[data-test-view-cta] .view__cta-content > *"), (item) =>
				Array.from(item.children, (action) => [action.id, action.getAttribute("href")]),
			),
		).toEqual([
			[["view-cta-paste-another-link", "/?utm_source=view-article"]],
			[["view-cta-save", "/save?url=x"]],
		]);
	});

	it("offers Download in the toolbar as one direct EPUB link once the article has text", () => {
		const doc = render({ ...baseInput, epubDownloadHref: "/view/example.com/a?format=epub" });

		const slot = doc.querySelector(".article-body__toolbar [data-test-downloads-slot]");
		assert(slot, "the toolbar's Download slot must render");
		expect(slot.classList.contains("article-body__downloads-slot--visible")).toBe(true);
		expect(
			Array.from(slot.querySelectorAll("[data-test-download]"), (link) => [
				link.getAttribute("data-test-download"),
				link.getAttribute("href"),
			]),
		).toEqual([["epub", "/view/example.com/a?format=epub"]]);
	});

	it("keeps the toolbar's Download slot hidden and empty while the article has no text", () => {
		const doc = render({ ...baseInput, epubDownloadHref: undefined });

		const slot = doc.querySelector(".article-body__toolbar [data-test-downloads-slot]");
		assert(slot, "the toolbar's Download slot must render");
		expect([slot.classList.contains("article-body__downloads-slot--hidden"), slot.children.length]).toEqual([true, 0]);
	});

	describe("save-tip gating attribute", () => {
		const SAVE_ACTION: ViewAction = {
			key: "save",
			name: "Save to My Readlist",
			shortName: "Save",
			href: "/save?url=x",
			variant: "primary",
		};

		it("carries data-save-tip when the action's saveTipState is set", () => {
			const doc = render({
				...baseInput,
				actions: [{ ...SAVE_ACTION, saveTipState: "due" }],
			});

			const link = doc.querySelector("[data-test-view-cta-action]");
			assert(link, "cta action must be rendered");
			expect(link.getAttribute("data-save-tip")).toBe("due");
		});

		it("omits data-save-tip when the action carries no saveTipState", () => {
			const doc = render({ ...baseInput, actions: [SAVE_ACTION] });

			const link = doc.querySelector("[data-test-view-cta-action]");
			assert(link, "cta action must be rendered");
			expect(link.hasAttribute("data-save-tip")).toBe(false);
		});

		it("renders the inline action without an hx-swap-oob envelope", () => {
			const doc = render({ ...baseInput, actions: [SAVE_ACTION] });

			const link = doc.querySelector("[data-test-view-cta-action]");
			assert(link, "cta action must be rendered");
			expect(link.hasAttribute("hx-swap-oob")).toBe(false);
		});

		it("wraps the OOB action in an hx-swap-oob=outerHTML envelope carrying the id and save-tip state", () => {
			const dom = new JSDOM(
				`<!doctype html><html><body>${renderViewCtaActionOob({ ...SAVE_ACTION, saveTipState: "due" })}</body></html>`,
			);
			const link = dom.window.document.querySelector("[data-test-view-cta-action]");
			assert(link, "cta action must be rendered");
			expect(link.id).toBe("view-cta-save");
			expect(link.getAttribute("hx-swap-oob")).toBe("outerHTML");
			expect(link.getAttribute("data-save-tip")).toBe("due");
			expect([link.classList.contains("btn--primary"), link.classList.contains("btn--xl")]).toEqual([true, true]);
		});
	});

	it("emits OG metadata using the article title and excerpt, with canonical pegged to the source and og:url pegged to the readplace wrapper so shares carry readplace's downloaded thumbnail + reader content", () => {
		const doc = render();

		const canonical = `https://example.com/post`;
		expect(
			doc.querySelector('meta[property="og:title"]')?.getAttribute("content"),
		).toBe("Hello World | Reader View");
		expect(
			doc
				.querySelector('meta[property="og:description"]')
				?.getAttribute("content"),
		).toBe("A lovely article.");
		expect(
			doc.querySelector('meta[property="og:image"]')?.getAttribute("content"),
		).toBe("https://cdn.example.com/hero.jpg");
		expect(
			doc
				.querySelector('meta[property="og:image:alt"]')
				?.getAttribute("content"),
		).toBe("Hello World");
		expect(
			doc.querySelector('meta[property="og:type"]')?.getAttribute("content"),
		).toBe("article");
		expect(
			doc.querySelector('meta[property="og:url"]')?.getAttribute("content"),
		).toBe("https://readplace.com/view/example.com/post");
		expect(
			doc
				.querySelector('meta[property="og:site_name"]')
				?.getAttribute("content"),
		).toBe("Readplace");
		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe(canonical);
	});

	it("emits Twitter Card metadata mirroring the article fields when imageUrl is set", () => {
		const doc = render();

		expect(
			doc.querySelector('meta[name="twitter:title"]')?.getAttribute("content"),
		).toBe("Hello World | Reader View");
		expect(
			doc
				.querySelector('meta[name="twitter:description"]')
				?.getAttribute("content"),
		).toBe("A lovely article.");
		expect(
			doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content"),
		).toBe("https://cdn.example.com/hero.jpg");
	});

	it("uses the AI excerpt for og:description and twitter:description when summary is ready with an excerpt", () => {
		const doc = render({
			...baseInput,
			summary: {
				status: "ready",
				summary: "Long TL;DR that should not surface in social cards.",
				excerpt: "AI-curated excerpt.",
			},
		});

		expect(
			doc
				.querySelector('meta[property="og:description"]')
				?.getAttribute("content"),
		).toBe("AI-curated excerpt.");
		expect(
			doc
				.querySelector('meta[name="twitter:description"]')
				?.getAttribute("content"),
		).toBe("AI-curated excerpt.");
	});

	it("falls back to metadata.excerpt (not summary text) when summary is ready without an excerpt", () => {
		const doc = render({
			...baseInput,
			metadata: { ...baseInput.metadata, excerpt: "Fallback." },
			summary: {
				status: "ready",
				summary: "Long TL;DR that must not surface in social cards.",
			},
		});

		expect(
			doc
				.querySelector('meta[property="og:description"]')
				?.getAttribute("content"),
		).toBe("Fallback.");
		expect(
			doc
				.querySelector('meta[name="twitter:description"]')
				?.getAttribute("content"),
		).toBe("Fallback.");
	});

	it("falls back to the Readplace default images and alt when article has no imageUrl", () => {
		const { imageUrl: _unused, ...metadataNoImage } = baseInput.metadata;
		const doc = render({ ...baseInput, metadata: metadataNoImage });

		const ogImage = doc
			.querySelector('meta[property="og:image"]')
			?.getAttribute("content");
		const twitterImage = doc
			.querySelector('meta[name="twitter:image"]')
			?.getAttribute("content");
		expect(ogImage).toMatch(/og-image-1200x630\.png$/);
		expect(twitterImage).toMatch(/twitter-card-1200x600\.png$/);
		expect(
			doc
				.querySelector('meta[property="og:image:alt"]')
				?.getAttribute("content"),
		).toBe("Readplace — A read-it-later app");
	});

	it("falls back to 'View on Readplace.' description when excerpt is empty", () => {
		const doc = render({
			...baseInput,
			metadata: { ...baseInput.metadata, excerpt: "" },
		});

		expect(
			doc
				.querySelector('meta[property="og:description"]')
				?.getAttribute("content"),
		).toBe("View on Readplace.");
	});

	it("emits noindex robots meta so a copy of someone else's article stays out of search results", () => {
		const doc = render();

		expect(
			doc.querySelector('meta[name="robots"]')?.getAttribute("content"),
		).toBe("noindex, follow");
	});

	it("emits JSON-LD Article whose url is the original source (not the /view wrapper)", () => {
		const doc = render();

		const script = doc.querySelector('script[type="application/ld+json"]');
		assert(script, "JSON-LD script must be rendered");
		const data = JSON.parse(script.textContent ?? "{}");
		expect(data["@type"]).toBe("Article");
		expect(data.headline).toBe("Hello World");
		expect(data.url).toBe("https://example.com/post");
		expect(data.isBasedOn).toBeUndefined();
		expect(data.image).toBe("https://cdn.example.com/hero.jpg");
	});

	it("omits JSON-LD image when article has no imageUrl", () => {
		const { imageUrl: _unused, ...metadataNoImage } = baseInput.metadata;
		const doc = render({ ...baseInput, metadata: metadataNoImage });

		const script = doc.querySelector('script[type="application/ld+json"]');
		assert(script, "JSON-LD script must be rendered");
		const data = JSON.parse(script.textContent ?? "{}");
		expect(data.image).toBeUndefined();
	});

	it("keeps a hostile crawled title inert inside the JSON-LD block (no script breakout)", () => {
		const hostileTitle = "</script><script>window.__pwned=true</script>";
		const doc = render({
			...baseInput,
			metadata: { ...baseInput.metadata, title: hostileTitle },
		});

		// If the title escaped the JSON-LD block, the script element would end at
		// the payload's closing tag and this parse would fail on truncated JSON.
		const ldJson = doc.querySelector('script[type="application/ld+json"]');
		assert(ldJson?.textContent, "JSON-LD script must survive HTML parsing as a single block");
		const data = JSON.parse(ldJson.textContent);
		assert.equal(data.headline, hostileTitle);

		const executableScripts = Array.from(doc.querySelectorAll("script")).filter(
			(script) => script.getAttribute("type") !== "application/ld+json",
		);
		const breakoutScripts = executableScripts.filter((script) =>
			(script.textContent ?? "").includes("__pwned"),
		);
		assert.equal(breakoutScripts.length, 0, "the payload must never become an executable script");
	});

	it("toggles the summary slot visibility based on status", () => {
		const skipped = render();
		const slotSkipped = skipped.querySelector("[data-test-reader-summary]");
		assert(slotSkipped, "summary slot must be rendered");
		// Skipped is a deliberate decision now, so the reader sees a visible info
		// card explaining why no summary was produced.
		expect(
			slotSkipped.classList.contains("article-body__summary-slot--visible"),
		).toBe(true);

		const crawlFailed = render({
			...baseInput,
			crawl: { status: "failed", outcomeRevision: 1, reason: "blocked" },
		});
		const slotCrawlFailed = crawlFailed.querySelector(
			"[data-test-reader-summary]",
		);
		assert(slotCrawlFailed, "summary slot must be rendered");
		expect(
			slotCrawlFailed.classList.contains("article-body__summary-slot--hidden"),
		).toBe(true);

		const ready = render({
			...baseInput,
			summary: { status: "ready", summary: "Key points." },
		});
		const slotReady = ready.querySelector("[data-test-reader-summary]");
		assert(slotReady, "summary slot must be rendered");
		expect(
			slotReady.classList.contains("article-body__summary-slot--visible"),
		).toBe(true);
	});

	it("renders the summary collapsed by default on the public view", () => {
		const doc = render({
			...baseInput,
			summary: { status: "ready", summary: "Key points." },
		});
		const details = doc.querySelector(".tldr-disclosure");
		assert(details, "summary details element must be rendered");
		expect(details.hasAttribute("open")).toBe(false);
		// Public reader records no toggles, so the <details> carries no beacon URL.
		expect(details.hasAttribute("data-summary-toggle-url")).toBe(false);
	});

	it("renders the 'slow' reframe (source-link CTA) when content is undefined and there's no polling on the public view", () => {
		const doc = render({ ...baseInput, content: undefined });

		const slot = doc.querySelector("[data-test-reader-slot]");
		assert(slot, "reader slot must be rendered");
		expect(slot.getAttribute("data-reader-status")).toBe("slow");
		const link = doc.querySelector("[data-test-view-cta-action]");
		assert(link, "cta action must still be rendered without content");
	});

	it("lays the article column alone in the main track, beside an Article details rail that opens with the table of contents", () => {
		const doc = render();

		const main = doc.querySelector("main.view > .reading-layout > .reading-layout__main");
		assert(main, "the main track must sit inside the reading layout");
		expect(Array.from(main.children, (child) => child.hasAttribute("data-article-body"))).toEqual([true]);
		expect(
			Array.from(doc.querySelectorAll("main.view > :not(style)"), (child) => [child.className, child.id, child.getAttribute("data-test-confirm-popover")]),
		).toEqual([
			["reading-layout", "", null],
			["confirm-popover popover--scrimmed", "reader-share", "share"],
		]);
		const layout = doc.querySelector("main.view > .reading-layout");
		assert(layout, "the reading layout must be rendered");
		expect(Array.from(layout.children, (child) => [child.tagName, child.className])).toEqual([
			["DIV", "reading-layout__main"],
			["ASIDE", "reading-layout__rail"],
		]);
		const rail = layout.querySelector(":scope > [data-test-reader-rail]");
		assert(rail, "the rail must sit beside the main track");
		expect([
			rail.getAttribute("aria-label"),
			Array.from(rail.children, (child) => [child.id, child.getAttribute("data-test-table-of-contents")]),
		]).toEqual(["Article details", [["table-of-contents", "empty"], ["", null]]]);
		expect(rail.lastElementChild?.getAttribute("href")).toBe("#top");
		expect(doc.querySelector("[data-test-view-cta] > .reading-frame > .view__cta-content")).not.toBeNull();
	});

	it("renders no highlight panels beside a public view's article, which keeps its highlights in the browser", () => {
		const doc = render(baseInput);

		expect(doc.querySelector("[data-test-reader-content]")).not.toBeNull();
		expect(doc.querySelector("#manage-highlights")).toBeNull();
	});

	it("marks the Save bar as the floor a docked Highlight bar sits above", () => {
		const doc = render(baseInput);

		expect(doc.querySelector("[data-test-view-cta]")?.hasAttribute("data-highlight-toolbar-floor")).toBe(true);
	});

	it("keeps the rail an unnamed div holding only the hidden table of contents while the reader view is pending", () => {
		const doc = render({ ...baseInput, crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" } });

		const rail = doc.querySelector("main.view > .reading-layout > [data-test-reader-rail]");
		assert(rail, "every view renders its rail, so a poll always has a target for the table of contents");
		expect([
			rail.tagName,
			rail.getAttribute("aria-label"),
			Array.from(rail.children, (child) => [child.id, child.getAttribute("data-test-table-of-contents")]),
		]).toEqual(["DIV", null, [["table-of-contents", "hidden"], ["", null]]]);
	});

	it("loads the script that keeps the rail's own scroll when the page swaps", () => {
		const doc = render();

		const script = doc.querySelector('script[src="/client-dist/rail-scroll.client.js"]');
		assert(script, "every view must load the rail scroll script");
		expect(script.hasAttribute("defer")).toBe(true);
	});

	it("loads the table of contents script right after the save tip's, then the Top button's", () => {
		const doc = render();

		const bundles = Array.from(doc.querySelectorAll('script[src^="/client-dist/"]'), (script) =>
			script.getAttribute("src"),
		);
		const saveTip = bundles.indexOf("/client-dist/save-tip.client.js");
		expect(bundles.slice(saveTip, saveTip + 3)).toEqual([
			"/client-dist/save-tip.client.js",
			"/client-dist/table-of-contents.client.js",
			"/client-dist/reader-top.client.js",
		]);
	});

	it("adds the Article details rail beside the main track when the article has versions, with Article history in it and no way to remove one", () => {
		const doc = render({
			...baseInput,
			crawlVersions: ["2026-07-10T09:14Z", "2026-06-28T22:01Z"].map((iso) => ({
				minuteId: iso,
				date: toAbsoluteDate({ iso, locale: DEFAULT_LOCALE }),
				time: toAbsoluteTime({ iso, locale: DEFAULT_LOCALE }),
			})),
		});

		const layout = doc.querySelector("main.view > .reading-layout");
		assert(layout, "the reading layout must be rendered");
		expect(Array.from(layout.children, (child) => [child.tagName, child.className])).toEqual([
			["DIV", "reading-layout__main"],
			["ASIDE", "reading-layout__rail"],
		]);
		const rail = layout.querySelector(":scope > aside[data-test-reader-rail]");
		assert(rail, "the rail must sit beside the main track");
		expect(rail.getAttribute("aria-label")).toBe("Article details");
		expect(Array.from(rail.children, (child) => child.hasAttribute("data-test-article-history"))).toEqual([false, true, false]);
		expect(rail.lastElementChild?.hasAttribute("data-test-reader-top")).toBe(true);
		expect(
			Array.from(rail.querySelectorAll("[data-test-article-history-version]"), (row) =>
				row.getAttribute("data-test-article-history-version"),
			),
		).toEqual(["canonical", "2026-06-28T22:01Z"]);
		expect(doc.querySelectorAll("[data-article-body] [data-test-article-history]")).toHaveLength(0);
		const history = rail.querySelector(":scope > [data-test-article-history]");
		assert(history, "Article history must be the rail's own child");
		expect(Array.from(history.querySelectorAll("summary, form, button, [popover]"), (control) => control.tagName)).toEqual([
			"SUMMARY",
		]);
	});

	it("carries one article, the card, with the notice after it rather than inside it", () => {
		const doc = render({ ...baseInput, content: undefined });

		const articles = doc.querySelectorAll("article");
		expect(Array.from(articles, (article) => article.hasAttribute("data-test-article-card"))).toEqual([true]);
		const notice = doc.querySelector("[data-test-reader-notice]");
		assert(notice, "the notice must be rendered");
		expect([notice.closest("article"), notice.previousElementSibling]).toEqual([null, articles[0]]);
	});

	describe("share URLs and SEO", () => {
		it("renders the share dialog and the toolbar's fallback panel against the supplied appOrigin", () => {
			const doc = render({
				...baseInput,
				appOrigin: "https://staging.readplace.com",
			});

			const slot = doc.querySelector(".article-body__toolbar [data-test-share-slot]");
			assert(slot, "the toolbar must offer Share");
			const opener = slot.querySelector('[data-test-action="share-open"]');
			assert(opener, "the share slot must hold the dialog's opener");
			expect(opener.getAttribute("popovertarget")).toBe("reader-share");
			const fallback = slot.querySelector("[data-test-share-fallback]");
			assert(fallback, "the share slot must keep its disclosure for engines without popover");
			const dialog = doc.querySelector('[data-test-confirm-popover="share"]');
			assert(dialog, "the share dialog must render");
			expect(
				[dialog, fallback].map((surface) => {
					const field = surface.querySelector('[data-test-share-url="reader-view"]');
					assert(field, "every share surface carries the reader view to copy");
					const url = new URL(field.getAttribute("value") ?? "");
					return [
						`${url.origin}${url.pathname}`,
						url.searchParams.get("utm_source"),
						url.searchParams.get("utm_medium"),
						url.searchParams.get("utm_campaign"),
						url.searchParams.get("utm_content"),
					];
				}),
			).toEqual([
				["https://staging.readplace.com/view/example.com/post", "share-dialog", "copy", "reader-public", "reader-view"],
				["https://staging.readplace.com/view/example.com/post", "share-dialog", "copy", "reader-public", "reader-view"],
			]);
		});

		it("offers the reader view beside the original only once the reader view has content and its crawl is ready", () => {
			const shareRowsFor = (state: Pick<ViewPageInput, "content" | "crawl">) => {
				const doc = render({ ...baseInput, ...state });
				return {
					dialog: Array.from(doc.querySelectorAll('[data-test-share-panel="dialog"] [data-test-share-url]'), (field) => [
						field.getAttribute("data-test-share-url"),
						field.getAttribute("value"),
					]),
					placements: Array.from(doc.querySelectorAll("[data-test-share-panel]"), (panel) => panel.getAttribute("data-test-share-panel")),
					report: doc.querySelector('[data-test-form="report-article"] input[name="article"]')?.getAttribute("value") === `${baseInput.appOrigin}/view/example.com/post`,
				};
			};
			const body = articleBody("<p>Body copy.</p>");
			const readerView = `${baseInput.appOrigin}/view/example.com/post?utm_source=share-dialog&utm_medium=copy&utm_campaign=reader-public&utm_content=reader-view`;
			const original = baseInput.destinationUrl;

			expect([
				shareRowsFor({ content: body, crawl: { status: "ready" } }),
				shareRowsFor({ content: body, crawl: undefined }),
				shareRowsFor({ content: body, crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" } }),
				shareRowsFor({ content: body, crawl: { status: "failed", outcomeRevision: 1, reason: "blocked" } }),
				shareRowsFor({ content: undefined, crawl: { status: "ready" } }),
			]).toEqual([
				{ dialog: [["reader-view", readerView], ["original", original]], placements: ["toolbar", "dialog"], report: true },
				{ dialog: [["reader-view", readerView], ["original", original]], placements: ["toolbar", "dialog"], report: true },
				{ dialog: [["original", original]], placements: ["toolbar", "dialog"], report: true },
				{ dialog: [["original", original]], placements: ["toolbar", "dialog"], report: true },
				{ dialog: [["original", original]], placements: ["toolbar", "dialog"], report: true },
			]);
		});

		it("pegs the SEO canonical and JSON-LD url to the original source regardless of appOrigin (we disclaim the wrapper for attribution), and normalizes the readplace wrapper into og:url so the OG object identity always lives on the prod readplace host", () => {
			const doc = render({
				...baseInput,
				appOrigin: "https://staging.readplace.com",
			});

			const canonical = `https://example.com/post`;
			assert.equal(
				doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
				canonical,
			);
			assert.equal(
				doc.querySelector('meta[property="og:url"]')?.getAttribute("content"),
				"https://readplace.com/view/example.com/post",
			);
			const script = doc.querySelector('script[type="application/ld+json"]');
			assert(script, "JSON-LD script must be rendered");
			const data = JSON.parse(script.textContent ?? "{}");
			assert.equal(data.url, canonical);
		});
	});
});

describe("ViewPage Keep this one block", () => {
	function endCtaSection(doc: Document): Element {
		const section = doc.querySelector("[data-test-view-end-cta]");
		assert(section, "the Keep this one block must render");
		return section;
	}

	it("renders the heading, the free-plan and first-days lines in order, and the save and EPUB actions", () => {
		const section = endCtaSection(render({ ...baseInput, endCta }));

		expect(section.querySelector("h2")?.textContent).toBe("Keep this one");
		expect(Array.from(section.querySelectorAll(".view__end-cta-line"), (line) => line.textContent)).toEqual([
			freePlanStatement(),
			firstDaysStatement(),
		]);
		expect(
			Array.from(section.querySelectorAll("[data-test-view-end-cta-action]"), (action) =>
				action.getAttribute("data-test-view-end-cta-action"),
			),
		).toEqual(["save", "download-epub"]);
	});

	it("renders a form action as a GET form whose hidden inputs carry the action's names and values", () => {
		const section = endCtaSection(render({ ...baseInput, endCta }));
		const button = section.querySelector('[data-test-view-end-cta-action="save"]');
		assert(button, "the save action must render");
		const form = button.closest("form");
		assert(form, "the save action must sit in a form");

		expect(form.getAttribute("method")).toBe("GET");
		expect(form.getAttribute("action")).toBe("/save");
		expect(button.textContent).toBe("Save it to my free account");
		expect(
			Array.from(form.querySelectorAll('input[type="hidden"]'), (input) => [input.getAttribute("name"), input.getAttribute("value")]),
		).toEqual([
			["url", "https://example.com/post"],
			["save_surface", "reader_view_end"],
		]);
	});

	it("renders a guide action as a button that opens the download guide dialog", () => {
		const doc = render({
			...baseInput,
			endCta: {
				...endCta,
				actions: [
					endCta.actions[0],
					{ kind: "guide", key: "download-epub", label: "Download EPUB", variant: "secondary", popoverId: "reader-download-guide" },
				],
			},
		});
		const control = endCtaSection(doc).querySelector('[data-test-view-end-cta-action="download-epub"]');
		assert(control, "the EPUB action must render");

		expect(control.tagName).toBe("BUTTON");
		expect(control.getAttribute("popovertarget")).toBe("reader-download-guide");
		expect(control.textContent).toBe("Download EPUB");
	});

	it("signs the block with the founder's portrait, line and sign-off when it is signed by the founder", () => {
		const signed = endCtaSection(render({ ...baseInput, endCta: { ...endCta, signedByFounder: true } })).querySelector(
			"[data-test-view-end-cta-signed]",
		);
		assert(signed, "the signed block must render when the block is signed by the founder");
		const portrait = signed.querySelector("img");
		assert(portrait, "the signed block must carry the founder's portrait");

		expect(portrait.getAttribute("src")).toMatch(/\/fayner-brack\.jpg$/);
		expect(portrait.getAttribute("alt")).toBe("");
		expect(portrait.getAttribute("aria-hidden")).toBe("true");
		expect([
			signed.querySelector(".view__end-cta-signed-line")?.textContent,
			signed.querySelector(".view__end-cta-signed-by")?.textContent,
		]).toEqual([t("view.endCta.founderLine"), t("view.endCta.founderSignOff")]);
	});

	it("leaves the signed block out when the block is not signed by the founder", () => {
		const section = endCtaSection(render({ ...baseInput, endCta }));

		expect(Array.from(section.querySelectorAll(".reading-frame > *"), (child) => child.className)).toEqual([
			"view__end-cta-heading",
			"view__end-cta-line",
			"view__end-cta-line",
			"view__end-cta-actions",
		]);
	});

	it("sits after the article body in document order", () => {
		const doc = render({ ...baseInput, endCta });
		const body = doc.querySelector("[data-article-body]");
		assert(body, "the article body must render");

		expect(body.compareDocumentPosition(endCtaSection(doc)) & body.DOCUMENT_POSITION_FOLLOWING).toBe(body.DOCUMENT_POSITION_FOLLOWING);
	});
});
