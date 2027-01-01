import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import type { Page } from "@playwright/test";
import { E2E_CHANGELOG_BANNER_HEADER } from "./changelog-banner-fixture";
import { BASE_URL, type Reader, createReader, login, openReader, seedArticle } from "./reader-delete-fixture";
import { blockTopFromEdge, focusOrder } from "./reading-place.browser";

const CONTENT = "[data-test-reader-content]";
const PICTURE = "https://cdn.example.com/reading-place.svg";
const PICTURE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#888"/></svg>';
const SAVED_BLOCK = 30;
const SAVED = `${CONTENT} p:nth-of-type(${SAVED_BLOCK + 1})`;
const NEXT_LINK = `${CONTENT} p:nth-of-type(${SAVED_BLOCK + 2}) a`;

const paragraphText = (index: number) =>
	`Paragraph ${index}. ${"The same words fill a few lines on a phone and on a desktop. ".repeat(4).trim()}`;

const ARTICLE = `<figure><img src="${PICTURE}" alt="A chart"></figure>${Array.from(
	{ length: 60 },
	(_, index) => `<p>${paragraphText(index)} <a href="https://example.com/reference-${index}">Reference ${index}</a></p>`,
).join("")}`;

async function savePlace(page: Page, articleId: string): Promise<void> {
	const words = `${paragraphText(SAVED_BLOCK)} Reference ${SAVED_BLOCK}`.slice(0, 120);
	const saved = await page.request.post(`${BASE_URL}/queue/${articleId}/place`, {
		form: { words, block: SAVED_BLOCK, within: 0 },
	});
	assert.equal(saved.status(), 204, "the place must be stored");
}

async function seedReadArticle(page: Page, input: { reader: Reader; slug: string; title?: string }) {
	return seedArticle(page, { ...input, content: ARTICLE });
}

async function expectSavedLineAtEdge(page: Page): Promise<void> {
	await expect
		.poll(async () => Math.abs(await page.evaluate(blockTopFromEdge, SAVED)), { message: "the saved line must sit at the edge" })
		.toBeLessThan(1.5);
}

function gate(): { opened: Promise<void>; open: () => void } {
	const waiting: (() => void)[] = [];
	const opened = new Promise<void>((resolve) => waiting.push(resolve));
	return {
		opened,
		open: () => {
			for (const resolve of waiting) resolve();
		},
	};
}

export function readingPlaceOpenSpec(engine: string): void {
	test.describe(`Opening an article at the reader's place in ${engine}`, () => {
		test.use({ viewport: { width: 390, height: 844 } });

		for (const surface of [
			{ name: "the web reader", key: "web", query: "", showsBanner: false },
			{ name: "the app page", key: "app", query: "?platform=android", showsBanner: true },
		]) {
			test(`keeps the saved line at the edge after late content arrives in ${surface.name}`, async ({ page }) => {
				const reader = await createReader(page, `place-late-${surface.key}-${engine}`);
				const { articleId } = await seedReadArticle(page, { reader, slug: `place-late-${surface.key}-${engine}` });
				await login(page, reader);
				await savePlace(page, articleId);
				await page.setExtraHTTPHeaders({ [E2E_CHANGELOG_BANNER_HEADER]: "1" });
				const late = gate();
				await page.route(PICTURE, async (route) => {
					await late.opened;
					await route.fulfill({ contentType: "image/svg+xml", body: PICTURE_SVG });
				});
				await page.route("**/blog/changelog-banner", async (route) => {
					await late.opened;
					await route.continue();
				});

				await openReader(page, { articleId, query: surface.query });
				await expectSavedLineAtEdge(page);
				const before = await page.evaluate(() => document.documentElement.scrollHeight);

				late.open();

				await expect(page.locator(".changelog-banner")).toBeVisible({ visible: surface.showsBanner });
				await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(before + 200);
				await expectSavedLineAtEdge(page);
			});
		}

		test("opens at the place from a list card, and Tab goes on from there", async ({ page }) => {
			const reader = await createReader(page, `place-card-${engine}`);
			const { articleId } = await seedReadArticle(page, { reader, slug: `place-card-${engine}` });
			await login(page, reader);
			await savePlace(page, articleId);
			await page.reload();

			await page.locator(`[data-test-article="${articleId}"] [data-opens-reader]`).first().click();

			await page.waitForSelector("main.reader");
			await expectSavedLineAtEdge(page);
			await expect.poll(() => page.evaluate(focusOrder, SAVED)).toEqual({ focused: true, outline: "none" });
			await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
			await expect(page.locator(`${SAVED} a`)).toBeFocused();
			await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
			await expect(page.locator(NEXT_LINK)).toBeFocused();
		});

		test("opens at the place from a Next read link", async ({ page }) => {
			const reader = await createReader(page, `place-next-${engine}`);
			const source = await seedReadArticle(page, { reader, slug: `place-next-source-${engine}`, title: "The source article" });
			const next = await seedReadArticle(page, { reader, slug: `place-next-${engine}`, title: "The next article" });
			const settled = await page.request.post(`${BASE_URL}/e2e/seed-related-articles`, {
				data: {
					userId: reader.userId,
					sourceUrl: source.url,
					related: [{ url: next.url, reason: "Same argument" }],
					computedAt: "2026-05-14T11:40:00.000Z",
				},
			});
			assert.equal(settled.status(), 201, "the seed endpoint must settle the relations");
			await login(page, reader);
			await savePlace(page, next.articleId);
			await openReader(page, { articleId: source.articleId, query: "?platform=android" });
			await page.waitForSelector('[data-test-reader-related][data-related-status="ready"]', { state: "attached" });

			await page.locator("[data-test-related-item]").click();
			await page.locator('[data-test-action="exit-confirm-yes"]').click();

			await expect(page.locator(".article-body__title")).toHaveText("The next article");
			await expectSavedLineAtEdge(page);
		});
	});
}
