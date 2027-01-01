import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import type { Page } from "@playwright/test";
import { createReader, login, openReader, seedArticle } from "./reader-delete-fixture";
import { scrollToShareOf, shareAboveEdge } from "./reader-text-size.browser";
import { readingPlaceNoteSpec } from "./reading-place-note-fixture";

readingPlaceNoteSpec("chromium");

const CONTENT = "[data-test-reader-content]";
const PAGE_TWO = '[data-book-page="2"]';
const LAST_CHAPTER = 16;
const LANDMARK = "The keeper of the last chapter wrote this line only once.";

const paragraph = (words: string) => `<p>${words} ${"The same words fill a few lines on a phone and on a desktop. ".repeat(14).trim()}</p>`;

const BOOK = Array.from({ length: LAST_CHAPTER }, (_, index) => {
	const paragraphs = Array.from({ length: 80 }, (__, number) =>
		paragraph(index + 1 === LAST_CHAPTER && number === 40 ? LANDMARK : `Chapter ${index + 1}, paragraph ${number}.`),
	);
	return `<h2>Chapter ${index + 1}</h2>${paragraphs.join("")}`;
}).join("");

async function openBook(page: Page, input: { key: string; query: string }): Promise<{ articleId: string }> {
	const reader = await createReader(page, input.key);
	const { articleId } = await seedArticle(page, { reader, slug: input.key, content: BOOK, wordCount: 100_001 });
	await login(page, reader);
	await openReader(page, { articleId, query: input.query });
	return { articleId };
}

async function restAt(page: Page, input: { articleId: string; selector: string; share: number }): Promise<number> {
	const noted = page.waitForResponse((response) => new URL(response.url()).pathname === `/queue/${input.articleId}/place`);
	await page.evaluate(scrollToShareOf, { selector: input.selector, share: input.share });
	assert.equal((await noted).status(), 204, "the place must be stored");
	return page.evaluate(shareAboveEdge, input.selector);
}

async function expectAtEdge(page: Page, input: { selector: string; share: number }): Promise<void> {
	await expect
		.poll(async () => Math.abs((await page.evaluate(shareAboveEdge, input.selector)) - input.share), { message: "the line the reader left must sit at the edge" })
		.toBeLessThan(0.02);
}

test.describe("Noting where the reader stops in a split book", () => {
	test.use({ viewport: { width: 390, height: 844 } });

	for (const surface of [
		{ name: "the web reader", key: "web", query: "" },
		{ name: "the app page", key: "app", query: "?platform=ios" },
	]) {
		test(`reopens a split book at the page and line where the reader rested in ${surface.name}`, async ({ page }) => {
			const { articleId } = await openBook(page, { key: `place-book-${surface.key}`, query: surface.query });
			const opened = page.locator("[data-book-page]").first();
			await expect(opened).toHaveAttribute("data-book-page", "1");
			await page.locator("[data-book-continue]").scrollIntoViewIfNeeded();
			await expect(page.locator(PAGE_TWO)).toHaveCount(1);
			const selector = `${PAGE_TWO} p:nth-of-type(31)`;
			const share = await restAt(page, { articleId, selector, share: 0.4 });

			await openReader(page, { articleId, query: surface.query });

			await expect(opened).toHaveAttribute("data-book-page", "2");
			await expectAtEdge(page, { selector, share });
		});
	}

	test("a place saved on the Android page opens its chapter on the web", async ({ page }) => {
		const { articleId } = await openBook(page, { key: "place-book-android", query: "?platform=android" });
		await expect(page.locator(`${CONTENT} h2`)).toHaveCount(LAST_CHAPTER);
		const selector = `${CONTENT} h2:last-of-type ~ p:nth-last-of-type(40)`;
		await expect(page.locator(selector)).toContainText(LANDMARK);
		const share = await restAt(page, { articleId, selector, share: 0.4 });

		await openReader(page, { articleId });

		await expect(page.locator(`${CONTENT} h2`)).toHaveText([`Chapter ${LAST_CHAPTER}`]);
		await expect(page.locator(selector)).toContainText(LANDMARK);
		await expectAtEdge(page, { selector, share });
	});

	test("Back returns to the page the reader left", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 900 });
		const { articleId } = await openBook(page, { key: "place-book-back", query: "" });
		await expect(page.locator('[data-book-page="1"]')).toHaveCount(1);
		await expect.poll(() => new URL(page.url()).searchParams.get("section")).toBe("1");
		await page.locator(".table-of-contents__link").last().click();
		await expect(page.locator(`${CONTENT} h2`)).toHaveText([`Chapter ${LAST_CHAPTER}`]);
		await expectAtEdge(page, { selector: `${CONTENT} h2`, share: 0 });
		await restAt(page, { articleId, selector: `${CONTENT} p:nth-of-type(6)`, share: 0.4 });

		await page.goBack();

		await expect(page.locator('[data-book-page="1"]')).toHaveCount(1);
	});
});
