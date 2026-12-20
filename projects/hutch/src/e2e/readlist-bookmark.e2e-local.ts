import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { SAVE_TIP_COOKIE_NAME, SAVE_TIP_SEEN } from "../runtime/web/shared/save-tip/save-tip-cookie";
import { deleteArticleWithConfirmation, saveWithAddLink } from "./page-interactions";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;

test.use({ viewport: { width: 390, height: 844 } });

test("Upload → Link keeps an unresolved newsletter link available on a phone", async ({ page }, testInfo) => {
	const stamp = `${testInfo.workerIndex}-${Date.now()}`;
	const email = `bookmark-${stamp}@example.com`;
	const password = "password123";
	const link = `https://link.mail.beehiiv.com/ss/c/u001.${"a".repeat(1600)}/${stamp}`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password, verified: true } });
	assert.equal(created.status(), 201);
	await page.context().addCookies([{ name: SAVE_TIP_COOKIE_NAME, value: SAVE_TIP_SEEN, url: BASE_URL }]);
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(password);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");

	await saveWithAddLink(page, link);
	const card = page.locator("article[data-test-article]");
	const original = card.locator("[data-test-open-original]");
	await expect(original).toBeVisible();
	await expect(original).toHaveAttribute("href", link);
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(original).toHaveAttribute("href", link);
	await card.locator("[data-test-article-title]").click();
	const openInReader = page.locator("[data-test-reader-slot] [data-test-open-original]");
	await expect(openInReader).toBeVisible();
	await expect(openInReader).toHaveAttribute("href", link);

	await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
	await deleteArticleWithConfirmation(page, card.locator('[data-test-action="delete"]'));
	await expect(page.locator("[data-test-empty-readlist]")).toBeVisible();
});
