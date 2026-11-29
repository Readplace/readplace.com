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
import { clickAndWaitForPageReload, nameNewReadlist, openReadlistSwitcher, railIsOpen } from "./page-interactions";
import { neutraliseVolatileChrome } from "./page-measurements.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const CONTENT_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const ARTICLE_TITLE = "Yes you can measure engineering | Jade Rubick";
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 320, height: 720 };
const COLUMN = ".reading-layout__main";
const DEEP_WORK = "Deep Work";
const WEEKEND = "Weekend";
const LONG_READLIST_NAME = "Weekend reads on flights";
const READER_PHONE = { width: 375, height: 800 };
const ARTICLE_HEADER = "#article-header";
const READLIST_TAG = "[data-test-readlist-tag]";
const UNASSIGN = "[data-test-unassign-readlist]";
const TITLE = "[data-test-reader-title]";
const TAG_ROW = "[data-test-reader-tags]";
const SITE_FACT = '[data-test-reader-fact="site"]';

const SLOT = "[data-test-readlists-slot]";
const TOOLBAR = ".article-body__toolbar";
const TRIGGER = `${SLOT} [data-test-readlists-trigger]`;
const MENU = "[data-test-readlists-menu]";
const OPTION_ROWS = `${MENU} label:has([data-test-assign-readlist])`;
const ADD_SELECTED = '[data-test-action="readlists-add-selected"]';
const ROW_ONE = `${MENU} li:nth-child(1)`;
const ROW_TWO = `${MENU} li:nth-child(2)`;
const ROW_CREATE = `${MENU} [data-test-readlists-row="create"]`;
const CREATE_OPEN = `${MENU} [data-test-action="readlist-create-open"]`;
const ROW_CHOICES = `${MENU} .article-body__readlists-option:visible`;
const READLIST_TAB = "[data-test-readlist]";
const ROW_HEIGHT_PX = 44;

const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
	"[data-test-reader-related]",
	".article-history",
	".table-of-contents",
];

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

async function loginAs(page: Page, email: string): Promise<void> {
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, {
		waitUntil: "domcontentloaded",
	});
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

async function openReaderWithReadlists(
	page: Page,
	input: {
		stamp: string;
		secondReadlist: string;
		openRail: (page: Page) => Promise<void>;
	},
): Promise<string> {
	const { stamp, secondReadlist, openRail } = input;
	const email = `readlist-picker-visual-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());

	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/readlist-picker-visual-${stamp}`,
			title: ARTICLE_TITLE,
			content: "<p>Seeded body for the add-to-readlist picker baseline.</p>",
			contentFetchedAt: CONTENT_FETCHED_AT,
			savedByUserId: userId,
			generatedSummary: {
				summary: "Seeded summary so the reader's summary poller settles before the capture.",
				excerpt: "Seeded summary.",
			},
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	const { articleId } = SeededArticle.parse(await seeded.json());

	await loginAs(page, email);

	await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
	await expect(page.locator(READLIST_TAB)).toHaveCount(2);
	await openRail(page);
	await clickAndWaitForPageReload(page, await nameNewReadlist(page, DEEP_WORK));
	await expect(page.locator(READLIST_TAB)).toHaveCount(3);
	await openRail(page);
	await clickAndWaitForPageReload(page, await nameNewReadlist(page, secondReadlist));
	await expect(page.locator(READLIST_TAB)).toHaveCount(4);

	await page.goto(`${BASE_URL}/queue/${articleId}/view`, {
		waitUntil: "domcontentloaded",
	});
	await page.waitForSelector("body.page-reader");
	return articleId;
}

async function openReadlistPicker(
	page: Page,
	input: { stamp: string; openRail: (page: Page) => Promise<void> },
): Promise<void> {
	await openReaderWithReadlists(page, {
		stamp: input.stamp,
		secondReadlist: WEEKEND,
		openRail: input.openRail,
	});
	await page.click(TRIGGER);
}

async function assignReadlist(page: Page, label: string): Promise<void> {
	await page.click(TRIGGER);
	await page.locator(OPTION_ROWS, { hasText: label }).click();
	await page.click(ADD_SELECTED);
	await expect(page.locator(READLIST_TAG)).toContainText(label);
}

async function pickerOpen(page: Page): Promise<void> {
	await page.evaluate(neutraliseVolatileChrome, {
		volatile: VOLATILE_CHROME,
		times: [],
	});
	const viewport = page.viewportSize();
	assert.ok(viewport, "the picker checkpoints must run with an explicit viewport");
	await page.mouse.move(0, viewport.height - 1);
	await expect(page.locator(TOOLBAR)).toHaveCSS("transform", "none");
	await expect(page.locator(MENU)).toBeVisible();
	await expect(page.locator(OPTION_ROWS)).toHaveText([DEEP_WORK, WEEKEND]);
	await expect(page.locator(CREATE_OPEN)).toBeVisible();
	await expect(page.locator(OPTION_ROWS).first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await waitForBrandFonts(page, ["Inter"]);
}

async function everyRowPaintsOverTheCard(page: Page): Promise<void> {
	const hits = await page.locator(ROW_CHOICES).evaluateAll((rows) =>
		rows.map((row) => {
			const box = row.getBoundingClientRect();
			return row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
		}),
	);
	assert.ok(hits.length >= 1, "the open picker must offer at least one row");
	assert.deepEqual(
		hits,
		hits.map(() => true),
		"every open row must take the pointer over the article card behind it",
	);
}

async function bothReadlistsSitAboveTheRowThatNamesANewOne(page: Page): Promise<void> {
	const menu = await measuredBox(page, MENU);
	const trigger = await measuredBox(page, TRIGGER);
	assert.ok(Math.abs(menu.x - trigger.x) <= 0.5, "the menu must hang from the trigger's left edge");
	assert.ok(menu.width >= trigger.width - 0.5, "the menu must be at least as wide as the trigger");
	assert.ok(menu.y >= trigger.y + trigger.height + 3, "the menu must open just below the trigger, never over it");

	const stacked = [
		["first readlist", await measuredBox(page, ROW_ONE)],
		["second readlist", await measuredBox(page, ROW_TWO)],
		["create row", await measuredBox(page, ROW_CREATE)],
	] as const;
	for (let i = 1; i < stacked.length; i++) {
		const [name, row] = stacked[i];
		const [aboveName, above] = stacked[i - 1];
		assert.ok(row.y >= above.y + above.height, `the ${name} must sit below the ${aboveName}, not beside it`);
	}
	for (const [name, row] of stacked) {
		assert.ok(
			row.x >= menu.x && row.x + row.width <= menu.x + menu.width,
			`the ${name} must sit inside the menu horizontally`,
		);
		assert.ok(
			row.y >= menu.y && row.y + row.height <= menu.y + menu.height,
			`the ${name} must sit inside the menu vertically`,
		);
	}

	const choices = await page
		.locator(ROW_CHOICES)
		.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
	assert.equal(choices.length, 3, "the picker offers two readlists and the create row");
	for (const height of choices) {
		assert.ok(Math.abs(height - ROW_HEIGHT_PX) <= 0.5, `every row must be ${ROW_HEIGHT_PX}px tall, measured ${height}`);
	}

	const divider = await page.locator(ROW_CREATE).evaluate((row) => ({
		width: Number.parseFloat(getComputedStyle(row).borderTopWidth),
		style: getComputedStyle(row).borderTopStyle,
	}));
	assert.deepEqual(divider, { width: 1, style: "solid" }, "a hairline must divide the readlists from the create row");
	const [, , createRow] = stacked;
	assert.ok(
		Math.abs(createRow[1].x - (menu.x + 1)) <= 0.5 && Math.abs(createRow[1].width - (menu.width - 2)) <= 0.5,
		"the hairline must run the menu's full width",
	);
	const create = await measuredBox(page, CREATE_OPEN);
	assert.ok(create.y >= createRow[1].y + 1 - 0.5, "the create row must follow the hairline");

	await everyRowPaintsOverTheCard(page);
}

async function theMenuStaysInsideTheColumn(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "the phone checkpoint must run with an explicit viewport");

	const menu = await measuredBox(page, MENU);
	const column = await measuredBox(page, COLUMN);
	assert.ok(
		menu.x >= column.x - 0.5,
		`the menu must not open past the column's left edge, measured ${menu.x} against ${column.x}`,
	);
	assert.ok(
		menu.x + menu.width <= column.x + column.width + 0.5,
		"the menu must not open past the column's right edge",
	);

	const create = await measuredBox(page, CREATE_OPEN);
	assert.ok(
		create.x >= column.x - 0.5 && create.x + create.width <= column.x + column.width + 0.5,
		`the create row must sit inside the column, measured ${create.x}..${create.x + create.width}`,
	);

	const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
	assert.equal(scrollWidth, viewport.width, `an open picker must not widen the page, measured ${scrollWidth}`);
	await everyRowPaintsOverTheCard(page);
}

function checkpoint(name: string, geometry: (page: Page) => Promise<void>): VisualCheckpoint {
	return {
		name,
		settled: pickerOpen,
		geometry,
		target: MENU,
		capture: "element",
		pinnedText: [],
	};
}

const READLIST_PICKER_OPEN_LIGHT = checkpoint(
	"readlist-picker-open-light",
	bothReadlistsSitAboveTheRowThatNamesANewOne,
);
const READLIST_PICKER_OPEN_DARK = checkpoint("readlist-picker-open-dark", bothReadlistsSitAboveTheRowThatNamesANewOne);
const READLIST_PICKER_OPEN_PHONE = checkpoint("readlist-picker-open-phone", theMenuStaysInsideTheColumn);

test.describe("Add-to-readlist picker", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	test("offers every readlist the article is not in, then a row to name a new one (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openReadlistPicker(page, {
			stamp: `light-${testInfo.workerIndex}-${Date.now()}`,
			openRail: railIsOpen,
		});
		await captureCheckpoint(page, READLIST_PICKER_OPEN_LIGHT);
	});

	test("offers every readlist the article is not in, then a row to name a new one (dark)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openReadlistPicker(page, {
			stamp: `dark-${testInfo.workerIndex}-${Date.now()}`,
			openRail: railIsOpen,
		});
		await captureCheckpoint(page, READLIST_PICKER_OPEN_DARK);
	});
});

test.describe("Add-to-readlist picker on the narrowest phone", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	test("opens against the column's edge instead of running off the left of the screen", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openReadlistPicker(page, {
			stamp: `phone-${testInfo.workerIndex}-${Date.now()}`,
			openRail: openReadlistSwitcher,
		});
		await captureCheckpoint(page, READLIST_PICKER_OPEN_PHONE);
	});
});

async function readlistTagSettled(page: Page): Promise<void> {
	await page.evaluate(neutraliseVolatileChrome, {
		volatile: VOLATILE_CHROME,
		times: [],
	});
	await page.mouse.move(0, 0);
	await expect(page.locator(READLIST_TAG)).toHaveCount(1);
	await waitForBrandFonts(page, ["Inter"]);
}

async function tagIsLargeWithASeparateRemoveTarget(page: Page): Promise<void> {
	const tag = await measuredBox(page, READLIST_TAG);
	assert.ok(Math.abs(tag.height - 34) <= 0.5, `the readlist tag must be 34px high, measured ${tag.height}px`);

	const target = await page.locator(UNASSIGN).evaluate((button) => {
		const box = button.getBoundingClientRect();
		const hitSlop = window.getComputedStyle(button, "::before");
		const hit = {
			left: box.left + Number.parseFloat(hitSlop.left),
			top: box.top + Number.parseFloat(hitSlop.top),
			right: box.right - Number.parseFloat(hitSlop.right),
			bottom: box.bottom - Number.parseFloat(hitSlop.bottom),
		};
		const corners = [
			[hit.left + 0.5, hit.top + 0.5],
			[hit.right - 0.5, hit.top + 0.5],
			[hit.left + 0.5, hit.bottom - 0.5],
			[hit.right - 0.5, hit.bottom - 0.5],
		];
		const label = document.createRange();
		const labelText = button.closest("[data-test-readlist-tag]")?.firstChild;
		if (!labelText) throw new Error("the readlist tag must open with its label text");
		label.selectNode(labelText);
		return {
			width: hit.right - hit.left,
			height: hit.bottom - hit.top,
			left: hit.left,
			cornersReachTheButton: corners.every(([x, y]) => button.contains(document.elementFromPoint(x, y))),
			labelRight: label.getBoundingClientRect().right,
		};
	});
	assert.ok(
		target.width >= 36 && target.height >= 36,
		`the remove target must be at least 36x36, measured ${target.width}x${target.height}`,
	);
	assert.ok(target.cornersReachTheButton, "every corner of the remove target must land on the remove button");
	assert.ok(
		target.labelRight <= target.left + 0.5,
		`the remove target must stop at the label, measured label right ${target.labelRight} against target left ${target.left}`,
	);
}

interface TagRowGaps {
	underTitle: number;
	underTags: number;
}

const DESKTOP_TAG_ROW_GAPS: TagRowGaps = { underTitle: 16, underTags: 24 };
const PHONE_TAG_ROW_GAPS: TagRowGaps = { underTitle: 12, underTags: 12 };

async function tagRowSitsBetweenTitleAndFacts(page: Page, gaps: TagRowGaps): Promise<void> {
	const title = await measuredBox(page, TITLE);
	const tagRow = await measuredBox(page, TAG_ROW);
	const site = await measuredBox(page, SITE_FACT);
	const underTitle = tagRow.y - (title.y + title.height);
	assert.ok(
		Math.abs(underTitle - gaps.underTitle) <= 1,
		`the tag row must start ${gaps.underTitle}px under the title, measured ${underTitle}px`,
	);
	const underTags = site.y - (tagRow.y + tagRow.height);
	assert.ok(
		Math.abs(underTags - gaps.underTags) <= 1,
		`the site fact must sit ${gaps.underTags}px under the tag row, measured ${underTags}px`,
	);
}

async function assignedTag(page: Page, gaps: TagRowGaps): Promise<void> {
	await tagIsLargeWithASeparateRemoveTarget(page);
	await tagRowSitsBetweenTitleAndFacts(page, gaps);
}

async function removeTargetClearsTheDetailsToggle(page: Page): Promise<void> {
	const targets = await page.evaluate(() => {
		function hitArea(element: Element | null) {
			if (!element) throw new Error("the readlist tag's remove button and the Details toggle must both render");
			const box = element.getBoundingClientRect();
			const slop = window.getComputedStyle(element, "::before");
			return {
				left: box.left + Number.parseFloat(slop.left),
				top: box.top + Number.parseFloat(slop.top),
				right: box.right - Number.parseFloat(slop.right),
				bottom: box.bottom - Number.parseFloat(slop.bottom),
			};
		}
		return {
			remove: hitArea(document.querySelector("#article-header [data-test-readlist-tag] button")),
			toggle: hitArea(document.querySelector("#article-header [data-test-reader-facts-toggle]")),
		};
	});
	const overlaps =
		targets.remove.left < targets.toggle.right &&
		targets.toggle.left < targets.remove.right &&
		targets.remove.top < targets.toggle.bottom &&
		targets.toggle.top < targets.remove.bottom;
	assert.equal(overlaps, false, "the remove target must not overlap the Details toggle's target");
}

async function tagWrapsInsideThePhone(page: Page): Promise<void> {
	const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
	assert.ok(fits, "a long readlist tag must never widen the page");
	const tag = await measuredBox(page, READLIST_TAG);
	const header = await measuredBox(page, ARTICLE_HEADER);
	assert.ok(tag.x + tag.width <= header.x + header.width + 0.5, "the readlist tag must stay inside the article header");
}

function readlistTagCheckpoint(name: string, geometry: (page: Page) => Promise<void>): VisualCheckpoint {
	return {
		name,
		settled: readlistTagSettled,
		geometry,
		target: ARTICLE_HEADER,
		capture: "element",
		pinnedText: [{ selector: "[data-test-reader-saved]", text: "6h ago" }],
	};
}

test.describe("Reader readlist tag", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	test("shows an assigned readlist as a removable accent tag, and the x takes it off (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openReaderWithReadlists(page, {
			stamp: `tag-light-${testInfo.workerIndex}-${Date.now()}`,
			secondReadlist: WEEKEND,
			openRail: railIsOpen,
		});
		await assignReadlist(page, WEEKEND);
		await captureCheckpoint(
			page,
			readlistTagCheckpoint("reader-readlist-tag-assigned-light", (current) =>
				assignedTag(current, DESKTOP_TAG_ROW_GAPS),
			),
		);

		await page.click(UNASSIGN);
		await expect(page.locator(READLIST_TAG)).toHaveCount(0);
	});

	test("shows an assigned readlist as a removable accent tag (dark)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openReaderWithReadlists(page, {
			stamp: `tag-dark-${testInfo.workerIndex}-${Date.now()}`,
			secondReadlist: WEEKEND,
			openRail: railIsOpen,
		});
		await assignReadlist(page, WEEKEND);
		await captureCheckpoint(
			page,
			readlistTagCheckpoint("reader-readlist-tag-assigned-dark", (current) =>
				assignedTag(current, DESKTOP_TAG_ROW_GAPS),
			),
		);
	});
});

test.describe("Reader readlist tag on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: READER_PHONE });

	test("keeps a cap-length readlist tag inside the page", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openReaderWithReadlists(page, {
			stamp: `tag-phone-${testInfo.workerIndex}-${Date.now()}`,
			secondReadlist: LONG_READLIST_NAME,
			openRail: openReadlistSwitcher,
		});
		await assignReadlist(page, LONG_READLIST_NAME);
		await captureCheckpoint(
			page,
			readlistTagCheckpoint("reader-readlist-tag-assigned-phone", async (current) => {
				await assignedTag(current, PHONE_TAG_ROW_GAPS);
				await tagWrapsInsideThePhone(current);
				await removeTargetClearsTheDetailsToggle(current);
			}),
		);
	});

	test("styles the tag in the chromeless reader the iOS and Android apps load", async ({ page }, testInfo) => {
		const articleId = await openReaderWithReadlists(page, {
			stamp: `tag-chromeless-${testInfo.workerIndex}-${Date.now()}`,
			secondReadlist: WEEKEND,
			openRail: openReadlistSwitcher,
		});
		await assignReadlist(page, WEEKEND);

		await page.goto(`${BASE_URL}/queue/${articleId}/view?platform=ios`, {
			waitUntil: "domcontentloaded",
		});
		await page.waitForSelector("body.page-reader--chromeless");
		const tag = await measuredBox(page, READLIST_TAG);
		assert.ok(
			Math.abs(tag.height - 34) <= 0.5,
			`the chromeless readlist tag must be 34px high, measured ${tag.height}px`,
		);
	});
});
