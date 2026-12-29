import assert from "node:assert/strict";
import { expect } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import type { Page } from "@playwright/test";
import { z } from "zod";
import {
	type BookPanelState,
	readBookPanel,
	scrollToEnd,
	scrollToOffset,
	scrollToSelection,
	type TapPoint,
	tapPointAfterTwoFrames,
} from "./book-panel.browser";
import { selectPassage } from "./highlight-a-passage.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const SETTLE_MS = 45000;
const CHAPTERS = 12;
const PARAGRAPHS = 60;
const FILLER = " The river ran on under the old bridge while the town slept and nobody counted the hours that passed.".repeat(14);

const CONTENT = "[data-test-reader-content]";
const READY_SLOT = '[data-test-reader-slot][data-reader-status="ready"]';

export const OPEN_PANEL = '[data-test-action="book-panel-open"]';
export const CLOSE_PANEL = '[data-test-action="book-panel-close"]';
export const NOTE_TRIGGER = '#book-panel [data-test-action="highlight-note"]';
export const NOTE_DIALOG = '#book-panel [popover="manual"]:popover-open';
export const DELETE_TRIGGER = '#book-panel [data-test-action="highlight-delete"]';
export const DELETE_CONFIRM = '#book-panel :popover-open [data-test-action="highlight-delete-confirm"]';

export const FIRST_PASSAGE = passage({ chapter: 1, paragraph: 2 });
export const LATER_PASSAGE = passage({ chapter: 1, paragraph: 40 });

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

function passage(input: { chapter: number; paragraph: number }): string {
	return `Chapter ${input.chapter} paragraph ${input.paragraph} holds a sentence worth marking.`;
}

function chapterHtml(chapter: number): string {
	const paragraphs = Array.from(
		{ length: PARAGRAPHS },
		(_, index) => `<p>${passage({ chapter, paragraph: index + 1 })}${FILLER}</p>`,
	);
	return `<h2>Chapter ${chapter}</h2>${paragraphs.join("")}`;
}

const BOOK = Array.from({ length: CHAPTERS }, (_, index) => chapterHtml(index + 1)).join("");

async function saveBook(page: Page, stamp: string): Promise<{ articleId: string }> {
	const email = `book-panel-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/book-panel-${stamp}`,
			title: "The Long Book of the River",
			content: BOOK,
			wordCount: 180_000,
			contentFetchedAt: "2026-07-10T09:14:00.000Z",
			crawlVersions: [{ crawledAtMinute: "2026-07-10T09:14Z" }],
			savedByUserId: userId,
			generatedSummary: { summary: "A fixed summary.", excerpt: "A fixed excerpt." },
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled book");
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return SeededArticle.parse(await seeded.json());
}

export async function openBookFromReadlist(page: Page, stamp: string): Promise<void> {
	await saveBook(page, stamp);
	await page.goto(`${BASE_URL}/queue?queue=default`, { waitUntil: "domcontentloaded" });
	await page.locator("[data-test-article-title]").click();
	await page.waitForSelector("body.page-reader");
	await page.waitForSelector(READY_SLOT);
	await expect(page.locator(OPEN_PANEL)).toBeVisible();
}

export async function openBook(page: Page, input: { stamp: string; query: string }): Promise<void> {
	const { articleId } = await saveBook(page, input.stamp);
	await page.goto(`${BASE_URL}/queue/${articleId}/view${input.query}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector(READY_SLOT);
	await expect(page.locator(OPEN_PANEL)).toBeVisible();
}

export async function highlight(page: Page, exact: string): Promise<void> {
	await page.evaluate(selectPassage, { root: CONTENT, exact });
	await page.evaluate(scrollToSelection);
	await page.locator('[data-test-action="highlight"]').click();
	await expect(page.locator(`${CONTENT} mark`).filter({ hasText: exact })).toHaveCount(1, { timeout: SETTLE_MS });
	await expect(page.locator(OPEN_PANEL)).toBeVisible();
}

export async function tapInPlace(page: Page, selector: string): Promise<void> {
	const target = page.locator(selector).first();
	await expect(target).toBeVisible({ timeout: SETTLE_MS });
	let previous: TapPoint | undefined;
	await expect
		.poll(
			async () => {
				const point = await page.evaluate(tapPointAfterTwoFrames, selector);
				const settled = point.hit && point.x === previous?.x && point.y === previous?.y;
				previous = point;
				return settled;
			},
			{ timeout: SETTLE_MS },
		)
		.toBe(true);
	assert(previous, `${selector} is laid out`);
	await page.touchscreen.tap(previous.x, previous.y);
}

export async function panelState(page: Page): Promise<BookPanelState> {
	return page.evaluate(readBookPanel);
}

export async function expectPanel(page: Page, expected: Partial<BookPanelState>): Promise<void> {
	await expect.poll(() => panelState(page), { timeout: SETTLE_MS }).toMatchObject(expected);
}

export async function readThroughSections(page: Page, sections: number): Promise<void> {
	await expect
		.poll(
			async () => {
				await page.evaluate(scrollToEnd);
				return (await panelState(page)).sections;
			},
			{ timeout: SETTLE_MS },
		)
		.toBeGreaterThanOrEqual(sections);
}

export async function readToTheEnd(page: Page): Promise<void> {
	await expect
		.poll(
			async () => {
				await page.evaluate(scrollToEnd);
				return (await panelState(page)).moreSections;
			},
			{ timeout: SETTLE_MS },
		)
		.toBe(false);
	await page.evaluate(scrollToEnd);
}

export async function standAt(page: Page, offset: number): Promise<number> {
	await page.evaluate(scrollToOffset, offset);
	await expectPanel(page, { scrollY: offset });
	return offset;
}

export async function expectPlaceKept(page: Page): Promise<void> {
	const { scrollY } = await panelState(page);
	await tapInPlace(page, OPEN_PANEL);
	await expectPanel(page, { open: true, scrollY });
	await tapInPlace(page, CLOSE_PANEL);
	await expectPanel(page, { open: false, scrollY });
}

export async function expectNoteClosesFirst(page: Page): Promise<void> {
	const { scrollY } = await panelState(page);
	await tapInPlace(page, OPEN_PANEL);
	await tapInPlace(page, NOTE_TRIGGER);
	await expect(page.locator(NOTE_DIALOG)).toBeVisible();
	await expectPanel(page, { open: true, openPopovers: 2, scrollY });
	await page.keyboard.press("Escape");
	await expectPanel(page, { open: true, openPopovers: 1, scrollY });
	await page.keyboard.press("Escape");
	await expectPanel(page, { open: false, openPopovers: 0, scrollY });
}

export async function expectOpenAfterNoteAndDelete(page: Page): Promise<void> {
	const { rows, scrollY } = await panelState(page);
	await tapInPlace(page, OPEN_PANEL);
	await tapInPlace(page, NOTE_TRIGGER);
	await page.locator(`${NOTE_DIALOG} textarea`).fill("Written from the panel.");
	await tapInPlace(page, `${NOTE_DIALOG} button[type="submit"]`);
	await expect(page.locator("#book-panel [data-test-highlight-note]")).toHaveText("Written from the panel.", {
		timeout: SETTLE_MS,
	});
	await expectPanel(page, { open: true, openPopovers: 1, scrollY });
	await tapInPlace(page, DELETE_TRIGGER);
	await tapInPlace(page, DELETE_CONFIRM);
	await expectPanel(page, { open: true, openPopovers: 1, rows: rows - 1, scrollY });
}
