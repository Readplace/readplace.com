import assert from "node:assert/strict";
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
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { disableLocalTimeTick } from "./reader-failed-notice-visual.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";

const DESKTOP = { width: 1280, height: 900 };
const DESKTOP_TALL = { width: 1280, height: 1700 };
const TABLET = { width: 768, height: 900 };
const PHONE = { width: 390, height: 844 };
const WCAG_REFLOW_MINIMUM = { width: 320, height: 800 };
const THEMES = ["light", "dark"] as const;

const SEEDED_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const SEARCH_WORD = "deep";
const NO_MATCH_QUERY = "?q=no-such-words-anywhere";
const FILTERED_QUERY = "?time=5-10&saved=month";
const FILTERED_NO_MATCH_QUERY = "?time=10-20&saved=month";
const PINNED_SAVED_TIMES = ["2h ago", "3h ago", "4h ago"];

const MAIN = "main.readlist";
const BROWSE = ".readlist__browse";
const FILTER_TABS = "[data-test-filters]";
const DISCOVERY = "[data-test-discovery]";
const DISCOVERY_CONTROLS = `${DISCOVERY} .readlist-discovery__controls`;
const LISTING = "[data-test-listing]";
const LISTING_COUNT = "#readlist-count";
const ARTICLE = "[data-test-article]";
const SEARCH_FORM = '[data-test-form="readlist-search"]';
const SEARCH_INPUT = "#readlist-search-input";
const SEARCH_GLYPH = `${SEARCH_FORM} .readlist-search__icon svg`;
const FILTER_TRIGGER = '[data-test-action="open-discovery-filters"]';
const FILTER_GLYPH = `${FILTER_TRIGGER} svg`;
const ACTIVE_FILTER_TRIGGER = `${FILTER_TRIGGER}.readlist-discovery__filter--active`;
const IDLE_FILTER_TRIGGER = `${FILTER_TRIGGER}.readlist-discovery__filter--idle`;
const NAMED_FILTER = "[data-test-empty-readlist] .readlist-empty__filter";
const DRAWER = "[data-test-discovery-drawer]";
const OPEN_DRAWER = `${DRAWER}:popover-open`;
const DRAWER_HEADER = `${DRAWER} .readlist-filters__header`;
const DRAWER_FOOTER = `${DRAWER} .readlist-filters__footer`;
const DRAWER_CHIP = `${DRAWER} .chip--filter`;
const CLEAR_ALL = '[data-test-action="clear-discovery-filters"]';
const APPLIED = "#readlist-applied";
const APPLIED_FILTER = `${APPLIED} [data-test-applied-filter]`;
const APPLIED_CLEAR = `${APPLIED} ${CLEAR_ALL}`;
const BULK_ACTION = ".readlist__manage";
const CHIP_LARGE_HEIGHT = 34;
const DRAWER_APPLY = `${DRAWER} [data-test-action="apply-discovery-filters"]`;
const CLEAR_DISCOVERY = '[data-test-empty-readlist] [data-test-empty-action="clear-discovery"]';
const PAGE_READLIST = "body.page-readlist";

const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
];

const SEEDED_ARTICLES = [
	{
		slug: "deep-work",
		title: "Deep work in a distracted office",
		siteName: "Calm Notes",
		wordCount: 700,
	},
	{
		slug: "index-funds",
		title: "Index funds for the patient saver",
		siteName: "Money Weekly",
		wordCount: 1900,
	},
	{
		slug: "night-train",
		title: "The slow return of the night train",
		siteName: "Field Journal",
		wordCount: 5200,
	},
];

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

async function seedReader(page: Page, stamp: string): Promise<string> {
	const email = `readlist-discovery-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	for (const article of SEEDED_ARTICLES) {
		const excerpt = `A fixed excerpt for the discovery baseline about ${article.title.toLowerCase()}.`;
		const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
			data: {
				url: `https://example.com/${article.slug}-${stamp}`,
				title: article.title,
				siteName: article.siteName,
				wordCount: article.wordCount,
				content: "<p>Seeded body for the readlist discovery baseline.</p>",
				contentFetchedAt: SEEDED_FETCHED_AT,
				savedByUserId: userId,
				excerpt,
				generatedSummary: {
					summary: "Seeded summary for the readlist discovery baseline.",
					excerpt,
				},
			},
		});
		assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	}
	await page.addInitScript(disableLocalTimeTick);
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector(PAGE_READLIST);
	return userId;
}

const NEWSLETTER_SENDERS = [
	"briefing@morning-ledger.example",
	"daily-editorial-newsletter-and-research-roundup@long-newsletter-address.example.org",
	"digest@field-journal.example",
	"letters@calm-notes.example",
	"markets@money-weekly.example",
	"notes@slow-travel.example",
	"picks@weekend-reads.example",
	"roundup@design-dispatch.example",
	"updates@science-desk.example",
];

async function seedNewsletterSenders(page: Page, userId: string): Promise<void> {
	for (const [index, senderEmail] of NEWSLETTER_SENDERS.entries()) {
		const seeded = await page.request.post(`${BASE_URL}/e2e/seed-email-issue`, {
			data: {
				userId,
				receivedAtMessageId: `2026-07-0${index + 1}T09:00:00.000Z#<issue-${index}@senders.test>`,
				senderEmail,
				subject: `Issue ${index + 1}`,
				content: "<p>Seeded issue for the sender checklist baseline.</p>",
				links: [{ url: `https://example.com/sender-link-${index}`, anchorText: "A story", status: "crawled" }],
			},
		});
		assert.equal(seeded.status(), 201, "the seed endpoint must save the email issue");
	}
}

async function gotoReadlistQueue(page: Page, query: string): Promise<void> {
	const counts = page.waitForResponse((response) => response.url().includes("/queue/counts"));
	await page.goto(`${BASE_URL}/queue${query}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(PAGE_READLIST);
	await counts;
}

async function neutralise(page: Page): Promise<void> {
	await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE_CHROME, times: PINNED_SAVED_TIMES });
}

async function openDrawer(page: Page): Promise<void> {
	await page.locator(FILTER_TRIGGER).click();
	await expect(page.locator(OPEN_DRAWER)).toBeVisible();
	await expect(page.locator(`${OPEN_DRAWER} input[type="checkbox"]`).first()).toBeFocused();
}

function near({ actual, expected }: { actual: number; expected: number }): boolean {
	return Math.abs(actual - expected) <= 1;
}

async function neverScrollsSideways(page: Page): Promise<void> {
	const overflows = await page.evaluate(pageOverflowsSideways);
	assert.equal(overflows, false, `the queue page must never scroll sideways at ${page.viewportSize()?.width}px`);
}

async function discoveryRowGeometry(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	const tabs = await measuredBox(page, FILTER_TABS);
	const region = await measuredBox(page, DISCOVERY);
	const row = await measuredBox(page, DISCOVERY_CONTROLS);
	const field = await measuredBox(page, SEARCH_INPUT);
	const trigger = await measuredBox(page, FILTER_TRIGGER);
	const listing = await measuredBox(page, LISTING);
	const searchGlyph = await measuredBox(page, SEARCH_GLYPH);
	const filterGlyph = await measuredBox(page, FILTER_GLYPH);
	assert.ok(near({ actual: row.y, expected: region.y }), "the controls must open the search region");
	assert.ok(near({ actual: row.y + row.height, expected: region.y + region.height }), "the controls must close the search region");
	assert.ok(near({ actual: row.height, expected: 48 }), `the search row must be 48px high, measured ${row.height}px`);
	assert.ok(near({ actual: field.height, expected: 48 }), `the search field must be 48px high, measured ${field.height}px`);
	assert.ok(near({ actual: field.y, expected: trigger.y }), "the search field and the filter button must share one line");
	assert.ok(near({ actual: trigger.x - (field.x + field.width), expected: 8 }), "the filter button must sit 8px after the search field");
	assert.ok(
		near({ actual: searchGlyph.y + searchGlyph.height / 2, expected: field.y + field.height / 2 }),
		"the search glyph must be centred on the search field",
	);
	assert.ok(
		near({ actual: trigger.width, expected: 48 }) && near({ actual: trigger.height, expected: 48 }),
		`the filter button must be 48x48, measured ${trigger.width}x${trigger.height}`,
	);
	assert.ok(
		near({ actual: field.width, expected: row.width - 56 }),
		`the search field must fill the row less the button and its 8px gap, measured field=${field.width}px row=${row.width}px`,
	);
	assert.ok(near({ actual: trigger.x + trigger.width, expected: row.x + row.width }), "the filter button must close the row");
	assert.ok(near({ actual: region.y - (tabs.y + tabs.height), expected: 32 }), "the search region must sit 32px below the tabs");
	assert.ok(near({ actual: listing.y - (region.y + region.height), expected: 16 }), "the listing must sit 16px below the search region");
	assert.ok(
		near({ actual: searchGlyph.width, expected: 20 }) && near({ actual: searchGlyph.height, expected: 20 }),
		`the search glyph must be 20px, measured ${searchGlyph.width}x${searchGlyph.height}`,
	);
	assert.ok(
		near({ actual: filterGlyph.width, expected: 24 }) && near({ actual: filterGlyph.height, expected: 24 }),
		`the filter glyph must be 24px, measured ${filterGlyph.width}x${filterGlyph.height}`,
	);
}

async function pageFitsTheClip(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "a whole-page capture needs a fixed viewport to size its clip");
	const target = await measuredBox(page, MAIN);
	assert.ok(
		target.y + target.height <= viewport.height,
		`the whole-page clip runs to ${Math.ceil(target.y + target.height)}px, past the ${viewport.height}px viewport a clip can reach`,
	);
}

async function searchResultsGeometry(page: Page): Promise<void> {
	await discoveryRowGeometry(page);
	await pageFitsTheClip(page);
}

async function noResultsGeometry(page: Page): Promise<void> {
	await discoveryRowGeometry(page);
	const action = await measuredBox(page, CLEAR_DISCOVERY);
	assert.ok(near({ actual: action.height, expected: 48 }), `Clear search must stay one 48px line, measured ${action.height}px`);
}

async function drawerGeometry(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "the drawer geometry needs a fixed viewport");
	await neverScrollsSideways(page);
	const drawer = await measuredBox(page, OPEN_DRAWER);
	const header = await measuredBox(page, DRAWER_HEADER);
	const footer = await measuredBox(page, DRAWER_FOOTER);
	const apply = await measuredBox(page, DRAWER_APPLY);
	const width = Math.min(600, viewport.width);
	assert.ok(near({ actual: drawer.width, expected: width }), `the drawer must be ${width}px wide at ${viewport.width}px, measured ${drawer.width}px`);
	assert.ok(near({ actual: drawer.x + drawer.width, expected: viewport.width }), "the drawer must sit flush with the right edge");
	assert.ok(near({ actual: drawer.y, expected: 0 }) && near({ actual: drawer.height, expected: viewport.height }), "the drawer must run the viewport's full height");
	assert.ok(near({ actual: header.height, expected: 73 }), `the drawer header must be 73px high, measured ${header.height}px`);
	assert.ok(
		near({ actual: footer.y + footer.height, expected: viewport.height }),
		`the drawer footer must end at the viewport's bottom edge, measured ${footer.y + footer.height}px`,
	);
	assert.ok(
		near({ actual: apply.x + apply.width, expected: drawer.x + drawer.width - 24 }),
		"Apply filters must sit 24px inside the drawer's trailing edge",
	);
	assert.ok(near({ actual: apply.height, expected: 48 }));
	const chips = await page.locator(DRAWER_CHIP).all();
	assert.ok(chips.length > 0, "the open drawer must offer filter chips");
	for (const chip of chips) {
		const box = await chip.boundingBox();
		assert.ok(box, "an offered filter chip must be laid out");
		assert.ok(near({ actual: box.height, expected: 50 }), `a filter chip must be 50px high, measured ${box.height}px`);
	}
}

async function searchResultsSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(DISCOVERY)).toHaveClass(/\breadlist-discovery--visible\b/);
	await expect(page.locator(SEARCH_INPUT)).toHaveValue(SEARCH_WORD);
	await expect(page.locator(ARTICLE)).toHaveCount(1);
	await expect(page.locator(LISTING_COUNT)).toHaveText("1 Saved Article");
	await page.mouse.move(0, 0);
}

async function noResultsSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(DISCOVERY)).toHaveClass(/\breadlist-discovery--visible\b/);
	await expect(page.locator(ARTICLE)).toHaveCount(0);
	await expect(page.locator(CLEAR_DISCOVERY)).toBeVisible();
	await page.mouse.move(0, 0);
}

async function activeFilterSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(ACTIVE_FILTER_TRIGGER)).toBeVisible();
	await expect(page.locator(ARTICLE)).toHaveCount(1);
	await page.mouse.move(0, 0);
}

async function filteredNoResultsSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(CLEAR_ALL)).toBeVisible();
	await expect(page.locator(NAMED_FILTER)).toHaveText(["10–20 min", "This month"]);
}

async function drawerOpenSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(ARTICLE)).toHaveCount(1);
	await expect(page.locator(LISTING_COUNT)).toHaveText("1 Saved Article");
	await openDrawer(page);
	await expect(page.locator(`${OPEN_DRAWER} input[type=checkbox]:checked`)).toHaveCount(2);
	await page.mouse.move(0, 0);
}

const SEARCH_RESULTS: VisualCheckpoint = {
	name: "readlist-search-results",
	settled: searchResultsSettled,
	geometry: searchResultsGeometry,
	target: MAIN,
	capture: "page-from-top",
	pinnedText: [],
};

const SEARCH_RESULTS_PHONE: VisualCheckpoint = {
	...SEARCH_RESULTS,
	name: "readlist-search-results-phone",
	geometry: discoveryRowGeometry,
	target: BROWSE,
	capture: "element",
};

const SEARCH_NO_RESULTS: VisualCheckpoint = {
	name: "readlist-search-no-results",
	settled: noResultsSettled,
	geometry: noResultsGeometry,
	target: LISTING,
	capture: "element",
	pinnedText: [],
};

const FILTER_ACTIVE: VisualCheckpoint = {
	name: "readlist-filter-active",
	settled: activeFilterSettled,
	geometry: discoveryRowGeometry,
	target: DISCOVERY,
	capture: "element",
	pinnedText: [],
};

const FILTER_ACTIVE_PHONE: VisualCheckpoint = {
	...FILTER_ACTIVE,
	name: "readlist-filter-active-phone",
};

const FILTER_NO_RESULTS: VisualCheckpoint = {
	...SEARCH_NO_RESULTS,
	name: "readlist-filter-no-results",
	settled: filteredNoResultsSettled,
	geometry: discoveryRowGeometry,
};

const FILTER_DRAWER: VisualCheckpoint = {
	name: "readlist-filter-drawer",
	settled: drawerOpenSettled,
	geometry: drawerGeometry,
	target: DRAWER,
	capture: "page-from-top",
	pinnedText: [],
};

const FILTER_DRAWER_PHONE: VisualCheckpoint = {
	...FILTER_DRAWER,
	name: "readlist-filter-drawer-phone",
};

async function bulkActionOpenSettled(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await neutralise(page);
	await expect(page.locator(APPLIED_FILTER)).toHaveText(["5–10 min", "This month"]);
	await expect(page.locator(ARTICLE)).toHaveCount(1);
	await page.locator(`${BULK_ACTION} > summary`).click();
	await expect(page.locator(`${BULK_ACTION}[open] input[name="extent"]:checked`)).toHaveValue("page");
	await page.mouse.move(0, 0);
}

async function bulkActionOpenGeometry(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	const browse = await measuredBox(page, BROWSE);
	const chip = await measuredBox(page, `${APPLIED_FILTER} >> nth=0`);
	const clear = await measuredBox(page, APPLIED_CLEAR);
	const card = await measuredBox(page, BULK_ACTION);
	const legend = await measuredBox(page, `${BULK_ACTION} legend`);
	const menu = await measuredBox(page, `${BULK_ACTION} .readlist__source-menu > summary`);
	assert.ok(near({ actual: chip.height, expected: CHIP_LARGE_HEIGHT }), `an applied filter must be a ${CHIP_LARGE_HEIGHT}px chip, measured ${chip.height}px`);
	assert.ok(near({ actual: chip.x, expected: browse.x }), "the applied chips must start at the column's leading edge");
	assert.ok(near({ actual: clear.y + clear.height / 2, expected: chip.y + chip.height / 2 }), "Clear all must sit on the applied chips' line");
	assert.ok(near({ actual: card.x, expected: browse.x }) && near({ actual: card.width, expected: browse.width }), "the Bulk Action card must span the browse column");
	assert.ok(near({ actual: legend.x, expected: card.x + 21 }) && near({ actual: menu.x, expected: card.x + 21 }), "the card's controls must share one edge 20px inside its border");
}

const BULK_ACTION_OPEN: VisualCheckpoint = {
	name: "readlist-bulk-action",
	settled: bulkActionOpenSettled,
	geometry: bulkActionOpenGeometry,
	target: BROWSE,
	capture: "element",
	pinnedText: [],
};

function withTheme(checkpoint: VisualCheckpoint, theme: (typeof THEMES)[number]): VisualCheckpoint {
	return { ...checkpoint, name: `${checkpoint.name}-${theme}` };
}

test("the source dropdown keeps the reading tab and search during HTMX navigation", async ({ page }, testInfo) => {
	await seedReader(page, `source-${testInfo.workerIndex}-${Date.now()}`);
	await gotoReadlistQueue(page, "?tab=done&q=deep");
	await openDrawer(page);
	await page.locator(OPEN_DRAWER).getByText("Bulk import", { exact: true }).click();
	await page.locator(DRAWER_APPLY).press("Enter");
	await expect(page.locator("#readlist-applied")).toContainText("Bulk import");
	await expect(page.locator("#readlist-applied")).toBeFocused();
	const query = new URL(page.url()).searchParams;
	expect(query.get("tab")).toBe("done");
	expect(query.get("q")).toBe("deep");
});

test.describe("Readlist search results", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP_TALL });

	for (const theme of THEMES) {
		test(`narrows the listing to the articles a search names (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `results-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, `?q=${SEARCH_WORD}`);

			await captureCheckpoint(page, withTheme(SEARCH_RESULTS, theme));
		});

		test(`says nothing matches and offers to clear the search (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `no-results-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, NO_MATCH_QUERY);

			await captureCheckpoint(page, withTheme(SEARCH_NO_RESULTS, theme));
		});
	}
});

test.describe("Readlist search results (phone)", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	test("keeps the search row one line beside its filter button", async ({ page }, testInfo) => {
		await seedReader(page, `results-phone-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, `?q=${SEARCH_WORD}`);

		await captureCheckpoint(page, SEARCH_RESULTS_PHONE);
	});
});

test.describe("Readlist search results (320px reflow)", () => {
	test.use({ timezoneId: "UTC", viewport: WCAG_REFLOW_MINIMUM });

	test("keeps the search controls on one line without clipping or sideways scrolling", async ({ page }, testInfo) => {
		await seedReader(page, `results-reflow-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, `?q=${SEARCH_WORD}`);
		await searchResultsSettled(page);

		await discoveryRowGeometry(page);
	});
});

test.describe("Readlist filter drawer", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	for (const theme of THEMES) {
		test(`slides in over a blurred scrim with the URL's filters ticked (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `drawer-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, FILTERED_QUERY);

			await captureCheckpoint(page, withTheme(FILTER_DRAWER, theme));
		});
	}

	for (const theme of THEMES) {
		test(`draws the filter button with a neutral outline while a filter is on (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `active-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, FILTERED_QUERY);

			await captureCheckpoint(page, withTheme(FILTER_ACTIVE, theme));
		});

		test(`names the filters that hide every article (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `filter-no-results-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, FILTERED_NO_MATCH_QUERY);

			await captureCheckpoint(page, withTheme(FILTER_NO_RESULTS, theme));
		});
	}

	test("remembers an applied filter on the bare readlist until Clear all", async ({ page }, testInfo) => {
		await seedReader(page, `remembered-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, "");
		await expect(page.locator(ARTICLE)).toHaveCount(SEEDED_ARTICLES.length);

		await openDrawer(page);
		await page.locator(`${DRAWER} [data-test-discovery-option="time:5-10"]`).click();
		await page.locator(`${DRAWER} [data-test-discovery-option="saved:month"]`).click();
		await page.locator(DRAWER_APPLY).click();
		await expect(page.locator(ARTICLE)).toHaveCount(1);
		await expect.poll(() => new URL(page.url()).searchParams.getAll("time")).toEqual(["5-10"]);

		await gotoReadlistQueue(page, "");
		await expect(page.locator(ACTIVE_FILTER_TRIGGER)).toBeVisible();
		await expect(page.locator(ARTICLE)).toHaveCount(1);

		await page.locator(CLEAR_ALL).click();
		await expect(page.locator(ARTICLE)).toHaveCount(SEEDED_ARTICLES.length);
		await expect(page.locator(IDLE_FILTER_TRIGGER)).toBeVisible();

		await gotoReadlistQueue(page, "");
		await expect(page.locator(IDLE_FILTER_TRIGGER)).toBeVisible();
		await expect(page.locator(ARTICLE)).toHaveCount(SEEDED_ARTICLES.length);
	});

	test("never scrolls the page sideways from 320px up to desktop", async ({ page }, testInfo) => {
		await seedReader(page, `drawer-widths-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, FILTERED_QUERY);
		await waitForBrandFonts(page, ["Inter"]);
		await openDrawer(page);

		for (const viewport of [WCAG_REFLOW_MINIMUM, PHONE, TABLET, DESKTOP]) {
			await page.setViewportSize(viewport);
			await expect(page.locator(OPEN_DRAWER)).toBeVisible();
			await drawerGeometry(page);
		}
	});

	test("Escape and a scrim click close the drawer without navigating", async ({ page }, testInfo) => {
		await seedReader(page, `drawer-dismiss-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, FILTERED_QUERY);
		const filtered = page.url();

		await openDrawer(page);
		await page.keyboard.press("Escape");
		await expect(page.locator(OPEN_DRAWER)).toHaveCount(0);
		expect(page.url()).toBe(filtered);

		await openDrawer(page);
		await page.mouse.click(8, 450);
		await expect(page.locator(OPEN_DRAWER)).toHaveCount(0);
		expect(page.url()).toBe(filtered);
		await expect(page.locator(ARTICLE)).toHaveCount(1);
	});
});

test.describe("Blurred readlist popups", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP_TALL, hasTouch: true, javaScriptEnabled: false });

	for (const { name, trigger, panel } of [
		{ name: "Filters", trigger: FILTER_TRIGGER, panel: "dialog[data-test-discovery-drawer][open]" },
		{ name: "Add article", trigger: '[data-test-action="add-link"]', panel: "#add-link:popover-open" },
	]) {
		test(`a click over a link behind ${name} only dismisses the popup`, async ({ page }, testInfo) => {
			await seedReader(page, `scrim-${testInfo.workerIndex}-${Date.now()}`);
			const readTab = page.locator('[data-test-filter="read"]');
			for (const pointer of [page.mouse.click.bind(page.mouse), page.touchscreen.tap.bind(page.touchscreen)]) {
				await page.locator(trigger).click();
				await expect(page.locator(panel)).toBeVisible();

				const point = await readTab.evaluate((tab) => {
					const box = tab.getBoundingClientRect();
					const x = box.left + box.width / 2;
					const y = box.top + box.height / 2;
					return { x, y, hitsLink: tab.contains(document.elementFromPoint(x, y)) };
				});
				expect(point.hitsLink).toBe(false);
				await pointer(point.x, point.y);
				await expect(page.locator(panel)).toHaveCount(0);
				await expect(page.locator('[data-test-filter="unread"]')).toHaveAttribute("aria-current", "page");
			}
			await readTab.click();
			await expect(readTab).toHaveAttribute("aria-current", "page");
		});
	}
});

test.describe("Readlist filter drawer (phone)", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	test("covers the full width with its footer inside the viewport", async ({ page }, testInfo) => {
		await seedReader(page, `drawer-phone-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, FILTERED_QUERY);

		await page.emulateMedia({ colorScheme: "dark" });
		await captureCheckpoint(page, FILTER_DRAWER_PHONE);
	});

	test("keeps the active filter button's outline inside the one-line search row", async ({ page }, testInfo) => {
		await seedReader(page, `active-phone-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, FILTERED_QUERY);

		await captureCheckpoint(page, FILTER_ACTIVE_PHONE);
	});
});

for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
	for (const theme of THEMES) {
		test(`applied filters are chips and the open Bulk Action is a card (${device}, ${theme})`, async ({ page }, testInfo) => {
			await page.setViewportSize(viewport);
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `sources-${device}-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			const sender = "daily-editorial-newsletter-and-research-roundup@long-newsletter-address.example.org";
			await gotoReadlistQueue(page, `?source=sender&sender=${encodeURIComponent(sender)}`);
			const applied = page.locator(APPLIED);
			await expect(page.locator(APPLIED_FILTER)).toHaveText([`Newsletter from ${sender}`]);
			await waitForBrandFonts(page, ["Inter"]);
			await neverScrollsSideways(page);
			if (device === "phone") expect((await measuredBox(page, APPLIED_FILTER)).height).toBeGreaterThan(CHIP_LARGE_HEIGHT);
			await expect(applied).toHaveScreenshot(`applied-newsletter-${device}-${theme}.png`);

			await gotoReadlistQueue(page, FILTERED_QUERY);
			await captureCheckpoint(page, { ...BULK_ACTION_OPEN, name: `${BULK_ACTION_OPEN.name}-${device}-${theme}` });
		});

		test(`loaded newsletter senders tick into a counted checklist (${device}, ${theme})`, async ({ page }, testInfo) => {
			await page.setViewportSize(viewport);
			await page.emulateMedia({ colorScheme: theme });
			const userId = await seedReader(page, `senders-${device}-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await seedNewsletterSenders(page, userId);
			await gotoReadlistQueue(page, "?chooseSenders=1");
			const panel = page.locator("#readlist-sender-choices");
			const checklist = panel.locator("[data-test-sender-checklist]");
			await expect(checklist).toBeVisible();
			await expect(checklist.locator('input[name="sender"]')).toHaveCount(NEWSLETTER_SENDERS.length);
			for (const sender of NEWSLETTER_SENDERS.slice(0, 3)) {
				await checklist.locator(`[data-test-sender-choice="${sender}"]`).click();
			}
			const selectAll = await measuredBox(page, "#readlist-sender-choices .readlist-filters__sender--all");
			const count = await measuredBox(page, "#readlist-sender-choices [data-test-sender-count]");
			assert.ok(near({ actual: count.y + count.height / 2, expected: selectAll.y + selectAll.height / 2 }), "the selected count must share the Select all row");
			assert.ok(count.x >= selectAll.x + selectAll.width - 1, "the selected count must sit after Select all");
			await waitForBrandFonts(page, ["Inter"]);
			await neutralise(page);
			await neverScrollsSideways(page);
			await page.mouse.move(0, 0);
			await expect(panel).toHaveScreenshot(`sender-checklist-${device}-${theme}.png`);
		});

		test(`newsletter senders load inside the open drawer (${device}, ${theme})`, async ({ page }, testInfo) => {
			await page.setViewportSize(viewport);
			await page.emulateMedia({ colorScheme: theme });
			const userId = await seedReader(page, `drawer-senders-${device}-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await seedNewsletterSenders(page, userId);
			await gotoReadlistQueue(page, "");
			await waitForBrandFonts(page, ["Inter"]);
			await openDrawer(page);
			const before = { url: page.url(), scrollY: await page.evaluate(() => window.scrollY) };
			await page.locator(`${OPEN_DRAWER} [data-test-discovery-option="time:5-10"]`).click();
			await page.locator(`${OPEN_DRAWER} [data-test-action="load-senders"]`).click();
			const checklist = page.locator(`${OPEN_DRAWER} [data-test-sender-checklist]`);
			await expect(checklist.locator('input[name="sender"]')).toHaveCount(NEWSLETTER_SENDERS.length);
			const selectAll = checklist.locator("[data-test-sender-all]");
			await expect(selectAll).toBeFocused();
			await expect(page.locator(`${OPEN_DRAWER} input[name="time"][value="5-10"]`)).toBeChecked();
			expect({ url: page.url(), scrollY: await page.evaluate(() => window.scrollY) }).toEqual(before);

			for (const sender of NEWSLETTER_SENDERS) {
				const row = checklist.locator(`[data-test-sender-choice="${sender}"]`);
				await row.scrollIntoViewIfNeeded();
				const hit = await row.evaluate((element) => {
					const box = element.getBoundingClientRect();
					return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
				});
				assert.ok(hit, `a tap on ${sender} must land on its own row inside the open drawer`);
			}

			await selectAll.check();
			await expect(checklist.locator('input[name="sender"]:checked')).toHaveCount(NEWSLETTER_SENDERS.length);
			await checklist.locator(`[data-test-sender-choice="${NEWSLETTER_SENDERS[0]}"]`).click();
			expect(await selectAll.evaluate((input: HTMLInputElement) => [input.checked, input.indeterminate])).toEqual([false, true]);
			await selectAll.check();
			await selectAll.uncheck();
			await expect(checklist.locator('input[name="sender"]:checked')).toHaveCount(0);
			for (const sender of NEWSLETTER_SENDERS.slice(0, 3)) {
				await checklist.locator(`[data-test-sender-choice="${sender}"]`).click();
			}
			await selectAll.scrollIntoViewIfNeeded();
			await neutralise(page);
			await page.mouse.move(0, 0);
			await expect(page.locator(OPEN_DRAWER)).toHaveScreenshot(`sender-drawer-${device}-${theme}.png`);
		});

		test(`bulk action preview menu offers Hand Picked first (${device}, ${theme})`, async ({ page }, testInfo) => {
			await page.setViewportSize(viewport);
			await page.emulateMedia({ colorScheme: theme });
			await seedReader(page, `bulk-pick-${device}-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await gotoReadlistQueue(page, FILTERED_QUERY);
			await waitForBrandFonts(page, ["Inter"]);
			await page.locator(".readlist__manage > summary").press("Enter");
			await page.locator(".readlist__manage .readlist__source-menu > summary").press("Enter");
			const options = page.locator('.readlist__manage .menu__item[name="action"]');
			await expect(options.first()).toBeVisible();
			expect(await options.first().getAttribute("value")).toBe("pick");
			await neverScrollsSideways(page);
			await expect(page.locator(".readlist__manage .menu__panel")).toHaveScreenshot(`bulk-action-preview-menu-${device}-${theme}.png`);
		});
	}
}

test.describe("Readlist search history", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	test("Enter keeps focus in the field, and Back returns to the unfiltered listing", async ({ page }, testInfo) => {
		await seedReader(page, `search-history-${testInfo.workerIndex}-${Date.now()}`);
		await gotoReadlistQueue(page, "");
		await expect(page.locator(ARTICLE)).toHaveCount(SEEDED_ARTICLES.length);

		const field = page.locator(SEARCH_INPUT);
		await field.fill(SEARCH_WORD);
		await field.press("Enter");
		await expect(page.locator(ARTICLE)).toHaveCount(1);
		await expect(field).toBeFocused();
		await expect(field).toHaveValue(SEARCH_WORD);
		await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe(SEARCH_WORD);

		await page.goBack();
		await expect(page.locator(ARTICLE)).toHaveCount(SEEDED_ARTICLES.length);
		await expect.poll(() => new URL(page.url()).searchParams.has("q")).toBe(false);
	});
});
