import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import type { Page } from "@playwright/test";
import { fontSizesOf, scaleArticleText, sidewaysOverflowOf } from "./article-text-scale.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const CONTENT = "[data-test-reader-content]";
const SUMMARY = "[data-test-tldr]";
const TITLE = ".article-body__title";
const WIDTHS = [320, 390, 768, 1280];

const TABLE_WORDS = ["checksums1", "artefacts2", "platforms3", "toolchains", "megabytes5", "timestamps", "signatures", "validation"];
const WIDE_TABLE = [
	`<table><thead><tr>${TABLE_WORDS.map((word) => `<th>${word}</th>`).join("")}</tr></thead>`,
	`<tbody><tr>${TABLE_WORDS.map((word) => `<td>${word}</td>`).join("")}</tr></tbody></table>`,
].join("");

const ARTICLE = [
	"<p>The opening paragraph sets the size every other block is measured against.</p>",
	"<h1>First level</h1><h2>Second level</h2><h3>Third level</h3><h4>Fourth level</h4>",
	"<ul><li>One<ul><li>Two<ul><li>Three levels deep, with enough words to wrap on a phone.</li></ul></li></ul></li></ul>",
	`<pre><code>${"await renderArticle({ columnWidth: 648 }); ".repeat(4)}</code></pre>`,
	"<p>An inline <code>sample</code> sits in this sentence.</p>",
	'<figure><img src="https://cdn.example.com/text-scale.png" alt="A chart"><figcaption>What the chart shows.</figcaption></figure>',
	`<p>${"Donaudampfschifffahrt".repeat(6)}</p>`,
	WIDE_TABLE,
].join("");

const PROSE = `${CONTENT} p`;
const MEASURED = {
	text: PROSE,
	h4: `${CONTENT} h4`,
	table: `${CONTENT} table`,
	summaryHeading: ".tldr-disclosure__heading",
	summaryText: `${SUMMARY} .tldr-disclosure__text`,
	h3: `${CONTENT} h3`,
	h1: `${CONTENT} h1`,
	h2: `${CONTENT} h2`,
	title: TITLE,
	pre: `${CONTENT} pre`,
	caption: `${CONTENT} figcaption`,
	cellLabel: `${CONTENT} td::before`,
	preCode: `${CONTENT} pre code`,
	inlineCode: `${CONTENT} p code`,
};

interface Sizes {
	text: number;
	h3: number;
	heading: number;
	title: number;
	pre: number;
	preCode: number;
	inlineCode: number;
}

const SIZES_AT: ReadonlyMap<number, Sizes> = new Map([
	[0.875, { text: 14, h3: 15.75, heading: 17.5, title: 21, pre: 12.25, preCode: 12, inlineCode: 12.25 }],
	[1, { text: 16, h3: 18, heading: 20, title: 24, pre: 14, preCode: 12.25, inlineCode: 14 }],
	[1.25, { text: 20, h3: 22.5, heading: 25, title: 30, pre: 17.5, preCode: 15.31, inlineCode: 17.5 }],
	[1.5, { text: 24, h3: 27, heading: 30, title: 36, pre: 21, preCode: 18.38, inlineCode: 21 }],
	[2, { text: 32, h3: 32, heading: 34, title: 38, pre: 28, preCode: 24.5, inlineCode: 28 }],
]);

function expectedSizes(sizes: Sizes): Record<keyof typeof MEASURED, number> {
	return {
		text: sizes.text,
		h4: sizes.text,
		table: sizes.text,
		summaryHeading: sizes.text,
		summaryText: sizes.text,
		h3: sizes.h3,
		h1: sizes.heading,
		h2: sizes.heading,
		title: sizes.title,
		pre: sizes.pre,
		caption: sizes.pre,
		cellLabel: sizes.pre,
		preCode: sizes.preCode,
		inlineCode: sizes.inlineCode,
	};
}

async function openArticle(page: Page, slug: string): Promise<void> {
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/${slug}`,
			title: "How a Long Title Behaves When the Reader Asks for the Largest Text",
			content: ARTICLE,
			contentFetchedAt: "2026-07-10T09:14:00.000Z",
			generatedSummary: { summary: "A summary that opens in full under its heading.", excerpt: "A summary." },
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	await page.goto(`${BASE_URL}/view/example.com/${slug}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('[data-test-reader-slot][data-reader-status="ready"]');
	await page.locator(`${SUMMARY} summary`).click();
	await expect(page.locator(`${SUMMARY}[open]`)).toHaveCount(1);
	await expect(page.locator(`${CONTENT} table`)).toHaveCount(1);
	await expect(page.locator(`${CONTENT} table[data-reader-fits]`)).toHaveCount(0);
}

export function articleTextScaleSpec(engine: string): void {
	test.describe(`Article text scale in ${engine}`, () => {
		test("every article size follows the text scale", async ({ page }) => {
			await openArticle(page, `text-scale-sizes-${engine}`);
			const names = Object.keys(MEASURED);

			for (const [scale, sizes] of SIZES_AT) {
				await page.evaluate(scaleArticleText, scale);
				const measured = await page.evaluate(fontSizesOf, Object.values(MEASURED));
				const wanted = Object.values(expectedSizes(sizes));
				for (const [index, name] of names.entries()) {
					expect(measured[index], `${name} at a scale of ${scale}`).toBeCloseTo(wanted[index], 1);
				}
			}
		});

		test("no text scale makes the page scroll sideways", async ({ page }) => {
			await openArticle(page, `text-scale-overflow-${engine}`);
			const measured = ["html", TITLE, SUMMARY, CONTENT];

			for (const width of WIDTHS) {
				await page.setViewportSize({ width, height: 900 });
				for (const scale of SIZES_AT.keys()) {
					await page.evaluate(scaleArticleText, scale);
					expect(await page.evaluate(sidewaysOverflowOf, measured), `at ${width}px and a scale of ${scale}`).toEqual(
						measured.map((selector) => ({ selector, overflow: 0 })),
					);
				}
			}
		});
	});
}
