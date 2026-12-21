import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { selectPassage } from "./highlight-a-passage.browser";
import { jumpFromWhereItSits } from "./highlight-jump-geometry";
import { htmxIsLive } from "./readlist-reader-skeleton.browser";
import { recordScrollAfterSwap } from "./readlist-scroll-stability.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const CONTENT_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const DESKTOP = { width: 1280, height: 900 };
const SHORT_DESKTOP = { width: 1280, height: 500 };
const SETTLE_MS = 45000;

const CONTENT = "[data-test-reader-content]";
const READY_SLOT = '[data-test-reader-slot][data-reader-status="ready"]';
const TOOLBAR = "[data-test-highlight-toolbar]";
const HIGHLIGHT_BUTTON = '[data-test-action="highlight"]';
const CREATE_FORM = "[data-test-highlight-create-form]";
const MARK = `${CONTENT} mark.article-highlight`;
const RAIL = "[data-test-reader-rail]";
const RAIL_ROW = "[data-test-highlight-row]";
const JUMP = '[data-test-action="highlight-jump"]';
const COPY = '[data-test-action="highlight-copy"]';
const DELETE = '[data-test-action="highlight-delete"]';
const TOP = "[data-test-reader-top]";
const MAIN = ".reading-layout__main";
const HIGHLIGHT_STATUS = "[data-test-highlight-status]";
const SCROLL_STAMP = "data-test-scroll-after-swap";
const CARD_TITLE = "[data-test-article-title]";
const PENDING_CARD = '[data-card-status="pending"]';
const BACK_LINK = "[data-test-back-link]";
const SAME_DOCUMENT = "data-test-same-document";
const PANEL_COPY = '[data-test-action="highlight-panel-copy"]';
const COPY_STATUS = "[data-test-highlight-copy-status]";

const FILLER_SENTENCE =
	"Every filler paragraph of this seeded article repeats one sentence about keeping a long read in view, so the passages worth marking sit well below the fold of the first screen.";
const FILLER = `<p>${FILLER_SENTENCE}</p>`;
const FIRST_PASSAGE =
	"The first passage worth keeping explains why a reader marks a sentence.";
const SECOND_PASSAGE =
	"The second passage worth keeping says the mark should outlast a reload.";
const AFTER_FIRST_PASSAGE = "It sits in a paragraph of its own.";
const AFTER_SECOND_PASSAGE = "It sits further down the page.";
const CLOSING_PASSAGE =
	"The closing passage worth keeping ends the article, so a jump to it scrolls the page as far as it goes.";
const ARTICLE = [
	...Array.from({ length: 12 }, () => FILLER),
	`<p>${FIRST_PASSAGE} ${AFTER_FIRST_PASSAGE}</p>`,
	...Array.from({ length: 3 }, () => FILLER),
	`<p>${SECOND_PASSAGE} ${AFTER_SECOND_PASSAGE}</p>`,
	...Array.from({ length: 14 }, () => FILLER),
	`<p>${CLOSING_PASSAGE}</p>`,
].join("");

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

async function seedAndLogin(page: Page, stamp: string): Promise<string> {
	const email = `highlight-a-passage-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(
		created.status(),
		201,
		"the e2e user fixture must answer the create request",
	);
	const { userId } = CreatedUser.parse(await created.json());
	const seeded = await page.request.post(
		`${BASE_URL}/e2e/seed-crawled-article`,
		{
			data: {
				url: `https://example.com/highlight-a-passage-${stamp}`,
				title: "Marking the Passages Worth Keeping",
				content: ARTICLE,
				contentFetchedAt: CONTENT_FETCHED_AT,
				savedByUserId: userId,
				generatedSummary: {
					summary: "A fixed summary.",
					excerpt: "A fixed excerpt.",
				},
			},
		},
	);
	assert.equal(
		seeded.status(),
		201,
		"the seed endpoint must create the crawled article",
	);
	const { articleId } = SeededArticle.parse(await seeded.json());
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return articleId;
}

async function openHighlightableReader(
	page: Page,
	stamp: string,
): Promise<string> {
	const articleId = await seedAndLogin(page, stamp);
	const readerUrl = `${BASE_URL}/queue/${articleId}/view`;
	await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(READY_SLOT);
	return readerUrl;
}

async function openReaderFromCard(
	page: Page,
	articleId: string,
): Promise<void> {
	await page.waitForSelector("body.page-readlist");
	await page.waitForFunction(htmxIsLive);
	await expect(page.locator(PENDING_CARD)).toHaveCount(0, {
		timeout: SETTLE_MS,
	});
	await page.evaluate(
		(stamp) => document.documentElement.setAttribute(stamp, ""),
		SAME_DOCUMENT,
	);
	await page
		.locator(`[data-test-article="${articleId}"] ${CARD_TITLE}`)
		.click();
	await expect(page.locator("body.page-reader")).toHaveCount(1, {
		timeout: SETTLE_MS,
	});
	await page.waitForSelector(READY_SLOT);
	await expect(page.locator("html")).toHaveAttribute(SAME_DOCUMENT, "");
}

async function highlight(page: Page, exact: string): Promise<void> {
	await page
		.locator(CONTENT)
		.getByText(exact, { exact: false })
		.scrollIntoViewIfNeeded();
	await page.evaluate(selectPassage, { root: CONTENT, exact });
	await expect(page.locator(TOOLBAR)).toBeVisible({ timeout: SETTLE_MS });
	await page.evaluate(
		(stamp) => document.documentElement.removeAttribute(stamp),
		SCROLL_STAMP,
	);
	await page.evaluate(recordScrollAfterSwap, CREATE_FORM);
	const before = await page.evaluate(() => window.scrollY);
	await page.locator(HIGHLIGHT_BUTTON).click();
	await expect(page.locator("html")).toHaveAttribute(
		SCROLL_STAMP,
		String(before),
		{ timeout: SETTLE_MS },
	);
}

function markHolding(page: Page, exact: string) {
	return page.locator(MARK).filter({ hasText: exact });
}

test.describe("Highlighting a passage in the reader", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	test("marks two passages without a reload, keeps both on reload, jumps to one and deletes only the other", async ({
		page,
	}, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`flow-${testInfo.workerIndex}-${Date.now()}`,
		);

		await highlight(page, FIRST_PASSAGE);
		await expect(markHolding(page, FIRST_PASSAGE)).toHaveCount(1);
		await expect(page.locator(RAIL_ROW)).toHaveCount(1);
		await expect(page.locator(TOOLBAR)).toBeHidden();

		await highlight(page, SECOND_PASSAGE);
		await expect(markHolding(page, SECOND_PASSAGE)).toHaveCount(1);
		await expect(page.locator(RAIL_ROW)).toHaveCount(2);

		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await expect(markHolding(page, FIRST_PASSAGE)).toHaveCount(1);
		await expect(markHolding(page, SECOND_PASSAGE)).toHaveCount(1);
		const rows = page.locator(RAIL_ROW);
		await expect(rows).toHaveCount(2);

		const firstRow = rows.filter({ hasText: FIRST_PASSAGE });
		const secondRow = rows.filter({ hasText: SECOND_PASSAGE });
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		await expect(markHolding(page, FIRST_PASSAGE)).not.toBeInViewport();
		await firstRow.locator('[data-test-action="highlight-jump"]').click();
		await expect(markHolding(page, FIRST_PASSAGE)).toBeInViewport({
			timeout: SETTLE_MS,
		});

		const firstId = await firstRow.getAttribute("data-test-highlight-row");
		const secondId = await secondRow.getAttribute("data-test-highlight-row");
		await secondRow.locator('[data-test-action="highlight-delete"]').click();
		const secondPopover = page.locator(`[id="delete-highlight-${secondId}"]:popover-open`);
		await expect(secondPopover).toHaveCount(1, { timeout: SETTLE_MS });
		await expect(page.locator(`[id="delete-highlight-${firstId}"]:popover-open`)).toHaveCount(0);
		await secondPopover
			.locator('[data-test-action="highlight-delete-confirm"]')
			.click();

		await expect(page.locator(RAIL_ROW)).toHaveCount(1, { timeout: SETTLE_MS });
		await expect(
			page.locator(RAIL_ROW).filter({ hasText: FIRST_PASSAGE }),
		).toHaveCount(1);
		await expect(markHolding(page, SECOND_PASSAGE)).toHaveCount(0);
		await expect(markHolding(page, FIRST_PASSAGE)).toHaveCount(1);
	});

	test("Jump keeps the row under the pointer", async ({ page }, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`jump-${testInfo.workerIndex}-${Date.now()}`,
		);
		await highlight(page, FIRST_PASSAGE);
		await expect(markHolding(page, FIRST_PASSAGE)).toHaveCount(1);
		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		const jump = page.locator(RAIL_ROW).locator(JUMP);
		await expect(jump).toBeInViewport({ ratio: 1 });
		await expect(markHolding(page, FIRST_PASSAGE)).not.toBeInViewport();
		const before = await jump.boundingBox();
		assert(before, "the Jump link must be laid out before the click");
		const point = {
			x: before.x + before.width / 2,
			y: before.y + before.height / 2,
		};

		await page.mouse.click(point.x, point.y);

		await expect(markHolding(page, FIRST_PASSAGE)).toBeInViewport({
			timeout: SETTLE_MS,
		});
		expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
		expect(await jump.boundingBox()).toEqual(before);
		expect(
			await jump.evaluate(
				(link, { x, y }) => link.contains(document.elementFromPoint(x, y)),
				point,
			),
		).toBe(true);
	});

	test("Jump to the closing paragraph keeps the rail and the row under the pointer", async ({ page }, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`jump-closing-${testInfo.workerIndex}-${Date.now()}`,
		);
		await highlight(page, CLOSING_PASSAGE);
		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		const row = page.locator(RAIL_ROW).filter({ hasText: CLOSING_PASSAGE });

		await jumpFromWhereItSits({
			page,
			rail: page.locator(RAIL),
			jump: row.locator(JUMP),
			mark: markHolding(page, CLOSING_PASSAGE),
			neighbours: [row.locator(COPY), row.locator(DELETE)],
		});

		expect(
			await page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight),
			"a jump to the closing paragraph scrolls the page to its end",
		).toBe(true);
	});

	test("Jump back from the end of the article keeps the rail and the row under the pointer", async ({ page }, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`jump-back-${testInfo.workerIndex}-${Date.now()}`,
		);
		await highlight(page, FIRST_PASSAGE);
		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await page.evaluate(() =>
			window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
		);
		const row = page.locator(RAIL_ROW).filter({ hasText: FIRST_PASSAGE });

		await jumpFromWhereItSits({
			page,
			rail: page.locator(RAIL),
			jump: row.locator(JUMP),
			mark: markHolding(page, FIRST_PASSAGE),
			neighbours: [row.locator(COPY), row.locator(DELETE)],
		});
	});

	test("Jump in a rail scrolled inside itself keeps its scroll, and Top never covers the row's actions", async ({ page }, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`jump-scrolled-rail-${testInfo.workerIndex}-${Date.now()}`,
		);
		const passages = [FIRST_PASSAGE, AFTER_FIRST_PASSAGE, SECOND_PASSAGE, AFTER_SECOND_PASSAGE, CLOSING_PASSAGE];
		for (const [index, passage] of passages.entries()) {
			await highlight(page, passage);
			await expect(page.locator(RAIL_ROW)).toHaveCount(index + 1);
		}
		await page.setViewportSize(SHORT_DESKTOP);
		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await page.waitForFunction(htmxIsLive);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		const rail = page.locator(RAIL);
		const row = page.locator(RAIL_ROW).filter({ hasText: AFTER_SECOND_PASSAGE });
		await row.locator(JUMP).evaluate((jump, gapBelow) => {
			const scroller = jump.closest("[data-test-reader-rail]");
			if (!scroller) throw new Error("the Jump link must sit in the rail");
			const below = scroller.getBoundingClientRect().bottom - jump.getBoundingClientRect().bottom;
			scroller.scrollTo({ top: scroller.scrollTop + gapBelow - below, behavior: "instant" });
		}, 50);
		expect(await rail.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
		const railBox = await rail.boundingBox();
		const jumpBox = await row.locator(JUMP).boundingBox();
		assert(railBox && jumpBox, "the rail and the row's Jump must be laid out");
		const topBox = await page.locator(TOP).boundingBox();
		assert(topBox, "Top must hold its place in the rail");
		expect(
			jumpBox.y + jumpBox.height,
			"the Jump link sits where a floating Top would cover it",
		).toBeGreaterThan(railBox.y + railBox.height - 32 - topBox.height);

		await jumpFromWhereItSits({
			page,
			rail,
			jump: row.locator(JUMP),
			mark: markHolding(page, AFTER_SECOND_PASSAGE),
			neighbours: [row.locator(COPY), row.locator(DELETE)],
		});
		await expect(page.locator(TOP)).toBeVisible();
		await expect(page.locator(TOP)).toBeInViewport({ ratio: 1 });
		const railAfter = await rail.boundingBox();
		const topAfter = await page.locator(TOP).boundingBox();
		assert(railAfter && topAfter, "the rail and Top must be laid out");
		expect(
			topAfter.y,
			"Top sits below the rail's scroll area, reachable without scrolling the rail and over no row",
		).toBeGreaterThanOrEqual(railAfter.y + railAfter.height);
	});

	test("the rail takes its Jump layout with the first highlight and gives it back with the last", async ({ page }, testInfo) => {
		await openHighlightableReader(
			page,
			`jump-layout-${testInfo.workerIndex}-${Date.now()}`,
		);
		const topRestsAboveTheArticleEnd = async () => {
			await page.evaluate(() =>
				window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
			);
			await expect(page.locator(TOP)).toBeVisible();
			const top = await page.locator(TOP).boundingBox();
			const main = await page.locator(MAIN).boundingBox();
			assert(top && main, "Top and the article must be laid out");
			expect(Math.abs(main.y + main.height - (top.y + top.height) - 32)).toBeLessThanOrEqual(1);
		};
		await topRestsAboveTheArticleEnd();

		await highlight(page, CLOSING_PASSAGE);
		await expect(page.locator(RAIL_ROW)).toHaveCount(1);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		const row = page.locator(RAIL_ROW).filter({ hasText: CLOSING_PASSAGE });
		await jumpFromWhereItSits({
			page,
			rail: page.locator(RAIL),
			jump: row.locator(JUMP),
			mark: markHolding(page, CLOSING_PASSAGE),
			neighbours: [row.locator(COPY), row.locator(DELETE)],
		});

		await row.locator(DELETE).click();
		const confirm = page
			.locator('[id^="delete-highlight-"]:popover-open')
			.locator('[data-test-action="highlight-delete-confirm"]');
		await expect(confirm).toBeVisible({ timeout: SETTLE_MS });
		await confirm.click();
		await expect(page.locator(RAIL_ROW)).toHaveCount(0, { timeout: SETTLE_MS });
		await topRestsAboveTheArticleEnd();
	});

	test("A rail scrolled inside itself keeps its place after a rail Delete", async ({ page }, testInfo) => {
		const readerUrl = await openHighlightableReader(
			page,
			`rail-delete-${testInfo.workerIndex}-${Date.now()}`,
		);
		const passages = [FIRST_PASSAGE, AFTER_FIRST_PASSAGE, SECOND_PASSAGE, AFTER_SECOND_PASSAGE];
		for (const [index, passage] of passages.entries()) {
			await highlight(page, passage);
			await expect(page.locator(RAIL_ROW)).toHaveCount(index + 1);
		}
		await page.setViewportSize(SHORT_DESKTOP);
		await page.goto(readerUrl, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(READY_SLOT);
		await page.waitForFunction(htmxIsLive);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));

		const rail = page.locator(RAIL);
		const keptRow = page.locator(RAIL_ROW).filter({ hasText: AFTER_FIRST_PASSAGE });
		const deletedRow = page.locator(RAIL_ROW).filter({ hasText: SECOND_PASSAGE });
		await rail.evaluate((element) => element.scrollTo({ top: 100, behavior: "instant" }));
		await deletedRow.locator('[data-test-action="highlight-delete"]').click();
		const confirm = page
			.locator('[id^="delete-highlight-"]:popover-open')
			.locator('[data-test-action="highlight-delete-confirm"]');
		await expect(confirm).toBeVisible({ timeout: SETTLE_MS });
		const before = await rail.evaluate((element) => ({
			scrollTop: element.scrollTop,
			clientHeight: element.clientHeight,
			scrollHeight: element.scrollHeight,
		}));
		const keptBox = await keptRow.boundingBox();
		const deletedBox = await deletedRow.boundingBox();
		assert(keptBox && deletedBox, "both rows must be laid out before the delete");
		expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
		expect(before.scrollTop).toBeGreaterThan(0);
		expect(before.scrollHeight - deletedBox.height - before.clientHeight).toBeGreaterThan(before.scrollTop);
		await expect(keptRow).toBeInViewport();

		await confirm.click();

		await expect(page.locator(RAIL_ROW)).toHaveCount(3, { timeout: SETTLE_MS });
		expect(await rail.evaluate((element) => element.scrollTop)).toBe(before.scrollTop);
		expect(await keptRow.boundingBox()).toEqual(keptBox);
	});

	test("marks passages in a reader opened from a readlist card, and again after going back to the list", async ({
		page,
	}, testInfo) => {
		const articleId = await seedAndLogin(
			page,
			`card-${testInfo.workerIndex}-${Date.now()}`,
		);
		await openReaderFromCard(page, articleId);

		const createPath = await page.locator(CREATE_FORM).getAttribute("action");
		assert.ok(createPath, "the create form must name its action");
		const createUrl = new URL(createPath, BASE_URL).href;
		const creates: string[] = [];
		page.on("request", (request) => {
			if (request.method() === "POST" && request.url() === createUrl) {
				creates.push(request.url());
			}
		});

		await highlight(page, FIRST_PASSAGE);
		await expect(markHolding(page, FIRST_PASSAGE)).toHaveCount(1);
		await highlight(page, SECOND_PASSAGE);
		await expect(markHolding(page, SECOND_PASSAGE)).toHaveCount(1);
		await expect(page.locator(RAIL_ROW)).toHaveCount(2);
		expect(creates).toHaveLength(2);

		await page.locator(BACK_LINK).first().click();
		await openReaderFromCard(page, articleId);
		await page.evaluate(selectPassage, {
			root: CONTENT,
			exact: FILLER_SENTENCE,
		});
		await expect(page.locator(TOOLBAR)).toBeVisible({ timeout: SETTLE_MS });
	});

	test("a click on a highlight keeps the page where it was", async ({
		page,
	}, testInfo) => {
		await openHighlightableReader(
			page,
			`click-${testInfo.workerIndex}-${Date.now()}`,
		);
		await highlight(page, FIRST_PASSAGE);
		const mark = markHolding(page, FIRST_PASSAGE);
		await expect(mark).toHaveCount(1);
		await mark.scrollIntoViewIfNeeded();
		await expect(mark).toBeInViewport();
		const before = await page.evaluate(() => window.scrollY);

		const opened = page.waitForRequest((request) => {
			const url = new URL(request.url());
			return url.pathname.endsWith("/highlights/opened") && url.searchParams.get("origin") === "mark";
		});
		await mark.click();
		await opened;

		expect(await page.evaluate(() => window.scrollY)).toBe(before);
	});

	test("a passage the server no longer finds at its offsets answers in the highlight status", async ({
		page,
	}, testInfo) => {
		await openHighlightableReader(
			page,
			`refused-${testInfo.workerIndex}-${Date.now()}`,
		);
		await page.route(
			(url) => url.pathname.endsWith("/highlights"),
			async (route) => {
				const posted = route.request().postData();
				assert(posted, "the create form posts its fields");
				const body = new URLSearchParams(posted);
				body.set("start", "0");
				await route.continue({ postData: body.toString() });
			},
		);

		await highlight(page, FIRST_PASSAGE);

		await expect(page.locator(HIGHLIGHT_STATUS)).toHaveText(
			"That passage changed; select it again",
			{
				timeout: SETTLE_MS,
			},
		);
		await expect(page.locator(MARK)).toHaveCount(0);
		await expect(page.locator(RAIL_ROW)).toHaveCount(0);
	});
});

test.describe("Copying a highlight from its actions", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP, permissions: ["clipboard-read", "clipboard-write"] });

	test("Copy highlight puts exactly the passage on the clipboard, says so and counts the copy", async ({
		page,
	}, testInfo) => {
		await openHighlightableReader(page, `copy-${testInfo.workerIndex}-${Date.now()}`);
		await highlight(page, FIRST_PASSAGE);
		const mark = markHolding(page, FIRST_PASSAGE);
		await expect(mark).toHaveCount(1);
		const highlightId = await mark.getAttribute("data-highlight-id");
		assert(highlightId, "a highlight's mark names its highlight");
		await mark.click();
		const panel = page.locator(`#manage-highlight-${highlightId}:popover-open`);
		await expect(panel).toHaveCount(1, { timeout: SETTLE_MS });

		const copied = page.waitForRequest((request) => {
			const url = new URL(request.url());
			return (
				url.pathname.endsWith("/highlights/copied") &&
				url.searchParams.get("highlight") === highlightId &&
				url.searchParams.get("origin") === "panel"
			);
		});
		await panel.locator(PANEL_COPY).click();
		await copied;

		await expect(page.locator(COPY_STATUS)).toHaveText("Highlight copied");
		await expect(page.locator(COPY_STATUS)).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(FIRST_PASSAGE);
	});
});
