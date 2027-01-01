import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test, waitForBrandFonts } from "@packages/e2e-harness";
import { EXPERIMENT_COOKIE_NAME } from "../runtime/web/experiments/homepage-assignment";
import { HOMEPAGE_SPLIT } from "../runtime/web/experiments/homepage-split";
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { BASE_URL, createReader, login, openReader, type Reader, seedArticle } from "./reader-delete-fixture";
import { disableLocalTimeTick } from "./reader-failed-notice-visual.browser";

const ALL_READLIST = `${BASE_URL}/queue?queue=default`;
const CARDS = "[data-test-article-list] [data-test-article]";
const OPEN_FILTER_DRAWER = "[data-test-discovery-drawer]:popover-open";
const VOLATILE = [".newer-version-banner", "[data-test-extension-suggestion-banner]", "[data-test-changelog-banner]"];
const STATIC_ASSETS = join(__dirname, "..", "..", "static-assets");
const STATIC_ORIGIN = "https://static.test";
const SEEDED_TITLES = [
	"Field notes from the observatory",
	"A morning at the book bindery",
	"What the night train taught me",
];

test.use({ timezoneId: "UTC" });

async function settle(page: Page): Promise<void> {
	await waitForBrandFonts(page, ["Inter"]);
	await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE, times: SEEDED_TITLES.map(() => "2 days ago") });
	await page.locator("[data-test-nav-user-name]").evaluateAll((names) => {
		for (const name of names) name.textContent = "Reader";
	});
	await page.locator(".footer__copyright").evaluateAll((lines) => {
		for (const line of lines) line.innerHTML = line.innerHTML.replace(/\d{4}/, "2026");
	});
	await page.mouse.move(0, 0);
}

async function serveStaticAssets(page: Page): Promise<void> {
	await page.route(`${STATIC_ORIGIN}/**`, (route) => {
		const file = join(STATIC_ASSETS, new URL(route.request().url()).pathname);
		return existsSync(file) ? route.fulfill({ path: file }) : route.abort();
	});
}

async function videosStill(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const posters = [...document.querySelectorAll("video[poster]")].map((video) => {
			if (!(video instanceof HTMLVideoElement)) throw new Error("a poster belongs to a video");
			const image = new Image();
			image.src = video.poster;
			return image.decode();
		});
		await Promise.all(posters);
		for (const video of document.querySelectorAll("video")) video.controls = false;
	});
}

async function expectTabletPage(page: Page, input: { name: string; fullPage: boolean }): Promise<void> {
	assert.equal(await page.evaluate(pageOverflowsSideways), false, `${input.name} must not scroll sideways on the tablet`);
	await expect(page).toHaveScreenshot(`${input.name}.png`, { fullPage: input.fullPage });
}

async function openPublicPage(page: Page, input: { path: string; bodyClass: string }): Promise<void> {
	await page.context().addCookies([{
		name: EXPERIMENT_COOKIE_NAME,
		value: `${HOMEPAGE_SPLIT.campaign}:${HOMEPAGE_SPLIT.epoch}:${HOMEPAGE_SPLIT.variants[0].slug}`,
		url: BASE_URL,
	}]);
	await serveStaticAssets(page);
	await page.goto(`${BASE_URL}${input.path}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(`body.${input.bodyClass}`);
	await videosStill(page);
	await settle(page);
}

async function signedInReader(page: Page, slug: string): Promise<{ reader: Reader; articleId: string }> {
	await page.addInitScript(disableLocalTimeTick);
	const reader = await createReader(page, `tablet-${slug}`);
	const articles = [];
	for (const [index, title] of SEEDED_TITLES.entries()) {
		articles.push(await seedArticle(page, { reader, slug: `tablet-${slug}-${index}`, title }));
	}
	await login(page, reader);
	return { reader, articleId: articles[0].articleId };
}

async function openAllReadlist(page: Page): Promise<void> {
	await page.goto(ALL_READLIST, { waitUntil: "domcontentloaded" });
	await expect(page.locator(CARDS)).toHaveCount(SEEDED_TITLES.length);
	await settle(page);
}

for (const [name, path, bodyClass] of [
	["home", "/", "page-home"],
	["login", "/login", "page-login"],
	["signup", "/signup", "page-signup"],
	["install", "/install", "page-install"],
	["import", "/import", "page-import"],
] as const) {
	test(`the ${name} page fits the Android tablet`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openPublicPage(page, { path, bodyClass });
		await expectTabletPage(page, { name: `${name}-light`, fullPage: true });
	});
}

for (const theme of ["light", "dark"] as const) {
	test(`the "All" readlist fits the Android tablet in ${theme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: theme });
		await signedInReader(page, `readlist-${theme}`);
		await openAllReadlist(page);
		await expectTabletPage(page, { name: `readlist-all-${theme}`, fullPage: true });
	});

	test(`the reader fits the Android tablet in ${theme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme: theme });
		const { articleId } = await signedInReader(page, `reader-${theme}`);
		await openReader(page, { articleId });
		await expect(page.locator("[data-test-reader-slot]")).toBeVisible();
		await settle(page);
		await expectTabletPage(page, { name: `reader-${theme}`, fullPage: true });
	});
}

test("the readlist filters sheet fits the Android tablet", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "light" });
	await signedInReader(page, "filters");
	await openAllReadlist(page);
	await page.locator('[data-test-action="open-discovery-filters"]').click();
	await expect(page.locator(OPEN_FILTER_DRAWER)).toBeVisible();
	await settle(page);
	await expectTabletPage(page, { name: "readlist-filters-light", fullPage: false });
});

test("the account page fits the Android tablet", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "light" });
	await signedInReader(page, "account");
	await page.goto(`${BASE_URL}/account`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector("body.page-account");
	await settle(page);
	await expectTabletPage(page, { name: "account-light", fullPage: true });
});
