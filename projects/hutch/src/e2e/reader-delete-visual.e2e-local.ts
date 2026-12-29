import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import {
	captureCheckpoint,
	measuredBox,
	test,
	type VisualCheckpoint,
	waitForBrandFonts,
} from "@packages/e2e-harness";
import { neutraliseVolatileChrome } from "./page-measurements.browser";
import {
	BASE_URL,
	CONFIRM,
	MENU_DELETE,
	MENU_PANEL,
	MENU_TOGGLE,
	OPEN_CONFIRM,
	createReader,
	login,
	openMenu,
	offerListen,
	openReader,
	seedArticle,
} from "./reader-delete-fixture";
import { MACOS_CHROME_USER_AGENT } from "./user-agents";

const PHONE = { width: 390, height: 844 };
const PHONE_320 = { width: 320, height: 568 };
const DESKTOP = { width: 1280, height: 900 };
const MENU_ROW_PX = 44;

const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
	"[data-test-reader-related]",
];

async function openReaderMenu(page: Page, input: { label: string; workerIndex: number; query?: string; listen?: boolean }): Promise<void> {
	const stamp = `${input.label}-${input.workerIndex}-${Date.now()}`;
	const reader = await createReader(page, stamp);
	const { articleId } = await seedArticle(page, { reader, slug: stamp });
	await login(page, reader);
	if (input.query === "?scope=hand-picked") {
		const picked = await page.request.post(`${BASE_URL}/queue/${articleId}/move`, { form: { from: "default", to: "~hand-picked" } });
		assert.ok(picked.ok());
	}
	await openReader(page, { articleId, query: input.query });
	await page.waitForSelector("#reader-downloads-slot.article-body__downloads-slot--visible", { state: "attached" });
	if (input.listen) await offerListen(page);
	await openMenu(page);
}

async function settled(page: Page): Promise<void> {
	await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE_CHROME, times: [] });
	await page.mouse.move(5, 5);
	await waitForBrandFonts(page, ["Inter"]);
}

interface MenuRow {
	label: string;
	x: number;
	y: number;
	width: number;
	height: number;
	fontSize: string;
	fontWeight: string;
	iconWidth: number | undefined;
	iconHeight: number | undefined;
}

async function menuItems(page: Page): Promise<MenuRow[]> {
	return page.locator(`${MENU_PANEL} .menu__item`).evaluateAll((items) =>
		items
			.map((item) => ({
				label: item.textContent?.trim() ?? "",
				box: item.getBoundingClientRect(),
				style: getComputedStyle(item),
				icon: item.querySelector("svg")?.getBoundingClientRect(),
			}))
			.filter((item) => item.box.width > 0)
			.map((item) => ({
				label: item.label,
				x: item.box.x,
				y: item.box.y,
				width: item.box.width,
				height: item.box.height,
				fontSize: item.style.fontSize,
				fontWeight: item.style.fontWeight,
				iconWidth: item.icon?.width,
				iconHeight: item.icon?.height,
			})),
	);
}

async function panelHangsFromTheToggle(page: Page): Promise<void> {
	const toggle = await measuredBox(page, MENU_TOGGLE);
	const panel = await measuredBox(page, MENU_PANEL);
	assert.ok(
		Math.abs(panel.x + panel.width - (toggle.x + toggle.width)) <= 0.5,
		"the menu's trailing edge must line up with its toggle's",
	);
	assert.ok(Math.abs(panel.y - (toggle.y + toggle.height + 4)) <= 0.5, "the menu must hang 4px below its toggle");
	const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
	assert.equal(scrollWidth, page.viewportSize()?.width, "the open menu must not widen the page");
}

const WIDE_MENU = ["Send to Kindle", "Email me the EPUB", "Delete from EVERY readlist"];
const COMPACT_MENU = ["Share", "Download EPUB", ...WIDE_MENU];

async function wideMenuGeometry(page: Page): Promise<void> {
	await menuHolds(page, WIDE_MENU, "a wide toolbar keeps Share and Download on the row, so its menu holds only the sends and Delete");
}

async function compactMenuGeometry(page: Page): Promise<void> {
	await menuHolds(page, COMPACT_MENU, "a compact toolbar moves Share and Download into its menu, ahead of any sends and Delete");
}

async function menuHolds(page: Page, labels: string[], message: string): Promise<void> {
	await panelHangsFromTheToggle(page);
	const items = await menuItems(page);
	assert.deepEqual(
		items.map((item) => item.label),
		labels,
		message,
	);
	for (const item of items) {
		assert.ok(item.height >= MENU_ROW_PX, `"${item.label}" must be a ${MENU_ROW_PX}px row, measured ${item.height}`);
	}
}

function listenLeads(rest: string[]): (page: Page) => Promise<void> {
	return async (page) => {
		await menuHolds(page, ["Listen", ...rest], "Listen comes first in the menu of an app that can read aloud");
		const [listen, sibling] = await menuItems(page);
		assert.ok(listen && sibling?.iconWidth, "Listen must have a sibling row with an icon to match");
		assert.deepEqual({ ...listen, label: "", y: 0 }, { ...sibling, label: "", y: 0 }, "Listen must look like the row below it");
	};
}

async function confirmGeometry(page: Page): Promise<void> {
	await page.waitForSelector(OPEN_CONFIRM);
	const panel = await measuredBox(page, OPEN_CONFIRM);
	const viewport = page.viewportSize();
	assert.ok(viewport, "the confirmation checkpoint must run with an explicit viewport");
	assert.ok(panel.x >= 0 && panel.x + panel.width <= viewport.width, "the confirmation must fit the viewport");
	assert.equal(
		await page.evaluate(() => document.activeElement?.getAttribute("data-test-action")),
		"delete-cancel",
		"the confirmation opens on Cancel",
	);
	const close = await measuredBox(page, `${OPEN_CONFIRM} [data-test-action="delete-dismiss"]`);
	assert.ok(close.x > panel.x + panel.width / 2 && close.y >= panel.y && close.y < panel.y + 44, "the close control sits at the top right");
	const cancel = await measuredBox(page, `${OPEN_CONFIRM} [data-test-action="delete-cancel"]`);
	const help = await measuredBox(page, `${OPEN_CONFIRM} [data-test-delete-never-help]`);
	assert.ok(help.y + help.height <= panel.y + panel.height, "the explanation must be visible below the actions");
	for (const action of ["delete-cancel", "delete-confirm-never", "delete-confirm"]) {
		const control = await measuredBox(page, `${OPEN_CONFIRM} [data-test-action="${action}"]`);
		assert.ok(control.x >= cancel.x, "Cancel must be the leftmost action");
		assert.ok(control.height >= 44, `${action} must be a 44px target, measured ${control.height}`);
		assert.ok(control.x >= panel.x && control.x + control.width <= panel.x + panel.width, `${action} must fit the panel`);
	}
}

function menuCheckpoint(name: string, geometry: (page: Page) => Promise<void>): VisualCheckpoint {
	return { name, settled, geometry, target: MENU_PANEL, capture: "page-from-top", pinnedText: [] };
}

function confirmCheckpoint(name: string): VisualCheckpoint {
	return { name, settled, geometry: confirmGeometry, target: CONFIRM, capture: "element", pinnedText: [] };
}

async function openConfirm(page: Page): Promise<void> {
	await page.click(MENU_DELETE);
	await page.waitForSelector(OPEN_CONFIRM);
}

test.describe("Reader menu above the breakpoint", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP, userAgent: MACOS_CHROME_USER_AGENT });

	for (const theme of ["light", "dark"] as const) {
		test(`holds the sends and Delete and asks before deleting (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openReaderMenu(page, { label: `desktop-${theme}`, workerIndex: testInfo.workerIndex });
			await captureCheckpoint(page, menuCheckpoint(`reader-menu-desktop-${theme}`, wideMenuGeometry));
			await openConfirm(page);
			await captureCheckpoint(page, confirmCheckpoint(`reader-delete-confirm-desktop-${theme}`));
		});
	}
});

test.describe("Reader menu on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE, userAgent: MACOS_CHROME_USER_AGENT });

	for (const theme of ["light", "dark"] as const) {
		test(`holds Share and Download ahead of the sends and asks before deleting (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openReaderMenu(page, { label: `phone-${theme}`, workerIndex: testInfo.workerIndex });
			const menu = theme === "light" ? "reader-menu-phone" : "reader-menu-phone-dark";
			await captureCheckpoint(page, menuCheckpoint(menu, compactMenuGeometry));
			await openConfirm(page);
			await captureCheckpoint(page, confirmCheckpoint(`reader-delete-confirm-phone-${theme}`));
		});
	}

	test("holds Share and Download ahead of the sends and Delete in the chromeless app reader", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openReaderMenu(page, { label: "chromeless", workerIndex: testInfo.workerIndex, query: "?shell=app" });
		await page.waitForSelector("body.page-reader--chromeless");
		await captureCheckpoint(page, menuCheckpoint("reader-menu-chromeless-phone", compactMenuGeometry));
		await openConfirm(page);
		await captureCheckpoint(page, confirmCheckpoint("reader-delete-confirm-chromeless-phone"));
	});
});

test.describe("Reader menu on a 320px phone", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE_320, userAgent: MACOS_CHROME_USER_AGENT });

	test("fits the menu and its confirmation inside the narrowest phone", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openReaderMenu(page, { label: "phone-320", workerIndex: testInfo.workerIndex });
		await captureCheckpoint(page, menuCheckpoint("reader-menu-phone-320", compactMenuGeometry));
		await openConfirm(page);
		await captureCheckpoint(page, confirmCheckpoint("reader-delete-confirm-phone-320"));
	});
});

for (const [device, viewport, rest] of [["desktop", DESKTOP, WIDE_MENU], ["phone", PHONE, COMPACT_MENU]] as const) {
	test.describe(`App reader menu that offers Listen on ${device}`, () => {
		test.use({ timezoneId: "UTC", viewport, userAgent: MACOS_CHROME_USER_AGENT });

		for (const theme of ["light", "dark"] as const) {
			test(`puts Listen first, drawn like its sibling (${theme})`, async ({ page }, testInfo) => {
				const label = `listen-${device}-${theme}`;
				await page.emulateMedia({ colorScheme: theme });
				await openReaderMenu(page, { label, workerIndex: testInfo.workerIndex, query: "?shell=app", listen: true });
				await captureCheckpoint(page, menuCheckpoint(`reader-menu-${label}`, listenLeads(rest)));
			});
		}
	});

	test.describe(`Reader menu from Hand Picked on ${device}`, () => {
		test.use({ timezoneId: "UTC", viewport, userAgent: MACOS_CHROME_USER_AGENT });

		for (const theme of ["light", "dark"] as const) {
			test(`separates unpicking from deletion (${theme})`, async ({ page }, testInfo) => {
				const label = `hand-picked-${device}-${theme}`;
				await page.emulateMedia({ colorScheme: theme });
				await openReaderMenu(page, { label, workerIndex: testInfo.workerIndex, query: "?scope=hand-picked" });
				await captureCheckpoint(page, menuCheckpoint(`reader-menu-${label}`, async (page) => {
					await panelHangsFromTheToggle(page);
					const actions = (await menuItems(page)).slice(-2);
					assert.deepEqual(actions.map(item => item.label), ["Remove from Hand Picked", "Delete from EVERY readlist"]);
				}));
			});
		}
	});
}
