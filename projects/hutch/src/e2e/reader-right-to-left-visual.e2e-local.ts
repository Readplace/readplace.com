import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { captureCheckpoint, test, type VisualCheckpoint } from "@packages/e2e-harness";

const E2E_PORT = process.env.E2E_PORT;
assert(E2E_PORT, "E2E_PORT must be set by the Playwright webServer config");
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

const ARTICLE_URL = "https://example.com/reader-right-to-left";
const CANONICAL_PATH = "example.com/reader-right-to-left";
const ARTICLE_CARD = "[data-test-article-card]";
const READER_TITLE = "[data-test-reader-title]";
const READER_CONTENT = "[data-test-reader-content]";
const LONG_FORMULA_TERMS = Array.from({ length: 14 }, (_, index) => `<mi>a</mi><mn>${index}</mn><mo>+</mo>`).join("");
const ARTICLE_BODY = [
	"<p>هذه فقرة تجريبية مكتوبة بالعربية، وتنتهي بعلامة ترقيم.</p>",
	"<blockquote><p>اقتباس قصير من النص.</p></blockquote>",
	"<ul><li>البند الأول</li><li>البند الثاني</li></ul>",
	"<table><thead><tr><th>الاسم</th><th>القيمة</th></tr></thead><tbody><tr><td>العرض</td><td>390</td></tr></tbody></table>",
	"<pre><code>const total = items.length;</code></pre>",
	"<p>استخدم الأمر <code>run()</code> ثم أعد المحاولة.</p>",
	"<p><math><mi>x</mi><mo>=</mo><mn>2</mn></math></p>",
	`<p>معادلة طويلة: <math><mi>S</mi><mo>=</mo>${LONG_FORMULA_TERMS}<mi>z</mi></math></p>`,
].join("");

async function openRightToLeftArticle(page: Page): Promise<void> {
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: ARTICLE_URL,
			title: "كيف تعمل القراءة لاحقًا",
			content: ARTICLE_BODY,
			contentFetchedAt: "2026-04-27T08:00:00.000Z",
			generatedSummary: {
				summary: "A short sample article for the right-to-left reader.",
				excerpt: "A short sample article.",
			},
		},
	});
	assert.equal(seeded.status(), 201, "seed endpoint must create the crawled article");
	await page.goto(`${BASE_URL}/view/${CANONICAL_PATH}`, { waitUntil: "domcontentloaded" });
}

async function articleSettled(page: Page): Promise<void> {
	await page.waitForSelector('[data-test-reader-slot][data-reader-status="ready"]');
	await page.waitForSelector('[data-test-reader-summary][data-summary-status="ready"]');
	await page.evaluate(() => {
		document.querySelector(".offline-banner")?.remove();
		document.querySelector(".newer-version-banner")?.remove();
		document.querySelector("[data-test-view-cta]")?.remove();
	});
}

async function computedStyleOf(input: { page: Page; selector: string }) {
	return input.page.locator(input.selector).first().evaluate((element) => {
		const style = getComputedStyle(element);
		return {
			direction: style.direction,
			textAlign: style.textAlign,
			borderRightWidth: style.borderRightWidth,
			borderLeftWidth: style.borderLeftWidth,
			paddingRight: style.paddingRight,
			paddingLeft: style.paddingLeft,
			borderTopRightRadius: style.borderTopRightRadius,
			borderTopLeftRadius: style.borderTopLeftRadius,
		};
	});
}

async function longFormulaCutOff(input: { page: Page; scroller: string }) {
	return input.page.locator(input.scroller).evaluate((content) => {
		const terms = Array.from(content.querySelectorAll("p:last-child > math > *"));
		const column = content.getBoundingClientRect();
		const end = Math.max(...terms.map((term) => term.getBoundingClientRect().right));
		content.scrollLeft = -content.scrollWidth;
		const start = Math.min(...terms.map((term) => term.getBoundingClientRect().left));
		content.scrollLeft = 0;
		return {
			start: Math.max(0, Math.round(column.left - start)),
			end: Math.max(0, Math.round(end - column.right)),
		};
	});
}

async function pageScrollsSideways(page: Page): Promise<boolean> {
	return page.evaluate(() => document.documentElement.scrollWidth !== document.documentElement.clientWidth);
}

async function assertRightToLeftLayout(page: Page): Promise<void> {
	for (const selector of [READER_TITLE, READER_CONTENT]) {
		const { direction } = await computedStyleOf({ page, selector });
		assert.equal(direction, "rtl", `${selector} must take its direction from its Arabic text`);
	}
	const quote = await computedStyleOf({ page, selector: `${READER_CONTENT} blockquote` });
	assert.deepEqual(
		[quote.borderRightWidth, quote.borderLeftWidth, quote.paddingRight, quote.paddingLeft],
		["3px", "0px", "20px", "0px"],
		"a quote draws its bar and indent on the right only",
	);
	const list = await computedStyleOf({ page, selector: `${READER_CONTENT} ul` });
	assert.deepEqual([list.paddingRight, list.paddingLeft], ["24px", "0px"], "a list is indented on the right only");
	const cell = await computedStyleOf({ page, selector: `${READER_CONTENT} td` });
	assert.equal(cell.textAlign, "start", "table text starts from the side its text starts on");
	const firstHeading = await computedStyleOf({ page, selector: `${READER_CONTENT} th:first-child` });
	const lastHeading = await computedStyleOf({ page, selector: `${READER_CONTENT} th:last-child` });
	assert.deepEqual(
		[firstHeading.borderTopLeftRadius, lastHeading.borderTopRightRadius],
		["0px", "0px"],
		"a table's headings round no corner between them",
	);
	for (const selector of ["pre", "p > code", "math"]) {
		const { direction } = await computedStyleOf({ page, selector: `${READER_CONTENT} ${selector}` });
		assert.equal(direction, "ltr", `${selector} must stay left to right`);
	}
	assert.deepEqual(
		await longFormulaCutOff({ page, scroller: READER_CONTENT }),
		{ start: 0, end: 0 },
		"a formula wider than the text can be scrolled from its end to its start",
	);
	assert.equal(await pageScrollsSideways(page), false, "a right-to-left article must fit the page's width");
}

function checkpoint(name: string): VisualCheckpoint {
	return {
		name,
		settled: articleSettled,
		geometry: assertRightToLeftLayout,
		target: ARTICLE_CARD,
		capture: "element",
		pinnedText: [],
	};
}

const DESKTOP_LIGHT = checkpoint("reader-right-to-left-desktop-light");
const DESKTOP_DARK = checkpoint("reader-right-to-left-desktop-dark");
const PHONE_LIGHT = checkpoint("reader-right-to-left-phone-light");
const PHONE_DARK = checkpoint("reader-right-to-left-phone-dark");

test.describe("Reader lays out an Arabic article right to left", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 1280, height: 900 } });

	test("starts the title and body from the right edge (light)", async ({ page }) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openRightToLeftArticle(page);
		await captureCheckpoint(page, DESKTOP_LIGHT);
	});

	test("starts the title and body from the right edge (dark)", async ({ page }) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openRightToLeftArticle(page);
		await captureCheckpoint(page, DESKTOP_DARK);
	});
});

test.describe("Reader lays out an Arabic article right to left on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: { width: 390, height: 844 } });

	test("starts the title and body from the right edge (light)", async ({ page }) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openRightToLeftArticle(page);
		await captureCheckpoint(page, PHONE_LIGHT);
	});

	test("starts the title and body from the right edge (dark)", async ({ page }) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openRightToLeftArticle(page);
		await captureCheckpoint(page, PHONE_DARK);
	});

	test("keeps all of a wide formula within reach in a section of a book", async ({ page }) => {
		await openRightToLeftArticle(page);
		await articleSettled(page);
		await page.locator(READER_CONTENT).evaluate((content) => {
			const section = document.createElement("div");
			section.dataset.bookPage = "1";
			section.dir = "auto";
			section.append(...content.childNodes);
			content.append(section);
		});
		assert.deepEqual(
			await longFormulaCutOff({ page, scroller: `${READER_CONTENT} > [data-book-page]` }),
			{ start: 0, end: 0 },
			"a book section scrolls its own formula from end to start",
		);
		assert.equal(await pageScrollsSideways(page), false, "a right-to-left book section must fit the page's width");
	});
});
