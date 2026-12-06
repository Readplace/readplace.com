import assert from "node:assert/strict";
import { captureCheckpoint, expect, test, waitForBrandFonts } from "@packages/e2e-harness";
import { z } from "zod";
import { BASE_URL, login } from "./reader-delete-fixture";
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { disableLocalTimeTick } from "./reader-failed-notice-visual.browser";

const picked = `${BASE_URL}/queue?scope=hand-picked`;
const cards = "[data-test-article-list] [data-test-article]";
const articles = [
	{ title: "Field notes from the observatory", clientName: "chrome" },
	{ title: "A morning at the book bindery", clientName: "iphone" },
];

for (const [device, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } })) {
	for (const theme of ["light", "dark"] as const) {
		test(`Hand Picked opens and removes a recovered article on ${device} in ${theme}`, async ({ page }, testInfo) => {
			await page.setViewportSize(viewport);
			await page.emulateMedia({ colorScheme: theme });
			await page.addInitScript(disableLocalTimeTick);
			const stamp = `${Date.now()}-${testInfo.workerIndex}`;
			const email = `picked-${stamp}@example.com`;
			const created = await page.request.post(`${BASE_URL}/e2e/users`, {
				data: { email, password: "password123", verified: true, handPickedPilotEnabled: true },
			});
			const { userId } = z.object({ userId: z.string() }).parse(await created.json());
			for (const article of articles) {
				const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, { data: {
					url: `https://example.com/${stamp}/${article.clientName}`, title: article.title, siteName: "Field Journal",
					content: "<p>A notebook can hold a lifetime of observations.</p>", contentFetchedAt: "2026-07-10T09:14:00.000Z",
					savedByUserId: userId, provenance: { kind: "client", clientName: article.clientName },
					generatedSummary: { summary: "Pages from a notebook.", excerpt: "Pages from a notebook." },
				} });
				expect(seeded.status()).toBe(201);
			}
			await login(page, { userId, email });
			await page.goto(picked);
			const titles = page.locator(`${cards} [data-test-article-title]`);
			await expect(titles).toHaveText([articles[1].title, articles[0].title]);
			const first = page.locator(cards).first();
			await titles.first().click();
			await expect(page.locator("[data-test-reader-slot]")).toContainText("A notebook can hold a lifetime");
			await page.goto(picked);
			await waitForBrandFonts(page, ["Inter"]);
			await page.evaluate(neutraliseVolatileChrome, {
				volatile: [".newer-version-banner", "[data-test-extension-suggestion-banner]", "[data-test-changelog-banner]"],
				times: ["2 days ago", "3 days ago"],
			});
			await page.locator("[data-test-nav-user-name]").evaluateAll((names) => {
				for (const name of names) name.textContent = "Reader";
			});
			await page.locator(".readlist__heading").evaluate((heading) => {
				window.scrollBy(0, heading.getBoundingClientRect().top - 80);
			});
			for (const state of ["list", "menu"] as const) {
				if (state === "menu") {
					await first.locator('[data-test-action="article-menu"]').click();
					await first.getByRole("button", { name: "Remove from Hand Picked" }).click({ trial: true });
				}
				await page.mouse.move(0, 0);
				assert.equal(await page.evaluate(pageOverflowsSideways), false);
				await expect(page).toHaveScreenshot(`hand-picked-${state}-${device}-${theme}.png`);
			}
			await first.getByRole("button", { name: "Remove from Hand Picked" }).click();
			await expect(titles).toHaveText([articles[0].title]);
			await page.goto(`${BASE_URL}/queue?queue=default`);
			await expect(titles).toHaveText([articles[1].title, articles[0].title]);
			await page.goto(picked);
			await first.locator('[data-test-action="article-menu"]').click();
			await first.getByRole("button", { name: "Remove from Hand Picked" }).click();
			await captureCheckpoint(page, {
				name: `hand-picked-empty-${device}-${theme}`,
				target: "[data-test-empty-readlist]", capture: "element", pinnedText: [],
				settled: async () => {
					await expect(page.getByRole("heading", { name: "No hand-picked articles here yet" })).toBeVisible();
					await expect(page.locator("[data-test-empty-readlist]")).toContainText("You can also add articles from All.");
				},
				geometry: async () => {
					assert.equal(await page.evaluate(pageOverflowsSideways), false);
				},
			});
		});
	}
}
