import assert from "node:assert/strict";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { MACOS_CHROME_USER_AGENT } from "./user-agents";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "Sup3r-Secret-Pw!";
const STEP = '[data-test-onboarding-step="create-smart-readlist"]';

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

async function signInWithOneSave(page: Page, stamp: string): Promise<void> {
	const email = `onboarding-create-readlist-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password: PASSWORD, verified: true } });
	assert.equal(created.status(), 201, "the e2e user fixture must create the reader");
	const { userId } = CreatedUser.parse(await created.json());
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/onboarding-create-readlist-${stamp}`,
			title: "A saved article",
			content: "<p>Seeded so the setup guide offers a Smart Readlist.</p>",
			contentFetchedAt: "2026-04-27T08:00:00.000Z",
			savedByUserId: userId,
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the saved article");
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

async function openDisclosure(details: Locator): Promise<void> {
	if (await details.evaluate((element: HTMLDetailsElement) => element.open)) return;
	await details.locator(":scope > summary").press("Enter");
	await expect(details).toHaveAttribute("open", "");
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
	const measured = await locator.boundingBox();
	assert(measured, "the element must be rendered");
	return measured;
}

const WIDTHS = [
	{ name: "phone", viewport: { width: 390, height: 844 }, formGap: 20 },
	{ name: "narrow rail", viewport: { width: 1024, height: 900 }, formGap: 24 },
	{ name: "desktop", viewport: { width: 1280, height: 900 }, formGap: 24 },
] as const;

for (const width of WIDTHS) {
	test.describe(`The Create a readlist form on ${width.name}`, () => {
		test.use({ timezoneId: "UTC", viewport: width.viewport, userAgent: MACOS_CHROME_USER_AGENT });

		test("lines up with the step and spaces its field and button", async ({ page }, testInfo) => {
			await signInWithOneSave(page, `${width.viewport.width}-${testInfo.workerIndex}-${Date.now()}`);
			const step = page.locator(STEP);
			await openDisclosure(page.locator(".setup-guide__fold"));
			await openDisclosure(step.locator(".setup-guide__disclosure"));

			const summary = step.locator(".setup-guide__create-summary");
			await summary.focus();
			await page.keyboard.press("Shift+Tab");
			await page.keyboard.press("Tab");
			await expect(summary).toBeFocused();
			expect(await summary.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid");
			await openDisclosure(step.locator(".setup-guide__create"));
			await expect(summary.locator(".setup-guide__chevron")).toHaveCSS("transform", "matrix(-1, 0, 0, -1, 0, 0)");

			const body = await box(step.locator(".setup-guide__body"));
			const description = await box(step.locator(".setup-guide__description"));
			const summaryBox = await box(summary);
			const field = await box(step.locator(".setup-guide__create-form .form-field"));
			const label = await box(step.getByText("Readlist name", { exact: true }));
			const input = await box(step.getByLabel("Readlist name"));
			const button = await box(step.locator('[data-test-onboarding-action="create-readlist"]'));

			for (const left of [summaryBox.x, label.x, input.x, button.x]) {
				expect(left).toBeCloseTo(description.x, 0);
			}
			expect(summaryBox.height).toBeGreaterThanOrEqual(44);
			expect(field.y - (summaryBox.y + summaryBox.height)).toBeCloseTo(8, 0);
			expect(input.y - (label.y + label.height)).toBeCloseTo(8, 0);
			expect(button.y - (input.y + input.height)).toBeCloseTo(width.formGap, 0);
			expect(input.x + input.width).toBeCloseTo(body.x + body.width, 0);
			expect(button.width).toBeLessThan(input.width);

			const card = await box(page.locator("[data-test-setup-guide]"));
			expect(input.x + input.width).toBeLessThanOrEqual(card.x + card.width);
			expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width);
		});
	});
}
