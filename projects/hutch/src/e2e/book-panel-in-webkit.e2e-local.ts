import { test } from "@packages/e2e-harness";
import { devices } from "@playwright/test";
import {
	CLOSE_PANEL,
	expectNoteClosesFirst,
	expectOpenAfterNoteAndDelete,
	expectPanel,
	expectPlaceKept,
	FIRST_PASSAGE,
	highlight,
	LATER_PASSAGE,
	openBook,
	readToTheEnd,
	standAt,
	tapInPlace,
} from "./book-panel-fixture";

test.use({ browserName: "webkit" });

const { defaultBrowserType: _defaultBrowserType, ...IPHONE } = devices["iPhone 15 Pro"];
const SURFACES = [
	{ name: "Safari", query: "" },
	{ name: "the iPhone app", query: "?platform=ios" },
] as const;

test.describe("The book panel in WebKit", () => {
	test.use({ ...IPHONE, timezoneId: "UTC" });

	for (const { name, query } of SURFACES) {
		test(`keeps the reader's place in ${name}`, async ({ page }, testInfo) => {
			await openBook(page, { stamp: `webkit-${testInfo.workerIndex}-${Date.now()}`, query });
			await highlight(page, FIRST_PASSAGE);
			await highlight(page, LATER_PASSAGE);
			await standAt(page, 9_000);
			await expectPlaceKept(page);
			await expectNoteClosesFirst(page);
			await expectOpenAfterNoteAndDelete(page);
			await tapInPlace(page, CLOSE_PANEL);
			await expectPanel(page, { open: false });

			await readToTheEnd(page);
			await expectPlaceKept(page);
		});
	}
});
