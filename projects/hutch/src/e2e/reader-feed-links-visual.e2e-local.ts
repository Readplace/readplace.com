import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { FEED_LINKS_OPENING_TAG } from "@packages/crawl-article";
import { captureCheckpoint, expect, measuredBox, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { dismissExtensionSuggestion } from "./reader-failed-notice-visual.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const SETTLE_MS = 30000;
const BUTTON_HEIGHT = 48;

const READER_SLOT = "#article-body-reader-slot";
const PANEL = "[data-test-feed-links]";
const CONTENT = "[data-test-reader-content]";
const REVIEW = `${PANEL} button[type="submit"]`;

const FEED_BODY = `${FEED_LINKS_OPENING_TAG}<p>Notes on folding, floating and racing small boats.</p><ol><li><a href="https://paperboats.example/first-fold">The first fold</a></li><li><a href="https://paperboats.example/long-race">What a season of racing paper boats down the same three storm drains taught one street about rain, patience and good glue</a></li><li><a href="https://paperboats.example/wax">Waxing a hull</a></li></ol></div>`;

const VIEWPORTS = {
	phone: { width: 390, height: 844 },
	desktop: { width: 1280, height: 900 },
} as const;

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

async function openSavedFeed(page: Page, stamp: string): Promise<void> {
	const email = `reader-feed-links-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://paperboats.example/feed-${stamp}`,
			title: "Paper Boats",
			content: FEED_BODY,
			contentFetchedAt: "2026-07-10T09:14:00.000Z",
			savedByUserId: userId,
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the saved feed");
	const { articleId } = SeededArticle.parse(await seeded.json());
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	await page.goto(`${BASE_URL}/queue/${articleId}/view`, { waitUntil: "domcontentloaded" });
}

for (const size of ["phone", "desktop"] as const) {
	test.describe(`A saved feed's links panel in the reader on a ${size}`, () => {
		test.use({ timezoneId: "UTC", viewport: VIEWPORTS[size] });

		for (const theme of ["light", "dark"] as const) {
			test(`the panel sits above the feed's list (${theme})`, async ({ page }, testInfo) => {
				await page.addInitScript(dismissExtensionSuggestion);
				await page.emulateMedia({ colorScheme: theme });
				await openSavedFeed(page, `${size}-${theme}-${testInfo.workerIndex}-${Date.now()}`);

				await captureCheckpoint(page, {
					name: `reader-feed-links-${size}-${theme}`,
					settled: async () => {
						await expect(page.locator(READER_SLOT)).toHaveAttribute("data-reader-status", "ready", { timeout: SETTLE_MS });
						await expect(page.locator(REVIEW)).toBeVisible();
						await page.evaluate(neutraliseVolatileChrome, {
							volatile: [".offline-banner", ".newer-version-banner"],
							times: [],
						});
					},
					geometry: async () => {
						const panel = await measuredBox(page, PANEL);
						const content = await measuredBox(page, CONTENT);
						const review = await measuredBox(page, REVIEW);
						expect(content.y - (panel.y + panel.height)).toBeCloseTo(32, 0);
						expect(panel.x).toBeCloseTo(content.x, 0);
						expect(review.x).toBeCloseTo(panel.x, 0);
						expect(review.height).toBeCloseTo(BUTTON_HEIGHT, 0);
						expect(review.width).toBeLessThan(panel.width / 2);
						expect(await page.evaluate(pageOverflowsSideways)).toBe(false);
					},
					target: READER_SLOT,
					capture: "element",
					pinnedText: [],
				});
			});
		}
	});
}
