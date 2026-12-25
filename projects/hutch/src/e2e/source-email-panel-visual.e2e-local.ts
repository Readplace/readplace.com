import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { captureCheckpoint, expect, measuredBox, test, type VisualCheckpoint, waitForBrandFonts } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import {
	type MeasuredBox,
	measureBoxes,
	measureTextFit,
	neutraliseVolatileChrome,
	pageOverflowsSideways,
} from "./page-measurements.browser";
import { type EmailedArticle, NAMED_NEWSLETTER, signInWithEmailedArticles } from "./source-email-seed";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const SETTLE_MS = 30_000;
const TOLERANCE = 0.5;
const CARD_LINE_HEIGHT = 22;
const READER_LINE_HEIGHT = 24;
const TOUCH_TARGET = 44;
const GLYPH_WIDTH = 16;

const THEMES = ["light", "dark"] as const;
const PHONE_WIDTH = 390;
const SCREENS = [
	{ name: "phone", viewport: { width: PHONE_WIDTH, height: 2600 } },
	{ name: "desktop", viewport: { width: 1280, height: 1700 } },
] as const;

const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
	"[data-test-reader-related]",
	"[data-test-setup-guide]",
];

const LISTING = "[data-test-listing]";
const READER_CARD = "[data-test-article-card]";
const READER_READY = '[data-test-reader-slot][data-reader-status="ready"]';
const FACTS_TOGGLE = "#article-header [data-test-reader-facts-toggle]";
const CARD_TRIGGER = "[data-test-article-via]";
const READER_TRIGGER = "[data-test-reader-provenance]";
const OPEN_PANEL = "[data-test-source-email]:popover-open";

const FORWARDED: EmailedArticle = {
	key: "forwarded",
	title: "A small bakery reopens on the harbour",
	senderEmail: "stories@local.example.com",
	subject: "Fwd: New Local Stories",
	channel: "inbox",
};
const LONG_SUBJECT: EmailedArticle = {
	key: "long-subject",
	title:
		"How a small coastal town rebuilt its library after the flood, room by room, with borrowed shelves, donated books and a great deal of patience from all its neighbours",
	senderEmail: NAMED_NEWSLETTER.address,
	subject:
		"Fwd: Re: The Friday Long Read, issue 214: how a small coastal town rebuilt its library after the flood and what happened next",
	channel: "gmail",
};
const NO_SUBJECT: EmailedArticle = {
	key: "no-subject",
	title: "Notes on keeping a kitchen garden",
	senderEmail: "reader@example.com",
	channel: "inbox",
};
const SAVED_OLDEST_FIRST = [FORWARDED, LONG_SUBJECT, NO_SUBJECT];

function idOf(ids: Map<string, string>, article: EmailedArticle): string {
	const id = ids.get(article.key);
	assert.ok(id, `the article "${article.key}" must have been seeded`);
	return id;
}

function card(ids: Map<string, string>, article: EmailedArticle): string {
	return `[data-test-article="${idOf(ids, article)}"]`;
}

function middleOf(box: MeasuredBox): number {
	return box.y + box.height / 2;
}

function assertNear(input: { actual: number; expected: number }, what: string): void {
	assert.ok(
		Math.abs(input.actual - input.expected) <= TOLERANCE,
		`${what}: expected ${input.expected}px, measured ${input.actual}px`,
	);
}

function pageDownTo(box: MeasuredBox, width: number): MeasuredBox {
	return { x: 0, y: 0, width, height: box.y + box.height };
}

async function openPanel(page: Page, trigger: string): Promise<void> {
	await page.locator(trigger).click();
	await expect(page.locator(OPEN_PANEL)).toBeVisible();
	await page.mouse.move(0, 0);
}

async function expectPanelInside(page: Page, area: MeasuredBox): Promise<void> {
	const panel = await measuredBox(page, OPEN_PANEL);
	assert.ok(
		panel.x >= area.x &&
			panel.y >= area.y &&
			panel.x + panel.width <= area.x + area.width &&
			panel.y + panel.height <= area.y + area.height,
		`the open panel lies inside the captured area, measured ${JSON.stringify({ panel, area })}`,
	);
	assert.equal(await page.evaluate(pageOverflowsSideways), false, "the page never scrolls sideways");
}

function listCheckpoint(input: { name: string; width: number; ids: Map<string, string> }): VisualCheckpoint {
	const cards = SAVED_OLDEST_FIRST.map((article) => card(input.ids, article));
	const onPhone = input.width === PHONE_WIDTH;
	return {
		name: input.name,
		settled: async (page) => {
			await expect(page.locator(`${LISTING} ${CARD_TRIGGER}`)).toHaveText([
				"From an email",
				`From the email "${LONG_SUBJECT.subject}"`,
				`From the email "${FORWARDED.subject}"`,
			]);
			await expect(page.locator("[data-test-offline-download-start]")).toBeVisible({ timeout: SETTLE_MS });
			await waitForBrandFonts(page, ["Inter"]);
			await page.evaluate(neutraliseVolatileChrome, {
				volatile: VOLATILE_CHROME,
				times: cards.map(() => "3 days ago"),
			});
			await openPanel(page, `${card(input.ids, LONG_SUBJECT)} ${CARD_TRIGGER}`);
		},
		geometry: async (page) => {
			for (const scope of cards) {
				const label = `${scope} ${CARD_TRIGGER} .readlist-article__via-label`;
				const [glyph, text, facts, action] = await page.evaluate(measureBoxes, [
					`${scope} ${CARD_TRIGGER} svg`,
					label,
					`${scope} .readlist-article__meta`,
					`${scope} [data-test-action="mark-read"]`,
				]);
				assertNear({ actual: text.height, expected: CARD_LINE_HEIGHT }, "a card's label is one line");
				assertNear({ actual: glyph.width, expected: GLYPH_WIDTH }, "the envelope keeps its width");
				assertNear({ actual: middleOf(glyph), expected: middleOf(text) }, "the envelope is centred on its label");
				if (!onPhone) {
					assertNear({ actual: middleOf(action), expected: middleOf(facts) }, "Mark as read is centred on the facts");
				}
			}
			const list = await measuredBox(page, LISTING);
			if (onPhone) {
				const [newest, panel] = await page.evaluate(measureBoxes, [`${card(input.ids, NO_SUBJECT)} ${CARD_TRIGGER}`, OPEN_PANEL]);
				assert.ok(
					newest.y + newest.height <= panel.y,
					`the open panel leaves the label of the card above in view, measured ${JSON.stringify({ newest, panel })}`,
				);
			}
			await expectPanelInside(page, onPhone ? pageDownTo(list, input.width) : list);
		},
		target: LISTING,
		capture: onPhone ? "page-from-top" : "element",
		pinnedText: cards.map((scope) => ({ selector: `${scope} .readlist-article__time`, text: "3 days ago" })),
	};
}

function readerCheckpoint(input: { name: string; width: number }): VisualCheckpoint {
	return {
		name: input.name,
		settled: async (page) => {
			await page.waitForSelector(READER_READY);
			await waitForBrandFonts(page, ["Inter"]);
			await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE_CHROME, times: [] });
			if (input.width === PHONE_WIDTH) await page.locator(FACTS_TOGGLE).click();
			await expect(page.locator(READER_TRIGGER)).toHaveText(`From the email "${FORWARDED.subject}"`);
			await openPanel(page, READER_TRIGGER);
		},
		geometry: async (page) => {
			const label = await page.evaluate(measureTextFit, `${READER_TRIGGER} .article-body__fact-label`);
			assertNear({ actual: label.height, expected: READER_LINE_HEIGHT }, "the reader's label is one line");
			assert.ok(label.needed <= label.painted, `the short label is whole, measured ${JSON.stringify(label)}`);
			if (input.width === PHONE_WIDTH) {
				const trigger = await measuredBox(page, READER_TRIGGER);
				assertNear({ actual: trigger.height, expected: TOUCH_TARGET }, "the phone label is a full touch target");
			}
			await expectPanelInside(page, pageDownTo(await measuredBox(page, READER_CARD), input.width));
		},
		target: READER_CARD,
		capture: "page-from-top",
		pinnedText: [{ selector: "[data-test-reader-saved]", text: "6h ago" }],
	};
}

test.describe("The source email label and its open panel", () => {
	test.use({ timezoneId: "UTC" });

	test("the readlist shows three one-line labels and the open panel, on a phone and a desktop, light and dark", async ({
		page,
	}, testInfo) => {
		const ids = await signInWithEmailedArticles(page, {
			stamp: `list-visual-${testInfo.workerIndex}-${Date.now()}`,
			articles: SAVED_OLDEST_FIRST,
		});
		for (const { name, viewport } of SCREENS) {
			await page.setViewportSize(viewport);
			for (const theme of THEMES) {
				await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
				await page.goto(`${BASE_URL}/queue`, { waitUntil: "load" });
				await captureCheckpoint(
					page,
					listCheckpoint({ name: `source-email-readlist-${name}-${theme}`, width: viewport.width, ids }),
				);
			}
		}
	});

	test("the reader's header shows its one-line label and the open panel, on a phone and a desktop, light and dark", async ({
		page,
	}, testInfo) => {
		const ids = await signInWithEmailedArticles(page, {
			stamp: `reader-visual-${testInfo.workerIndex}-${Date.now()}`,
			articles: [FORWARDED],
		});
		for (const { name, viewport } of SCREENS) {
			await page.setViewportSize(viewport);
			for (const theme of THEMES) {
				await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
				await page.goto(`${BASE_URL}/queue/${idOf(ids, FORWARDED)}/view`, { waitUntil: "load" });
				await captureCheckpoint(
					page,
					readerCheckpoint({ name: `source-email-reader-${name}-${theme}`, width: viewport.width }),
				);
			}
		}
	});
});
