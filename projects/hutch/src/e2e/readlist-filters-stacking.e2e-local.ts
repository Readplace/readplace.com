import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

const SERVER_OPENED_PANELS = [
	{ name: "the sender choices panel", query: "?chooseSenders=1", title: "#readlist-sender-choices .readlist-filters__title" },
	{ name: "the no-script filters dialog", query: "?openFilters=1", title: "dialog.readlist-filters[open] .readlist-filters__title" },
];

const VIEWPORTS = [
	{ width: 1280, height: 900 },
	{ width: 390, height: 844 },
];

async function signIn(page: Page, stamp: string): Promise<void> {
	const email = `readlist-filters-stacking-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password: PASSWORD, verified: true } });
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	CreatedUser.parse(await created.json());
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

for (const viewport of VIEWPORTS) {
	test.describe(`Server-opened filter panels at ${viewport.width}px`, () => {
		test.use({ viewport });

		for (const panel of SERVER_OPENED_PANELS) {
			test(`${panel.name} sits above the site header`, async ({ page }, testInfo) => {
				await signIn(page, `${panel.query.slice(1, 7)}-${viewport.width}-${testInfo.workerIndex}-${Date.now()}`);
				await page.goto(`${BASE_URL}/queue${panel.query}`, { waitUntil: "domcontentloaded" });
				const title = page.locator(panel.title);
				await expect(title).toBeVisible();
				const coveredBy = await title.evaluate((element) => {
					const box = element.getBoundingClientRect();
					const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
					return hit === null || element.contains(hit) ? "" : hit.outerHTML.slice(0, 120);
				});
				assert.equal(coveredBy, "", `the Filters title must receive a tap, not ${coveredBy}`);
			});
		}
	});
}
