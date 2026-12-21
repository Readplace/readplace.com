import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const LOCALE_SELECT = "[data-test-locale-select]";
const TOAST_MESSAGE = "[data-test-toast-message]";
const STATUS_DATE = "main .account-card__status-date";
const DAY_MONTH_YEAR = /^\d{1,2} [A-Z][a-z]{2} \d{4}$/;

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

async function signInOnTrial(page: Page, stamp: string): Promise<void> {
	const email = `account-language-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-subscription-state`, {
		data: { userId, state: "trialing" },
	});
	assert.equal(seeded.status(), 201, "the subscription-state seed endpoint must answer 201");
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

test.describe("Account Language", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 390, height: 844 } });

	test("saves a new language in place, with a toast, the scroll and focus kept and dates in the new language", async ({ page }, testInfo) => {
		await signInOnTrial(page, `${testInfo.workerIndex}-${Date.now()}`);
		await page.goto(`${BASE_URL}/account`, { waitUntil: "domcontentloaded" });
		await page.waitForSelector("body.page-account");
		await page.locator("#account-section-language").scrollIntoViewIfNeeded();
		const scrollBefore = await page.evaluate(() => window.scrollY);
		assert.ok(scrollBefore > 0, "the Language section must sit below the fold for the scroll to be observable");
		await page.evaluate(() => {
			document.documentElement.dataset.testBeforeLocaleChange = "1";
		});

		await page.locator(LOCALE_SELECT).focus();
		await page.locator(LOCALE_SELECT).selectOption("en-AU");
		await expect(page.locator(TOAST_MESSAGE)).toHaveText("Language saved");

		expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
		expect(await page.evaluate(() => document.documentElement.dataset.testBeforeLocaleChange)).toBe("1");
		await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("account-locale");
		await expect(page.locator(LOCALE_SELECT)).toHaveValue("en-AU");
		expect(await page.evaluate(() => document.documentElement.lang)).toBe("en-AU");
		await expect(page.locator(STATUS_DATE)).toHaveText(DAY_MONTH_YEAR);
	});

	for (const platform of ["ios", "android"] as const) {
		test(`saves a new language in place with a toast inside the ${platform} app's web view`, async ({ page }, testInfo) => {
			await signInOnTrial(page, `${platform}-${testInfo.workerIndex}-${Date.now()}`);
			await page.goto(`${BASE_URL}/account?platform=${platform}&shell=app`, { waitUntil: "domcontentloaded" });
			await page.waitForSelector("body.page-account");
			await page.locator("#account-section-language").scrollIntoViewIfNeeded();
			const scrollBefore = await page.evaluate(() => window.scrollY);
			assert.ok(scrollBefore > 0, "the Language section must sit below the fold for the scroll to be observable");
			await page.evaluate(() => {
				document.documentElement.dataset.testBeforeLocaleChange = "1";
			});

			await page.locator(LOCALE_SELECT).focus();
			await page.locator(LOCALE_SELECT).selectOption("en-AU");
			await expect(page.locator(TOAST_MESSAGE)).toHaveText("Language saved");

			expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
			expect(await page.evaluate(() => document.documentElement.dataset.testBeforeLocaleChange)).toBe("1");
			await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("account-locale");
			await expect(page.locator(LOCALE_SELECT)).toHaveValue("en-AU");
			expect(await page.evaluate(() => document.documentElement.lang)).toBe("en-AU");
			await expect(page.locator("#toast-live-region")).toHaveText("Language saved");
			expect(new URL(page.url()).searchParams.get("shell")).toBe("app");
		});
	}
});
