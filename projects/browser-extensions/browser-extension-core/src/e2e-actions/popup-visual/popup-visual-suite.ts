import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
	LENSES,
	NON_TEXT_MINIMUM,
	type Rgb,
	captureCheckpoint,
	contrastRatio,
	expect,
	test,
	textMinimum,
	waitForBrandFonts,
} from "@packages/e2e-harness";
import type { Page } from "@playwright/test";
import {
	FIXED_NOW,
	LATER_PAGE_TITLE,
	OVERSIZED_TITLE,
	WIDE_TITLE,
	popupListUrl,
	popupRuntimeStub,
	popupSaveUrl,
	popupToolbarUrl,
} from "./popup-visual-fixture";

const VIEWPORT = { width: 1024, height: 900 };

const LIST_VIEW = "#list-view:not([hidden])";
const SAVING_SKELETON = "#saving-view:not([hidden]) #saving-progress:not([hidden])";
const SAVE_FAILURE = "#save-failure:not([hidden])";
const LIST_SKELETON = "#list-skeleton-view:not([hidden])";

/** Captured apart from the list because a whole-popup diff can absorb a control
 * row that has grown, wrapped or pushed a neighbour out of frame. Framed alone,
 * the same change is most of the image. */
const HEADER = ".list-view__header";

const PINNED_NEWEST_SAVE = [{ selector: ".list-view__fact--saved .list-view__fact-text", text: "just now" }];

async function open(
	page: Page,
	opts: { url: string; stub: string; wait: string },
): Promise<void> {
	await page.clock.install({ time: FIXED_NOW });
	await page.addInitScript(opts.stub);
	await page.setViewportSize(VIEWPORT);
	await page.goto(opts.url);
	await page.waitForSelector(opts.wait);
}

async function listSettled(page: Page): Promise<void> {
	await expect(page.locator(".list-view__row")).toHaveCount(4);
	await expect(page.locator("#pagination")).toBeVisible();
	await expect(page.locator("[data-test-save-all-count]")).toHaveText("Save 9 tabs");
	await expect(page.locator("[data-test-list-readlist]")).toHaveText("All");
	await expect(page.locator("[data-test-list-count]")).toHaveText("86 Saved Articles");
	await expect(page.locator("#sort-button")).toHaveText("Newest first");
}

async function savingSettled(page: Page): Promise<void> {
	await expect(page.locator("#saving-progress")).toBeVisible();
	await expect(page.locator("#saving-status")).toBeVisible();
	await expect(page.locator("#save-failure")).toHaveCount(1);
	await expect(page.locator("#save-failure")).toBeHidden();
	await expect(page.locator("#saving-view")).toHaveAttribute("aria-busy", "true");
}

async function failureSettled(page: Page): Promise<void> {
	await expect(page.locator("#save-failure")).toBeVisible();
	await expect(page.locator("#save-retry-button")).toBeVisible();
	await expect(page.locator("#saving-status")).toBeHidden();
	await expect(page.locator("#saving-view")).toHaveAttribute("aria-busy", "false");
}

async function loginSettled(page: Page): Promise<void> {
	await expect(page.locator("#login-view")).toBeVisible();
	await expect(page.locator("#login-button")).toBeVisible();
}

async function savedSettled(page: Page): Promise<void> {
	await expect(page.locator("#saved-view")).toBeVisible();
	await expect(page.locator("#saved-affordances button")).toBeVisible();
}

async function saveAllSettled(page: Page): Promise<void> {
	await expect(page.locator("#save-all-view-readlist")).toBeVisible();
	await expect(page.locator("#save-all-failed > li")).toHaveCount(2);
}

const SAVE_ALL_COUNT_TEXT = "#save-all-count-text";

async function saveAllProgressSettled(page: Page): Promise<void> {
	await expect(page.locator("#save-all-title")).toHaveText("Saving 8 tabs…");
	await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("Sent 3 of 8 · Sending 5");
	await expect(page.locator("#save-all-hint")).toBeVisible();
	await expect(page.locator("#save-all-continue")).toBeVisible();
	await expect(page.locator("#save-all-progress")).toHaveAttribute("aria-busy", "true");
}

async function emptySettled(page: Page): Promise<void> {
	await expect(page.locator("#empty-list")).toBeVisible();
	await expect(page.locator("#pagination")).toBeHidden();
	for (const unframed of ["#list-header", ".list-view__search"]) {
		await expect(page.locator(unframed)).toHaveCSS("display", "none");
	}
}

async function messagesSettled(page: Page): Promise<void> {
	await expect(page.locator("#messages > .alert")).toHaveCount(3);
	await expect(page.locator(".list-view__row")).toHaveCount(1);
	await expect(page.locator("[data-test-list-count]")).toHaveText("86 Saved Articles");
}

async function listErrorSettled(page: Page): Promise<void> {
	await expect(page.locator('#list-error[role="alert"]')).toBeVisible();
	await expect(page.locator("#list-error-title")).toHaveText("Couldn't load your articles");
}

async function listSkeletonSettled(page: Page): Promise<void> {
	await expect(page.locator(".list-skeleton__row")).toHaveCount(5);
	await expect(page.locator("#list-view")).toBeHidden();
	await expect(page.locator("#link-list > *")).toHaveCount(0);
	await expect(page.locator('#list-skeleton-view [role="status"]')).toBeVisible();
}

async function noOverflow(page: Page): Promise<void> {
	const geometry = await page.evaluate(() => {
		const linkList = document.getElementById("link-list");
		return {
			bodyWidth: document.body.getBoundingClientRect().width,
			bodyOverflow: document.body.scrollWidth - document.body.clientWidth,
			pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
			linkListOverflow: linkList === null ? 0 : linkList.scrollWidth - linkList.clientWidth,
		};
	});
	expect(geometry.bodyWidth).toBe(Math.min(400, page.viewportSize()?.width ?? 0));
	expect(geometry.bodyOverflow).toBeLessThanOrEqual(0);
	expect(geometry.pageOverflow).toBeLessThanOrEqual(0);
	expect(geometry.linkListOverflow).toBeLessThanOrEqual(0);
}

async function frameIs400By600(page: Page): Promise<void> {
	const frame = await page.locator("body").evaluate((body) => {
		const bounds = body.getBoundingClientRect();
		return { width: bounds.width, height: bounds.height };
	});
	expect(frame).toEqual({ width: 400, height: 600 });
}

function framed(geometry: (page: Page) => Promise<void>): (page: Page) => Promise<void> {
	return async (page) => {
		await frameIs400By600(page);
		await geometry(page);
	};
}

async function rowActionHitArea(page: Page): Promise<void> {
	const hitArea = await page.locator(".list-view__action").first().evaluate((button) => {
		const target = getComputedStyle(button, "::before");
		return button.getBoundingClientRect().height - Number.parseFloat(target.top) - Number.parseFloat(target.bottom);
	});
	expect(hitArea).toBeGreaterThanOrEqual(44);
}

async function sortTapFloor(page: Page): Promise<void> {
	const [sort, count] = await Promise.all(
		["#sort-button", ".list-view__count"].map((selector) =>
			page.locator(selector).evaluate((element) => element.getBoundingClientRect().height),
		),
	);
	expect([sort, count]).toEqual([36, 20]);
}

async function listGeometry(page: Page): Promise<void> {
	await pagerShowsEveryControl(page);
	await rowActionHitArea(page);
	await sortTapFloor(page);
}

async function skeletonRowsEqual(page: Page): Promise<void> {
	await noOverflow(page);
	const heights = await page
		.locator(".list-skeleton__row")
		.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
	expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
}

async function pagerShowsEveryControl(page: Page): Promise<void> {
	await noOverflow(page);
	await expect(page.locator("#pagination > *")).toHaveCount(9);
	await expect(page.locator(".pagination__page--current")).toHaveText("5");
}

async function headerFitsOneRow(page: Page): Promise<void> {
	const overflow = await page
		.locator(HEADER)
		.evaluate((header) => header.scrollWidth - header.clientWidth);
	expect(overflow).toBeLessThanOrEqual(0);
	const heights = await page
		.locator(".list-view__actions > button")
		.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
	expect(heights).toEqual([32, 32]);
}

async function boxesOf(page: Page, selectors: string[]): Promise<{ top: number; height: number }[]> {
	const boxes: { top: number; height: number }[] = [];
	for (const selector of selectors) {
		boxes.push(
			await page.locator(selector).first().evaluate((el) => {
				const bounds = el.getBoundingClientRect();
				return { top: bounds.top, height: bounds.height };
			}),
		);
	}
	return boxes;
}

async function extentOf(
	page: Page,
	group: { first: string; last: string },
): Promise<{ top: number; height: number }> {
	const top = await page.locator(group.first).evaluate((el) => el.getBoundingClientRect().top);
	const bottom = await page.locator(group.last).evaluate((el) => el.getBoundingClientRect().bottom);
	return { top, height: bottom - top };
}

function spread(values: number[]): number {
	return Math.max(...values) - Math.min(...values);
}

function rgbOf(css: string): Rgb {
	const channels = /^rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)/.exec(css);
	assert.ok(channels, `expected an rgb() colour, got "${css}"`);
	return { red: Number(channels[1]), green: Number(channels[2]), blue: Number(channels[3]) };
}

type InkRole = "text" | "non-text";

type InkProbe = {
	name: string;
	selector: string;
	ink: "color" | "border" | "background";
	surface: "ground" | "own";
	role: InkRole;
};

type InkPair = {
	name: string;
	ink: string;
	surface: string;
	role: InkRole;
	fontSizePx: number;
	fontWeight: number;
};

async function inkPairs(page: Page, probes: readonly InkProbe[]): Promise<InkPair[]> {
	const measured: InkPair[] = [];
	const ground = await page
		.locator(".list-view__main")
		.evaluate((main) => getComputedStyle(main).backgroundColor);
	for (const pair of probes) {
		const element = await page.locator(pair.selector).first().evaluate((el) => {
			const style = getComputedStyle(el);
			return {
				color: style.color,
				border: style.boxShadow,
				fill: style.backgroundColor,
				fontSizePx: Number.parseFloat(style.fontSize),
				fontWeight: Number.parseFloat(style.fontWeight),
			};
		});
		measured.push({
			name: pair.name,
			ink: { color: element.color, border: element.border, background: element.fill }[pair.ink],
			surface: pair.surface === "ground" ? ground : element.fill,
			role: pair.role,
			fontSizePx: element.fontSizePx,
			fontWeight: element.fontWeight,
		});
	}
	return measured;
}

function contrastShortfalls(pairs: InkPair[]): string[] {
	const shortfalls: string[] = [];
	for (const [lensName, lens] of Object.entries(LENSES)) {
		for (const pair of pairs) {
			const ratio = contrastRatio({ ink: lens(rgbOf(pair.ink)), surface: lens(rgbOf(pair.surface)) });
			const minimum = pair.role === "text" ? textMinimum(pair) : NON_TEXT_MINIMUM;
			if (ratio < minimum) {
				shortfalls.push(
					`${lensName}: ${pair.name} is ${ratio.toFixed(2)}:1 (${pair.ink} on ${pair.surface}), below ${minimum}:1`,
				);
			}
		}
	}
	return shortfalls;
}

const LIST_INK: readonly InkProbe[] = [
	{ name: "brand tail", selector: ".list-view__brand-tail", ink: "color", surface: "ground", role: "text" },
	{ name: "row title", selector: ".list-view__item-title", ink: "color", surface: "ground", role: "text" },
	{
		name: "site fact",
		selector: ".list-view__fact--site .list-view__fact-text",
		ink: "color",
		surface: "ground",
		role: "text",
	},
	{
		name: "saved fact",
		selector: ".list-view__fact--saved .list-view__fact-text",
		ink: "color",
		surface: "ground",
		role: "text",
	},
	{
		name: "site glyph",
		selector: ".list-view__fact--site .list-view__fact-icon",
		ink: "color",
		surface: "ground",
		role: "non-text",
	},
	{
		name: "saved glyph",
		selector: ".list-view__fact--saved .list-view__fact-icon",
		ink: "color",
		surface: "ground",
		role: "non-text",
	},
	{ name: "count", selector: ".list-view__count", ink: "color", surface: "ground", role: "text" },
	{ name: "sort", selector: "#sort-button", ink: "color", surface: "ground", role: "text" },
	{ name: "row action label", selector: ".list-view__action", ink: "color", surface: "own", role: "text" },
	{ name: "row action border", selector: ".list-view__action", ink: "border", surface: "ground", role: "non-text" },
];

const PROGRESS_INK: readonly InkProbe[] = [
	{ name: "count line", selector: SAVE_ALL_COUNT_TEXT, ink: "color", surface: "ground", role: "text" },
	{
		name: "count pulse",
		selector: ".save-all-view__count-line:not(.save-all-view__count-twin) .saving-view__pulse",
		ink: "background",
		surface: "ground",
		role: "non-text",
	},
	{ name: "background hint", selector: "#save-all-hint", ink: "color", surface: "ground", role: "text" },
	{ name: "continue label", selector: "#save-all-continue", ink: "color", surface: "own", role: "text" },
];

const EMPTY_INK: readonly InkProbe[] = [
	{ name: "empty title", selector: "#empty-list .list-empty__title", ink: "color", surface: "ground", role: "text" },
	{ name: "empty body", selector: "#empty-list .list-empty__body", ink: "color", surface: "ground", role: "text" },
];

const FALLBACK_FONT = '"Source Sans Pro", system-ui, -apple-system, sans-serif';

async function renderWithFallbackFont(page: Page): Promise<void> {
	await page.evaluate((family) => {
		document.body.style.fontFamily = family;
	}, FALLBACK_FONT);
}

async function renderWithBrandFont(page: Page): Promise<void> {
	await page.evaluate(() => {
		document.body.style.removeProperty("font-family");
	});
}

const SKELETON_TWINS = [
	{ list: ".list-view__header", skeleton: ".list-skeleton__header" },
	{ list: ".list-view__search", skeleton: ".list-skeleton__search" },
	{ list: ".list-view__list-header", skeleton: ".list-skeleton__list-header" },
	{ list: ".list-view__body", skeleton: ".list-skeleton__rows" },
	{ list: ".list-view__row", skeleton: ".list-skeleton__row" },
];

const SAVING_EXTENT = { first: "#saving-progress", last: "#saving-status" };

const SAVED_CARD_EXTENT = { first: ".saved-view__icon", last: "#save-shortcut-hint" };

const PINNED_CONTROLS = [".list-view__header", ".list-view__search", "#list-header", "#pagination"];

/** Registers the popup's visual gate against one extension's packaged build.
 * Both extensions render the same popup from the same core stylesheet, so the
 * suite is declared once and each project supplies only the package to point at
 * — and owns the baselines its own engine produces. */
export function registerPopupVisualSuite(input: { packagedPopup: string }): void {
	const startupHtml = readFileSync(input.packagedPopup, "utf-8").replace(
		'<script src="popup-entry.browser.js"></script>',
		"",
	);

	async function openStartup(page: Page): Promise<void> {
		await page.setViewportSize(VIEWPORT);
		await page.setContent(startupHtml);
		await expect(page.locator(".popup-shell #saving-progress")).toBeVisible();
		await noOverflow(page);
		await frameIs400By600(page);
	}

	test.describe("popup startup shell", () => {
		test("centers the placeholder before application assets load", async ({ page }) => {
			await openStartup(page);
			await expect(page.locator("body")).toHaveScreenshot("popup-startup-light.png");
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("centers the placeholder against the dark palette", async ({ page }) => {
				await openStartup(page);
				await expect(page.locator("body")).toHaveScreenshot("popup-startup-dark.png");
			});
		});
	});

	test("fits startup, loading and loaded content at each viewport width", async ({ page }) => {
		await page.clock.install({ time: FIXED_NOW });
		await page.addInitScript(popupRuntimeStub({ holdItems: true }));

		for (const width of [350, 640, 800, 1024]) {
			await page.setViewportSize({ width, height: VIEWPORT.height });
			await page.setContent(startupHtml);
			await expect(page.locator(".popup-shell #saving-progress")).toBeVisible();
			await noOverflow(page);

			const centered = await page.locator(".popup-shell .saving-view__icon, .popup-shell .saving-view__bar--title, .popup-shell .saving-view__bar--subtitle, .popup-shell .saving-view__action, .popup-shell .saving-view__bar--hint").evaluateAll((elements) => {
				const center = document.body.getBoundingClientRect().left + document.body.getBoundingClientRect().width / 2;
				return elements.every((element) => Math.abs(element.getBoundingClientRect().left + element.getBoundingClientRect().width / 2 - center) <= 1);
			});
			expect(centered).toBe(true);

			await page.goto(popupListUrl(input.packagedPopup));
			await page.waitForSelector(LIST_SKELETON);
			await noOverflow(page);
			await page.waitForFunction(() => typeof window.__popupReleaseItems === "function");
			await page.evaluate(() => window.__popupReleaseItems?.());
			await page.waitForSelector(LIST_VIEW);
			await listSettled(page);
			await noOverflow(page);

			const controlsFit = await page.locator("#list-view button:visible, #list-view input:visible, #list-view a:visible").evaluateAll((elements) => {
				const body = document.body.getBoundingClientRect();
				return elements.every((element) => {
					const bounds = element.getBoundingClientRect();
					return bounds.left >= body.left - 1 && bounds.right <= body.right + 1;
				});
			});
			expect(controlsFit).toBe(true);

			const titles = await page.locator(".list-view__item-title").evaluateAll((elements) => elements.slice(0, 2).map((element) => ({
				text: element.textContent,
				tooltip: element.getAttribute("title"),
				whiteSpace: getComputedStyle(element).whiteSpace,
				truncated: element.scrollWidth > element.clientWidth,
			})));
			expect(titles[0]?.text).toBe(WIDE_TITLE);
			expect(titles[0]?.tooltip).toBe(WIDE_TITLE);
			expect(titles[1]?.text).toBe(OVERSIZED_TITLE);
			expect(titles[1]?.tooltip).toBe(OVERSIZED_TITLE);
			expect(titles.every((title) => title.whiteSpace === "nowrap")).toBe(true);
			expect(titles.map((title) => title.truncated)).toEqual([true, true]);
		}
	});

	async function openList(page: Page): Promise<void> {
		await open(page, {
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub(),
			wait: LIST_VIEW,
		});
	}

	test.describe("popup list state", () => {
		test("keeps Mark as read clear of the article title and source", async ({ page }) => {
			await open(page, {
				url: popupListUrl(input.packagedPopup),
				stub: popupRuntimeStub(),
				wait: LIST_VIEW,
			});
			await waitForBrandFonts(page, ["Inter"]);
			const row = page.locator(".list-view__row").filter({ hasText: "Reflections on Trusting Trust" });
			for (const width of [320, 350, 400]) {
				await page.setViewportSize({ width, height: VIEWPORT.height });
				const text = row.locator(".list-view__item-title, .list-view__fact-text");
				expect(await text.evaluateAll((labels) => labels.map((label) => label.scrollWidth <= label.clientWidth))).toEqual([true, true, true]);
				const item = await row.locator(".list-view__item").boundingBox();
				assert.ok(item);
				const button = await row.getByRole("button", { name: "Mark as read", exact: true }).boundingBox();
				assert.ok(button);
				const besideText = button.x >= item.x + item.width;
				const belowText = button.y >= item.y + item.height;
				assert.ok(besideText || belowText, `at ${width}px Mark as read ${JSON.stringify(button)} overlaps the text ${JSON.stringify(item)}`);
				await noOverflow(page);
			}
		});

		test("renders the saved list, its widest pager and the header controls", async ({ page }) => {
			await openList(page);
			await captureCheckpoint(page, {
				name: "popup-list-light",
				settled: listSettled,
				geometry: framed(listGeometry),
				target: "body",
				capture: "element",
				pinnedText: PINNED_NEWEST_SAVE,
			});
			await captureCheckpoint(page, {
				name: "popup-header-light",
				settled: listSettled,
				geometry: framed(headerFitsOneRow),
				target: HEADER,
				capture: "element",
				pinnedText: [],
			});
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("renders the same list against the dark palette", async ({ page }) => {
				await openList(page);
				await captureCheckpoint(page, {
					name: "popup-list-dark",
					settled: listSettled,
					geometry: framed(listGeometry),
					target: "body",
					capture: "element",
					pinnedText: PINNED_NEWEST_SAVE,
				});
				await captureCheckpoint(page, {
					name: "popup-header-dark",
					settled: listSettled,
					geometry: framed(headerFitsOneRow),
					target: HEADER,
					capture: "element",
					pinnedText: [],
				});
			});
		});
	});

	test.describe("popup saving state", () => {
		async function openSaving(page: Page): Promise<void> {
			await open(page, {
				url: popupSaveUrl(input.packagedPopup),
				stub: popupRuntimeStub({ saveReplies: ["hold"] }),
				wait: SAVING_SKELETON,
			});
		}

		test("opens on the saved-card skeleton", async ({ page }) => {
			await openSaving(page);
			await captureCheckpoint(page, {
				name: "popup-saving-light",
				settled: savingSettled,
				geometry: framed(noOverflow),
				target: "body",
				capture: "element",
				pinnedText: [],
			});
		});

		test("swaps the saved card in at the skeleton's extent", async ({ page }) => {
			await openSaving(page);
			await page.waitForFunction(() => typeof window.__popupReleaseSave === "function");
			await renderWithFallbackFont(page);
			const skeletonFallback = await extentOf(page, SAVING_EXTENT);
			await page.evaluate(async () => {
				await document.fonts.load("16px Inter");
			});
			await waitForBrandFonts(page, ["Inter"]);
			await renderWithBrandFont(page);
			const skeletonLoaded = await extentOf(page, SAVING_EXTENT);
			await renderWithFallbackFont(page);
			await page.evaluate(() => window.__popupReleaseSave?.());
			await page.waitForSelector("#saved-view:not([hidden])");
			const cardFallback = await extentOf(page, SAVED_CARD_EXTENT);
			await renderWithBrandFont(page);
			const cardLoaded = await extentOf(page, SAVED_CARD_EXTENT);
			const phases = [skeletonFallback, skeletonLoaded, cardFallback, cardLoaded];
			expect(spread(phases.map((phase) => phase.top))).toBeLessThanOrEqual(1);
			expect(spread(phases.map((phase) => phase.height))).toBeLessThanOrEqual(1);
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("opens on the saved-card skeleton against the dark palette", async ({ page }) => {
				await openSaving(page);
				await captureCheckpoint(page, {
					name: "popup-saving-dark",
					settled: savingSettled,
					geometry: framed(noOverflow),
					target: "body",
					capture: "element",
					pinnedText: [],
				});
			});
		});
	});

	test.describe("popup save failure", () => {
		async function openFailed(page: Page): Promise<void> {
			await open(page, {
				url: popupSaveUrl(input.packagedPopup),
				stub: popupRuntimeStub({ saveReplies: ["error"] }),
				wait: SAVE_FAILURE,
			});
		}

		test("paints the failure in place", async ({ page }) => {
			await openFailed(page);
			await captureCheckpoint(page, {
				name: "popup-save-failed-light",
				settled: failureSettled,
				geometry: framed(noOverflow),
				target: "body",
				capture: "element",
				pinnedText: [],
			});
		});

		test("retry re-runs the save for the same resolved target", async ({ page }) => {
			await open(page, {
				url: popupSaveUrl(input.packagedPopup),
				stub: popupRuntimeStub({ saveReplies: ["error", "saved"] }),
				wait: SAVE_FAILURE,
			});
			await page.locator("#save-retry-button").click();
			await page.waitForSelector("#saved-view:not([hidden])");
			const messages = await page.evaluate(() => window.__popupSaveMessages);
			expect(messages).toHaveLength(2);
			expect(messages[1]).toEqual(messages[0]);
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("paints the failure in place against the dark palette", async ({ page }) => {
				await openFailed(page);
				await captureCheckpoint(page, {
					name: "popup-save-failed-dark",
					settled: failureSettled,
					geometry: framed(noOverflow),
					target: "body",
					capture: "element",
					pinnedText: [],
				});
			});
		});
	});

	test.describe("popup list skeleton", () => {
		async function openSkeleton(page: Page): Promise<void> {
			await open(page, {
				url: popupListUrl(input.packagedPopup),
				stub: popupRuntimeStub({ holdItems: true }),
				wait: LIST_SKELETON,
			});
		}

		test("renders the list skeleton while the collection loads", async ({ page }) => {
			await openSkeleton(page);
			await captureCheckpoint(page, {
				name: "popup-list-skeleton-light",
				settled: listSkeletonSettled,
				geometry: framed(skeletonRowsEqual),
				target: "body",
				capture: "element",
				pinnedText: [],
			});
		});

		test("swaps the real list in at the skeleton's geometry", async ({ page }) => {
			await openSkeleton(page);
			await page.waitForFunction(() => typeof window.__popupReleaseItems === "function");
			const skeletonSelectors = SKELETON_TWINS.map((twin) => twin.skeleton);
			const listSelectors = SKELETON_TWINS.map((twin) => twin.list);
			await renderWithFallbackFont(page);
			const skeletonFallback = await boxesOf(page, skeletonSelectors);
			await page.evaluate(async () => {
				await document.fonts.load("13px Inter");
			});
			await waitForBrandFonts(page, ["Inter"]);
			await renderWithBrandFont(page);
			const skeletonLoaded = await boxesOf(page, skeletonSelectors);
			await renderWithFallbackFont(page);
			await page.evaluate(() => window.__popupReleaseItems?.());
			await page.waitForSelector(LIST_VIEW);
			await listSettled(page);
			const listFallback = await boxesOf(page, listSelectors);
			await renderWithBrandFont(page);
			const listLoaded = await boxesOf(page, listSelectors);
			for (const [index, twin] of SKELETON_TWINS.entries()) {
				const boxes = [skeletonFallback, skeletonLoaded, listFallback, listLoaded].map((phase) => phase[index]);
				expect(spread(boxes.map((box) => box.top)), `${twin.list} top`).toBeLessThanOrEqual(1);
				expect(spread(boxes.map((box) => box.height)), `${twin.list} height`).toBeLessThanOrEqual(1);
			}
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("renders the list skeleton against the dark palette", async ({ page }) => {
				await openSkeleton(page);
				await captureCheckpoint(page, {
					name: "popup-list-skeleton-dark",
					settled: listSkeletonSettled,
					geometry: framed(skeletonRowsEqual),
					target: "body",
					capture: "element",
					pinnedText: [],
				});
			});
		});
	});

	test.describe("popup pagination feedback", () => {
		test("dims the list while a page loads", async ({ page }) => {
			await open(page, {
				url: popupListUrl(input.packagedPopup),
				stub: popupRuntimeStub({ holdLoadPage: true }),
				wait: LIST_VIEW,
			});
			await listSettled(page);
			await page.locator("button.pagination__page").first().click();
			await expect(page.locator("#link-list")).toHaveAttribute("aria-busy", "true");
			await expect(page.locator("#link-list")).toHaveClass(/list-view__links--pending/);
			await page.waitForFunction(() => typeof window.__popupReleaseLoadPage === "function");
			await page.evaluate(() => window.__popupReleaseLoadPage?.());
			await expect(page.locator("#link-list")).toHaveAttribute("aria-busy", "false");
			await expect(page.locator("#link-list")).not.toHaveClass(/list-view__links--pending/);
		});
	});

	test.describe("popup long list", () => {
		test("scrolls the rows while the header, search, count row and pager stay put", async ({ page }) => {
			await open(page, {
				url: popupListUrl(input.packagedPopup),
				stub: popupRuntimeStub({ rowCount: 10 }),
				wait: LIST_VIEW,
			});
			await expect(page.locator(".list-view__row")).toHaveCount(10);
			const links = page.locator("#link-list");
			const overflow = await links.evaluate((list) => list.scrollHeight - list.clientHeight);
			expect(overflow).toBeGreaterThan(0);
			const before = await boxesOf(page, PINNED_CONTROLS);
			await links.evaluate((list) => {
				list.scrollTop = list.scrollHeight;
			});
			await expect.poll(() => links.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
			const after = await boxesOf(page, PINNED_CONTROLS);
			expect(after.map((box) => box.top)).toEqual(before.map((box) => box.top));
		});
	});

	test.describe("popup not-saveable page", () => {
		test("warns in place and drops the count row the refusal does not carry", async ({ page }) => {
			await open(page, {
				url: popupSaveUrl(input.packagedPopup),
				stub: popupRuntimeStub({ saveReplies: ["not-saveable"] }),
				wait: LIST_VIEW,
			});
			await expect(page.locator("#list-warning")).toBeVisible();
			await expect(page.locator("#list-warning .alert__message")).toHaveText(
				"Only http and https pages can be saved.",
			);
			await expect(page.locator(".list-view__row")).toHaveCount(4);
			await expect(page.locator("#list-header")).toHaveCount(1);
			await expect(page.locator("#list-header")).toBeHidden();
		});
	});

	for (const colorScheme of ["light", "dark"] as const) {
		test.describe(`popup contrast in ${colorScheme} mode`, () => {
			test.use({ colorScheme });

			test("keeps WCAG contrast on the list in colour and under the greyscale lens", async ({ page }) => {
				await openList(page);
				await listSettled(page);
				expect(contrastShortfalls(await inkPairs(page, LIST_INK))).toEqual([]);
			});

			test("keeps WCAG contrast on the save-all progress in colour and under the greyscale lens", async ({ page }) => {
				await openSaveAllProgress(page);
				await saveAllProgressSettled(page);
				expect(contrastShortfalls(await inkPairs(page, PROGRESS_INK))).toEqual([]);
			});

			test("keeps WCAG contrast on the empty list in colour and under the greyscale lens", async ({
				page,
			}) => {
				await open(page, {
					url: popupListUrl(input.packagedPopup),
					stub: popupRuntimeStub({ listReply: "empty" }),
					wait: "#empty-list:not([hidden])",
				});
				await emptySettled(page);
				expect(contrastShortfalls(await inkPairs(page, EMPTY_INK))).toEqual([]);
			});
		});
	}

	async function openSaveAllProgress(page: Page): Promise<void> {
		await open(page, {
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub({ pendingBulkSave: true, saveAllStart: "progress", saveAllFollows: ["held"] }),
			wait: "#save-all-continue:not([hidden])",
		});
	}

	async function openSaveAll(page: Page, stub: Parameters<typeof popupRuntimeStub>[0], wait: string): Promise<void> {
		await open(page, { url: popupListUrl(input.packagedPopup), stub: popupRuntimeStub({ pendingBulkSave: true, ...stub }), wait });
	}

	async function countLineBox(page: Page): Promise<{ pulseLeft: number; left: number; width: number; height: number }> {
		return page.locator("#save-all-count").evaluate((count) => {
			const pulse = count.querySelector(".save-all-view__count-line:not(.save-all-view__count-twin) .saving-view__pulse");
			const bounds = count.getBoundingClientRect();
			return {
				pulseLeft: pulse === null ? Number.NaN : pulse.getBoundingClientRect().left,
				left: bounds.left,
				width: bounds.width,
				height: bounds.height,
			};
		});
	}

	test.describe("popup save all tabs progress", () => {
		test("names the tab count on the first frame, then fills the count line from the background's records", async ({ page }) => {
			await openSaveAll(page, { saveAllStart: "held" }, "#save-all-view:not([hidden])");
			await expect(page.locator("#save-all-title")).toHaveText("Saving 8 tabs…");
			await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("");
			await expect(page.locator("#save-all-count")).toHaveClass(/save-all-view__pending/);

			await page.evaluate(() => window.__popupEmitRecord?.("capturing"));
			await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("Sent 0 of 8 · Capturing 8");
			await page.evaluate(() => window.__popupEmitRecord?.("mixed"));
			await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("Sent 3 of 8 · Capturing 5");
			await page.evaluate(() => window.__popupEmitRecord?.("progress"));
			await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("Sent 3 of 8 · Sending 5");
			await page.evaluate(() => window.__popupEmitRecord?.("sent"));
			await expect(page.locator(SAVE_ALL_COUNT_TEXT)).toHaveText("Sent 8 of 8");

			const messages = await page.evaluate(() => window.__popupSaveAllMessages);
			expect(messages[0]).toMatchObject({ type: "save-all-tabs", windowId: 1 });
		});

		test("keeps the pulse and the count line's box still as the count moves, and the view's extent as the background answers", async ({
			page,
		}) => {
			await openSaveAll(page, { saveAllStart: "held", saveAllFollows: ["held"] }, "#save-all-view:not([hidden])");
			await expect(page.locator("#save-all-title")).toHaveText("Saving 8 tabs…");
			const extent = { first: "#save-all-title", last: "#save-all-continue" };
			const before = await extentOf(page, extent);
			const boxes = [];
			for (const kind of ["capturing", "mixed", "progress", "sent"] as const) {
				await page.evaluate((emitted) => window.__popupEmitRecord?.(emitted), kind);
				await expect(page.locator(SAVE_ALL_COUNT_TEXT)).not.toHaveText("");
				boxes.push(await countLineBox(page));
			}
			await page.evaluate(() => window.__popupReleaseStart?.());
			await expect(page.locator("#save-all-continue")).not.toHaveClass(/save-all-view__pending/);
			const after = await extentOf(page, extent);

			expect(new Set(boxes.map((box) => JSON.stringify(box))).size).toBe(1);
			expect(after).toEqual(before);
		});

		test("ends on the alert when neither the start nor its follow is answered", async ({ page }) => {
			for (const saveAllStart of ["lost", "rejected"] as const) {
				await openSaveAll(page, { saveAllStart, saveAllFollows: ["null"] }, "#save-all-failure:not([hidden])");
				await expect(page.locator("#save-all-failure-title")).toHaveText("Couldn't save tabs");
				await expect(page.locator("#save-all-progress")).toHaveAttribute("aria-busy", "false");
				await expect(page.locator("#save-all-view-readlist")).toBeVisible();
			}
		});

		test("follows once more after a lost follow and paints the outcome", async ({ page }) => {
			await openSaveAll(page, { saveAllFollows: ["lost", "finished"] }, "#save-all-view-readlist:not([hidden])");
			await saveAllSettled(page);
			const follows = await page.evaluate(() => window.__popupSaveAllMessages.filter((message) => message.type === "follow-save-all"));
			expect(follows).toHaveLength(2);
		});

		test("shows an outcome the background already covers, acknowledging it once", async ({ page }) => {
			await openSaveAll(page, { saveAllStart: "covered" }, "#save-all-view-readlist:not([hidden])");
			await saveAllSettled(page);
			await expect.poll(() => page.evaluate(() => window.__popupAcknowledgements)).toBe(1);
		});

		test("closes the popup when the reader continues in the background", async ({ page }) => {
			await openSaveAllProgress(page);
			await page.locator("#save-all-continue").click();
			expect(await page.evaluate(() => window.__popupClosed)).toBe(1);
		});

		test("keeps the outcome painted through a record without its run, and repaints a retry without a second mark", async ({
			page,
		}) => {
			await page.addInitScript(popupRuntimeStub({ pendingBulkSave: true }));
			await page.setViewportSize(VIEWPORT);
			await page.goto(popupListUrl(input.packagedPopup));
			await page.waitForSelector("#save-all-view-readlist:not([hidden])");
			await saveAllSettled(page);
			await page.evaluate(() => window.__popupEmitRecord?.("empty"));
			await page.evaluate(() => window.__popupEmitRecord?.("other-window"));
			await expect(page.locator("#save-all-summary")).toHaveText("Saved 6 · Already in readlist 1 · Skipped 1 · Failed 1");

			await page.evaluate(() => window.__popupEmitRecord?.("retried"));
			await expect(page.locator("#save-all-summary")).toHaveText("Saved 7 · Already in readlist 1 · Skipped 1");
			expect(await page.evaluate(() => performance.getEntriesByName("save-all-rendered").length)).toBe(1);
			expect(await page.evaluate(() => window.__popupAcknowledgements)).toBe(1);
		});
	});

	test.describe("popup reopened during a Save all", () => {
		test("shows the live run for a tab it holds in this window", async ({ page }) => {
			await open(page, {
				url: popupToolbarUrl(input.packagedPopup),
				stub: popupRuntimeStub({
					seededRuns: [{ windowId: 1, phase: "running", url: "https://example.com/pinned" }],
					saveAllFollows: ["held"],
				}),
				wait: "#save-all-view:not([hidden])",
			});
			await expect(page.locator("#save-all-continue")).toBeVisible();
			const messages = await page.evaluate(() => ({ saves: window.__popupSaveMessages, saveAll: window.__popupSaveAllMessages }));
			expect(messages.saves).toEqual([]);
			expect(messages.saveAll).toMatchObject([{ type: "follow-save-all" }]);
		});

		test("saves the tab as usual when the run holding it is another window's, or has finished", async ({ page }) => {
			for (const seed of [
				{ windowId: 2, phase: "running" },
				{ windowId: 1, phase: "finished" },
			] as const) {
				await open(page, {
					url: popupToolbarUrl(input.packagedPopup),
					stub: popupRuntimeStub({
						seededRuns: [{ ...seed, url: "https://example.com/pinned" }],
						saveReplies: ["saved"],
					}),
					wait: "#saved-view:not([hidden])",
				});
				const saves = await page.evaluate(() => window.__popupSaveMessages);
				expect(saves).toEqual([{ url: "https://example.com/pinned", title: "Pinned reading" }]);
			}
		});
	});

	test.describe("popup save all tabs progress checkpoint", () => {
		test("renders the run mid-request against the light palette", async ({ page }) => {
			await openSaveAllProgress(page);
			await captureCheckpoint(page, {
				name: "popup-save-all-progress-light",
				settled: saveAllProgressSettled,
				geometry: framed(noOverflow),
				target: "body",
				capture: "element",
				pinnedText: [],
			});
		});

		test.describe("in dark mode", () => {
			test.use({ colorScheme: "dark" });

			test("renders the run mid-request against the dark palette", async ({ page }) => {
				await openSaveAllProgress(page);
				await captureCheckpoint(page, {
					name: "popup-save-all-progress-dark",
					settled: saveAllProgressSettled,
					geometry: framed(noOverflow),
					target: "body",
					capture: "element",
					pinnedText: [],
				});
			});
		});
	});

	test.describe("popup filter scope", () => {
		const FILTER = "#filter-input";
		const NO_MATCHES = "#no-matches";
		const UNIQUE_LATER_TERM = "lisp";
		const CURRENT_PAGE_TERM = "trust";

		function rowTitles(page: Page): Promise<string[]> {
			return page.locator(".list-view__item-title").allTextContents();
		}

		async function recordStatusWrites(page: Page): Promise<void> {
			await page.evaluate(() => {
				const status = document.getElementById("no-matches");
				if (!status) throw new Error("the zero-match status must render");
				window.__popupStatusWrites = [];
				new MutationObserver(() => window.__popupStatusWrites?.push(status.textContent ?? "")).observe(status, { childList: true, characterData: true, subtree: true });
			});
		}

		test("filters only the loaded page under a visible label and finds a later page's article once that page loads", async ({ page }) => {
			await open(page, { url: popupListUrl(input.packagedPopup), stub: popupRuntimeStub({ laterPage: true }), wait: LIST_VIEW });
			await expect(page.getByLabel("Filter this readlist page by title or web address", { exact: true })).toBeVisible();
			await expect(page.locator(".list-view__search-label")).toBeVisible();
			await expect(page.locator(FILTER)).not.toHaveAttribute("placeholder");

			await page.locator(FILTER).fill(CURRENT_PAGE_TERM);
			expect(await rowTitles(page)).toEqual(["Reflections on Trusting Trust"]);
			await expect(page.locator("#pagination")).toBeHidden();

			await page.locator(FILTER).fill(UNIQUE_LATER_TERM);
			expect(await rowTitles(page)).toEqual([]);
			await expect(page.locator(NO_MATCHES)).toHaveText("No matches on this page");
			await expect(page.locator(NO_MATCHES)).toHaveAttribute("role", "status");
			await expect(page.locator(FILTER)).toHaveValue(UNIQUE_LATER_TERM);
			await expect(page.locator(".list-view__search-label")).toBeVisible();
			expect(await page.evaluate(() => window.__popupLoadPageRequests)).toBe(0);

			await page.locator(FILTER).fill("");
			await expect(page.locator(NO_MATCHES)).toHaveText("");
			await page.locator("#pagination .pagination__step--next").click();
			await expect(page.locator(".list-view__item-title")).toHaveText([LATER_PAGE_TITLE]);
			await page.locator(FILTER).fill(UNIQUE_LATER_TERM);
			expect(await rowTitles(page)).toEqual([LATER_PAGE_TITLE]);
		});

		test("announces the zero-match message once on entry, not again per keystroke, and clears it on recovery", async ({ page }) => {
			await openList(page);
			await recordStatusWrites(page);
			const filter = page.locator(FILTER);
			await filter.focus();

			await filter.pressSequentially("zzz");
			await expect(page.locator(NO_MATCHES)).toHaveText("No matches on this page");
			await filter.press("Backspace");
			await filter.press("Backspace");
			await filter.press("Backspace");
			await expect(page.locator(NO_MATCHES)).toHaveText("");

			expect(await page.evaluate(() => window.__popupStatusWrites)).toEqual(["No matches on this page", ""]);
			await expect(filter).toBeFocused();
		});

		test("keeps the filter hidden behind a failed first load until a retry loads the list", async ({ page }) => {
			await open(page, { url: popupListUrl(input.packagedPopup), stub: popupRuntimeStub({ listReply: "error-then-items" }), wait: LIST_VIEW });
			await listErrorSettled(page);
			await expect(page.locator("#list-error-retry")).toBeEnabled();
			await expect(page.locator(".list-view__search")).toBeHidden();
			await expect(page.locator("#empty-list")).toBeHidden();

			await page.locator("#list-error-retry").click();
			await expect(page.locator(".list-view__row")).toHaveCount(4);
			await expect(page.locator(".list-view__search")).toBeVisible();
			await expect(page.getByLabel("Filter this readlist page by title or web address", { exact: true })).toBeVisible();
		});
	});

	const STATES = [
		{
			name: "popup-login",
			describe: "popup sign in",
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub({ listReply: "logged-out" }),
			wait: "#login-view:not([hidden])",
			settled: loginSettled,
		},
		{
			name: "popup-saved",
			describe: "popup saved",
			url: popupSaveUrl(input.packagedPopup),
			stub: popupRuntimeStub({ saveReplies: ["saved"] }),
			wait: "#saved-view:not([hidden])",
			settled: savedSettled,
		},
		{
			name: "popup-save-all",
			describe: "popup save all tabs",
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub({ pendingBulkSave: true }),
			wait: "#save-all-view-readlist:not([hidden])",
			settled: saveAllSettled,
		},
		{
			name: "popup-empty",
			describe: "popup empty list",
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub({ listReply: "empty" }),
			wait: "#empty-list:not([hidden])",
			settled: emptySettled,
		},
		{
			name: "popup-list-error",
			describe: "popup list error",
			url: popupListUrl(input.packagedPopup),
			stub: popupRuntimeStub({ listReply: "error" }),
			wait: "#list-error:not([hidden])",
			settled: listErrorSettled,
		},
		{
			name: "popup-list-messages",
			describe: "popup save refused with messages",
			url: popupSaveUrl(input.packagedPopup),
			stub: popupRuntimeStub({ saveReplies: ["messages"], rowCount: 1 }),
			wait: "#messages:not([hidden])",
			settled: messagesSettled,
		},
	];

	for (const state of STATES) {
		test.describe(state.describe, () => {
			test("renders against the light palette", async ({ page }) => {
				await open(page, { url: state.url, stub: state.stub, wait: state.wait });
				await captureCheckpoint(page, {
					name: `${state.name}-light`,
					settled: state.settled,
					geometry: framed(noOverflow),
					target: "body",
					capture: "element",
					pinnedText: [],
				});
			});

			test.describe("in dark mode", () => {
				test.use({ colorScheme: "dark" });

				test("renders against the dark palette", async ({ page }) => {
					await open(page, { url: state.url, stub: state.stub, wait: state.wait });
					await captureCheckpoint(page, {
						name: `${state.name}-dark`,
						settled: state.settled,
						geometry: framed(noOverflow),
						target: "body",
						capture: "element",
						pinnedText: [],
					});
				});
			});
		});
	}
}
