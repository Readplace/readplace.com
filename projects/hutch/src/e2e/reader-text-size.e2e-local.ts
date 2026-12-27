import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import type { TextSize } from "@packages/domain/user";
import { sidewaysOverflowOf } from "./article-text-scale.browser";
import { BASE_URL, createReader, login, openReader, seedArticle } from "./reader-delete-fixture";
import { textMetricsOf } from "./reader-text-size.browser";

const CONTENT = "[data-test-reader-content]";
const TITLE = ".article-body__title";
const TABLE = `${CONTENT} table[data-reader-fits]`;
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
});
