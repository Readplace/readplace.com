import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import type { TextSize } from "@packages/domain/user";
import { sidewaysOverflowOf } from "./article-text-scale.browser";
import { BASE_URL, MENU, MENU_PANEL, MENU_TOGGLE, createReader, login, openMenu, openReader, seedArticle } from "./reader-delete-fixture";
import { scrollToShareOf, shareAboveEdge, textMetricsOf } from "./reader-text-size.browser";

const CONTENT = "[data-test-reader-content]";
const TITLE = ".article-body__title";
const TABLE = `${CONTENT} table[data-reader-fits]`;
const SELECT = "[data-test-text-size-select]";
const ERROR = "[data-test-text-size-error]";
const CELL = `${TABLE} td`;

const ARTICLE = [
	"<p>The opening paragraph sets the size every other block is measured against.</p>",
	"<table><thead><tr><th>Stage</th><th>Owner</th></tr></thead>",
	"<tbody><tr><td>Crawl</td><td>Pipeline</td></tr><tr><td>Parse</td><td>Reader</td></tr></tbody></table>",
	`<p>${"Donaudampfschifffahrt".repeat(6)}</p>`,
].join("");

interface Expected {
	text: number;
	title: number;
	titleLineHeight: number;
	table: "table" | "block";
	label: string;
}

const EXPECTED: Record<TextSize, Expected> = {
	small: { text: 14, title: 21, titleLineHeight: 31.5, table: "table", label: "none" },
	default: { text: 16, title: 24, titleLineHeight: 36, table: "table", label: "none" },
	large: { text: 20, title: 30, titleLineHeight: 39, table: "block", label: '"Stage"' },
	"extra-large": { text: 24, title: 36, titleLineHeight: 46.8, table: "block", label: '"Stage"' },
	largest: { text: 32, title: 38, titleLineHeight: 49.4, table: "block", label: '"Stage"' },
};

test.describe("Text size in the reader", () => {
	test("every size reaches the signed-in reader", async ({ page }) => {
		const reader = await createReader(page, "text-size-every");
		const { articleId } = await seedArticle(page, { reader, slug: "text-size-every", content: ARTICLE });
		await login(page, reader);

		for (const [size, expected] of Object.entries(EXPECTED)) {
			const posted = await page.request.post(`${BASE_URL}/queue/${articleId}/text-size`, { form: { textSize: size } });
			assert.equal(posted.status(), 200, "setting the size must land on the article");
			for (const width of [320, 1280]) {
				await page.setViewportSize({ width, height: 900 });
				await openReader(page, { articleId });
				await expect(page.locator(TABLE)).toHaveCount(1);

				const measured = await page.evaluate(textMetricsOf, { text: `${CONTENT} p`, title: TITLE, table: TABLE, cell: CELL });
				const at = `${size} at ${width}px`;
				expect(measured.text, at).toBeCloseTo(expected.text, 1);
				expect(measured.title, at).toBeCloseTo(expected.title, 1);
				expect(measured.titleLineHeight, at).toBeCloseTo(expected.titleLineHeight, 1);
				expect(await page.evaluate(sidewaysOverflowOf, ["html", TITLE, CONTENT]), at).toEqual([
					{ selector: "html", overflow: 0 },
					{ selector: TITLE, overflow: 0 },
					{ selector: CONTENT, overflow: 0 },
				]);
				if (width === 1280) {
					expect({ table: measured.table, label: measured.label }, at).toEqual({ table: expected.table, label: expected.label });
				}
			}
		}
	});

	test("a failed save says so without widening the menu", async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 700 });
		const reader = await createReader(page, "text-size-failed");
		const { articleId } = await seedArticle(page, { reader, slug: "text-size-failed", content: ARTICLE });
		await login(page, reader);
		await page.route(`**/queue/${articleId}/text-size**`, (route) => route.fulfill({ status: 500 }));
		await openReader(page, { articleId });
		await openMenu(page);
		const before = await page.locator(MENU_PANEL).boundingBox();
		assert.ok(before, "the open menu must be on screen");

		await page.locator(SELECT).selectOption("largest");

		await expect(page.locator(ERROR)).toHaveText("Couldn't save the text size. Try again.");
		await expect(page.locator(SELECT)).toHaveValue("default");
		await expect(page.locator("main")).toHaveClass("reader");
		const after = await page.locator(MENU_PANEL).boundingBox();
		assert.ok(after, "the menu must stay open");
		expect({ x: after.x, width: after.width }).toEqual({ x: before.x, width: before.width });
	});

	test("a pick in the app keeps the top line and the open menu", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		const reader = await createReader(page, "text-size-app");
		const { articleId } = await seedArticle(page, {
			reader,
			slug: "text-size-app",
			content: Array.from({ length: 60 }, (_, index) => `<p>Paragraph ${index}. ${"The same words fill a few lines on a phone. ".repeat(4)}</p>`).join(""),
		});
		await login(page, reader);
		await openReader(page, { articleId, query: "?platform=android" });
		await page.evaluate(scrollToShareOf, { selector: `${CONTENT} p:nth-of-type(30)`, share: 0.5 });
		const toggle = await page.locator(MENU_TOGGLE).boundingBox();
		assert.ok(toggle, "the pinned toolbar must show the menu's button");
		await page.mouse.click(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2);
		await expect(page.locator(MENU)).toHaveAttribute("open", "");

		for (const size of ["largest", "small", "large"]) {
			const saved = page.waitForResponse((response) => response.url().includes("/text-size"));
			await page.locator(SELECT).selectOption(size);
			assert.equal((await saved).status(), 204, "the pick must be saved");
			await expect(page.locator("main")).toHaveClass(`reader reader--text-${size}`);
			await expect(page.locator(MENU)).toHaveAttribute("open", "");
			const share = await page.evaluate(shareAboveEdge, `${CONTENT} p:nth-of-type(30)`);
			expect(Math.abs(share - 0.5), `${size}: half of the paragraph must stay above the toolbar, measured ${share}`).toBeLessThan(0.02);
		}
	});
});

test.describe("Text size in the reader without JavaScript", () => {
	test.use({ javaScriptEnabled: false });

	test("Apply resizes the article", async ({ page }) => {
		const reader = await createReader(page, "text-size-no-script");
		const { articleId } = await seedArticle(page, { reader, slug: "text-size-no-script", content: ARTICLE });
		await login(page, reader);
		await openReader(page, { articleId });
		await openMenu(page);

		await page.locator(SELECT).selectOption("large");
		await page.locator("[data-test-text-size-apply]").click();

		await expect(page.locator("main.reader--text-large")).toHaveCount(1);
		await expect(page.locator(SELECT)).toHaveValue("large");
	});
});
