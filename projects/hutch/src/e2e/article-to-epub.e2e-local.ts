import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import {
	captureCheckpoint,
	expect,
	measuredBox,
	test,
	type VisualCheckpoint,
	waitForBrandFonts,
} from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { E2E_CHANGELOG_BANNER_HEADER } from "./changelog-banner-fixture";
import { fitViewportToPage } from "./fit-viewport-to-page";
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;

const HERO = '[data-test-section="lp-hero"]';
const HERO_LABEL = `${HERO} label[for^="lp-field-"]`;
const HERO_FIELD = `${HERO} input[data-test-lp-input]`;
const HERO_ACTION = "#lp-epub-action-hero";
const HERO_STATUS = "#lp-epub-status-hero";
const SAMPLE_ACTION = "#lp-epub-action-sample";
const SAMPLE_STATUS = "#lp-epub-status-sample";
const SAMPLE_LINK = `form:has(${SAMPLE_ACTION}) input[name="url"]`;
const CLOSE = '[data-test-section="lp-close"]';
const CLOSE_LABEL = `${CLOSE} label[for^="lp-close-field-"]`;
const CLOSE_FIELD = `${CLOSE} input[data-test-lp-input]`;
const CLOSE_ACTION = "#lp-epub-action-close";

const ARTICLE_BODY = "<p>Reading on e-ink is easier on the eyes than a backlit screen.</p>";
const CHANGELOG_BANNER = "[data-test-changelog-banner]";
const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	CHANGELOG_BANNER,
];
const IPHONE_15_SAFARI_FIRST_SCREEN = { width: 393, height: 659 };
const VARIANTS = [
	{ device: "desktop", viewport: { width: 1280, height: 900 }, theme: "light" },
	{ device: "phone", viewport: { width: 390, height: 844 }, theme: "light" },
] as const;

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

async function seedConvertingArticle(page: Page, url: string): Promise<void> {
	await seedCrawledArticle(page, { url, content: "" });
	await seedPendingCrawl(page, url);
}

async function openConverter(page: Page): Promise<void> {
	await page.goto(`${BASE_URL}/article-to-epub`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector("body.page-landing");
}

async function holdStatusAnswers(page: Page, input: { polls: boolean }): Promise<() => void> {
	let release: (() => void) | undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	assert.ok(release, "a promise executor runs synchronously, so its resolver must be captured");
	await page.route(
		(url) => url.pathname === "/view/epub-status" && url.searchParams.has("poll") === input.polls,
		async (route) => {
			await held;
			await route.continue();
		},
	);
	return release;
}

async function answerFirstRequestWith(page: Page, status: number): Promise<void> {
	await page.route(
		(url) => url.pathname === "/view/epub-status" && !url.searchParams.has("poll"),
		(route) => route.fulfill({ status, body: "" }),
	);
}

async function expectPressShown(page: Page, form: { action: string; status: string }): Promise<void> {
	await expect(page.locator(`${form.status}:not([hx-get]) [data-test-epub-status-message]`)).toHaveText("Reading the page…");
	await expect(page.locator(`button${form.action}[aria-disabled="true"]`)).toHaveText("Preparing EPUB…");
}

async function expectServerConverting(page: Page, form: { action: string; status: string }): Promise<void> {
	await expect(page.locator(`${form.status}[data-test-epub-status="pending"][hx-get]`)).toHaveCount(1);
	await expect(page.locator(`button${form.action}[aria-disabled="true"]`)).toHaveText("Preparing EPUB…");
}

async function expectReady(page: Page, form: { action: string; status: string }): Promise<void> {
	await expect(page.locator(`a${form.action}[data-test-cta="download-epub"]`)).toBeFocused({ timeout: 15_000 });
	await expect(page.locator(`${form.status}[data-test-epub-status="ready"]`)).toHaveCount(1);
}

async function expectConvertAtRest(page: Page): Promise<void> {
	await expect(page.locator(`${HERO_STATUS}[data-test-epub-status="idle"]:not([hx-get])`)).toBeEmpty();
	await expect(page.locator(`button${HERO_ACTION}[type="submit"]`)).toHaveText("Convert to EPUB");
}

async function expectUnanswered(page: Page): Promise<void> {
	await expect(page.locator(`${HERO_STATUS} [data-test-epub-status-message]`)).toHaveText(
		"Readplace didn't answer. Check your connection and try again.",
	);
	await expect(page.locator(`button${HERO_ACTION}[type="submit"]`)).toHaveText("Convert to EPUB");
}

const HERO_FORM = { action: HERO_ACTION, status: HERO_STATUS };
const SAMPLE_FORM = { action: SAMPLE_ACTION, status: SAMPLE_STATUS };

function converterCheckpoint(input: {
	name: string;
	target: string;
	topToBottom: readonly string[];
	settled: (page: Page) => Promise<void>;
}): VisualCheckpoint {
	return {
		name: input.name,
		target: input.target,
		capture: "element",
		pinnedText: [],
		settled: async (page) => {
			await input.settled(page);
			await page.mouse.move(0, 0);
			await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE_CHROME, times: [] });
		},
		geometry: async (page) => {
			assert.equal(await page.evaluate(pageOverflowsSideways), false, `${input.name}: the page must not scroll sideways`);
			const section = await measuredBox(page, input.target);
			let previousBottom = section.y;
			for (const selector of input.topToBottom) {
				const box = await measuredBox(page, selector);
				assert.ok(box.y >= previousBottom, `${input.name}: "${selector}" must sit below what precedes it`);
				assert.ok(
					box.x >= section.x && box.x + box.width <= section.x + section.width,
					`${input.name}: "${selector}" must sit inside its section`,
				);
				previousBottom = box.y + box.height;
			}
		},
	};
}

async function convertOffsetInHero(page: Page): Promise<{ x: number; y: number }> {
	const hero = await measuredBox(page, HERO);
	const action = await measuredBox(page, HERO_ACTION);
	return { x: Math.round(action.x - hero.x), y: Math.round(action.y - hero.y) };
}

test.describe("article-to-epub converter", () => {
	test("reads a pasted link on the page and turns Convert to EPUB into a focused download", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		await seedConvertingArticle(page, url);

		await page.goto(`${BASE_URL}/article-to-epub`, { waitUntil: "domcontentloaded" });
		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();

		await expect(page.locator(`${HERO_STATUS}[data-test-epub-status="pending"] [data-test-epub-status-message]`)).toHaveText(
			"Reading the page…",
		);
		await expect(page.locator(`button${HERO_ACTION}[aria-disabled="true"]`)).toHaveCount(1);
		await expect(page.locator("body.page-landing")).toHaveCount(1);

		await seedCrawledArticle(page, { url, content: ARTICLE_BODY });

		const download = page.locator(`a${HERO_ACTION}[data-test-cta="download-epub"]`);
		await expect(download).toBeFocused({ timeout: 15_000 });
		await expect(page.locator(`${HERO_STATUS}[data-test-epub-status="ready"]`)).toHaveCount(1);
		const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
		expect(file.suggestedFilename()).toMatch(/\.epub$/);
	});

	test("shows Reading the page as soon as Convert to EPUB is pressed, before the first answer", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		await seedCrawledArticle(page, { url, content: ARTICLE_BODY });
		await openConverter(page);
		const releaseFirstAnswer = await holdStatusAnswers(page, { polls: false });

		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();

		await expectPressShown(page, HERO_FORM);
		await expect(page.locator(HERO_ACTION)).toBeFocused();

		releaseFirstAnswer();
		await expectReady(page, HERO_FORM);
	});

	test("says Readplace didn't answer when the first request fails, and puts Convert to EPUB back", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		await seedCrawledArticle(page, { url, content: ARTICLE_BODY });
		await openConverter(page);
		await answerFirstRequestWith(page, 503);

		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();

		await expectUnanswered(page);
		await expect(page.locator(HERO_ACTION)).toBeFocused();
		await expect(page.locator(HERO_FIELD)).toHaveValue(url);

		await page.unrouteAll();
		await page.locator(HERO_ACTION).click();
		await expectReady(page, HERO_FORM);
	});

	test("puts Convert to EPUB back when the link is edited after the EPUB is ready, and after it while converting", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		const convertingUrl = `${url}-converting`;
		await seedCrawledArticle(page, { url, content: ARTICLE_BODY });
		await seedConvertingArticle(page, convertingUrl);
		await openConverter(page);

		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();
		await expectReady(page, HERO_FORM);

		await page.locator(HERO_FIELD).fill(convertingUrl);
		await expectConvertAtRest(page);
		await expect(page.locator(HERO_FIELD)).toHaveValue(convertingUrl);
		await expect(page.locator(HERO_FIELD)).toBeFocused();

		await page.locator(HERO_ACTION).click();
		await expectServerConverting(page, HERO_FORM);

		await page.locator(HERO_FIELD).fill(url);
		await expectConvertAtRest(page);
		await expect(page.locator(HERO_FIELD)).toHaveValue(url);

		await page.locator(HERO_ACTION).click();
		await expectReady(page, HERO_FORM);
	});

	test("asks once for a link submitted twice, and never for a link that was edited but not submitted", async ({ page }) => {
		const url = `https://example.com/e-ink-${randomBytes(6).toString("hex")}`;
		const editedUrl = `${url}2`;
		await seedCrawledArticle(page, { url, content: ARTICLE_BODY });
		await seedCrawledArticle(page, { url: editedUrl, content: ARTICLE_BODY });
		await openConverter(page);
		const askedLinks: (string | null)[] = [];
		page.on("request", (request) => {
			const asked = new URL(request.url());
			if (asked.pathname === "/view/epub-status") askedLinks.push(asked.searchParams.get("url"));
		});
		const releaseFirstAnswer = await holdStatusAnswers(page, { polls: false });

		await page.locator(HERO_FIELD).fill(url);
		await page.locator(HERO_ACTION).click();
		await expectPressShown(page, HERO_FORM);
		await page.locator(HERO_FIELD).press("Enter");
		await page.locator(HERO_FIELD).selectText();
		await page.locator(HERO_FIELD).press("ArrowRight");
		await page.locator(HERO_FIELD).pressSequentially("2");

		await expect(page.locator(HERO_FIELD)).toHaveValue(editedUrl);
		await expectConvertAtRest(page);
		assert.deepEqual(askedLinks, [url]);

		releaseFirstAnswer();
		await expectConvertAtRest(page);
		assert.deepEqual(askedLinks, [url]);

		await page.locator(HERO_ACTION).click();
		await expectReady(page, HERO_FORM);
		assert.deepEqual(askedLinks, [url, editedUrl]);
		const downloadHref = await page.locator(HERO_ACTION).getAttribute("href");
		assert.ok(downloadHref, "a ready conversion must link its download");
		assert.equal(new URL(downloadHref, BASE_URL).pathname, `/view/${editedUrl.replace("https://", "")}`);
	});
});

test.describe("article-to-epub first screen", () => {
	test("keeps Convert to EPUB and the sample on an iPhone's first screen while a changelog banner is announced", async ({ page }) => {
		await page.setViewportSize(IPHONE_15_SAFARI_FIRST_SCREEN);
		await page.setExtraHTTPHeaders({ [E2E_CHANGELOG_BANNER_HEADER]: "1" });
		await openConverter(page);
		await waitForBrandFonts(page, ["Inter"]);
		await expect(page.locator(`${CHANGELOG_BANNER}[hx-get]`)).toHaveCount(0);
		await page.evaluate(neutraliseVolatileChrome, {
			volatile: VOLATILE_CHROME.filter((selector) => selector !== CHANGELOG_BANNER),
			times: [],
		});

		for (const selector of [HERO_ACTION, SAMPLE_ACTION]) {
			const box = await measuredBox(page, selector);
			expect(box.y + box.height, `${selector} ends on the first screen`).toBeLessThanOrEqual(IPHONE_15_SAFARI_FIRST_SCREEN.height);
		}
	});
});

test.describe("article-to-epub sample", () => {
	test.describe.configure({ mode: "default" });

	test("converts the sample in its own place and leaves Convert to EPUB where it was", async ({ page }) => {
		const typed = "https://example.com/my-own-article";
		await openConverter(page);
		const sampleUrl = await page.locator(SAMPLE_LINK).inputValue();
		await seedConvertingArticle(page, sampleUrl);
		await waitForBrandFonts(page, ["Inter"]);
		await page.locator(HERO_FIELD).fill(typed);
		const convertBefore = await convertOffsetInHero(page);

		await page.locator(SAMPLE_ACTION).click();
		await expectServerConverting(page, SAMPLE_FORM);
		await expectConvertAtRest(page);

		await seedCrawledArticle(page, { url: sampleUrl, content: ARTICLE_BODY });
		await expectReady(page, SAMPLE_FORM);
		await expectConvertAtRest(page);
		await expect(page.locator(HERO_FIELD)).toHaveValue(typed);
		assert.deepEqual(await convertOffsetInHero(page), convertBefore, "a sample must not move Convert to EPUB");

		const [file] = await Promise.all([page.waitForEvent("download"), page.locator(SAMPLE_ACTION).click()]);
		expect(file.suggestedFilename()).toMatch(/\.epub$/);
	});

	for (const { device, viewport, theme } of VARIANTS) {
		test(`the sample converting and ready on ${device} (${theme})`, async ({ page }) => {
			await page.emulateMedia({ colorScheme: theme });
			await openConverter(page);
			await fitViewportToPage(page, viewport);
			const sampleUrl = await page.locator(SAMPLE_LINK).inputValue();
			await seedConvertingArticle(page, sampleUrl);
			const releasePolls = await holdStatusAnswers(page, { polls: true });
			const topToBottom = [HERO_LABEL, HERO_FIELD, SAMPLE_ACTION, SAMPLE_STATUS];

			await page.locator(SAMPLE_ACTION).click();
			await captureCheckpoint(page, converterCheckpoint({
				name: `article-to-epub-sample-converting-${device}-${theme}`,
				target: HERO,
				topToBottom,
				settled: (settling) => expectServerConverting(settling, SAMPLE_FORM),
			}));

			await seedCrawledArticle(page, { url: sampleUrl, content: ARTICLE_BODY });
			releasePolls();
			await captureCheckpoint(page, converterCheckpoint({
				name: `article-to-epub-sample-ready-${device}-${theme}`,
				target: HERO,
				topToBottom,
				settled: async (settling) => {
					await expectReady(settling, SAMPLE_FORM);
					await expectConvertAtRest(settling);
				},
			}));
		});
	}
});

test.describe("article-to-epub converter states", () => {
	for (const { device, viewport, theme } of VARIANTS) {
		test(`each state of the converter on ${device} (${theme})`, async ({ page }) => {
			const url = `https://example.com/e-ink-${device}-${theme}`;
			const editedUrl = `${url}-edited`;
			const atRest = [HERO_LABEL, HERO_FIELD, SAMPLE_ACTION];
			const withStatus = [HERO_LABEL, HERO_FIELD, HERO_STATUS, SAMPLE_ACTION];
			const captureHero = (state: { name: string; topToBottom: readonly string[]; settled: (page: Page) => Promise<void> }) =>
				captureCheckpoint(page, converterCheckpoint({
					name: `article-to-epub-hero-${state.name}-${device}-${theme}`,
					target: HERO,
					topToBottom: state.topToBottom,
					settled: state.settled,
				}));
			await seedConvertingArticle(page, url);
			await page.emulateMedia({ colorScheme: theme });
			await openConverter(page);
			await fitViewportToPage(page, viewport);

			await captureHero({ name: "rest", topToBottom: atRest, settled: expectConvertAtRest });
			await captureCheckpoint(page, converterCheckpoint({
				name: `article-to-epub-close-rest-${device}-${theme}`,
				target: CLOSE,
				topToBottom: [CLOSE_LABEL, CLOSE_FIELD],
				settled: (settling) => expect(settling.locator(CLOSE_ACTION)).toHaveText("Convert to EPUB"),
			}));

			await page.locator(HERO_FIELD).fill(url);
			await captureHero({
				name: "typed",
				topToBottom: atRest,
				settled: (settling) => expect(settling.locator(HERO_FIELD)).toBeFocused(),
			});

			const releaseFirstAnswer = await holdStatusAnswers(page, { polls: false });
			const releasePolls = await holdStatusAnswers(page, { polls: true });
			await page.locator(HERO_ACTION).click();
			await captureHero({
				name: "pressed",
				topToBottom: withStatus,
				settled: (settling) => expectPressShown(settling, HERO_FORM),
			});

			releaseFirstAnswer();
			await captureHero({
				name: "converting",
				topToBottom: withStatus,
				settled: (settling) => expectServerConverting(settling, HERO_FORM),
			});

			await seedCrawledArticle(page, { url, content: ARTICLE_BODY });
			releasePolls();
			await captureHero({
				name: "ready",
				topToBottom: withStatus,
				settled: (settling) => expectReady(settling, HERO_FORM),
			});

			await page.locator(HERO_FIELD).fill(editedUrl);
			await captureHero({
				name: "edited",
				topToBottom: atRest,
				settled: async (settling) => {
					await expectConvertAtRest(settling);
					await expect(settling.locator(HERO_FIELD)).toHaveValue(editedUrl);
				},
			});

			await answerFirstRequestWith(page, 503);
			await page.locator(HERO_ACTION).click();
			await captureHero({ name: "failed", topToBottom: withStatus, settled: expectUnanswered });
		});
	}
});
