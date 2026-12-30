import { expect, test } from "@packages/e2e-harness";
import { devices } from "@playwright/test";
import {
	listenAsTheAndroidApp,
	measureJump,
	measureToolbarFit,
	pressBackInTheAndroidApp,
	scrollToOffset,
	type ToolbarFit,
} from "./book-panel.browser";
import {
	OPEN_PANEL,
	expectNoteClosesFirst,
	expectOpenAfterNoteAndDelete,
	expectPanel,
	expectPlaceKept,
	FIRST_PASSAGE,
	highlight,
	LATER_PASSAGE,
	NOTE_TRIGGER,
	openBook,
	openBookFromReadlist,
	readThroughSections,
	readToTheEnd,
	standAt,
	tapInPlace,
} from "./book-panel-fixture";

const PHONE = { width: 390, height: 844 };
const NARROWEST = 320;
const WIDEST_NARROW = 1023;
const TOOLBAR_BUTTON = 48;
const RAIL_NOTE_TRIGGER = '[data-test-reader-rail] [data-test-action="highlight-note"]';
const OPEN_NOTE_INPUT = '[data-test-reader-rail] [popover="manual"]:popover-open textarea';
const APP_MESSAGES = "data-test-app-messages";
const { defaultBrowserType: _defaultBrowserType, ...PIXEL_7 } = devices["Pixel 7"];

function stampOf(testInfo: { workerIndex: number }): string {
	return `${testInfo.workerIndex}-${Date.now()}`;
}

test.describe("Highlights and article history while reading a big book on a phone", () => {
	test.use({ viewport: PHONE, hasTouch: true, timezoneId: "UTC" });

	test("the button stays in reach across sections and the panel leaves the reader on the same line, the end included", async ({
		page,
	}, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		await readThroughSections(page, 4);
		await standAt(page, 30_000);
		await expectPanel(page, { moreSections: true, nextReadShown: false, reportUnderTextShown: false });
		await expectPlaceKept(page);

		await readToTheEnd(page);
		await expectPanel(page, { moreSections: false, reportUnderTextShown: true });
		await expectPlaceKept(page);
	});

	test("Jump closes the panel and brings the passage out from under the toolbar", async ({ page }, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		await highlight(page, LATER_PASSAGE);
		await readThroughSections(page, 3);

		await tapInPlace(page, OPEN_PANEL);
		await tapInPlace(page, '#book-panel [data-test-action="highlight-jump"]');

		await expectPanel(page, { open: false });
		await expect.poll(async () => {
			const { markTop, toolbarBottom } = await page.evaluate(measureJump, LATER_PASSAGE);
			return markTop >= toolbarBottom && markTop < PHONE.height / 2;
		}).toBe(true);
	});

	test("Escape closes the note first, and saving a note or deleting a highlight keeps the panel open", async ({
		page,
	}, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		await highlight(page, FIRST_PASSAGE);
		await highlight(page, LATER_PASSAGE);
		await standAt(page, 9_000);

		await expectNoteClosesFirst(page);
		await expectOpenAfterNoteAndDelete(page);
	});

	test("the button is ready on a book opened from its readlist card", async ({ page }, testInfo) => {
		await openBookFromReadlist(page, stampOf(testInfo));
		await page.evaluate(scrollToOffset, 5_000);

		await expectPlaceKept(page);
	});

	test("the toolbar fits with the button in it at every width below the desktop layout", async ({ page }, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		const misfits: ({ width: number } & ToolbarFit)[] = [];
		for (let width = NARROWEST; width <= WIDEST_NARROW; width += 1) {
			await page.setViewportSize({ width, height: PHONE.height });
			const fit = await page.evaluate(measureToolbarFit);
			if (fit.overflow > 0.5 || fit.overlaps || !fit.tappable || fit.tallest > TOOLBAR_BUTTON) {
				misfits.push({ width, ...fit });
			}
		}

		expect(misfits).toEqual([]);
	});
});

test.describe("The panel on a tablet that turns", () => {
	test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, timezoneId: "UTC" });

	test("closes into the desktop rail when the screen widens and is a panel again when it narrows", async ({
		page,
	}, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		await highlight(page, FIRST_PASSAGE);
		await tapInPlace(page, OPEN_PANEL);
		await expectPanel(page, { open: true });

		await page.setViewportSize({ width: 1180, height: 820 });
		await expectPanel(page, { open: false, openPopovers: 0 });
		await expect(page.locator(OPEN_PANEL)).toBeHidden();
		await expect(page.locator("[data-test-reader-rail] [data-test-highlight-row]")).toBeVisible();

		await page.setViewportSize({ width: 820, height: 1180 });
		await expect(page.locator("[data-test-reader-rail] [data-test-highlight-row]")).toBeHidden();
		await tapInPlace(page, OPEN_PANEL);
		await expectPanel(page, { open: true });
	});

	test("a note open in the desktop rail closes when the rail becomes a panel, keeping its words", async ({ page }, testInfo) => {
		await openBook(page, { stamp: `note-${stampOf(testInfo)}`, query: "" });
		await highlight(page, FIRST_PASSAGE);
		await page.setViewportSize({ width: 1180, height: 820 });
		await page.evaluate(scrollToOffset, 9_000);
		await tapInPlace(page, RAIL_NOTE_TRIGGER);
		await page.locator(OPEN_NOTE_INPUT).fill("Half a thought");

		await page.setViewportSize({ width: 820, height: 1180 });
		await expectPanel(page, { openPopovers: 0 });

		await tapInPlace(page, OPEN_PANEL);
		await tapInPlace(page, NOTE_TRIGGER);
		await expect(page.locator(OPEN_NOTE_INPUT)).toHaveValue("Half a thought");
	});

	test("a tap beside the panel closes it", async ({ page }, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "" });
		await tapInPlace(page, OPEN_PANEL);
		await expectPanel(page, { open: true });

		await page.touchscreen.tap(60, 600);

		await expectPanel(page, { open: false, openPopovers: 0 });
	});
});

test.describe("The panel inside the Android app", () => {
	test.use({ ...PIXEL_7, timezoneId: "UTC" });

	test("keeps the place in the whole book and shows its history", async ({ page }, testInfo) => {
		await openBook(page, { stamp: stampOf(testInfo), query: "?platform=android" });
		await highlight(page, FIRST_PASSAGE);
		await page.evaluate(scrollToOffset, 60_000);
		await expectPlaceKept(page);
		await expectNoteClosesFirst(page);

		await tapInPlace(page, OPEN_PANEL);
		await expect(page.locator("#book-panel [data-test-article-history-version]")).toHaveCount(1);
		await expect(page.locator("#book-panel [data-test-article-history-remove]")).toHaveCount(0);
	});

	test("Back closes the note, then the panel, and the app hears when the panel opens and closes", async ({ page }, testInfo) => {
		await page.addInitScript(listenAsTheAndroidApp, APP_MESSAGES);
		await openBook(page, { stamp: `back-${stampOf(testInfo)}`, query: "?platform=android" });
		await highlight(page, FIRST_PASSAGE);
		await tapInPlace(page, OPEN_PANEL);
		await tapInPlace(page, NOTE_TRIGGER);
		await expectPanel(page, { open: true, openPopovers: 2 });

		await page.evaluate(pressBackInTheAndroidApp);
		await expectPanel(page, { open: true, openPopovers: 1 });
		await page.evaluate(pressBackInTheAndroidApp);
		await expectPanel(page, { open: false, openPopovers: 0 });

		await expect(page.locator("html")).toHaveAttribute(APP_MESSAGES, /bookPanelOpened bookPanelClosed $/);
	});
});
