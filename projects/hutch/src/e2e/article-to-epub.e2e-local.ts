import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;

const HERO_FIELD = '[data-test-section="lp-hero"] input[name="url"]';
const HERO_ACTION = "#lp-epub-action-hero";
const HERO_STATUS = "#lp-epub-status-hero";

async function seedCrawledArticle(page: Page, input: { url: string; content: string }): Promise<void> {
	const response = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: input.url,
			title: "Reading on e-ink",
			content: input.content,
			contentFetchedAt: "2026-11-29T00:00:00.000Z",
			generatedSummary: { summary: "E-ink is easy on the eyes.", excerpt: "Why e-ink." },
		},
	});
	assert.equal(response.status(), 201, "the e2e article fixture must accept the seed");
}

async function seedPendingCrawl(page: Page, url: string): Promise<void> {
	const response = await page.request.post(`${BASE_URL}/e2e/seed-crawl-status`, { data: { url, status: "pending" } });
	assert.equal(response.status(), 201, "the e2e crawl fixture must accept the pending status");
}

test.describe("article-to-epub converter", () => {
	test("reads a pasted link on the page and turns Convert to EPUB into a focused download", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		await seedCrawledArticle(page, { url, content: "" });
		await seedPendingCrawl(page, url);

		await page.goto(`${BASE_URL}/article-to-epub`, { waitUntil: "domcontentloaded" });
		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();

		await expect(page.locator(`${HERO_STATUS}[data-test-epub-status="pending"] [data-test-epub-status-message]`)).toHaveText(
			"Reading the page…",
		);
		await expect(page.locator(`button${HERO_ACTION}[aria-disabled="true"]`)).toHaveCount(1);
		await expect(page.locator("body.page-landing")).toHaveCount(1);

		await seedCrawledArticle(page, { url, content: "<p>Reading on e-ink is easier on the eyes than a backlit screen.</p>" });

		const download = page.locator(`a${HERO_ACTION}[data-test-cta="download-epub"]`);
		await expect(download).toBeFocused({ timeout: 15_000 });
		await expect(page.locator(`${HERO_STATUS}[data-test-epub-status="ready"]`)).toHaveCount(1);
		const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
		expect(file.suggestedFilename()).toMatch(/\.epub$/);
	});
});
