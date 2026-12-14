import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { expect, measuredBox, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { pageOverflowsSideways } from "./page-measurements.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "Sup3r-Secret-Pw!";
const SEEDED_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const FILTERED_QUERY = "?time=5-10&saved=month";
const PINNED_DEADLINE = "Dec 12, 2026, 09:00 UTC";

const DESKTOP = { width: 1280, height: 1000 };
const PHONE = { width: 390, height: 1100 };
const WCAG_REFLOW_MINIMUM = { width: 320, height: 800 };
const DEVICES = [["desktop", DESKTOP], ["phone", PHONE]] as const;
const THEMES = ["light", "dark"] as const;
const CARD_MEASURE = 640;

const MAIN = "main.bulk-status";
const CARD = `${MAIN} .bulk-status__card`;
const STATE = `${MAIN} [data-test-bulk-state]`;
const SCOPE_CHIP = `${MAIN} [data-test-bulk-scope] .chip`;
const PROGRESS = `${MAIN} [data-test-bulk-progress]`;
const PROCESSED = `${MAIN} [data-test-bulk-processed]`;
const TILE = `${MAIN} .bulk-status__tile`;
const DEADLINE_TIME = `${MAIN} [data-test-bulk-deadline] time`;
const REFRESH = `${MAIN} [data-test-bulk-refresh]`;
const operation = (name: "confirm" | "restore") => `${MAIN} [data-test-bulk-operation="${name}"]`;

const SEEDED_TITLES = [
	"Index funds for the patient saver",
	"A field guide to slow mornings",
	"What the night train taught me",
	"Notes on reading without a deadline",
	"The quiet case for paper maps",
];

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

async function seedReader(page: Page, stamp: string): Promise<string> {
	const email = `bulk-status-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password: PASSWORD, verified: true } });
	assert.equal(created.status(), 201, "the e2e user fixture must create the reader");
	const { userId } = CreatedUser.parse(await created.json());
	for (const [index, title] of SEEDED_TITLES.entries()) {
		const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
			data: { url: `https://example.com/bulk-status-${stamp}-${index}`, title, wordCount: 1900, content: "<p>Seeded for the Bulk Action status baseline.</p>",
				contentFetchedAt: SEEDED_FETCHED_AT, savedByUserId: userId },
		});
		assert.equal(seeded.status(), 201, "the seed endpoint must create the saved article");
	}
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return email;
}

async function previewRemoval(page: Page): Promise<void> {
	await page.goto(`${BASE_URL}/queue${FILTERED_QUERY}`);
	await page.locator(".readlist__manage > summary").press("Enter");
	await page.locator('.readlist__manage input[name="extent"][value="all"]').check();
	await page.locator(".readlist__manage .readlist__source-menu > summary").press("Enter");
	await page.locator('.readlist__manage .menu__item[name="action"][value="remove"]').press("Enter");
	await expect(page.locator(STATE)).toHaveAttribute("data-test-bulk-state", "preview");
}

function near({ actual, expected }: { actual: number; expected: number }): boolean {
	return Math.abs(actual - expected) <= 1;
}

async function statusGeometry(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert(viewport, "the status page is measured in a fixed viewport");
	assert.equal(await page.evaluate(pageOverflowsSideways), false, `the status page must never scroll sideways at ${viewport.width}px`);
	const card = await measuredBox(page, CARD);
	assert.ok(near({ actual: card.x + card.width / 2, expected: viewport.width / 2 }), `the card must be centred, measured ${card.x}px from the left at ${card.width}px wide`);
	assert.ok(card.width <= CARD_MEASURE + 1, `the card must stay inside the ${CARD_MEASURE}px measure, measured ${card.width}px`);
	const tiles = await page.locator(TILE).evaluateAll(all => all.map(tile => tile.getBoundingClientRect().width));
	assert.equal(tiles.length, 6, "a removal shows the four run counters and the two restore counters");
	assert.ok(Math.max(...tiles) - Math.min(...tiles) <= 1, `every counter tile must share one width, measured ${tiles.join(", ")}`);
	const chipEdges = await page.locator(SCOPE_CHIP).evaluateAll(all => all.map(chip => chip.getBoundingClientRect().right));
	assert.ok(chipEdges.every(edge => edge <= card.x + card.width), "every scope chip must stay inside the card");
}

async function captureStatus(page: Page, name: string): Promise<void> {
	await expect
		.poll(() => page.evaluate(() =>
			Array.from(document.fonts).some((font) => font.family.replace(/^["']|["']$/g, "") === "Inter" && font.status === "loaded"),
		))
		.toBe(true);
	await page.locator(DEADLINE_TIME).evaluateAll((times, label) => {
		for (const time of times) time.textContent = label;
	}, PINNED_DEADLINE);
	await statusGeometry(page);
	const viewport = page.viewportSize();
	assert(viewport, "the status page is captured in a fixed viewport");
	const main = await measuredBox(page, MAIN);
	assert.ok(main.y + main.height <= viewport.height, `the whole status page must sit inside the ${viewport.height}px viewport to be captured, measured its end at ${main.y + main.height}px`);
	await expect(page.locator(MAIN)).toHaveScreenshot(`${name}.png`);
}

test.describe("Bulk Action status page", () => {
	test.use({ timezoneId: "UTC", javaScriptEnabled: false });

	for (const [device, viewport] of DEVICES) {
		for (const theme of THEMES) {
			test(`shows the filter as chips and progress as a bar and tiles from preview to restore (${device}, ${theme})`, async ({ page }, testInfo) => {
				await page.setViewportSize(viewport);
				await page.emulateMedia({ colorScheme: theme });
				const email = await seedReader(page, `${device}-${theme}-${testInfo.workerIndex}-${Date.now()}`);

				await previewRemoval(page);
				await expect(page.locator(SCOPE_CHIP)).toHaveText(["All", "All matching articles", "All sources", "To Read", "5–10 min", "This month"]);
				await expect(page.locator(PROGRESS)).toBeHidden();
				await captureStatus(page, `bulk-status-ready-${device}-${theme}`);

				const held = await page.request.post(`${BASE_URL}/e2e/hold-next-bulk-run`, { data: { email } });
				assert.equal(held.status(), 204, "the next run must be held");
				await page.locator(operation("confirm")).press("Enter");
				await expect(page.locator(STATE)).toHaveAttribute("data-test-bulk-state", "running");
				await expect(page.locator(PROCESSED)).toHaveText("Processed 0 of 5");
				await captureStatus(page, `bulk-status-applying-${device}-${theme}`);

				const released = await page.request.post(`${BASE_URL}/e2e/release-bulk-run`, { data: { email } });
				assert.equal(released.status(), 204, "the held run must be released");
				await page.locator(REFRESH).press("Enter");
				await expect(page.locator(STATE)).toHaveAttribute("data-test-bulk-state", "completed");
				await expect(page.locator(PROCESSED)).toHaveText("Processed 5 of 5");
				await captureStatus(page, `bulk-status-finished-${device}-${theme}`);

				await page.locator(operation("restore")).press("Enter");
				await expect(page.locator(STATE)).toHaveAttribute("data-test-bulk-state", "restored");
				await captureStatus(page, `bulk-status-restored-${device}-${theme}`);
			});
		}
	}

	test("keeps the chips, tiles and button inside the card at 320px", async ({ page }, testInfo) => {
		await page.setViewportSize(WCAG_REFLOW_MINIMUM);
		await seedReader(page, `reflow-${testInfo.workerIndex}-${Date.now()}`);
		await previewRemoval(page);
		await statusGeometry(page);
		const card = await measuredBox(page, CARD);
		const confirm = await measuredBox(page, operation("confirm"));
		assert.ok(confirm.x >= card.x && confirm.x + confirm.width <= card.x + card.width, "the confirm button must stay inside the card");
	});
});
