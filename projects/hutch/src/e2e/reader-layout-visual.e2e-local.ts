import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { z } from "zod";
import {
	captureCheckpoint,
	expect,
	measuredBox,
	test,
	type VisualCheckpoint,
	waitForBrandFonts,
} from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { SAVE_TIP_COOKIE_NAME, SAVE_TIP_SEEN } from "../runtime/web/shared/save-tip/save-tip-cookie";
import { selectPassage } from "./highlight-a-passage.browser";
import { openAddLink } from "./page-interactions";
import { measureBoxes, measureContentBox, neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { htmxIsLive, readScrollY } from "./readlist-reader-skeleton.browser";
import { maxScrollY, recordScrollAfterSwap } from "./readlist-scroll-stability.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const UNFETCHABLE_FIXTURE = `${BASE_URL}/e2e/fixtures/unfetchable/`;
const NOT_AN_ARTICLE_PATH = "mail.google.com/mail/u/0/";
const PASSWORD = "password123";
const CONTENT_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const ARTICLE_TITLE = "Why Reading Columns Stop Growing Before the Screen Does";
const SUMMARY = {
	summary:
		"Reading columns stop growing at a comfortable measure, and the spare width goes to a rail of tools beside the article card.",
	excerpt: "Reading columns stop growing at a comfortable measure.",
};
const NOT_FOUND_REASON = JSON.stringify({ kind: "not-found", httpStatus: 404 });
const BLOCKED_REASON = JSON.stringify({ kind: "blocked", cause: "edge-block" });

const LAYOUT = ".reading-layout";
const MAIN = ".reading-layout__main";
const SAVED_PIN = { selector: "[data-test-reader-saved]", text: "6h ago" };
const RAIL = "[data-test-reader-rail]";
const TOOLBAR = ".article-body__toolbar";
const CARD = "[data-test-article-card]";
const HEADER = "#article-header";
const TITLE = "[data-test-reader-title]";
const CONTENT = "[data-test-reader-content]";
const READER_SLOT = "#article-body-reader-slot";
const READY_SLOT = '[data-test-reader-slot][data-reader-status="ready"]';
const PENDING_SLOT = '[data-test-reader-slot][data-reader-status="pending"]';
const PENDING_TITLE = `${PENDING_SLOT} [data-test-reader-pending-title]`;
const READER_NOTICE = "#article-body-reader-notice";
const NOT_FOUND_MARKER = '[data-test-reader-slot][data-reader-status="not-found"]';
const VISIBLE_NOTICE = ".article-body__reader-notice--visible";
const NOT_FOUND_NOTICE = `${VISIBLE_NOTICE}[data-test-reader-notice][data-reader-status="not-found"]`;
const NOT_AN_ARTICLE_NOTICE = '[data-test-reader-notice][data-reader-status="not-an-article"]';
const SETTLED_NOTICE = `${VISIBLE_NOTICE}[data-test-reader-notice]`;
const ARTICLE_HISTORY = "[data-test-article-history]";
const TOC_CARD = "[data-test-toc-card]";
const HIDDEN_TABLE_OF_CONTENTS = '[data-test-table-of-contents="hidden"]';
const RAIL_CARD_GAP = 16;
const RAIL_CARD = `${RAIL} > ${ARTICLE_HISTORY}`;
const CTA_CONTENT = ".view__cta-content";
const VIEW_CTA = "[data-test-view-cta]";
const SAVED_CARD = "[data-test-article]";
const SAVED_CARD_TITLE = "[data-test-article-title]";
const SUMMARY_READY = '[data-test-reader-summary][data-summary-status="ready"]';
const TOP = "[data-test-reader-top]";
const SCROLL_STAMP = "data-test-scroll-after-swap";

const HIGHLIGHT_TOOLBAR = "[data-test-highlight-toolbar]";
const HIGHLIGHT_BUTTON = '[data-test-action="highlight"]';
const MARK = `${CONTENT} mark.article-highlight`;
const JUMP = `${RAIL} [data-test-action="highlight-jump"]`;
const VIEW_JUMP = `${RAIL} [data-test-action="view-highlight-jump"]`;
const SETTLE_MS = 45000;

const DESKTOP_MAIN_TRACK = 812;
const RAIL_TRACK = 340;
const DESIGN_WIDTH = {
	width: 1440,
	besideRailCard: DESKTOP_MAIN_TRACK,
	centred: DESKTOP_MAIN_TRACK,
	gap: 48,
	gutter: 48,
};
const DESIGN_WIDTH_COLUMN_START = 120;
const DESIGN_WIDTH_RAIL_START = 980;
const DESKTOP_WIDTHS = [
	{ width: 1024, besideRailCard: 612, centred: 704, gap: 24, gutter: 24 },
	{ width: 1200, besideRailCard: 716, centred: 784, gap: 48, gutter: 48 },
	{
		width: 1280,
		besideRailCard: 796,
		centred: DESKTOP_MAIN_TRACK,
		gap: 48,
		gutter: 48,
	},
	DESIGN_WIDTH,
];
const SINGLE_COLUMN_BOTTOM_PADDING = 64;
const SINGLE_COLUMN_STACK_GAP = 24;
const TOP_INSET = 32;
const TOP_HEIGHT = 56;
const RAIL_TOP_GAP = 16;

const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
	"[data-test-reader-related]",
];

const SHORT_ARTICLE = [
	"<p>A reading column is a promise about line length. Past a certain width the eye loses its place on the way back to the left edge, so the column stops growing long before the screen does.</p>",
	"<h2>The column keeps its measure</h2>",
	"<p>On a wide display the article card holds its width and the spare room goes to a rail beside it, where the page keeps its tools instead of stretching the text.</p>",
	"<h3>The rail answers to the toolbar</h3>",
	"<p>Both tracks start on the same line, so the first thing in the rail lines up with the toolbar above the card rather than floating at an arbitrary height.</p>",
	"<p>Below the breakpoint the rail steps aside and the card takes a single centred column, with the same padding rhythm inside it.</p>",
].join("");

const LONG_PARAGRAPH =
	"<p>Every paragraph of this seeded article repeats the same reading-surface sentence so the page runs several viewports tall. The reader keeps its card and its rail in place while the page scrolls underneath the fold.</p>";
const LONG_ARTICLE = Array.from({ length: 30 }, () => LONG_PARAGRAPH).join("");
const MANY_SECTIONS_ARTICLE = Array.from(
	{ length: 20 },
	(_, index) => `<h2>Section ${index + 1} of the seeded article</h2>${LONG_PARAGRAPH}`,
).join("");
const JUMPED_TO_PASSAGE = "The highlighted passage waits halfway down the article.";
const HIGHLIGHTED_ARTICLE = [
	"<h2>The article's only section</h2>",
	...Array.from({ length: 15 }, () => LONG_PARAGRAPH),
	`<p>${JUMPED_TO_PASSAGE} The list that led here stays beside it.</p>`,
	...Array.from({ length: 15 }, () => LONG_PARAGRAPH),
].join("");

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

interface DesktopWidth {
	width: number;
	besideRailCard: number;
	centred: number;
	gap: number;
	gutter: number;
}

interface SeededReader {
	email: string;
	articleId: string;
	url: string;
}

async function quietReader(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.localStorage.setItem("readplace.extension-suggestion-dismissed", "1");
	});
}

async function seedOwnerArticle(
	page: Page,
	input: {
		stamp: string;
		content: string;
		crawlVersions?: { crawledAtMinute: string }[];
		upload?: {
			url: string;
			media: { kind: "audio"; fileName: string };
			enclosure: { object: string; mediaType: string; durationSeconds: number };
		};
	},
): Promise<SeededReader> {
	const email = `reader-layout-${input.stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());

	const item = { url: `https://example.com/reader-layout-${input.stamp}`, ...input.upload };
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			...item,
			title: ARTICLE_TITLE,
			content: input.content,
			contentFetchedAt: CONTENT_FETCHED_AT,
			savedByUserId: userId,
			publishedOn: "2025-10-08",
			generatedSummary: SUMMARY,
			crawlVersions: input.crawlVersions,
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	const { articleId } = SeededArticle.parse(await seeded.json());
	return { email, articleId, url: item.url };
}

async function seedCrawlStatus(
	page: Page,
	input: { url: string; status: "pending" } | { url: string; status: "failed"; reason: string },
): Promise<void> {
	const response = await page.request.post(`${BASE_URL}/e2e/seed-crawl-status`, { data: input });
	assert.equal(response.status(), 201, `the crawl-status seed must move the crawl to ${input.status}`);
}

async function signIn(page: Page, email: string): Promise<void> {
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

async function openReader(page: Page, input: { reader: SeededReader; query: string }): Promise<void> {
	await signIn(page, input.reader.email);

	await page.goto(`${BASE_URL}/queue/${input.reader.articleId}/view${input.query}`, {
		waitUntil: "domcontentloaded",
	});
	await page.waitForSelector("body.page-reader");
}

async function openSettledReader(page: Page, input: { stamp: string; content: string; query: string }): Promise<void> {
	const reader = await seedOwnerArticle(page, input);
	await openReader(page, { reader, query: input.query });
	await page.waitForSelector(READY_SLOT);
	await expect(page.locator(SUMMARY_READY)).toHaveCount(1);
	await waitForBrandFonts(page, ["Inter"]);
}

async function openReaderWithNoRailCard(page: Page, stamp: string): Promise<void> {
	const email = `reader-layout-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	await page.context().addCookies([{ name: SAVE_TIP_COOKIE_NAME, value: SAVE_TIP_SEEN, url: BASE_URL }]);
	await signIn(page, email);

	const saveForm = await openAddLink(page);
	await saveForm.locator('input[name="url"]').fill(`${UNFETCHABLE_FIXTURE}${stamp}`);
	await page.locator('#add-link [data-test-action="add-link-save"]').click();
	await expect(page.locator(SAVED_CARD)).toHaveCount(1);
	const href = await page.locator(SAVED_CARD_TITLE).getAttribute("href");
	assert.ok(href, "the saved card must link into the reader");

	await page.goto(new URL(href, BASE_URL).href, {
		waitUntil: "domcontentloaded",
	});
	await page.waitForSelector("body.page-reader");
	await seedCrawlStatus(page, {
		url: `${UNFETCHABLE_FIXTURE}${stamp}`,
		status: "failed",
		reason: JSON.stringify({ kind: "fetch-failed" }),
	});
	await page.waitForSelector(SETTLED_NOTICE);
	await waitForBrandFonts(page, ["Inter"]);
}

async function openSettledPublicView(page: Page, input: { stamp: string; content: string }): Promise<void> {
	const slug = `reader-layout-public-${input.stamp}`;
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/${slug}`,
			title: ARTICLE_TITLE,
			content: input.content,
			contentFetchedAt: CONTENT_FETCHED_AT,
			generatedSummary: SUMMARY,
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	await page.goto(`${BASE_URL}/view/example.com/${slug}`, {
		waitUntil: "domcontentloaded",
	});
	await page.waitForSelector(READY_SLOT);
	await waitForBrandFonts(page, ["Inter"]);
}

function assertNear(measured: { actual: number; expected: number; tolerance: number }, message: string): void {
	assert.ok(
		Math.abs(measured.actual - measured.expected) <= measured.tolerance,
		`${message}: expected ${measured.expected} ± ${measured.tolerance}, measured ${measured.actual}`,
	);
}

async function railDisplays(page: Page): Promise<string[]> {
	return page.locator(RAIL).evaluateAll((rails) => rails.map((rail) => getComputedStyle(rail).display));
}

async function pageWidthOf(page: Page): Promise<number> {
	return page.evaluate(() => document.documentElement.clientWidth);
}

async function expectCentredColumn(page: Page, desktop: DesktopWidth): Promise<void> {
	const [main] = await page.evaluate(measureBoxes, [MAIN]);
	const pageWidth = await pageWidthOf(page);
	assertNear(
		{
			actual: main.x,
			expected: pageWidth - (main.x + main.width),
			tolerance: 0.5,
		},
		`at ${desktop.width}px the column's left margin matches its right margin`,
	);
	assertNear(
		{ actual: main.width, expected: desktop.centred, tolerance: 1 },
		`at ${desktop.width}px the column is ${desktop.centred}px wide`,
	);
	assert.equal(
		await page.evaluate(pageOverflowsSideways),
		false,
		`at ${desktop.width}px the reader must not scroll sideways`,
	);
}

async function expectColumnBesideRailCard(page: Page, desktop: DesktopWidth): Promise<void> {
	const [layout, main, tableOfContents, history] = await page.evaluate(measureBoxes, [
		LAYOUT,
		MAIN,
		TOC_CARD,
		ARTICLE_HISTORY,
	]);
	const rail = await page.evaluate(measureContentBox, RAIL);
	assertNear(
		{ actual: main.x, expected: layout.x + desktop.gutter, tolerance: 0.5 },
		`at ${desktop.width}px the column starts at the frame's left edge`,
	);
	assertNear(
		{ actual: main.width, expected: desktop.besideRailCard, tolerance: 1 },
		`at ${desktop.width}px the column is ${desktop.besideRailCard}px wide beside the rail's card`,
	);
	assertNear(
		{ actual: rail.width, expected: RAIL_TRACK, tolerance: 0.5 },
		`at ${desktop.width}px the rail is 340px wide`,
	);
	assertNear(
		{
			actual: rail.x,
			expected: main.x + main.width + desktop.gap,
			tolerance: 0.5,
		},
		`at ${desktop.width}px the rail starts one column gap right of the column`,
	);
	assertNear(
		{
			actual: rail.x + rail.width,
			expected: layout.x + layout.width - desktop.gutter,
			tolerance: 0.5,
		},
		`at ${desktop.width}px the rail ends at the frame's right edge`,
	);
	assertNear(
		{ actual: rail.y, expected: main.y, tolerance: 0.5 },
		`at ${desktop.width}px the rail starts on the column's first line`,
	);
	assert.deepEqual(
		{
			x: tableOfContents.x,
			y: tableOfContents.y,
			width: tableOfContents.width,
		},
		{ x: rail.x, y: rail.y, width: rail.width },
		`at ${desktop.width}px the table of contents is the rail's first card and fills its track`,
	);
	assert.deepEqual(
		{ x: history.x, width: history.width },
		{ x: rail.x, width: rail.width },
		`at ${desktop.width}px Article history fills the rail's track`,
	);
	assertNear(
		{
			actual: history.y,
			expected: tableOfContents.y + tableOfContents.height + RAIL_CARD_GAP,
			tolerance: 0.5,
		},
		`at ${desktop.width}px Article history sits one card gap under the table of contents`,
	);
	assert.equal(
		await page.evaluate(pageOverflowsSideways),
		false,
		`at ${desktop.width}px the reader must not scroll sideways`,
	);
}

async function expectTopAtTheRailsStart(page: Page, desktop: DesktopWidth): Promise<void> {
	const [top] = await page.evaluate(measureBoxes, [TOP]);
	const rail = await page.evaluate(measureContentBox, RAIL);
	assertNear(
		{ actual: top.x, expected: rail.x, tolerance: 0.5 },
		`at ${desktop.width}px Top starts at the rail's left edge`,
	);
}

async function expectCtaCentredOnThePage(page: Page, desktop: DesktopWidth): Promise<void> {
	const [content] = await page.evaluate(measureBoxes, [CTA_CONTENT]);
	const pageWidth = await pageWidthOf(page);
	assertNear(
		{
			actual: content.x,
			expected: pageWidth - (content.x + content.width),
			tolerance: 0.5,
		},
		`at ${desktop.width}px the CTA bar's content stays centred on the page`,
	);
	assertNear(
		{ actual: content.width, expected: desktop.centred, tolerance: 1 },
		`at ${desktop.width}px the CTA bar's content keeps the centred column's ${desktop.centred}px`,
	);
}

async function expectTopInTheRightMargin(page: Page, desktop: DesktopWidth): Promise<void> {
	const [main, top, layout] = await page.evaluate(measureBoxes, [MAIN, TOP, LAYOUT]);
	assertNear(
		{
			actual: top.x,
			expected: main.x + main.width + desktop.gap,
			tolerance: 0.5,
		},
		`at ${desktop.width}px Top starts one column gap right of the column`,
	);
	assert.ok(
		top.x + top.width <= layout.x + layout.width - desktop.gutter + 0.5,
		`at ${desktop.width}px Top must end inside the frame, measured ${top.x + top.width} against ${layout.x + layout.width - desktop.gutter}`,
	);
}

async function expectDesktopColumns(
	page: Page,
	check: (page: Page, desktop: DesktopWidth) => Promise<void>,
): Promise<void> {
	for (const desktop of DESKTOP_WIDTHS) {
		await page.setViewportSize({ width: desktop.width, height: 900 });
		await check(page, desktop);
	}
}

async function expectLayoutFitsViewport(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "a page-from-top capture needs an explicit viewport");
	const layout = await measuredBox(page, LAYOUT);
	assert.ok(
		layout.y + layout.height <= viewport.height,
		`the seeded page must fit the ${viewport.height}px viewport to be captured from the top, measured ${layout.y + layout.height}`,
	);
	assert.equal(await page.evaluate(pageOverflowsSideways), false, "the reader must not scroll sideways");
}

async function expectArticleTypography(page: Page): Promise<void> {
	const sizes = await page.locator(CONTENT).evaluate((content) =>
		["h2", "h3", "p"].map((tag) => {
			const element = content.querySelector(tag);
			if (!element) throw new Error(`the seeded article must render a <${tag}>`);
			return getComputedStyle(element).fontSize;
		}),
	);
	assert.deepEqual(sizes, ["20px", "18px", "16px"], "h2, h3 and body text follow the article scale");
	const title = await page.locator(TITLE).evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			family: style.fontFamily,
			size: style.fontSize,
			weight: style.fontWeight,
		};
	});
	assert.ok(title.family.startsWith("Inter"), `the article title is set in Inter, measured ${title.family}`);
	assert.deepEqual(
		{ size: title.size, weight: title.weight },
		{ size: "24px", weight: "700" },
		"the article title is 24px bold",
	);
}

async function desktopGeometry(page: Page): Promise<void> {
	await expectLayoutFitsViewport(page);
	await expectColumnBesideRailCard(page, DESIGN_WIDTH);
	await expectTopAtTheRailsStart(page, DESIGN_WIDTH);
	const [main, toolbar, card, header, body] = await page.evaluate(measureBoxes, [
		MAIN,
		TOOLBAR,
		CARD,
		HEADER,
		READY_SLOT,
	]);
	const rail = await page.evaluate(measureContentBox, RAIL);
	assertNear(
		{ actual: main.x, expected: DESIGN_WIDTH_COLUMN_START, tolerance: 0.5 },
		"at the design width the column starts 120px in",
	);
	assertNear(
		{ actual: rail.x, expected: DESIGN_WIDTH_RAIL_START, tolerance: 0.5 },
		"at the design width the rail starts 980px in",
	);
	assertNear(
		{ actual: rail.y, expected: toolbar.y, tolerance: 0.5 },
		"the rail's first card starts on the toolbar's line",
	);
	assertNear(
		{ actual: header.x - card.x, expected: 33, tolerance: 0.5 },
		"the card pads its content 32px inside its 1px edge",
	);
	assertNear(
		{
			actual: card.y,
			expected: toolbar.y + toolbar.height + 32,
			tolerance: 0.5,
		},
		"the card starts 32px under the toolbar row",
	);
	assertNear(
		{ actual: body.x, expected: card.x + 1, tolerance: 0.5 },
		"the divider starts at the card's inner left edge",
	);
	assertNear(
		{ actual: body.width, expected: card.width - 2, tolerance: 0.5 },
		"the divider spans the card's inner width",
	);
	await expectArticleTypography(page);
}

async function phoneGeometry(page: Page): Promise<void> {
	await expectLayoutFitsViewport(page);
	const viewport = page.viewportSize();
	assert.ok(viewport, "the phone checkpoint must run with an explicit viewport");
	const [main, card, header] = await page.evaluate(measureBoxes, [MAIN, CARD, HEADER]);
	assertNear({ actual: main.x, expected: 20, tolerance: 0.5 }, "the column starts at the phone gutter");
	assertNear(
		{ actual: main.width, expected: viewport.width - 40, tolerance: 0.5 },
		"the column fills the phone between its gutters",
	);
	assertNear({ actual: card.x, expected: 0, tolerance: 0.5 }, "the card runs full-bleed on a phone");
	assertNear(
		{ actual: header.x - card.x, expected: 20, tolerance: 0.5 },
		"the card pads its content 20px from the screen edge on a phone",
	);
	await expectRailFollowsColumn(page, "on a phone");
}

async function layoutSettled(page: Page): Promise<void> {
	await page.waitForSelector(READY_SLOT);
	await page.evaluate(neutraliseVolatileChrome, {
		volatile: VOLATILE_CHROME,
		times: [],
	});
}

function layoutCheckpoint(name: string, geometry: (page: Page) => Promise<void>): VisualCheckpoint {
	return {
		name,
		settled: layoutSettled,
		geometry,
		target: LAYOUT,
		capture: "page-from-top",
		pinnedText: [SAVED_PIN],
	};
}

async function expectRailFollowsColumn(page: Page, where: string): Promise<void> {
	const [layout, main, rail, history] = await page.evaluate(measureBoxes, [LAYOUT, MAIN, RAIL, ARTICLE_HISTORY]);
	assertNear(
		{
			actual: rail.y,
			expected: main.y + main.height + SINGLE_COLUMN_STACK_GAP,
			tolerance: 0.5,
		},
		`${where} the rail follows the column one stack gap down`,
	);
	assert.deepEqual(
		{ x: rail.x, width: rail.width },
		{ x: main.x, width: main.width },
		`${where} the rail is as wide as the column and shares its left edge`,
	);
	assert.deepEqual(
		{ x: history.x, y: history.y, width: history.width },
		{ x: rail.x, y: rail.y, width: rail.width },
		`${where} Article history is the rail's first card and fills it`,
	);
	assertNear(
		{
			actual: layout.y + layout.height - SINGLE_COLUMN_BOTTOM_PADDING,
			expected: rail.y + rail.height,
			tolerance: 0.5,
		},
		`${where} the page's bottom padding starts at the rail's end`,
	);
}

async function expectRailUnderOneColumn(page: Page, width: number): Promise<void> {
	await page.setViewportSize({ width, height: 900 });
	const [layout, main] = await page.evaluate(measureBoxes, [LAYOUT, MAIN]);
	assert.ok(
		main.width <= DESKTOP_MAIN_TRACK,
		`at ${width}px the one column stays within 812px, measured ${main.width}`,
	);
	assertNear(
		{
			actual: main.x - layout.x,
			expected: layout.x + layout.width - (main.x + main.width),
			tolerance: 0.5,
		},
		`at ${width}px the one column is centred in the frame`,
	);
	await expectRailFollowsColumn(page, `at ${width}px`);
	assert.equal(await page.evaluate(pageOverflowsSideways), false, `at ${width}px the reader must not scroll sideways`);
}

async function expectSingleColumn(page: Page, width: number): Promise<void> {
	await page.setViewportSize({ width, height: 900 });
	const [layout, main] = await page.evaluate(measureBoxes, [LAYOUT, MAIN]);
	assert.ok(
		main.width <= DESKTOP_MAIN_TRACK,
		`at ${width}px the one column stays within 812px, measured ${main.width}`,
	);
	assertNear(
		{
			actual: main.x - layout.x,
			expected: layout.x + layout.width - (main.x + main.width),
			tolerance: 0.5,
		},
		`at ${width}px the one column is centred in the frame`,
	);
	for (const display of await railDisplays(page)) {
		assert.equal(display, "none", `at ${width}px the Top-only rail takes no row`);
	}
	assertNear(
		{
			actual: layout.y + layout.height - SINGLE_COLUMN_BOTTOM_PADDING,
			expected: main.y + main.height,
			tolerance: 0.5,
		},
		`at ${width}px the page's bottom padding starts at the column's end`,
	);
	assert.equal(await page.evaluate(pageOverflowsSideways), false, `at ${width}px the reader must not scroll sideways`);
}

async function scrollToY(page: Page, top: number): Promise<void> {
	await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), top);
	await expect.poll(() => page.evaluate(readScrollY)).toBe(top);
}

async function expectStripSpansSheet(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "the chromeless checks must run with an explicit viewport");
	const [toolbar, main] = await page.evaluate(measureBoxes, [TOOLBAR, MAIN]);
	assertNear({ actual: toolbar.y, expected: 0, tolerance: 0.5 }, "the chromeless toolbar pins to the top of the sheet");
	assert.ok(
		main.x > 0 && main.x + main.width < viewport.width,
		"the fixture needs a capped column, so a strip clipped to the column would not reach the sheet's edges",
	);
	const edgesHitTheStrip = await page.locator(TOOLBAR).evaluate(
		(bar, xs) => {
			const box = bar.getBoundingClientRect();
			return xs.map((x) => bar.contains(document.elementFromPoint(x, box.top + box.height / 2)));
		},
		[1, viewport.width - 2],
	);
	assert.deepEqual(edgesHitTheStrip, [true, true], "the toolbar's strip spans the sheet from edge to edge");
	assert.equal(
		await page.evaluate(pageOverflowsSideways),
		false,
		"the full-bleed strip must not scroll the sheet sideways",
	);
}

async function expectNoSidewaysRailScroll(page: Page, where: string): Promise<void> {
	const widths = await page
		.locator(RAIL)
		.evaluate((rail) => ({ needed: rail.scrollWidth, painted: rail.clientWidth }));
	assert.equal(widths.needed, widths.painted, `${where} the rail never scrolls sideways`);
}

async function highlightPassage(page: Page): Promise<void> {
	await page.locator(CONTENT).getByText(JUMPED_TO_PASSAGE, { exact: false }).scrollIntoViewIfNeeded();
	await page.evaluate(selectPassage, { root: CONTENT, exact: JUMPED_TO_PASSAGE });
	await expect(page.locator(HIGHLIGHT_TOOLBAR)).toBeVisible({ timeout: SETTLE_MS });
	await page.locator(HIGHLIGHT_BUTTON).click();
	await expect(page.locator(MARK)).toHaveCount(1, { timeout: SETTLE_MS });
	await page.reload({ waitUntil: "domcontentloaded" });
	await layoutSettled(page);
	await expect(page.locator(MARK)).toHaveCount(1, { timeout: SETTLE_MS });
	await waitForBrandFonts(page, ["Inter"]);
}

async function jumpFromTheTop(page: Page, jump: string): Promise<{ railStart: number }> {
	await scrollToY(page, 0);
	const rail = await page.evaluate(measureContentBox, RAIL);
	await page.locator(jump).click();
	await expect(page.locator(MARK)).toBeInViewport();
	await page.mouse.move(0, 0);
	return { railStart: rail.y };
}

function jumpedCheckpoint(input: {
	name: string;
	target: string;
	railStart: number;
	floor: (page: Page) => Promise<number>;
	pinnedText: VisualCheckpoint["pinnedText"];
}): VisualCheckpoint {
	return {
		name: input.name,
		settled: layoutSettled,
		geometry: async (page) => {
			const [rail, top] = await page.evaluate(measureBoxes, [RAIL, TOP]);
			const content = await page.evaluate(measureContentBox, RAIL);
			assert.ok((await page.evaluate(readScrollY)) > 0, "Jump must scroll the article");
			assertNear(
				{ actual: content.y, expected: input.railStart, tolerance: 0.5 },
				"the rail's first card stays where it was before the jump",
			);
			const floor = await input.floor(page);
			assertNear(
				{ actual: top.y + top.height, expected: floor - TOP_INSET, tolerance: 0.5 },
				"Top rests its inset above the bottom edge the page gives the rail",
			);
			assertNear(
				{ actual: rail.y + rail.height, expected: top.y - RAIL_TOP_GAP, tolerance: 0.5 },
				"the rail's scroll area ends one gap above Top, so Top covers no row",
			);
		},
		target: input.target,
		capture: "page-from-top",
		pinnedText: input.pinnedText,
	};
}

test.describe("Reader layout at 1440", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 2200 } });

	for (const scheme of ["light", "dark"] as const) {
		test(`the article card and the rail's card share the frame, with Top at the rail's start (${scheme})`, async ({
			page,
		}, testInfo) => {
			await quietReader(page);
			await page.emulateMedia({ colorScheme: scheme });
			await openSettledReader(page, {
				stamp: `desktop-${scheme}-${testInfo.workerIndex}-${Date.now()}`,
				content: SHORT_ARTICLE,
				query: "",
			});
			await captureCheckpoint(page, layoutCheckpoint(`reader-layout-desktop-${scheme}`, desktopGeometry));
		});
	}
});

test.describe("Reader layout below the design width", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	test("the column and the rail's card share the frame down to 1024, and the rail follows the column below it", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `widths-${testInfo.workerIndex}-${Date.now()}`,
			content: SHORT_ARTICLE,
			query: "",
		});
		await expect(page.locator(RAIL_CARD)).toHaveCount(1);
		await expectDesktopColumns(page, async (measured, desktop) => {
			await expectColumnBesideRailCard(measured, desktop);
			await expectTopAtTheRailsStart(measured, desktop);
		});
		await expectRailUnderOneColumn(page, 1023);
		await expectRailUnderOneColumn(page, 768);
	});
});

test.describe("A reader whose rail shows no card", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	test("keeps the column centred with Top in the right margin, and gives the rail no row below 1024", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openReaderWithNoRailCard(page, `no-card-${testInfo.workerIndex}-${Date.now()}`);
		await expect(page.locator(RAIL)).toHaveCount(1);
		await expect(page.locator(ARTICLE_HISTORY)).toHaveCount(0);
		await expectDesktopColumns(page, async (measured, desktop) => {
			await expectCentredColumn(measured, desktop);
			await expectTopInTheRightMargin(measured, desktop);
		});
		await expectSingleColumn(page, 1023);
		await expectSingleColumn(page, 768);
		await expectSingleColumn(page, 390);

		const shortViewport = { width: 1280, height: 240 };
		await page.setViewportSize(shortViewport);
		assert.deepEqual(await railDisplays(page), ["flex"], "from 1024 the rail keeps its lane for Top");
		const pageEnd = await page.evaluate(maxScrollY);
		assert.ok(
			pageEnd > shortViewport.height,
			`the page must scroll past one viewport to show Top, it ends at ${pageEnd}`,
		);
		await scrollToY(page, pageEnd);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "visible");
		for (const desktop of DESKTOP_WIDTHS) {
			await page.setViewportSize({ width: desktop.width, height: shortViewport.height });
			await expectNoSidewaysRailScroll(page, `with no card at ${desktop.width}px`);
		}
	});
});

test.describe("A reader whose rail is taller than the window", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1280, height: 600 } });

	test("the last card clears Top at the rail's scroll end, and the rail never scrolls sideways", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `tall-rail-${testInfo.workerIndex}-${Date.now()}`,
			content: MANY_SECTIONS_ARTICLE,
			query: "",
		});
		await scrollToY(page, 900);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "visible");
		const heights = await page.locator(RAIL).evaluate((rail) => {
			rail.scrollTo({ top: rail.scrollHeight, behavior: "instant" });
			return { needed: rail.scrollHeight, painted: rail.clientHeight, scrolled: rail.scrollTop };
		});
		assert.ok(
			heights.needed > heights.painted,
			`the fixture's rail must be taller than its box, measured ${heights.needed} in ${heights.painted}`,
		);
		assertNear(
			{ actual: heights.scrolled, expected: heights.needed - heights.painted, tolerance: 1 },
			"the rail reaches its own scroll end",
		);
		const [lastCard, top] = await page.evaluate(measureBoxes, [RAIL_CARD, TOP]);
		assert.ok(
			lastCard.y + lastCard.height <= top.y,
			`the last card must end above Top, measured ${lastCard.y + lastCard.height} against ${top.y}`,
		);
		assert.equal(top.height, TOP_HEIGHT, "a rail taller than its box must not squash Top");
		await expect(page.locator(RAIL_CARD)).toBeInViewport({ ratio: 1 });
		for (const desktop of DESKTOP_WIDTHS) {
			await page.setViewportSize({ width: desktop.width, height: 600 });
			await expectNoSidewaysRailScroll(page, `with cards at ${desktop.width}px`);
		}
	});

	test("prints every card, not just the part the window showed", async ({ page }, testInfo) => {
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `printed-rail-${testInfo.workerIndex}-${Date.now()}`,
			content: MANY_SECTIONS_ARTICLE,
			query: "",
		});
		await page.emulateMedia({ media: "print" });
		const [rail, lastCard] = await page.evaluate(measureBoxes, [RAIL, RAIL_CARD]);
		assert.ok(rail.height > 600, `the fixture's rail must print taller than the window, measured ${rail.height}`);
		assert.ok(
			lastCard.y + lastCard.height <= rail.y + rail.height,
			`the last card must print inside the rail, measured ${lastCard.y + lastCard.height} against ${rail.y + rail.height}`,
		);
	});
});

test.describe("An uploaded audio item beside its rail", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1280, height: 900 } });

	test("the rail scrolls with the page", async ({ page }, testInfo) => {
		await quietReader(page);
		const stamp = `audio-rail-${testInfo.workerIndex}-${Date.now()}`;
		const reader = await seedOwnerArticle(page, {
			stamp,
			content: LONG_ARTICLE,
			upload: {
				url: `https://uploads.readplace.invalid/${randomBytes(16).toString("hex")}`,
				media: { kind: "audio", fileName: `${stamp}.mp3` },
				enclosure: {
					object: `objects/sha256/${randomBytes(32).toString("hex")}/1`,
					mediaType: "audio/mpeg",
					durationSeconds: 2820,
				},
			},
		});
		await openReader(page, { reader, query: "" });
		await page.waitForSelector(READY_SLOT);
		await expect(page.locator('[data-test-reader-player="audio"]')).toHaveCount(1);
		await waitForBrandFonts(page, ["Inter"]);
		const [before] = await page.evaluate(measureBoxes, [RAIL]);
		await scrollToY(page, 600);
		const [after] = await page.evaluate(measureBoxes, [RAIL]);
		assertNear({ actual: after.y, expected: before.y - 600, tolerance: 0.5 }, "the rail moves with the article");
	});
});

test.describe("The article after a Jump from the rail", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	for (const scheme of ["light", "dark"] as const) {
		test(`the reader's rail stays in place beside the passage (${scheme})`, async ({ page }, testInfo) => {
			await quietReader(page);
			await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
			await openSettledReader(page, {
				stamp: `jumped-${scheme}-${testInfo.workerIndex}-${Date.now()}`,
				content: HIGHLIGHTED_ARTICLE,
				query: "",
			});
			await highlightPassage(page);
			const { railStart } = await jumpFromTheTop(page, JUMP);
			await captureCheckpoint(
				page,
				jumpedCheckpoint({
					name: `reader-rail-after-jump-desktop-${scheme}`,
					target: RAIL,
					railStart,
					floor: async () => 900,
					pinnedText: [SAVED_PIN],
				}),
			);
		});

		test(`the public view's rail stays in place and ends at the CTA bar (${scheme})`, async ({ page }, testInfo) => {
			await quietReader(page);
			await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
			await openSettledPublicView(page, {
				stamp: `jumped-${scheme}-${testInfo.workerIndex}-${Date.now()}`,
				content: HIGHLIGHTED_ARTICLE,
			});
			await highlightPassage(page);
			const { railStart } = await jumpFromTheTop(page, VIEW_JUMP);
			await captureCheckpoint(
				page,
				jumpedCheckpoint({
					name: `view-rail-after-jump-desktop-${scheme}`,
					target: VIEW_CTA,
					railStart,
					floor: async (measured) => (await measuredBox(measured, VIEW_CTA)).y,
					pinnedText: [],
				}),
			);
		});
	}
});

test.describe("Public view layout", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	test("puts the column beside the rail's card at every desktop width, with the CTA bar still centred on the page", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openSettledPublicView(page, {
			stamp: `${testInfo.workerIndex}-${Date.now()}`,
			content: SHORT_ARTICLE,
		});
		await expect(page.locator(RAIL_CARD)).toHaveCount(1);
		await expectDesktopColumns(page, async (measured, desktop) => {
			await expectColumnBesideRailCard(measured, desktop);
			await expectCtaCentredOnThePage(measured, desktop);
		});
		await expectRailUnderOneColumn(page, 1023);
		await expectRailUnderOneColumn(page, 768);
	});

	test("centres the column at every desktop width, with an empty rail, when the link is not an article", async ({
		page,
	}) => {
		await quietReader(page);
		await page.goto(`${BASE_URL}/view/${NOT_AN_ARTICLE_PATH}`, {
			waitUntil: "domcontentloaded",
		});
		await page.waitForSelector(NOT_AN_ARTICLE_NOTICE);
		await waitForBrandFonts(page, ["Inter"]);
		await expect(page.locator(RAIL)).toHaveCount(1);
		await expect(page.locator(`${RAIL} > *`)).toHaveCount(2);
		await expect(page.locator(`${RAIL} > ${HIDDEN_TABLE_OF_CONTENTS}`)).toHaveCount(1);
		await expect(page.locator(`${RAIL} > ${TOP}`)).toHaveCount(1);
		await expectDesktopColumns(page, expectCentredColumn);
		await expectSingleColumn(page, 1023);
		await expectSingleColumn(page, 768);
	});
});

test.describe("Chromeless reader beside a capped column", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 900, height: 1200 } });

	test("the pinned toolbar's strip spans the whole sheet", async ({ page }, testInfo) => {
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `chromeless-${testInfo.workerIndex}-${Date.now()}`,
			content: LONG_ARTICLE,
			query: "?shell=app",
		});
		await page.waitForSelector("body.page-reader--chromeless");
		await scrollToY(page, 600);
		await expectStripSpansSheet(page);
	});

	test("the rail beside the article still scrolls with the page", async ({ page }, testInfo) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `chromeless-rail-${testInfo.workerIndex}-${Date.now()}`,
			content: LONG_ARTICLE,
			query: "?shell=app",
		});
		await page.waitForSelector("body.page-reader--chromeless");
		const [before] = await page.evaluate(measureBoxes, [RAIL]);
		await scrollToY(page, 600);
		const [after] = await page.evaluate(measureBoxes, [RAIL]);
		assertNear({ actual: after.y, expected: before.y - 600, tolerance: 0.5 }, "the rail moves with the article");
	});
});

test.describe("Reader layout on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 390, height: 1800 } });

	for (const scheme of ["light", "dark"] as const) {
		test(`one column, the card padded 20px, and the rail's card under it (${scheme})`, async ({ page }, testInfo) => {
			await quietReader(page);
			await page.emulateMedia({ colorScheme: scheme });
			await openSettledReader(page, {
				stamp: `phone-${scheme}-${testInfo.workerIndex}-${Date.now()}`,
				content: SHORT_ARTICLE,
				query: "",
			});
			await captureCheckpoint(page, layoutCheckpoint(`reader-layout-phone-${scheme}`, phoneGeometry));
		});
	}
});

test.describe("The reader's Top button", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	test("appears past one viewport, rides above the fold, rests above the article card's end and returns to the top", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openSettledReader(page, {
			stamp: `top-${testInfo.workerIndex}-${Date.now()}`,
			content: LONG_ARTICLE,
			query: "",
		});
		const viewport = page.viewportSize();
		assert.ok(viewport, "the Top checks must run with an explicit viewport");
		await expect(page.locator(TOP)).toHaveCSS("visibility", "hidden");

		await scrollToY(page, viewport.height + 200);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "visible");
		const [top, icon, card] = await page.evaluate(measureBoxes, [TOP, `${TOP} svg`, CARD]);
		assertNear(
			{
				actual: top.y + top.height,
				expected: viewport.height - TOP_INSET,
				tolerance: 1,
			},
			"Top rides 32px above the fold",
		);
		assert.deepEqual({ width: icon.width, height: icon.height }, { width: 24, height: 24 }, "Top's arrow is 24px");
		assert.ok(card.y + card.height > viewport.height, "the fixture must leave the card's end below the fold");

		await scrollToY(page, await page.evaluate(maxScrollY));
		const [restingTop, restingCard] = await page.evaluate(measureBoxes, [TOP, CARD]);
		assertNear(
			{
				actual: restingTop.y + restingTop.height,
				expected: restingCard.y + restingCard.height - TOP_INSET,
				tolerance: 1,
			},
			"at the page's end Top rests 32px above the article card's end",
		);

		await page.locator(TOP).click();
		await expect.poll(() => page.evaluate(readScrollY)).toBe(0);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "hidden");
	});
});

test.describe("The public view's Top button", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 900 } });

	test("appears past one viewport, rides 32px above the sticky CTA bar and returns to the top", async ({
		page,
	}, testInfo) => {
		await quietReader(page);
		await openSettledPublicView(page, {
			stamp: `top-${testInfo.workerIndex}-${Date.now()}`,
			content: LONG_ARTICLE,
		});
		const viewport = page.viewportSize();
		assert.ok(viewport, "the Top checks must run with an explicit viewport");
		await expect(page.locator(TOP)).toHaveCSS("visibility", "hidden");

		await scrollToY(page, viewport.height + 200);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "visible");
		const [top, cta] = await page.evaluate(measureBoxes, [TOP, VIEW_CTA]);
		assertNear(
			{ actual: top.y + top.height, expected: cta.y - TOP_INSET, tolerance: 1 },
			"Top rides 32px above the CTA bar",
		);

		await page.locator(TOP).click();
		await expect.poll(() => page.evaluate(readScrollY)).toBe(0);
		await expect(page.locator(TOP)).toHaveCSS("visibility", "hidden");
	});
});

async function awaitScrollStamp(page: Page): Promise<void> {
	await page.waitForFunction((stamp) => document.documentElement.hasAttribute(stamp), SCROLL_STAMP);
}

async function noticeSettled(page: Page): Promise<void> {
	await page.setViewportSize({ width: 1440, height: 1200 });
	await page.evaluate(neutraliseVolatileChrome, {
		volatile: VOLATILE_CHROME,
		times: [],
	});
}

async function noticeGeometry(page: Page): Promise<void> {
	const [card, notice] = await page.evaluate(measureBoxes, [CARD, NOT_FOUND_NOTICE]);
	assertNear(
		{ actual: notice.y, expected: card.y + card.height + 16, tolerance: 0.5 },
		"the notice card sits 16px under the article card",
	);
	const noticeFollowsCard = await page
		.locator(NOT_FOUND_NOTICE)
		.evaluate((element, cardSelector) => element.previousElementSibling?.matches(cardSelector) === true, CARD);
	assert.equal(noticeFollowsCard, true, "the notice is the card's next sibling, outside it");
}

const PENDING_TO_FAILED: VisualCheckpoint = {
	name: "reader-pending-to-failed-desktop-light",
	settled: noticeSettled,
	geometry: noticeGeometry,
	target: MAIN,
	capture: "element",
	pinnedText: [SAVED_PIN],
};

test.describe("A reader whose crawl fails while it is open", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 360 } });

	test("the notice lands as its own card under the article and the page holds still", async ({ page }, testInfo) => {
		await quietReader(page);
		await page.emulateMedia({ colorScheme: "light" });
		const reader = await seedOwnerArticle(page, {
			stamp: `pending-to-failed-${testInfo.workerIndex}-${Date.now()}`,
			content: SHORT_ARTICLE,
		});
		await seedCrawlStatus(page, { url: reader.url, status: "pending" });
		await openReader(page, { reader, query: "" });
		await page.waitForSelector(PENDING_SLOT);
		await expect.poll(() => page.evaluate(htmxIsLive)).toBe(true);
		await waitForBrandFonts(page, ["Inter"]);
		const pendingInCard = await page
			.locator(PENDING_SLOT)
			.evaluate((slot, cardSelector) => slot.parentElement?.matches(cardSelector) === true, CARD);
		assert.equal(pendingInCard, true, "the pending panel sits inside the article card");

		const title = await measuredBox(page, TITLE);
		await scrollToY(page, Math.round(title.y + 4));
		const before = await page.evaluate(readScrollY);
		expect(before).toBeGreaterThan(0);
		expect(before).toBeLessThan(await page.evaluate(maxScrollY));

		await page.evaluate(recordScrollAfterSwap, READER_SLOT);
		await awaitScrollStamp(page);
		await expect(page.locator(PENDING_SLOT)).toHaveCount(1);
		await page.evaluate((stamp) => document.documentElement.removeAttribute(stamp), SCROLL_STAMP);
		await seedCrawlStatus(page, {
			url: reader.url,
			status: "failed",
			reason: NOT_FOUND_REASON,
		});
		await page.evaluate(recordScrollAfterSwap, READER_SLOT);
		await awaitScrollStamp(page);

		await expect(page.locator(VISIBLE_NOTICE)).toHaveCount(1);
		await expect(page.locator(NOT_FOUND_NOTICE)).toHaveCount(1);
		await expect(page.locator('[data-reader-status="pending"]')).toHaveCount(0);
		await expect(page.locator(NOT_FOUND_MARKER)).toHaveCount(1);
		await expect(page.locator(NOT_FOUND_MARKER)).toHaveCSS("display", "none");
		await expect(page.locator("html")).toHaveAttribute(SCROLL_STAMP, String(before));

		await captureCheckpoint(page, PENDING_TO_FAILED);
	});
});

const BLOCKED_NOTICE = `${VISIBLE_NOTICE}[data-test-reader-notice][data-reader-status="blocked"]`;
const CAPTURE = `${BLOCKED_NOTICE} [data-test-reader-action="capture"]`;
const COPYING_TITLE = "Copying the page from your device";
const CAPTURE_MISSING_NOTICE = `${VISIBLE_NOTICE}[data-test-reader-notice][data-reader-status="capture-missing"]`;
const CAPTURE_UNREADABLE_NOTICE = `${VISIBLE_NOTICE}[data-test-reader-notice][data-reader-status="capture-unreadable"]`;
const CAPTURE_UNREADABLE_REASON = JSON.stringify({
	kind: "capture-unreadable",
	detail: "no readable article candidate: a game",
});
const UNREADABLE_CAPTURE = `${CAPTURE_UNREADABLE_NOTICE} [data-test-reader-action="capture"]`;
const HISTORY_HOLDING_THE_PAGE_HEIGHT = [
	"2026-07-10T09:14Z",
	"2026-06-28T22:01Z",
	"2026-05-19T07:45Z",
	"2026-04-02T16:30Z",
	"2026-03-26T14:32Z",
	"2026-02-11T11:08Z",
].map((crawledAtMinute) => ({ crawledAtMinute }));

async function openFailedReader(
	page: Page,
	input: { stamp: string; reason: string; notice: string },
): Promise<SeededReader> {
	await quietReader(page);
	const reader = await seedOwnerArticle(page, {
		stamp: input.stamp,
		content: SHORT_ARTICLE,
		crawlVersions: HISTORY_HOLDING_THE_PAGE_HEIGHT,
	});
	await seedCrawlStatus(page, { url: reader.url, status: "pending" });
	await seedCrawlStatus(page, {
		url: reader.url,
		status: "failed",
		reason: input.reason,
	});
	await openReader(page, { reader, query: "" });
	await seedCrawlStatus(page, { url: reader.url, status: "pending" });
	await seedCrawlStatus(page, {
		url: reader.url,
		status: "failed",
		reason: input.reason,
	});
	await page.waitForSelector(input.notice);
	await expect.poll(() => page.evaluate(htmxIsLive)).toBe(true);
	await waitForBrandFonts(page, ["Inter"]);
	return reader;
}

async function openBlockedReader(page: Page, stamp: string): Promise<SeededReader> {
	return openFailedReader(page, {
		stamp,
		reason: BLOCKED_REASON,
		notice: BLOCKED_NOTICE,
	});
}

async function openCaptureUnreadableReader(page: Page, stamp: string): Promise<SeededReader> {
	return openFailedReader(page, {
		stamp,
		reason: CAPTURE_UNREADABLE_REASON,
		notice: CAPTURE_UNREADABLE_NOTICE,
	});
}

test.describe("A capture host starting the reader's capture poll", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1440, height: 360 } });

	test("a capture-started event swaps the slot to the copying state and the page holds still", async ({
		page,
	}, testInfo) => {
		await openBlockedReader(page, `capture-started-${testInfo.workerIndex}-${Date.now()}`);
		const title = await measuredBox(page, TITLE);
		await scrollToY(page, Math.round(title.y + 4));
		const before = await page.evaluate(readScrollY);
		expect(before).toBeGreaterThan(0);

		await page.evaluate(recordScrollAfterSwap, READER_NOTICE);
		await page.evaluate(() => document.dispatchEvent(new Event("readplace-capture-started")));

		await expect(page.locator(PENDING_TITLE)).toHaveText(COPYING_TITLE);
		await awaitScrollStamp(page);
		await expect(page.locator(PENDING_SLOT)).toHaveCount(1);
		await expect(page.locator(READER_NOTICE)).toHaveAttribute("data-reader-status", "none");
		await expect(page.locator(READER_NOTICE)).toHaveCSS("display", "none");
		expect(before).toBeLessThanOrEqual(await page.evaluate(maxScrollY));
		await expect(page.locator("html")).toHaveAttribute(SCROLL_STAMP, String(before));
	});

	test("a capture-failed event sent right after a tap, before the copying state lands, shows the copy never arrived, offers the capture again and the page holds still", async ({
		page,
	}, testInfo) => {
		await openCaptureUnreadableReader(page, `capture-failed-${testInfo.workerIndex}-${Date.now()}`);
		await page.evaluate(() => document.documentElement.setAttribute("data-reader-capture-host", ""));
		await expect(page.locator(UNREADABLE_CAPTURE)).toBeVisible();
		const viewport = page.viewportSize();
		assert.ok(viewport, "the tap must run with an explicit viewport");
		const capture = await measuredBox(page, UNREADABLE_CAPTURE);
		await scrollToY(page, Math.round(capture.y + capture.height + 24 - viewport.height));
		const before = await page.evaluate(readScrollY);
		expect(before).toBeGreaterThan(0);

		await page.evaluate(recordScrollAfterSwap, UNREADABLE_CAPTURE);
		await page.locator(UNREADABLE_CAPTURE).evaluate((button) => {
			button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
			document.dispatchEvent(new Event("readplace-capture-failed"));
		});

		await expect(page.locator(CAPTURE_MISSING_NOTICE)).toHaveCount(1);
		await awaitScrollStamp(page);
		await expect(page.locator(`${CAPTURE_MISSING_NOTICE} [data-test-reader-action="capture"]`)).toHaveClass(
			/article-body__reader-notice-capture--offered/,
		);
		expect(
			await page
				.locator(READER_SLOT)
				.evaluate((slot) => [slot.getAttribute("data-reader-status"), slot.hasAttribute("hx-get")]),
		).toEqual(["capture-missing", false]);
		expect(before).toBeLessThanOrEqual(await page.evaluate(maxScrollY));
		await expect(page.locator("html")).toHaveAttribute(SCROLL_STAMP, String(before));
	});

	test("an automatic capture the device gives up on returns the reader to the notice it showed before", async ({
		page,
	}, testInfo) => {
		await openCaptureUnreadableReader(page, `capture-automatic-gave-up-${testInfo.workerIndex}-${Date.now()}`);
		await page.evaluate(() => document.dispatchEvent(new Event("readplace-capture-started")));
		await expect(page.locator(PENDING_TITLE)).toHaveText(COPYING_TITLE);

		await page.evaluate(() => document.dispatchEvent(new Event("readplace-capture-failed")));

		await expect(page.locator(CAPTURE_UNREADABLE_NOTICE)).toHaveCount(1);
		await expect(page.locator(UNREADABLE_CAPTURE)).toHaveClass(/article-body__reader-notice-capture--offered/);
		await expect(page.locator(CAPTURE_MISSING_NOTICE)).toHaveCount(0);
		await expect(page.locator(PENDING_SLOT)).toHaveCount(0);
		expect(
			await page
				.locator(READER_SLOT)
				.evaluate((slot) => [slot.getAttribute("data-reader-status"), slot.hasAttribute("hx-get")]),
		).toEqual(["capture-unreadable", false]);
	});

	test("a capture judged while copying ends on the next poll with the notice for the reader's own capture", async ({
		page,
	}, testInfo) => {
		const reader = await openBlockedReader(page, `capture-judged-${testInfo.workerIndex}-${Date.now()}`);
		await page.evaluate(() => document.documentElement.setAttribute("data-reader-capture-host", ""));
		await page.locator(CAPTURE).click();
		await expect(page.locator(PENDING_TITLE)).toHaveText(COPYING_TITLE);

		await seedCrawlStatus(page, {
			url: reader.url,
			status: "failed",
			reason: CAPTURE_UNREADABLE_REASON,
		});

		await expect(page.locator(CAPTURE_UNREADABLE_NOTICE)).toHaveCount(1, {
			timeout: 10_000,
		});
		await expect(page.locator(`${CAPTURE_UNREADABLE_NOTICE} [data-test-reader-action="capture"]`)).toHaveClass(
			/article-body__reader-notice-capture--offered/,
		);
		await expect(page.locator(PENDING_SLOT)).toHaveCount(0);
	});

	test("a tap on the revealed capture button polls the slot without moving the page", async ({ page }, testInfo) => {
		await openBlockedReader(page, `capture-tap-${testInfo.workerIndex}-${Date.now()}`);
		await page.evaluate(() => document.documentElement.setAttribute("data-reader-capture-host", ""));
		await expect(page.locator(CAPTURE)).toBeVisible();
		const viewport = page.viewportSize();
		assert.ok(viewport, "the tap must run with an explicit viewport");
		const capture = await measuredBox(page, CAPTURE);
		await scrollToY(page, Math.round(capture.y + capture.height + 24 - viewport.height));
		const before = await page.evaluate(readScrollY);
		expect(before).toBeGreaterThan(0);

		await page.evaluate(recordScrollAfterSwap, CAPTURE);
		await page.locator(CAPTURE).click();

		await expect(page.locator(PENDING_TITLE)).toHaveText(COPYING_TITLE);
		await awaitScrollStamp(page);
		await expect(page.locator(PENDING_SLOT)).toHaveCount(1);
		expect(before).toBeLessThanOrEqual(await page.evaluate(maxScrollY));
		await expect(page.locator("html")).toHaveAttribute(SCROLL_STAMP, String(before));
	});
});
