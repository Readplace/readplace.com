import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { MACOS_CHROME_USER_AGENT } from "./user-agents";
import { trialEndShowingTiles } from "./trial-countdown-seed";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const { t } = translator(hutchReadlist, DEFAULT_LOCALE);
const PASSWORD = "Sup3r-Secret-Pw!";
const CONTENT_FETCHED_AT = "2026-04-27T08:00:00.000Z";
const SETTLE_MS = 45000;

const PLANS_PAGE = "body.page-plans [data-test-plans-page]";

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });

test.describe("The readlist is whole without client JavaScript", () => {
	test.use({
		timezoneId: "UTC",
		viewport: { width: 758, height: 1024 },
		javaScriptEnabled: false,
		userAgent: MACOS_CHROME_USER_AGENT,
	});

	async function seedArticle(page: Page, stamp: string): Promise<string> {
		const email = `readlist-no-js-${stamp}@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the owner");
		const { userId } = CreatedUser.parse(await created.json());

		const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
			data: {
				url: `https://example.com/queue-no-js-${stamp}`,
				title: "A saved article",
				content: "<p>Seeded so the listing renders a card.</p>",
				contentFetchedAt: CONTENT_FETCHED_AT,
				savedByUserId: userId,
			},
		});
		assert.equal(seeded.status(), 201, "the seed endpoint must create the saved article");
		return email;
	}

	async function seedManyArticles(page: Page, stamp: string, count: number): Promise<string> {
		const email = `readlist-no-js-${stamp}@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the owner");
		const { userId } = CreatedUser.parse(await created.json());
		for (let index = 0; index < count; index += 1) {
			const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
				data: {
					url: `https://example.com/queue-no-js-${stamp}-${index}`,
					title: `A saved article numbered ${index}`,
					content: "<p>Seeded so the listing spans more than one page.</p>",
					contentFetchedAt: CONTENT_FETCHED_AT,
					savedByUserId: userId,
				},
			});
			assert.equal(seeded.status(), 201, "the seed endpoint must create the saved article");
		}
		return email;
	}

	async function loginAs(page: Page, email: string): Promise<void> {
		await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
		await page.locator("#email").fill(email);
		await page.locator("#password").fill(PASSWORD);
		await page.locator('[data-test-form="login"] button[type="submit"]').click();
		await page.waitForSelector("body.page-readlist");
	}

	test.describe("Smart Readlist setup on a phone", () => {
		test.use({
			userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1",
			viewport: { width: 390, height: 844 },
		});

		test("creates, makes smart and files the first article using the keyboard", async ({ page }, testInfo) => {
			const email = await seedArticle(page, `smart-${testInfo.workerIndex}-${Date.now()}`);
			await loginAs(page, email);
			const step = page.locator('[data-test-onboarding-step="create-smart-readlist"]');
			const openStep = async () => {
				await page.locator(".setup-guide__progress").press("Enter");
				await step.locator(".setup-guide__summary").press("Enter");
			};
			await openStep();
			await step.locator(".setup-guide__actions summary").press("Enter");
			const name = step.getByLabel("Readlist name");
			await name.fill("Ideas");
			const createRequest = page.waitForRequest((req) => req.method() === "POST" && new URL(req.url()).pathname === "/queue/queues");
			await name.press("Enter");
			expect(new URL((await createRequest).url()).searchParams.get("utm_content")).toBe("create-readlist");
			await expect(page).toHaveURL(/queue=.+/);
			const slug = new URL(page.url()).searchParams.get("queue");
			assert(slug);

			await openStep();
			await step.getByRole("button", { name: "Set preferences" }).press("Enter");
			await expect(page).toHaveURL(/#readlist-smart$/);
			expect(new URL(page.url()).searchParams.get("utm_content")).toBe("set-preferences");
			const smart = page.locator("#readlist-smart");
			await expect(smart).toBeInViewport();
			await smart.getByRole("checkbox", { name: t("readlistSmart.convert.title"), exact: true }).check();
			await Promise.all([
				page.waitForNavigation({ waitUntil: "domcontentloaded" }),
				smart.getByRole("button", { name: t("readlistSmart.toggle.apply"), exact: true }).press("Enter"),
			]);
			await expect(smart).toHaveAttribute("data-test-smart-filing", "draft", { timeout: SETTLE_MS });
			await smart.getByRole("textbox", { name: t("readlistSmart.convert.purposeLabel"), exact: true }).fill("Ideas worth reading again");
			await smart.getByRole("button", { name: "Make this a Smart Readlist" }).press("Enter");
			await expect(page.locator('[data-test-smart-filing="smart"]')).toBeVisible();
			await expect(page.locator("[data-test-readlist-purpose-text]")).toHaveText("Ideas worth reading again");

			await page.goto(`${BASE_URL}/queue?queue=${slug}`);
			await openStep();
			await step.getByRole("button", { name: "Open All" }).press("Enter");
			await page.locator("[data-test-article-title]").first().press("Enter");
			await page.locator("summary[data-test-readlists-trigger]").press("Enter");
			await page.locator(`button[data-test-assign-readlist="${slug}"]`).press("Enter");
			await expect(page.locator(`[data-test-readlist-tag="${slug}"]`).first()).toBeVisible();
			await page.goto(`${BASE_URL}/queue`);
			await openStep();
			await expect(step.locator("[data-test-onboarding-chip]")).toHaveText("1/10 articles saved to Smart Readlists");
			await step.getByRole("button", { name: "Open Smart Readlist" }).press("Enter");
			await expect(page).toHaveURL((url) => url.searchParams.get("queue") === slug);
		});
	});

	test("previews removal and restores the original page through the shared action menu", async ({ page }, testInfo) => {
		await loginAs(page, await seedArticle(page, `bulk-${testInfo.workerIndex}-${Date.now()}`));
		await page.locator('[data-test-action="open-discovery-filters"]').press("Enter");
		const filters = page.locator("[data-test-discovery-drawer]");
		await filters.locator('input[value="week"]').press("Space");
		await filters.locator('[data-test-action="close-discovery-filters"]').press("Enter");
		await expect(page.locator("#readlist-filter-button")).toBeFocused();
		await page.locator("#readlist-filter-button").press("Enter");
		await expect(filters.locator('input[value="week"]')).not.toBeChecked();
		await filters.locator('input[value="month"]').press("Space");
		await filters.locator('[data-test-action="apply-discovery-filters"]').press("Enter");
		await expect(page.locator("#readlist-applied")).toBeFocused();
		const bulkAction = page.locator(".readlist__manage > summary");
		await expect(bulkAction).toHaveText("Bulk Action");
		await bulkAction.press("Enter");
		const toggle = page.locator("form[action*='/manage/preview'] summary.menu__toggle");
		await toggle.focus();
		await toggle.press("Enter");
		await page.getByRole("button", { name: "Remove from “All”" }).press("Enter");
		await expect(page.getByText("Ready to confirm", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Remove from “All”", exact: true }).press("Enter");
		await expect(page.getByText("Finished", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Restore removed articles" }).press("Enter");
		await expect(page.getByText("Restore finished", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: "Back to All" }).press("Enter");
		await expect(page.locator("[data-test-article-title]")).toHaveText("A saved article");
		await page.locator('[data-test-action="clear-discovery-filters"]').press("Enter");
		await expect(page.locator("#readlist-filter-button")).toBeFocused();
	});

	test("reading an article and marking it read work as plain form submits", async ({
		page,
	}, testInfo) => {
		const email = await seedArticle(
			page,
			`${testInfo.workerIndex}-${Date.now()}-flow`,
		);
		await loginAs(page, email);

		const readerHref = await page
			.locator("[data-test-article-title]")
			.first()
			.getAttribute("href");
		assert(readerHref, "a saved card must link to its own reader");
		const readerUrl = new URL(readerHref, BASE_URL);
		await page.goto(readerUrl.toString(), { waitUntil: "domcontentloaded" });
		await expect(page.locator("[data-test-reader-content]")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("#reader-downloads-slot")).toHaveClass(
			"article-body__downloads-slot article-body__downloads-slot--visible",
		);

		// Server-rendered on the first navigation and reachable with no click:
		// the collapse from a <details> disclosure to a direct link is what this
		// asserts, on the one page that runs with scripting disabled.
		const epubHref = await page.locator('[data-test-download="epub"]').getAttribute("href");
		assert(epubHref, "a ready reader must offer an EPUB download link");
		const epubResponse = await page.request.get(new URL(epubHref, BASE_URL).toString());
		assert.equal(epubResponse.status(), 200, "the EPUB download must serve a file with no script");
		assert.ok(
			(epubResponse.headers()["content-type"] ?? "").includes("application/epub+zip"),
			"the EPUB download must be served as application/epub+zip",
		);

		await page.locator('[data-test-mark-read-form] button[type="submit"]').click();
		await page.waitForSelector("body.page-readlist");
		await expect(page.locator("[data-test-article]")).toHaveCount(0, { timeout: SETTLE_MS });

		await page.goto(`${BASE_URL}/queue?tab=done`, { waitUntil: "domcontentloaded" });
		await expect(page.locator('[data-test-action="mark-unread"]')).toHaveCount(1, {
			timeout: SETTLE_MS,
		});
	});

	test("sets Home with the keyboard from the phone switcher", async ({ page }, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-home`);
		await loginAs(page, email);
		const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label: "Weekend" } });
		const slug = new URL(created.url()).searchParams.get("queue");
		assert(slug, "creating Weekend must return its readlist URL");

		await page.goto(`${BASE_URL}/queue?queue=default`, { waitUntil: "domcontentloaded" });
		await page.locator('[data-test-action="readlist-switcher"]').press("Enter");
		const options = page.locator(`[data-test-readlist-menu="${slug}"]`);
		await options.locator('[data-test-action="readlist-menu"]').press("Enter");
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			options.getByRole("button", { name: "Set as home readlist" }).press("Enter"),
		]);

		await expect(page.locator(`[data-test-readlist="${slug}"]`)).toHaveAttribute("aria-current", "page");
		await expect(page.locator("#status-toast [data-test-toast-message]")).toHaveText("Weekend is now your home readlist.");

		await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
		await expect(page.locator(`[data-test-readlist="${slug}"]`)).toHaveAttribute("aria-current", "page");
	});

	test("a status toast's Undo works as a plain form submit", async ({ page }, testInfo) => {
		const email = await seedArticle(
			page,
			`${testInfo.workerIndex}-${Date.now()}-undo`,
		);
		await loginAs(page, email);

		const readerHref = await page.locator("[data-test-article-title]").first().getAttribute("href");
		assert(readerHref, "a saved card must link to its own reader");
		await page.goto(new URL(readerHref, BASE_URL).toString(), { waitUntil: "domcontentloaded" });
		await expect(page.locator("[data-test-reader-content]")).toBeVisible({ timeout: SETTLE_MS });

		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			page.locator('[data-test-mark-read-form] button[type="submit"]').click(),
		]);
		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("[data-test-toast]")).toBeVisible();

		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			page.locator("[data-test-toast-action]").click(),
		]);
		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("[data-test-article]")).toHaveCount(1, { timeout: SETTLE_MS });

		await page.goto(`${BASE_URL}/queue?tab=done`, { waitUntil: "domcontentloaded" });
		await expect(page.locator('[data-test-action="mark-unread"]')).toHaveCount(0, {
			timeout: SETTLE_MS,
		});
	});

	test("moving an article works as plain form submits", async ({ page }, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-move`);
		await loginAs(page, email);
		const articleId = await page.locator("[data-test-article]").first().getAttribute("data-test-article");
		assert(articleId, "the seeded article must be listed");
		const slugs: string[] = [];
		for (const label of ["Weekend", "Finance"]) {
			const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label } });
			assert.equal(created.status(), 200, "a readlist under the cap must be created and landed on");
			const slug = new URL(created.url()).searchParams.get("queue");
			assert(slug, "creating a readlist must land the reader on it");
			slugs.push(slug);
		}
		const [weekend, finance] = slugs;
		const filed = await page.request.post(`${BASE_URL}/queue/${articleId}/assign`, {
			form: { queue: weekend, returnTo: "/queue" },
		});
		assert.equal(filed.status(), 200, "filing the article into a readlist must land back on the listing");

		await page.goto(`${BASE_URL}/queue?queue=${weekend}`, { waitUntil: "domcontentloaded" });
		await page.locator(`[data-test-article="${articleId}"] [data-test-action="article-menu"]`).click();
		await page.locator(`[data-test-article="${articleId}"] [data-test-action="move"]`).click();
		const dialog = page.locator(`#readlist-move-${articleId}`);
		await expect(dialog).toBeVisible();
		await dialog.locator(`input[name="to"][value="${finance}"]`).check();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			dialog.locator('[data-test-action="move-confirm"]').click(),
		]);

		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("[data-test-toast-message]")).toHaveText("Moved to Finance");
		await expect(page.locator("[data-test-article]")).toHaveCount(0);
		await page.goto(`${BASE_URL}/queue?queue=${finance}`, { waitUntil: "domcontentloaded" });
		await expect(page.locator(`[data-test-article="${articleId}"]`)).toHaveCount(1, { timeout: SETTLE_MS });
	});

	test("filing from the reader's picker works as plain form submits and confirms with a toast", async ({
		page,
	}, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-filing`);
		await loginAs(page, email);
		const readerHref = await page.locator("[data-test-article-title]").first().getAttribute("href");
		assert(readerHref, "a saved card must link to its own reader");
		const readerUrl = new URL(readerHref, BASE_URL).toString();
		const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label: "Weekend" } });
		assert.equal(created.status(), 200, "a readlist under the cap must be created and landed on");
		const weekend = new URL(created.url()).searchParams.get("queue");
		assert(weekend, "creating a readlist must land the reader on it");

		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await expect(page.locator("[data-test-reader-content]")).toBeVisible({ timeout: SETTLE_MS });
		await page.locator("summary[data-test-readlists-trigger]").click();
		await page.locator('[data-test-action="readlist-create-open"]').click();
		const dialog = page.locator('[data-test-confirm-popover="readlist-create"]');
		await expect(dialog).toBeVisible();
		await dialog.locator('input[name="label"]').fill("Deep Work");
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			dialog.locator('[data-test-action="readlist-create-save"]').click(),
		]);

		await expect(page.locator("body.page-reader")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("#status-toast [data-test-toast-message]")).toHaveText("Added to Deep Work");
		await expect(page.locator("#article-header [data-test-readlist-tag]", { hasText: "Deep Work" })).toHaveCount(1);

		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.locator("summary[data-test-readlists-trigger]").click();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			page.locator(`button[data-test-assign-readlist="${weekend}"]`).click(),
		]);

		await expect(page.locator("body.page-reader")).toBeVisible({ timeout: SETTLE_MS });
		await expect(page.locator("#status-toast [data-test-toast-message]")).toHaveText("Added to Weekend");
		await expect(page.locator(`#article-header [data-test-readlist-tag="${weekend}"]`)).toHaveCount(1);
	});

	test("the reader offers the find-past-reads fallback at phone and desktop widths with no script", async ({
		page,
	}, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-past-reads`);
		await loginAs(page, email);
		const readerHref = await page.locator("[data-test-article-title]").first().getAttribute("href");
		assert(readerHref, "a saved card must link to its own reader");
		await page.goto(new URL(readerHref, BASE_URL).toString(), { waitUntil: "domcontentloaded" });
		await expect(page.locator("[data-test-reader-content]")).toBeVisible({ timeout: SETTLE_MS });
		const fallbacks = page.locator("form.past-reads__fallback button[type=\"submit\"]");

		await page.setViewportSize({ width: 390, height: 844 });
		await expect(fallbacks.filter({ visible: true })).toHaveCount(1);
		await expect(page.locator("form.past-reads__fallback--inline button[type=\"submit\"]")).toBeVisible();

		await page.setViewportSize({ width: 1280, height: 900 });
		await expect(fallbacks.filter({ visible: true })).toHaveCount(1);
		await expect(page.locator(".reading-layout__rail form.past-reads__fallback button[type=\"submit\"]")).toBeVisible();
	});

	test("the listing count keeps its noun and shows no bar when the total is deferred", async ({
		page,
	}, testInfo) => {
		const email = await seedManyArticles(page, `${testInfo.workerIndex}-${Date.now()}-count`, 21);
		await loginAs(page, email);

		const noun = page.locator("#readlist-count [data-test-listing-count-noun]");
		await expect(noun).toHaveText("Saved Articles", { timeout: SETTLE_MS });

		const number = page.locator("#readlist-count [data-test-listing-count-number]");
		await expect(number).toBeEmpty();
		const box = await number.boundingBox();
		if (box) {
			assert.ok(
				box.width < 1,
				`with scripting off the number slot must draw no skeleton bar, measured ${box.width}`,
			);
		}
	});

	test("a press on ten minutes to spare shows the answer with no script", async ({ page }, testInfo) => {
		const email = await seedManyArticles(page, `${testInfo.workerIndex}-${Date.now()}-minutes`, 3);
		await loginAs(page, email);

		await page.locator('[data-test-minutes-option="10"]').click();

		await expect(page.locator("[data-test-minutes-answer]")).toBeVisible({ timeout: SETTLE_MS });
	});

	test("the nav opens and signs the reader out with no script", async ({ page }, testInfo) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-nav`);
		await loginAs(page, email);

		const menu = page.locator("#nav-menu");
		await expect(menu).toBeHidden();

		await page.locator(".nav__toggle").click();
		await expect(menu).toBeVisible({ timeout: SETTLE_MS });

		await page.locator('[data-test-nav-item="logout"]').click();
		await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
		await expect(page.locator('[data-test-form="login"]')).toBeVisible({ timeout: SETTLE_MS });
	});

	test("a trialing reader picks a plan and posts it with scripts off", async ({ page }, testInfo) => {
		const email = `readlist-no-js-${testInfo.workerIndex}-${Date.now()}-plans@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the reader");
		const { userId } = CreatedUser.parse(await created.json());
		const trialing = await page.request.post(`${BASE_URL}/e2e/seed-subscription-state`, {
			data: { userId, state: "trialing", at: trialEndShowingTiles() },
		});
		assert.equal(trialing.status(), 201, "the subscription-state seed endpoint must answer 201");
		await loginAs(page, email);
		const panel = page.locator('[data-test-confirm-popover="subscribe-plans"]');

		await page.locator('[data-test-action="subscribe-plans-open"]').click();
		await expect(panel).toBeVisible();
		await panel.locator('input[name="plan"][value="monthly"]').check();
		const [subscribe] = await Promise.all([
			page.waitForRequest("**/account/subscribe?*"),
			panel.locator('[data-test-action="subscribe-plans-submit"]').click(),
		]);

		expect(subscribe.method()).toBe("POST");
		expect(new URL(subscribe.url()).search).toBe(
			"?utm_source=queue-banner&utm_medium=internal&utm_content=choose-plan",
		);
		expect(subscribe.postData()).toBe("plan=monthly");
	});

	test("a free-plan reader's Inbox lock is a link to the plans page, tracked per control", async ({ page }, testInfo) => {
		const email = `readlist-no-js-${testInfo.workerIndex}-${Date.now()}-locks@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the reader");
		const { userId } = CreatedUser.parse(await created.json());
		const free = await page.request.post(`${BASE_URL}/e2e/seed-subscription-state`, {
			data: { userId, state: "free" },
		});
		assert.equal(free.status(), 201, "the subscription-state seed endpoint must answer 201");
		await loginAs(page, email);

		for (const { key, search } of [
			{ key: "inbox", search: "?utm_source=header-nav&utm_medium=internal&utm_content=upgrade-inbox" },
		]) {
			await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
			const href = await page
				.locator(`[data-test-action="upgrade-fallback"][data-test-needs-upgrade="${key}"]`)
				.getAttribute("href");
			assert(href, `the ${key} lock must fall back to a link`);
			const destination = new URL(href, BASE_URL);
			expect(destination.search).toBe(search);

			await page.goto(destination.toString(), { waitUntil: "domcontentloaded" });
			await expect(page.locator(PLANS_PAGE)).toBeVisible();
		}
	});

	test("a purpose is added by ticking the toggle, edited from the card, put aside by unticking it and brought back by ticking it again, as plain form submits", async ({ page }, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-purpose`);
		await loginAs(page, email);
		const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label: "Weekend" } });
		assert.equal(created.status(), 200, "a readlist under the cap must be created and landed on");
		const slug = new URL(created.url()).searchParams.get("queue");
		assert(slug, "creating a readlist must land the reader on it");
		await page.goto(`${BASE_URL}/queue/queues/${slug}/preferences`, { waitUntil: "domcontentloaded" });
		const smart = page.locator("#readlist-smart");
		await expect(smart).toHaveAttribute("data-test-smart-filing", "regular");

		await smart.locator('[data-test-field="smart-toggle"]').check();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			smart.locator('[data-test-action="smart-toggle-apply"]').click(),
		]);
		await expect(smart).toHaveAttribute("data-test-smart-filing", "draft", { timeout: SETTLE_MS });
		await expect(page.locator("[data-test-readlist-inboxes]")).toHaveCount(0);
		await smart.getByRole("textbox", { name: t("readlistSmart.convert.purposeLabel"), exact: true }).fill("Essays on how teams ship software.");
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			smart.locator('[data-test-action="smart-convert"]').click(),
		]);
		await expect(smart).toHaveAttribute("data-test-smart-filing", "smart", { timeout: SETTLE_MS });
		const purposeText = page.locator("[data-test-readlist-purpose-text]");
		await expect(purposeText).toHaveText("Essays on how teams ship software.");

		await page.locator('[data-test-action="readlist-purpose-edit"]').click();
		const wizard = page.locator('[data-test-confirm-popover="readlist-preferences"]');
		await expect(wizard).toBeVisible();
		const field = wizard.locator('[data-test-field="purpose"]');
		await expect(field).toHaveValue("Essays on how teams ship software.");
		await field.fill("Essays on how small teams ship software.");
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			wizard.locator('[data-test-action="readlist-preferences-save"]').click(),
		]);
		await expect(purposeText).toHaveText("Essays on how small teams ship software.", { timeout: SETTLE_MS });
		await expect(smart).toHaveAttribute("data-test-smart-filing", "smart");

		await smart.locator('[data-test-field="smart-toggle"]').uncheck();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			smart.locator('[data-test-action="smart-toggle-apply"]').click(),
		]);
		await expect(smart).toHaveAttribute("data-test-smart-filing", "regular", { timeout: SETTLE_MS });
		await expect(smart.locator('[data-test-field="smart-toggle"]')).not.toBeChecked();
		await expect(page.locator("[data-test-readlist-purpose]")).toHaveCount(0);

		await smart.locator('[data-test-field="smart-toggle"]').check();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			smart.locator('[data-test-action="smart-toggle-apply"]').click(),
		]);
		await expect(smart).toHaveAttribute("data-test-smart-filing", "smart", { timeout: SETTLE_MS });
		await expect(smart.locator('[data-test-field="smart-toggle"]')).toBeChecked();
		await expect(purposeText).toHaveText("Essays on how small teams ship software.");
	});

	test("the readlist switcher opens, creates a readlist from the dialog as a plain form submit, and switches readlist with no script", async ({ page }, testInfo) => {
		const email = await seedArticle(page, `${testInfo.workerIndex}-${Date.now()}-switcher`);
		await loginAs(page, email);
		const switcher = page.locator("main [data-test-readlist-switcher]");
		const toggle = page.locator('main [data-test-action="readlist-switcher"]');

		await toggle.click();
		await expect(switcher).toHaveJSProperty("open", true);
		await page.locator('main [data-test-action="new-readlist"]').click();
		const dialog = page.locator('[data-test-confirm-popover="readlist-create"]');
		await expect(dialog).toBeVisible();
		await dialog.locator('input[name="label"]').fill("New Readlist");
		await dialog.locator('[data-test-action="readlist-create-save"]').click();
		await page.waitForSelector("body.page-readlist");
		await expect(toggle).toContainText("New Readlist", { timeout: SETTLE_MS });
		await expect(page.locator('main [data-test-readlist][aria-current="page"]')).toHaveText("New Readlist");
		await expect(switcher).toHaveJSProperty("open", false);

		await toggle.click();
		await page.locator('main [data-test-readlist="default"]').click();
		await expect(toggle).toContainText("All", { timeout: SETTLE_MS });
		await expect(switcher).toHaveJSProperty("open", false);
	});

	test("the search and the filter drawer work as plain forms with no script", async ({ page }, testInfo) => {
		const stamp = `${testInfo.workerIndex}-${Date.now()}-discovery`;
		const email = `readlist-no-js-${stamp}@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the owner");
		const { userId } = CreatedUser.parse(await created.json());
		const articles = {
			shortRead: { url: `https://example.com/deep-work-${stamp}`, title: "Deep work in practice", wordCount: 700 },
			longerRead: { url: `https://example.com/deep-sea-${stamp}`, title: "Deep sea field notes", wordCount: 1900 },
			unrelated: { url: `https://example.com/budgeting-${stamp}`, title: "Budgeting for a sabbatical", wordCount: 1900 },
		};
		for (const article of Object.values(articles)) {
			const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
				data: {
					...article,
					content: "<p>Seeded so the search and the filters have rows to narrow.</p>",
					contentFetchedAt: CONTENT_FETCHED_AT,
					savedByUserId: userId,
				},
			});
			assert.equal(seeded.status(), 201, "the seed endpoint must create the saved article");
		}
		await loginAs(page, email);
		const listedUrls = () =>
			page
				.locator("[data-test-article] [data-test-article-url]")
				.evaluateAll((links) => links.map((link) => link.getAttribute("href")).sort());
		await expect.poll(listedUrls).toEqual(Object.values(articles).map((article) => article.url).sort());

		const search = page.locator('[data-test-form="readlist-search"] input[name="q"]');
		await search.fill("deep");
		await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), search.press("Enter")]);
		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		expect(new URL(page.url()).searchParams.get("q")).toBe("deep");
		await expect(search).toHaveValue("deep");
		expect(await listedUrls()).toEqual([articles.longerRead.url, articles.shortRead.url].sort());

		await page.locator('[data-test-action="open-discovery-filters"]').click();
		const drawer = page.locator("[data-test-discovery-drawer]");
		await expect(drawer).toBeVisible();
		await drawer.locator('[data-test-discovery-option="time:5-10"]').click();
		await expect(drawer.locator('input[name="time"][value="5-10"]')).toBeChecked();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			drawer.locator('[data-test-action="apply-discovery-filters"]').click(),
		]);

		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		const applied = new URL(page.url()).searchParams;
		expect(applied.get("q")).toBe("deep");
		expect(applied.getAll("time")).toEqual(["5-10"]);
		expect(await listedUrls()).toEqual([articles.longerRead.url]);
		await expect(drawer).toBeHidden();

		await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
		await expect(page.locator('[data-test-action="open-discovery-filters"]')).toHaveClass(
			/\breadlist-discovery__filter--active\b/,
		);
		expect(await listedUrls()).toEqual([articles.longerRead.url, articles.unrelated.url].sort());

		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			page.locator('[data-test-action="clear-discovery-filters"]').click(),
		]);
		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		expect(new URL(page.url()).searchParams.getAll("time")).toEqual([]);
		expect(await listedUrls()).toEqual(Object.values(articles).map((article) => article.url).sort());
	});

	test("newsletter senders load as a page, tick and apply as plain forms with no script", async ({ page }, testInfo) => {
		const stamp = `${testInfo.workerIndex}-${Date.now()}-senders`;
		const email = `readlist-no-js-${stamp}@example.com`;
		const created = await page.request.post(`${BASE_URL}/e2e/users`, {
			data: { email, password: PASSWORD, verified: true },
		});
		assert.equal(created.status(), 201, "the e2e user fixture must create the owner");
		const { userId } = CreatedUser.parse(await created.json());
		const senders = ["briefing@morning-ledger.example", "digest@field-journal.example"];
		for (const [index, senderEmail] of senders.entries()) {
			const seeded = await page.request.post(`${BASE_URL}/e2e/seed-email-issue`, {
				data: {
					userId,
					receivedAtMessageId: `2026-07-0${index + 1}T09:00:00.000Z#<no-js-${index}-${stamp}@senders.test>`,
					senderEmail,
					subject: `Issue ${index + 1}`,
					content: "<p>Seeded so the reader has a newsletter sender.</p>",
					links: [{ url: `https://example.com/no-js-sender-${index}-${stamp}`, anchorText: "A story", status: "crawled" }],
				},
			});
			assert.equal(seeded.status(), 201, "the seed endpoint must save the email issue");
		}
		await loginAs(page, email);

		await page.locator('[data-test-action="open-discovery-filters"]').click();
		const drawer = page.locator("[data-test-discovery-drawer]");
		await expect(drawer).toBeVisible();
		await drawer.locator('[data-test-discovery-option="time:5-10"]').click();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			drawer.locator('[data-test-action="load-senders"]').click(),
		]);
		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		const panel = page.locator("#readlist-sender-choices");
		const listed = await panel.locator('input[name="sender"]').evaluateAll((inputs) => inputs.map((input) => input.getAttribute("value")));
		await expect(panel.locator('input[name="time"][value="5-10"]')).toBeChecked();
		await panel.locator(`[data-test-sender-choice="${senders[1]}"]`).click();
		await Promise.all([
			page.waitForNavigation({ waitUntil: "domcontentloaded" }),
			panel.locator('[data-test-action="apply-discovery-filters"]').click(),
		]);

		await expect(page.locator("body.page-readlist")).toBeVisible({ timeout: SETTLE_MS });
		const applied = new URL(page.url()).searchParams;
		expect(listed).toEqual(senders);
		expect([applied.get("source"), applied.getAll("sender"), applied.getAll("time")]).toEqual(["sender", [senders[1]], ["5-10"]]);
		await expect(page.locator("#readlist-applied")).toContainText(senders[1]);
	});
});
