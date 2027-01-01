import assert from "node:assert/strict";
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
import { z } from "zod";
import { clickAndWaitForPageReload, nameNewReadlist } from "./page-interactions";
import { neutraliseVolatileChrome, pageOverflowsSideways } from "./page-measurements.browser";
import { htmxIsLive } from "./readlist-reader-skeleton.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const PURPOSE =
	"Long-form essays about how teams actually ship software, kept here so I can reread them before a planning round.";
const PURPOSE_PREVIEW =
	"Long-form essays about how teams actually ship software, kept here so I can reread them before a view more …";
const EDITED_PURPOSE = "Weekend reading only.";

const DESKTOP = { width: 1280, height: 900 };
const DESKTOP_TALL = { width: 1280, height: 1700 };
const PHONE = { width: 390, height: 844 };
const PHONE_TALL = { width: 390, height: 1700 };
const WCAG_REFLOW_MINIMUM = { width: 320, height: 800 };
const THEMES = ["light", "dark"] as const;

const MAIN = "main.readlist";
const RAIL = ".readlist__rail";
const MAIN_COLUMN = ".readlist__main";
const SIDE = ".readlist__side";
const SETUP_GUIDE = "[data-test-setup-guide]";
const VOLATILE_CHROME = [
	".offline-banner",
	".newer-version-banner",
	"[data-test-extension-suggestion-banner]",
	"[data-test-changelog-banner]",
];

const PANEL = '[data-test-confirm-popover="readlist-preferences"]';
const PANEL_HEADER = `${PANEL} .confirm-popover__header`;
const PANEL_TITLE = `${PANEL} .confirm-popover__title`;
const PANEL_SUBHEADING = `${PANEL} .confirm-popover__subheading`;
const PANEL_BODY = `${PANEL} .confirm-popover__body`;
const PANEL_LABEL = `${PANEL} .form-field__label`;
const PANEL_FIELD = `${PANEL} [data-test-field="purpose"]`;
const PANEL_ERROR = `${PANEL} [data-test-wizard-error]`;
const PANEL_ROW = `${PANEL} .confirm-popover__buttons`;
const PANEL_SAVE = `${PANEL} [data-test-action="readlist-preferences-save"]`;
const PANEL_CANCEL = `${PANEL} [data-test-action="readlist-preferences-cancel"]`;
const INLINE = '[data-test-wizard-inline="readlist-preferences"]';
const INLINE_FIELD = `${INLINE} [data-test-field="purpose"]`;
const INLINE_ERROR = `${INLINE} [data-test-wizard-error]`;
const INLINE_SAVE = `${INLINE} [data-test-action="readlist-preferences-save-fallback"]`;
const INLINE_CANCEL = `${INLINE} [data-test-action="readlist-preferences-cancel-fallback"]`;
const SMART_SECTION = "#readlist-smart";
const SMART_FILING = "[data-test-smart-filing]";
const SMART_UNREAD = "[data-test-smart-unread]";
const SMART_UNREAD_BUTTON = '[data-test-form="smart-check-unread"] button';
const SMART_CONVERT = '[data-test-action="smart-convert"]';
const SMART_TOGGLE = '[data-test-field="smart-toggle"]';
const PREFERENCES_TAB = '[data-test-filter="preferences"]';
const PURPOSE_CARD = "[data-test-readlist-purpose]";
const EDIT_TRIGGER = '[data-test-action="readlist-purpose-edit"]';
const PENCIL = `${EDIT_TRIGGER} .readlist-purpose__pencil svg`;
const PURPOSE_TEXT = "[data-test-readlist-purpose-text]";
const PURPOSE_HEADING = `${PURPOSE_CARD} .readlist-purpose__heading`;
const BROWSE = ".readlist__browse";
const TABS_BAR = ".readlist__tabs-bar";
const TO_READ_TAB = '[data-test-filter="unread"]';
const READ_TAB = '[data-test-filter="read"]';
const INBOXES = "[data-test-readlist-inboxes]";
const INBOX_ROWS = "[data-test-preferences-inbox]";
const INBOXES_DESCRIPTION = "[data-test-inboxes-description]:last-of-type";
const CREATE_INBOX = '[data-test-action="create-inbox"]';
const CREATE_INBOX_ROW = "[data-test-inbox-create-row]";
const TABS = "[data-test-filters]";
const CHOICES = "[data-test-readlist-choices]";
const CHOICE_ROWS = "[data-test-readlist-choice]";
const CHOICE_REMOVE = '[data-test-action="remove-choice"]';
const ALERT = '[data-test-alert="readlist"]';
const ALERT_TITLE = `${ALERT} [data-test-alert-title]`;

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededInboxes = z.object({ ok: z.literal(true), addresses: z.array(z.string()) });
const SEEDED_CHOICES = [
	{
		url: "https://www.finewoodworking.com/project-guides/joinery/how-to-cut-a-dovetail-by-hand",
		anchorText: "How to cut a dovetail by hand",
		readerVerdict: "drop",
		createdAt: "2026-10-12T09:30:00.000Z",
	},
	{
		url: "https://staffeng.com/guides/writing-engineering-strategy",
		anchorText: "Writing an engineering strategy",
		readerVerdict: "keep",
		createdAt: "2026-10-14T18:05:00.000Z",
	},
] as const;

async function createVerifiedUser(page: Page, email: string): Promise<string> {
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	return CreatedUser.parse(await created.json()).userId;
}

async function loginAs(page: Page, email: string): Promise<void> {
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
}

async function createReadlistFromRail(page: Page, name: string): Promise<string> {
	await clickAndWaitForPageReload(page, await nameNewReadlist(page, name));
	await page.waitForFunction(() => new URL(window.location.href).searchParams.has("queue"));
	const slug = new URL(page.url()).searchParams.get("queue");
	assert.ok(slug, "creating a readlist must land the reader on it");
	return slug;
}

async function openPreferences(page: Page, stamp: string): Promise<{ userId: string; slug: string }> {
	const email = `readlist-preferences-visual-${stamp}@example.com`;
	const userId = await createVerifiedUser(page, email);
	await loginAs(page, email);

	await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
	const slug = await createReadlistFromRail(page, "New Readlist");
	await clickAndWaitForPageReload(page, page.locator(PREFERENCES_TAB));
	await page.waitForSelector(SMART_FILING);
	await page.mouse.move(5, 5);
	return { userId, slug };
}

async function seedInboxes(
	page: Page,
	input: { userId: string; inboxes: readonly { name: string; readlist?: string }[] },
): Promise<string[]> {
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-inbox-addresses`, { data: input });
	assert.equal(seeded.status(), 201, "the e2e inbox fixture must answer the seed request");
	return SeededInboxes.parse(await seeded.json()).addresses;
}

async function reopenPreferences(page: Page, input: { slug: string; query?: string }): Promise<void> {
	await page.goto(
		`${BASE_URL}/queue/queues/${input.slug}/preferences${input.query ?? ""}`,
		{ waitUntil: "domcontentloaded" },
	);
	await page.waitForSelector(SMART_FILING);
	await page.mouse.move(5, 5);
}

async function createReadlistByRequest(page: Page, label: string): Promise<string> {
	const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label } });
	assert.equal(created.status(), 200, "a readlist under the cap must be created and landed on");
	const slug = new URL(created.url()).searchParams.get("queue");
	assert.ok(slug, "creating a readlist must land the reader on it");
	return slug;
}

async function openPreferencesByRequest(page: Page, stamp: string): Promise<{ userId: string; slug: string }> {
	const email = `readlist-preferences-visual-${stamp}@example.com`;
	const userId = await createVerifiedUser(page, email);
	await loginAs(page, email);
	const slug = await createReadlistByRequest(page, "New Readlist");
	await reopenPreferences(page, { slug });
	return { userId, slug };
}

async function seedPurpose(page: Page, slug: string): Promise<void> {
	const saved = await page.request.post(`${BASE_URL}/queue/queues/${slug}/preferences`, {
		form: { purpose: PURPOSE },
	});
	assert.equal(saved.status(), 200, "a saved purpose must land back on the preferences tab");
	await reopenPreferences(page, { slug });
}

async function openSetPreferences(page: Page, stamp: string): Promise<{ userId: string; slug: string }> {
	const opened = await openPreferences(page, stamp);
	await seedPurpose(page, opened.slug);
	return opened;
}

const UNREAD_CHECKS = [
	{ state: "running", total: 1240, leftOut: 0, checked: 320, added: 14, unchecked: 0, checksUsed: 320 },
	{ state: "done", total: 412, leftOut: 36, checked: 412, added: 27, unchecked: 3, checksUsed: 415 },
	{ state: "limit", total: 1240, leftOut: 36, checked: 997, added: 58, unchecked: 3, checksUsed: 1000 },
	{ state: "stopped", total: 1240, leftOut: 0, checked: 320, added: 14, unchecked: 0, checksUsed: 320 },
] as const;
type UnreadCheckSeed = (typeof UNREAD_CHECKS)[number];

async function showUnreadCheck(page: Page, input: { userId: string; slug: string; check: UnreadCheckSeed }): Promise<void> {
	const { userId, slug, check } = input;
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-unread-check`, { data: { userId, slug, ...check } });
	assert.equal(seeded.status(), 201, "the e2e unread check fixture must answer the seed request");
	await page.route("**/preferences/smart/unread", (route) => route.abort());
	await reopenPreferences(page, { slug });
}

async function wizardOpen(page: Page): Promise<void> {
	await page.waitForSelector(`${PANEL}:popover-open`);
	await waitForBrandFonts(page, ["Inter"]);
}

async function unsetShown(page: Page): Promise<void> {
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "regular");
	await expect(page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`)).not.toBeChecked();
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function tickSmartToggle(page: Page): Promise<void> {
	await toggleSmartWithKeyboard(page);
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "draft");
	await expect(page).toHaveURL(/[?&]smart_toggle=1&smart=1$/);
	await keepsToggleFocused(page);
}

async function untickSmartToggle(page: Page): Promise<void> {
	await toggleSmartWithKeyboard(page);
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "regular");
	await expect(page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`)).not.toBeChecked();
	await expect(page.locator(PURPOSE_CARD)).toHaveCount(0);
	await expect(page).toHaveURL(/\/preferences$/);
	await keepsToggleFocused(page);
}

async function retickSmartToggle(page: Page): Promise<void> {
	await toggleSmartWithKeyboard(page);
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "smart");
	await expect(page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`)).toBeChecked();
	await expect(page.locator(PURPOSE_TEXT)).toHaveText(PURPOSE_PREVIEW);
	await expect(page).toHaveURL(/\/preferences$/);
	await keepsToggleFocused(page);
}

async function toggleSmartWithKeyboard(page: Page): Promise<void> {
	const toggle = page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`);
	await expect.poll(() => page.evaluate(htmxIsLive)).toBe(true);
	await expect(page.locator(".htmx-settling")).toHaveCount(0);
	await toggle.focus();
	await toggle.press("Space");
}

async function keepsToggleFocused(page: Page): Promise<void> {
	const toggle = page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`);
	await expect(page.locator(".htmx-settling")).toHaveCount(0);
	await expect(toggle).toBeFocused();
	await toggle.blur();
	await expect(toggle).not.toBeFocused();
}

async function draftShown(page: Page): Promise<void> {
	await expect(page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`)).toBeChecked();
	await expect(page.locator(`${SMART_SECTION} ${SMART_CONVERT}`)).toBeVisible();
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function smartToggleShown(page: Page): Promise<void> {
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "smart");
	await expect(page.locator(`${SMART_SECTION} ${SMART_TOGGLE}`)).toBeChecked();
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function purposeShown(page: Page): Promise<void> {
	await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "smart");
	await expect(page.locator(PURPOSE_CARD)).toBeVisible();
	await expect(page.locator(PURPOSE_TEXT)).toHaveText(PURPOSE_PREVIEW);
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function editFocusedSettled(page: Page): Promise<void> {
	await purposeShown(page);
	await expect(page.locator(SETUP_GUIDE)).toBeVisible();
	await page.evaluate(neutraliseVolatileChrome, { volatile: VOLATILE_CHROME, times: [] });
	await page.locator(EDIT_TRIGGER).focus();
	await page.mouse.move(0, 0);
}

async function editDialogOpen(page: Page): Promise<void> {
	await purposeShown(page);
	await page.click(EDIT_TRIGGER);
	await wizardOpen(page);
	await expect(page.locator(PANEL_FIELD)).toHaveValue(PURPOSE);
	await page.mouse.move(0, 0);
}

async function refusedInTheDialog(page: Page): Promise<void> {
	await purposeShown(page);
	await page.click(EDIT_TRIGGER);
	await wizardOpen(page);
	await page.locator(PANEL_FIELD).fill("   ");
	await page.click(PANEL_SAVE);
	await expect(page.locator(PANEL_ERROR)).not.toBeEmpty();
	await expect(page.locator(PANEL_FIELD)).toBeFocused();
	await page.mouse.move(0, 0);
}

async function refusedInline(page: Page): Promise<void> {
	await expect(page.locator(INLINE)).toBeVisible();
	await expect(page.locator(INLINE_ERROR)).not.toBeEmpty();
	await expect(page.locator(INLINE_FIELD)).toBeFocused();
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

function near(input: { actual: number; expected: number; within: number }): boolean {
	return Math.abs(input.actual - input.expected) <= input.within;
}

function stackedInOrder(parts: readonly (readonly [string, { y: number; height: number }])[]): void {
	for (let index = 1; index < parts.length; index++) {
		const [name, part] = parts[index];
		const [aboveName, above] = parts[index - 1];
		assert.ok(part.y >= above.y + above.height, `the ${name} must sit below the ${aboveName}, not beside it`);
	}
}

async function headerHoldsOnlyTheTitle(page: Page, header: string): Promise<void> {
	const children = await page.locator(header).evaluate((element) => element.children.length);
	assert.equal(children, 1, "the dialog's header must hold its title alone, with no close control");
}

async function choiceRowEndsAtTheField(
	page: Page,
	parts: { cancel: string; save: string; field: string },
): Promise<void> {
	const [cancel, save, field] = [
		await measuredBox(page, parts.cancel),
		await measuredBox(page, parts.save),
		await measuredBox(page, parts.field),
	];
	assert.ok(
		near({ actual: cancel.y, expected: save.y, within: 0.5 }),
		`Cancel and Save must share one row, measured ${cancel.y}px and ${save.y}px`,
	);
	assert.ok(
		near({ actual: save.x - (cancel.x + cancel.width), expected: 8, within: 0.5 }),
		`Cancel must end 8px before Save, measured ${save.x - (cancel.x + cancel.width)}px`,
	);
	assert.ok(
		near({ actual: save.x + save.width, expected: field.x + field.width, within: 1 }),
		`Save must end where the field ends, measured ${save.x + save.width}px and ${field.x + field.width}px`,
	);
}

async function questionLeadsTheFieldThenTheChoiceRow(page: Page): Promise<void> {
	const panel = await measuredBox(page, PANEL);
	assert.ok(near({ actual: panel.width, expected: 600, within: 1 }), `the dialog must be 600px wide, measured ${panel.width}px`);
	await headerHoldsOnlyTheTitle(page, PANEL_HEADER);
	const [field, row] = [await measuredBox(page, PANEL_FIELD), await measuredBox(page, PANEL_ROW)];
	stackedInOrder([
		["question", await measuredBox(page, PANEL_TITLE)],
		["explanation", await measuredBox(page, PANEL_BODY)],
		["field's label", await measuredBox(page, PANEL_LABEL)],
		["purpose field", field],
		["choice row", row],
	]);
	assert.ok(
		near({ actual: row.y - (field.y + field.height), expected: 24, within: 1 }),
		`the choices must sit 24px under the field, measured ${row.y - (field.y + field.height)}px`,
	);
	await choiceRowEndsAtTheField(page, { cancel: PANEL_CANCEL, save: PANEL_SAVE, field: PANEL_FIELD });
}

async function editTitlesTheTaskAboveTheQuestion(page: Page): Promise<void> {
	const [title, subheading, body] = [
		await measuredBox(page, PANEL_TITLE),
		await measuredBox(page, PANEL_SUBHEADING),
		await measuredBox(page, PANEL_BODY),
	];
	assert.ok(
		near({ actual: subheading.y - (title.y + title.height), expected: 18, within: 1 }),
		`the question must sit 18px under the task title, measured ${subheading.y - (title.y + title.height)}px`,
	);
	const sizes = await page.evaluate(
		(selectors) => selectors.map((selector) => {
			const element = document.querySelector(selector);
			if (!element) throw new Error(`"${selector}" must be rendered to read its type size`);
			return Number.parseFloat(getComputedStyle(element).fontSize);
		}),
		[PANEL_TITLE, PANEL_SUBHEADING],
	);
	for (const size of sizes) {
		assert.ok(near({ actual: size, expected: 18, within: 0.5 }), `the task title and question must both set at 18px, measured ${size}px`);
	}
	assert.ok(subheading.y + subheading.height <= body.y, "the question must sit above the explanation");
	await questionLeadsTheFieldThenTheChoiceRow(page);
}

async function errorRowStaysOneLine(page: Page): Promise<void> {
	await choiceRowEndsAtTheField(page, { cancel: INLINE_CANCEL, save: INLINE_SAVE, field: INLINE_FIELD });
}

async function refusalSitsBetweenTheFieldAndTheChoiceRow(page: Page): Promise<void> {
	const [field, error, row] = [
		await measuredBox(page, PANEL_FIELD),
		await measuredBox(page, PANEL_ERROR),
		await measuredBox(page, PANEL_ROW),
	];
	stackedInOrder([
		["question", await measuredBox(page, PANEL_TITLE)],
		["explanation", await measuredBox(page, PANEL_BODY)],
		["purpose field", field],
		["reason", error],
		["choice row", row],
	]);
	assert.ok(
		near({ actual: error.y - (field.y + field.height), expected: 8, within: 1 }),
		`the reason must sit 8px under the field, measured ${error.y - (field.y + field.height)}px`,
	);
	assert.ok(
		near({ actual: row.y - (error.y + error.height), expected: 24, within: 1 }),
		`the choices must sit 24px under the reason, measured ${row.y - (error.y + error.height)}px`,
	);
	await choiceRowEndsAtTheField(page, { cancel: PANEL_CANCEL, save: PANEL_SAVE, field: PANEL_FIELD });
}

async function smartSectionLeadsTheColumn(page: Page): Promise<void> {
	const [bar, smart, inboxes, gmail] = [
		await measuredBox(page, TABS),
		await measuredBox(page, SMART_SECTION),
		await measuredBox(page, INBOXES),
		await measuredBox(page, GMAIL_SENDERS),
	];
	stackedInOrder([
		["tabs", bar],
		["Smart section", smart],
		["inboxes section", inboxes],
		["Gmail newsletters", gmail],
	]);
	assert.ok(
		near({ actual: smart.y - (bar.y + bar.height), expected: 32, within: 1 }),
		`the Smart section must sit 32px under the tabs, measured ${smart.y - (bar.y + bar.height)}px`,
	);
	assert.equal(smart.x, inboxes.x, "the Smart section must share the inboxes section's column");
	assert.equal(smart.width, inboxes.width, "the Smart section must span the inboxes section's width");
}

async function purposeCardInsets(page: Page): Promise<void> {
	const [card, heading, purpose, glyph] = [
		await measuredBox(page, PURPOSE_CARD),
		await measuredBox(page, PURPOSE_HEADING),
		await measuredBox(page, PURPOSE_TEXT),
		await measuredBox(page, PENCIL),
	];
	assert.ok(
		near({ actual: heading.x - card.x, expected: 17, within: 1 }),
		`the Purpose title must start 17px inside the card, measured ${heading.x - card.x}px`,
	);
	assert.ok(
		near({ actual: purpose.x, expected: heading.x, within: 1 }),
		`the purpose must start where its title starts, measured ${purpose.x - heading.x}px apart`,
	);
	assert.ok(purpose.y >= heading.y + heading.height, "the purpose must sit under its title");
	assert.ok(
		near({ actual: card.x + card.width - (glyph.x + glyph.width), expected: 17, within: 1 }),
		`the pencil must end 17px inside the card's right edge, measured ${card.x + card.width - (glyph.x + glyph.width)}px`,
	);
	assert.ok(
		near({ actual: glyph.y + glyph.height / 2, expected: heading.y + heading.height / 2, within: 1 }),
		"the pencil must sit level with the Purpose title",
	);
}

async function purposeCardLeadsTheTabs(page: Page, tabs: string): Promise<void> {
	const [main, card] = [await measuredBox(page, MAIN_COLUMN), await measuredBox(page, PURPOSE_CARD)];
	assert.ok(
		near({ actual: card.y - main.y, expected: 0, within: 1 }),
		`the Purpose card must lead the main column, measured ${card.y - main.y}px under its top`,
	);
	await purposeCardSitsOverTheTabs(page, tabs);
}

async function purposeCardSitsOverTheTabs(page: Page, tabs: string): Promise<void> {
	const [card, bar] = [await measuredBox(page, PURPOSE_CARD), await measuredBox(page, tabs)];
	assert.ok(
		near({ actual: bar.y - (card.y + card.height), expected: 32, within: 1 }),
		`the tabs must sit 32px under the Purpose card, measured ${bar.y - (card.y + card.height)}px`,
	);
	await purposeCardInsets(page);
}

async function purposeCardSitsAboveTheTabs(page: Page): Promise<void> {
	await purposeCardLeadsTheTabs(page, TABS);
	const [tabs, smart] = [await measuredBox(page, TABS), await measuredBox(page, SMART_SECTION)];
	assert.ok(
		near({ actual: smart.y - (tabs.y + tabs.height), expected: 32, within: 1 }),
		`the Smart section must sit 32px under the tabs, measured ${smart.y - (tabs.y + tabs.height)}px`,
	);
}

async function listingPurposeLeadsTheTabs(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	await purposeCardLeadsTheTabs(page, TABS_BAR);
}

async function phoneListingPurposeLeadsTheTabs(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	await purposeCardSitsOverTheTabs(page, TABS_BAR);
}

async function listingPurposeShown(page: Page): Promise<void> {
	await expect(page.locator(PURPOSE_TEXT)).toHaveText(PURPOSE_PREVIEW);
	await expect(page.locator(`${BROWSE} .readlist-empty`)).toBeVisible();
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function neverScrollsSideways(page: Page): Promise<void> {
	const overflows = await page.evaluate(pageOverflowsSideways);
	assert.equal(overflows, false, "the preferences page must never scroll sideways");
}

async function railBesideMainBesideSide(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	const [rail, main, side] = [
		await measuredBox(page, RAIL),
		await measuredBox(page, MAIN_COLUMN),
		await measuredBox(page, SIDE),
	];
	assert.ok(rail.x + rail.width <= main.x, "the rail must sit left of the main column");
	assert.ok(main.x + main.width <= side.x, "the side column must sit right of the main column");
}

async function pageFitsTheClip(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	assert.ok(viewport, "a whole-page capture needs a fixed viewport to size its clip");
	const target = await measuredBox(page, MAIN);
	assert.ok(
		target.y + target.height <= viewport.height,
		`the whole-page clip runs to ${Math.ceil(target.y + target.height)}px, past the ${viewport.height}px viewport a clip can reach`,
	);
}

async function editShowsItsFocusRing(page: Page): Promise<void> {
	await railBesideMainBesideSide(page);
	await pageFitsTheClip(page);
	const ring = await page.locator(EDIT_TRIGGER).evaluate((edit) => ({
		focusVisible: edit.matches(":focus-visible"),
		outline: getComputedStyle(edit).outlineWidth,
	}));
	assert.deepEqual(ring, { focusVisible: true, outline: "2px" }, "the focused purpose must draw its 2px focus ring")
}

async function phoneGuideSitsBetweenRailAndTabs(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	const [rail, guide, card, tabs] = [
		await measuredBox(page, RAIL),
		await measuredBox(page, SETUP_GUIDE),
		await measuredBox(page, PURPOSE_CARD),
		await measuredBox(page, TABS),
	];
	assert.ok(rail.y + rail.height <= guide.y, "the setup guide must follow the readlist rail on a phone");
	assert.ok(guide.y + guide.height <= card.y, "the setup guide must lead the Purpose card on a phone");
	assert.ok(card.y + card.height <= tabs.y, "the Purpose card must lead the tabs on a phone");
}

async function smartSectionLeadsThePhoneColumn(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	await smartSectionLeadsTheColumn(page);
}

async function smartSectionStandsAloneUnderTheTabs(page: Page): Promise<void> {
	await neverScrollsSideways(page);
	const [bar, smart] = [await measuredBox(page, TABS), await measuredBox(page, SMART_SECTION)];
	assert.ok(
		near({ actual: smart.y - (bar.y + bar.height), expected: 32, within: 1 }),
		`the Smart section must sit 32px under the tabs, measured ${smart.y - (bar.y + bar.height)}px`,
	);
	await expect(page.locator(`${INBOXES}, ${GMAIL_SENDERS}, ${CHOICES}`)).toHaveCount(0);
}

function themed(input: Omit<VisualCheckpoint, "name">, name: string): VisualCheckpoint {
	return { ...input, name };
}

const UNSET: Omit<VisualCheckpoint, "name"> = {
	settled: unsetShown,
	geometry: smartSectionLeadsTheColumn,
	target: SMART_SECTION,
	capture: "element",
	pinnedText: [],
};

const DRAFT: Omit<VisualCheckpoint, "name"> = {
	settled: draftShown,
	geometry: smartSectionStandsAloneUnderTheTabs,
	target: SMART_SECTION,
	capture: "element",
	pinnedText: [],
};

const SMART_VIEW: Omit<VisualCheckpoint, "name"> = {
	settled: smartToggleShown,
	geometry: smartSectionStandsAloneUnderTheTabs,
	target: SMART_SECTION,
	capture: "element",
	pinnedText: [],
};

const SET: Omit<VisualCheckpoint, "name"> = {
	settled: purposeShown,
	geometry: purposeCardSitsAboveTheTabs,
	target: PURPOSE_CARD,
	capture: "element",
	pinnedText: [],
};

async function unreadSectionKeepsOneColumn(page: Page): Promise<void> {
	await smartSectionStandsAloneUnderTheTabs(page);
	const lines = await page.locator(`${SMART_UNREAD} > :not(noscript)`).evaluateAll((elements) =>
		elements.map((element) => {
			const { left, top, bottom } = element.getBoundingClientRect();
			return { left, top, bottom };
		}),
	);
	const [heading, ...rest] = lines;
	assert.ok(heading, "the unread section must lead with its heading");
	for (const [index, line] of rest.entries()) {
		assert.ok(near({ actual: line.left, expected: heading.left, within: 0.5 }), "every line must share the heading's left edge");
		const gap = line.top - lines[index].bottom;
		assert.ok(near({ actual: gap, expected: 12, within: 1 }), `the lines must sit 12px apart, measured ${gap}px`);
	}
	const section = await measuredBox(page, SMART_UNREAD);
	for (const button of await page.locator(SMART_UNREAD_BUTTON).all()) {
		const box = await button.boundingBox();
		assert.ok(box && box.width < section.width * 0.75, "the button must keep its own width");
	}
}

function unreadCheckView(state: UnreadCheckSeed["state"]): Omit<VisualCheckpoint, "name"> {
	return {
		settled: async (page) => {
			await smartToggleShown(page);
			await expect(page.locator(SMART_UNREAD)).toHaveAttribute("data-test-smart-unread", state);
		},
		geometry: unreadSectionKeepsOneColumn,
		target: SMART_SECTION,
		capture: "element",
		pinnedText:
			state === "limit" ? [{ selector: `${SMART_UNREAD} time[data-local-time]`, text: "Dec 26, 2026, 00:00 UTC" }] : [],
	};
}

const EDIT_FOCUSED: Omit<VisualCheckpoint, "name"> = {
	settled: editFocusedSettled,
	geometry: editShowsItsFocusRing,
	target: MAIN,
	capture: "page-from-top",
	pinnedText: [],
};

const EDIT: Omit<VisualCheckpoint, "name"> = {
	settled: editDialogOpen,
	geometry: editTitlesTheTaskAboveTheQuestion,
	target: PANEL,
	capture: "element",
	pinnedText: [],
};

const ERROR: Omit<VisualCheckpoint, "name"> = {
	settled: refusedInTheDialog,
	geometry: refusalSitsBetweenTheFieldAndTheChoiceRow,
	target: PANEL,
	capture: "element",
	pinnedText: [],
};

const ERROR_INLINE_LIGHT: VisualCheckpoint = {
	name: "readlist-preferences-error-inline-light",
	settled: refusedInline,
	geometry: errorRowStaysOneLine,
	target: INLINE,
	capture: "element",
	pinnedText: [],
};

const UNSET_PHONE: VisualCheckpoint = {
	...UNSET,
	name: "readlist-preferences-unset-phone",
	geometry: smartSectionLeadsThePhoneColumn,
};

const PHONE_SUFFIX: Record<(typeof THEMES)[number], string> = { light: "", dark: "-dark" };

const SET_PHONE: VisualCheckpoint = {
	...SET,
	name: "readlist-preferences-set-phone",
	geometry: phoneGuideSitsBetweenRailAndTabs,
};

async function emptyListingLaysOutLikeItsRegularSibling(page: Page): Promise<void> {
	const [card, button] = [
		await measuredBox(page, ".readlist-empty"),
		await measuredBox(page, "[data-test-empty-action]"),
	];
	assert.equal(button.height, 48, "the empty Smart Readlist's button must be as tall as the regular one's");
	const offCentre = Math.abs(button.x + button.width / 2 - (card.x + card.width / 2));
	assert.ok(offCentre <= 1, `the button must sit in the middle of the card, not ${offCentre}px off it`);
}

function emptyListingView(action: "check-unread" | "see-progress"): Omit<VisualCheckpoint, "name"> {
	return {
		settled: async (page) => {
			await listingPurposeShown(page);
			await expect(page.locator("[data-test-empty-action]")).toHaveCount(1);
			await expect(page.locator(`[data-test-empty-action="${action}"]`)).toBeVisible();
		},
		geometry: async (page) => {
			await listingPurposeLeadsTheTabs(page);
			await emptyListingLaysOutLikeItsRegularSibling(page);
		},
		target: BROWSE,
		capture: "element",
		pinnedText: [],
	};
}

const LISTING_OFFER = emptyListingView("check-unread");

const LISTING_RUNNING = emptyListingView("see-progress");

function onPhone(view: Omit<VisualCheckpoint, "name">): Omit<VisualCheckpoint, "name"> {
	return {
		...view,
		geometry: async (page) => {
			await phoneListingPurposeLeadsTheTabs(page);
			await emptyListingLaysOutLikeItsRegularSibling(page);
		},
	};
}

const PINNED_INBOX_ADDRESSES = [
	"news-a1b2c3@read.place",
	"tech-d4e5f6@read.place",
	"deals-g7h8i9@read.place",
];

async function inboxesSectionSitsUnderTheTabsInTheSmartColumn(page: Page): Promise<void> {
	const [bar, inboxes, smart] = [
		await measuredBox(page, TABS),
		await measuredBox(page, INBOXES),
		await measuredBox(page, SMART_SECTION),
	];
	assert.ok(inboxes.y >= bar.y + bar.height, "the inboxes section must stack under the tabs, not beside them");
	assert.equal(inboxes.x, smart.x, "the inboxes section must share the Smart section's column");
	assert.equal(inboxes.width, smart.width, "the inboxes section must span the Smart section's width");
}

async function inboxesEmpty(page: Page): Promise<void> {
	await expect(page.locator(INBOXES)).toHaveAttribute("data-test-inboxes-state", "empty");
	await expect(page.locator(CREATE_INBOX)).toBeVisible();
	await waitForBrandFonts(page, ["Inter"]);
}

async function createInboxCentredUnderTheDescription(page: Page): Promise<void> {
	await inboxesSectionSitsUnderTheTabsInTheSmartColumn(page);
	const [inboxes, description, create] = [
		await measuredBox(page, INBOXES),
		await measuredBox(page, INBOXES_DESCRIPTION),
		await measuredBox(page, CREATE_INBOX_ROW),
	];
	assert.ok(
		create.y >= description.y + description.height,
		"the form to create a custom email must sit under the section's description",
	);
	assert.ok(
		Math.abs(create.x + create.width / 2 - (inboxes.x + inboxes.width / 2)) <= 1,
		"the form to create a custom email must be centred in the section",
	);
}

async function inboxesListed(page: Page): Promise<void> {
	await expect(page.locator(INBOXES)).toHaveAttribute("data-test-inboxes-state", "listed");
	await expect(page.locator(INBOX_ROWS)).toHaveCount(PINNED_INBOX_ADDRESSES.length);
	await waitForBrandFonts(page, ["Inter"]);
}

async function eachInboxLeadsWithItsNameAndEndsWithItsRoute(page: Page): Promise<void> {
	await inboxesSectionSitsUnderTheTabsInTheSmartColumn(page);
	let above = await measuredBox(page, INBOXES_DESCRIPTION);
	for (let position = 1; position <= PINNED_INBOX_ADDRESSES.length; position++) {
		const row = `${INBOX_ROWS}:nth-child(${position})`;
		const [box, name, destination, route] = [
			await measuredBox(page, row),
			await measuredBox(page, `${row} [data-test-inbox-name]`),
			await measuredBox(page, `${row} [data-test-inbox-destination]`),
			await measuredBox(page, `${row} .readlist-inboxes__route`),
		];
		assert.ok(box.y >= above.y + above.height, `inbox ${position} must sit below what comes before it`);
		assert.ok(
			route.y >= destination.y + destination.height,
			`inbox ${position}'s checkbox must sit under where the inbox goes`,
		);
		assert.equal(route.x, name.x, `inbox ${position}'s checkbox must line up with its name`);
		above = box;
	}
}

function inboxesListedCheckpoint(input: {
	name: string;
	addresses: readonly string[];
}): VisualCheckpoint {
	return {
		name: input.name,
		settled: inboxesListed,
		geometry: eachInboxLeadsWithItsNameAndEndsWithItsRoute,
		target: INBOXES,
		capture: "element",
		pinnedText: input.addresses.map((address, index) => ({
			selector: `[data-test-preferences-inbox="${address}"] [data-test-inbox-address]`,
			text: PINNED_INBOX_ADDRESSES[index],
		})),
	};
}

async function inboxUnavailableAlertShown(page: Page): Promise<void> {
	await expect(page.locator(ALERT)).toBeVisible();
	await expect(page.locator(ALERT_TITLE)).toHaveText("That custom email isn't available");
	await waitForBrandFonts(page, ["Inter"]);
}

async function alertLeadsTheColumnAboveTheTabs(page: Page): Promise<void> {
	const [alert, tabs, smart] = [
		await measuredBox(page, ALERT),
		await measuredBox(page, TABS),
		await measuredBox(page, SMART_SECTION),
	];
	assert.ok(alert.y + alert.height <= tabs.y, "the alert must sit above the tabs it concerns");
	assert.equal(alert.x, smart.x, "the alert must share the main column's left edge");
	assert.equal(alert.width, smart.width, "the alert must span the main column");
}

const INBOXES_EMPTY_LIGHT: VisualCheckpoint = {
	name: "readlist-preferences-inboxes-empty-light",
	settled: inboxesEmpty,
	geometry: createInboxCentredUnderTheDescription,
	target: INBOXES,
	capture: "element",
	pinnedText: [],
};

const INBOX_UNAVAILABLE_LIGHT: VisualCheckpoint = {
	name: "readlist-preferences-inbox-unavailable-light",
	settled: inboxUnavailableAlertShown,
	geometry: alertLeadsTheColumnAboveTheTabs,
	target: ALERT,
	capture: "element",
	pinnedText: [],
};

const GMAIL_SENDERS = "[data-test-readlist-gmail-senders]";
const GMAIL_CONNECT = `${GMAIL_SENDERS} [data-test-action="connect-gmail"]`;
const GMAIL_CHECKLIST_ROWS = `${GMAIL_SENDERS} [data-test-gmail-checklist-row]`;
const GMAIL_AUTOSAVE = `${GMAIL_SENDERS} [data-gmail-autosave]`;
const STATUS_TOAST_MESSAGE = "#status-toast [data-test-toast-message]";

async function gmailSendersIn(page: Page, state: "connect" | "picker"): Promise<void> {
	await expect(page.locator(GMAIL_SENDERS)).toHaveAttribute("data-test-gmail-senders-state", state);
	await waitForBrandFonts(page, ["Inter"]);
}

async function gmailConnectOffered(page: Page): Promise<void> {
	await gmailSendersIn(page, "connect");
	await expect(page.locator(GMAIL_CONNECT)).toBeVisible();
}

async function gmailPickerListed(page: Page): Promise<void> {
	await gmailSendersIn(page, "picker");
	await expect(page.locator("html")).toHaveAttribute("data-gmail-picker-attached", "");
	await expect(page.locator(GMAIL_CHECKLIST_ROWS)).toHaveCount(2);
	await expect(page.locator(GMAIL_AUTOSAVE)).toBeAttached();
}

async function gmailSendersFollowTheInboxes(page: Page): Promise<void> {
	const [inboxes, gmail] = [await measuredBox(page, INBOXES), await measuredBox(page, GMAIL_SENDERS)];
	assert.ok(gmail.y >= inboxes.y + inboxes.height, "the Gmail newsletters must sit under the inboxes");
	assert.ok(Math.abs(gmail.x - inboxes.x) <= 1, "the Gmail newsletters must share the inboxes' left edge");
	assert.ok(Math.abs(gmail.width - inboxes.width) <= 1, "the Gmail newsletters must span the inboxes' width");
}

const GMAIL_CONNECT_LIGHT: VisualCheckpoint = {
	name: "readlist-preferences-gmail-connect-light",
	settled: gmailConnectOffered,
	geometry: gmailSendersFollowTheInboxes,
	target: GMAIL_SENDERS,
	capture: "element",
	pinnedText: [],
};

const GMAIL_PICKER_LIGHT: VisualCheckpoint = {
	name: "readlist-preferences-gmail-picker-light",
	settled: gmailPickerListed,
	geometry: gmailSendersFollowTheInboxes,
	target: GMAIL_SENDERS,
	capture: "element",
	pinnedText: [],
};

const GMAIL_NEWSLETTERS = [
	{ email: "dan@tldr.tech", name: "Dan at TLDR" },
	{ email: "crew@morningbrew.com", name: "Brew Crew" },
] as const;

const GMAIL_NEWSLETTERS_PAST_THE_CARD = [
	...GMAIL_NEWSLETTERS,
	{ email: "hello@theopencircle.co", name: "The Open Circle" },
	{ email: "news@platformer.news", name: "Platformer" },
	{ email: "digest@hackernewsletter.com", name: "Hacker Newsletter" },
] as const;

const GMAIL_SENDER_PICKER = `${GMAIL_SENDERS} [data-test-gmail-sender-picker]`;
const GMAIL_SENDER_MENU = `${GMAIL_SENDER_PICKER} .gmail__picker-menu`;
const GMAIL_SENDER_OPTIONS = `${GMAIL_SENDER_PICKER} [data-test-gmail-sender-option]`;

async function everySenderOptionPaintsPastTheCard(page: Page): Promise<void> {
	const [menu, card] = [await measuredBox(page, GMAIL_SENDER_MENU), await measuredBox(page, GMAIL_SENDERS)];
	assert.ok(
		menu.y + menu.height > card.y + card.height,
		"the open sender menu must reach below the Gmail card for the clipping check to mean anything",
	);
	const hits = await page.locator(GMAIL_SENDER_OPTIONS).evaluateAll((options) =>
		options.map((option) => {
			const box = option.getBoundingClientRect();
			return option.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
		}),
	);
	assert.deepEqual(
		hits,
		hits.map(() => true),
		"every sender option must take the pointer past the Gmail card's bottom edge",
	);
}

async function seedGmailSenders(
	page: Page,
	input: { userId: string; namespace: string; senders: readonly { email: string; name: string }[] },
): Promise<void> {
	await page.context().addCookies([{ name: "e2e_catalog_ns", value: input.namespace, url: BASE_URL }]);
	const catalog = await page.request.post(`${BASE_URL}/e2e/seed-newsletter-catalog`, {
		data: {
			namespace: input.namespace,
			records: input.senders.map((newsletter) => ({
				from: newsletter.email,
				name: newsletter.name,
				status: "approved",
				evidence: [],
				createdAt: "2026-09-01T00:00:00.000Z",
				updatedAt: "2026-09-01T00:00:00.000Z",
			})),
		},
	});
	assert.equal(catalog.status(), 201, "the newsletter catalog seed must be accepted");
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-gmail-state`, {
		data: { userId: input.userId, discoveredSenders: input.senders },
	});
	assert.equal(seeded.status(), 201, "the Gmail seed must connect the reader's mailbox");
}

async function listInboxes(
	page: Page,
	input: { userId: string; slug: string; elsewhere: string },
): Promise<readonly string[]> {
	const addresses = await seedInboxes(page, {
		userId: input.userId,
		inboxes: [{ name: "news", readlist: input.slug }, { name: "tech", readlist: input.elsewhere }, { name: "deals" }],
	});
	await reopenPreferences(page, { slug: input.slug });
	return addresses;
}

async function openListedInboxes(page: Page, stamp: string): Promise<readonly string[]> {
	const opened = await openPreferences(page, stamp);
	return listInboxes(page, { ...opened, elsewhere: await createReadlistFromRail(page, "New Readlist 2") });
}

async function openListedInboxesByRequest(page: Page, stamp: string): Promise<readonly string[]> {
	const opened = await openPreferencesByRequest(page, stamp);
	return listInboxes(page, { ...opened, elsewhere: await createReadlistByRequest(page, "New Readlist 2") });
}

test.describe("Readlist preferences panel", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	for (const theme of THEMES) {
		test(`offers to make the readlist smart while it has no purpose (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openPreferences(page, `unset-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(UNSET, `readlist-preferences-unset-${theme}`));
		});

		test(`previews the purpose form alone once the Smart Readlist toggle is ticked (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openPreferences(page, `draft-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await tickSmartToggle(page);
			await captureCheckpoint(page, themed(DRAFT, `readlist-preferences-draft-${theme}`));
		});

		test(`shows a Smart Readlist its ticked toggle and Sources (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSetPreferences(page, `smart-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(SMART_VIEW, `readlist-preferences-smart-${theme}`));
		});

		for (const check of UNREAD_CHECKS) {
			test(`shows a Smart Readlist its unread check when ${check.state} (${theme})`, async ({ page }, testInfo) => {
				await page.emulateMedia({ colorScheme: theme });
				const opened = await openSetPreferences(page, `unread-${check.state}-${theme}-${testInfo.workerIndex}-${Date.now()}`);
				await showUnreadCheck(page, { ...opened, check });
				await captureCheckpoint(
					page,
					themed(unreadCheckView(check.state), `readlist-preferences-smart-unread-${check.state}-${theme}`),
				);
			});
		}

		test(`shows the saved purpose with a pencil to edit it (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSetPreferences(page, `set-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(SET, `readlist-preferences-set-${theme}`));
		});

		test(`titles the edit dialog with the task above its question (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSetPreferences(page, `edit-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(EDIT, `readlist-preferences-edit-${theme}`));
		});

		test(`refuses a blank purpose in the dialog (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSetPreferences(page, `error-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(ERROR, `readlist-preferences-error-${theme}`));
		});
	}

	test("lands a refused purpose on the inline form with its reason (light)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const { slug } = await openPreferences(page, `error-inline-light-${testInfo.workerIndex}-${Date.now()}`);
		await seedPurpose(page, slug);
		await reopenPreferences(page, { slug, query: "?preferences_error=invalid-purpose" });
		await captureCheckpoint(page, ERROR_INLINE_LIGHT);
	});

	test("turns a Smart Readlist off and back on from the keyboard, with its purpose and the toggle's focus kept", async ({ page }, testInfo) => {
		await openSetPreferences(page, `toggle-off-on-${testInfo.workerIndex}-${Date.now()}`);
		await untickSmartToggle(page);
		await retickSmartToggle(page);
	});
});

const SMART_NAME = "AI Coding / LLM";
const LONG_SMART_NAME = "AI Coding / LLM Research";
const HAND_PICKED_ROW = `${RAIL} [data-test-readlist="~hand-picked"]`;
const SWITCHER_TOGGLE = `${RAIL} .readlist-nav__switcher-toggle`;

function smartRow(slug: string): string {
	return `${RAIL} [data-test-readlist="${slug}"]`;
}

async function openSmartReadlist(page: Page, input: { stamp: string; name: string; home: "all" | "smart" }): Promise<string> {
	const email = `readlist-preferences-visual-${input.stamp}@example.com`;
	await createVerifiedUser(page, email);
	await loginAs(page, email);
	const created = await page.request.post(`${BASE_URL}/queue/queues`, { form: { label: input.name } });
	assert.equal(created.status(), 200, "a readlist under the cap must be created and landed on");
	const slug = new URL(created.url()).searchParams.get("queue");
	assert.ok(slug, "creating a readlist must land the reader on it");
	await seedPurpose(page, slug);
	await setHome(page, input.home === "smart" ? slug : "default");
	await page.goto(`${BASE_URL}/queue?queue=${slug}`, { waitUntil: "domcontentloaded" });
	await page.mouse.move(5, 5);
	return slug;
}

async function setHome(page: Page, slug: string): Promise<void> {
	await page.goto(`${BASE_URL}/queue?queue=${slug}`, { waitUntil: "domcontentloaded" });
	const form = page.locator(`[data-test-readlist-menu="${slug}"] form:has([data-test-action="readlist-set-home"])`).first();
	const action = await form.getAttribute("action");
	assert.ok(action, `the "${slug}" readlist's menu must offer set-home`);
	const returnTo = await form.locator('[name="returnTo"]').inputValue();
	const saved = await page.request.post(`${BASE_URL}${action}`, { form: { returnTo } });
	assert.equal(saved.status(), 200, "setting the home readlist must land back on a readlist page");
}

interface RowGeometry {
	row: DOMRect;
	icon: DOMRect;
	name: DOMRect;
	nameLineHeight: number;
	menu: DOMRect;
	sparkle: DOMRect | null;
	home: DOMRect | null;
}

async function rowGeometry(page: Page, link: string): Promise<RowGeometry> {
	const geometry = await page.locator(link).evaluate((anchor) => {
		const item = anchor.closest("li");
		const icon = anchor.querySelector(":scope > .readlist-nav__icon, :scope > svg");
		const name = anchor.querySelector("[data-test-readlist-label]");
		const menu = item?.querySelector(":scope > .readlist-nav__menu > summary");
		if (!item || !icon || !name || !menu) return undefined;
		const box = (element: Element): DOMRect => element.getBoundingClientRect().toJSON();
		const sparkle = anchor.querySelector(".readlist-nav__smart");
		const home = item.querySelector(":scope > .readlist-nav__home");
		return {
			row: box(item),
			icon: box(icon),
			name: box(name),
			nameLineHeight: Number.parseFloat(getComputedStyle(name).lineHeight),
			menu: box(menu),
			sparkle: sparkle && box(sparkle),
			home: home && box(home),
		};
	});
	assert.ok(geometry, `"${link}" must render its icon, its name and its overflow menu`);
	return geometry;
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
	return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function sparkleSitsInTheFolderCorner(geometry: RowGeometry): void {
	assert.ok(geometry.sparkle, "a Smart Readlist row must draw the sparkle");
	expect(geometry.icon.width).toBeCloseTo(24, 0);
	expect(near({ actual: geometry.sparkle.right, expected: geometry.icon.right + 6, within: 1 })).toBe(true);
	expect(near({ actual: geometry.sparkle.top, expected: geometry.icon.top - 6, within: 1 })).toBe(true);
	expect(geometry.sparkle.left).toBeGreaterThan(geometry.icon.left + geometry.icon.width / 2 - 1);
	expect(geometry.sparkle.right).toBeLessThanOrEqual(geometry.name.left);
}

async function smartRowAlignsWithHandPicked(page: Page, slug: string): Promise<void> {
	const smart = await rowGeometry(page, smartRow(slug));
	const handPicked = await rowGeometry(page, HAND_PICKED_ROW);
	expect(smart.name.height).toBeLessThanOrEqual(smart.nameLineHeight + 1);
	expect(near({ actual: smart.row.height, expected: handPicked.row.height, within: 0.5 })).toBe(true);
	expect(near({ actual: smart.icon.left, expected: handPicked.icon.left, within: 0.5 })).toBe(true);
	expect(near({ actual: smart.name.left, expected: handPicked.name.left, within: 0.5 })).toBe(true);
	expect(near({ actual: smart.name.left - smart.icon.right, expected: 8, within: 0.5 })).toBe(true);
	expect(near({ actual: smart.menu.left, expected: handPicked.menu.left, within: 0.5 })).toBe(true);
	expect(near({ actual: smart.menu.width, expected: handPicked.menu.width, within: 0.5 })).toBe(true);
	sparkleSitsInTheFolderCorner(smart);
}

async function longSmartHomeRowKeepsItsPartsApart(page: Page, slug: string): Promise<void> {
	const smart = await rowGeometry(page, smartRow(slug));
	assert.ok(smart.home, "the home readlist's row must carry the Home badge");
	sparkleSitsInTheFolderCorner(smart);
	expect(overlaps(smart.name, smart.home)).toBe(false);
	expect(overlaps(smart.name, smart.menu)).toBe(false);
	expect(overlaps(smart.home, smart.menu)).toBe(false);
	expect(smart.name.right).toBeLessThanOrEqual(smart.home.left);
	expect(smart.home.right).toBeLessThanOrEqual(smart.menu.left);
}

async function phoneSwitcherMarksTheSmartReadlist(page: Page): Promise<void> {
	const geometry = await page.locator(SWITCHER_TOGGLE).evaluate((toggle) => {
		const icon = toggle.querySelector(".readlist-nav__icon");
		const sparkle = toggle.querySelector(".readlist-nav__smart");
		const name = toggle.querySelector(".readlist-row__label");
		if (!icon || !sparkle || !name) return undefined;
		return {
			icon: icon.getBoundingClientRect().toJSON(),
			sparkle: sparkle.getBoundingClientRect().toJSON(),
			name: name.getBoundingClientRect().toJSON(),
		};
	});
	assert.ok(geometry, "the collapsed switcher must mark the current Smart Readlist's folder");
	expect(near({ actual: geometry.sparkle.right, expected: geometry.icon.right + 6, within: 1 })).toBe(true);
	expect(geometry.sparkle.right).toBeLessThanOrEqual(geometry.name.left);
}

async function smartRailSettled(page: Page): Promise<void> {
	await expect(page.locator(`${RAIL} [data-test-readlist-smart] .readlist-nav__smart svg`).first()).toBeVisible();
	await expect(page.locator(HAND_PICKED_ROW)).toBeVisible();
}

async function smartSwitcherSettled(page: Page): Promise<void> {
	await expect(page.locator(`${SWITCHER_TOGGLE} .readlist-nav__smart svg`)).toBeVisible();
}

test.describe("Readlist preferences page", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP_TALL });

	for (const theme of THEMES) {
		test(`rings the focused purpose, in the readlist's own page (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSetPreferences(page, `edit-focused-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(EDIT_FOCUSED, `readlist-preferences-edit-focused-${theme}`));
		});
	}
});

test.describe("Readlist preferences on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	test("offers to make the readlist smart on a phone (light)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openPreferencesByRequest(page, `unset-phone-${testInfo.workerIndex}-${Date.now()}`);
		await captureCheckpoint(page, UNSET_PHONE);
	});

	test("offers to make the readlist smart on a phone (dark)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openPreferencesByRequest(page, `unset-phone-dark-${testInfo.workerIndex}-${Date.now()}`);
		await captureCheckpoint(page, { ...UNSET_PHONE, name: "readlist-preferences-unset-phone-dark" });
	});

	for (const theme of THEMES) {
		test(`previews the purpose form alone on a phone once the toggle is ticked (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openPreferencesByRequest(page, `draft-phone-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await tickSmartToggle(page);
			await captureCheckpoint(page, themed(DRAFT, `readlist-preferences-draft-phone${PHONE_SUFFIX[theme]}`));
		});

		test(`shows a Smart Readlist its ticked toggle on a phone (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			const { slug } = await openPreferencesByRequest(page, `smart-phone-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await seedPurpose(page, slug);
			await captureCheckpoint(page, themed(SMART_VIEW, `readlist-preferences-smart-phone${PHONE_SUFFIX[theme]}`));
		});

		for (const check of UNREAD_CHECKS) {
			test(`shows a Smart Readlist its unread check on a phone when ${check.state} (${theme})`, async ({ page }, testInfo) => {
				await page.emulateMedia({ colorScheme: theme });
				const opened = await openPreferencesByRequest(
					page,
					`unread-phone-${check.state}-${theme}-${testInfo.workerIndex}-${Date.now()}`,
				);
				await seedPurpose(page, opened.slug);
				await showUnreadCheck(page, { ...opened, check });
				await captureCheckpoint(
					page,
					themed(
						unreadCheckView(check.state),
						`readlist-preferences-smart-unread-${check.state}-phone${PHONE_SUFFIX[theme]}`,
					),
				);
			});
		}
	}

	test("puts the setup guide between the readlist rail and the tabs on a phone (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const { slug } = await openPreferencesByRequest(page, `set-phone-${testInfo.workerIndex}-${Date.now()}`);
		await seedPurpose(page, slug);
		await captureCheckpoint(page, SET_PHONE);
	});
});

async function openListingTab(page: Page, tab: string): Promise<void> {
	await clickAndWaitForPageReload(page, page.locator(tab));
	await expect(page.locator(`${tab}[aria-current="page"]`)).toHaveCount(1);
	await page.mouse.move(5, 5);
}

async function openListingWithPurpose(page: Page, input: { stamp: string; tab: string }): Promise<void> {
	const { slug } = await openPreferencesByRequest(page, input.stamp);
	await seedPurpose(page, slug);
	await openListingTab(page, input.tab);
}

async function openListingWhileChecking(page: Page, stamp: string): Promise<void> {
	const opened = await openPreferencesByRequest(page, stamp);
	await seedPurpose(page, opened.slug);
	await showUnreadCheck(page, { ...opened, check: UNREAD_CHECKS[0] });
	await openListingTab(page, TO_READ_TAB);
}

test.describe("Readlist purpose on the listing tabs", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	for (const theme of THEMES) {
		test(`shows the purpose above To read's tabs (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openListingWithPurpose(page, { stamp: `to-read-${theme}-${testInfo.workerIndex}-${Date.now()}`, tab: TO_READ_TAB });
			await captureCheckpoint(page, themed(LISTING_OFFER, `readlist-purpose-to-read-${theme}`));
		});

		test(`points an empty Smart Readlist at its running check (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openListingWhileChecking(page, `to-read-running-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(LISTING_RUNNING, `readlist-purpose-to-read-running-${theme}`));
		});
	}

	test("shows the purpose above Read's tabs (light)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openListingWithPurpose(page, { stamp: `read-light-${testInfo.workerIndex}-${Date.now()}`, tab: READ_TAB });
		await captureCheckpoint(page, themed(LISTING_OFFER, "readlist-purpose-read-light"));
	});

	test("edits the purpose from To read and lands back on To read", async ({ page }, testInfo) => {
		await openListingWithPurpose(page, { stamp: `to-read-edit-${testInfo.workerIndex}-${Date.now()}`, tab: TO_READ_TAB });
		await page.click(EDIT_TRIGGER);
		await wizardOpen(page);
		await expect(page.locator(PANEL_FIELD)).toHaveValue(PURPOSE);
		await page.locator(PANEL_FIELD).fill(EDITED_PURPOSE);
		await clickAndWaitForPageReload(page, page.locator(PANEL_SAVE));

		await expect(page.locator(PURPOSE_TEXT)).toHaveText(EDITED_PURPOSE);
		await expect(page.locator(`${TO_READ_TAB}[aria-current="page"]`)).toHaveCount(1);
		await expect(page.locator(SMART_FILING)).toHaveCount(0);
	});
});

test.describe("Readlist purpose on a phone's listing", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	for (const theme of THEMES) {
		test(`shows the purpose above To read's tabs on a phone (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openListingWithPurpose(page, { stamp: `to-read-phone-${theme}-${testInfo.workerIndex}-${Date.now()}`, tab: TO_READ_TAB });
			await captureCheckpoint(page, themed(onPhone(LISTING_OFFER), `readlist-purpose-to-read-phone${PHONE_SUFFIX[theme]}`));
		});

		test(`points an empty Smart Readlist at its running check on a phone (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openListingWhileChecking(page, `to-read-running-phone-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, themed(onPhone(LISTING_RUNNING), `readlist-purpose-to-read-running-phone${PHONE_SUFFIX[theme]}`));
		});
	}
});

test.describe("Readlist preferences at the reflow minimum", () => {
	test.use({ timezoneId: "UTC", viewport: WCAG_REFLOW_MINIMUM });

	test("never scrolls sideways at 320px, with or without a purpose", async ({ page }, testInfo) => {
		const { slug } = await openPreferencesByRequest(page, `reflow-${testInfo.workerIndex}-${Date.now()}`);
		await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "regular");
		await neverScrollsSideways(page);
		await seedPurpose(page, slug);
		await expect(page.locator(SMART_SECTION)).toHaveAttribute("data-test-smart-filing", "smart");
		await expect(page.locator(PURPOSE_CARD)).toBeVisible();
		await neverScrollsSideways(page);
	});
});

async function choicesListed(page: Page): Promise<void> {
	await expect(page.locator(`${CHOICE_ROWS} [data-test-choice-text]`)).toHaveText([
		"Kept in New Readlist · Writing an engineering strategy · staffeng.com · Oct 14, 2026",
		"Not in New Readlist · How to cut a dovetail by hand · finewoodworking.com · Oct 12, 2026",
	]);
	await waitForBrandFonts(page, ["Inter"]);
	await page.mouse.move(0, 0);
}

async function eachChoiceEndsWithItsRemove(page: Page): Promise<void> {
	const [smart, choices] = [await measuredBox(page, SMART_SECTION), await measuredBox(page, CHOICES)];
	assert.ok(
		near({ actual: choices.y - (smart.y + smart.height), expected: 32, within: 1 }),
		`Your choices must sit 32px under the Smart section, measured ${choices.y - (smart.y + smart.height)}px`,
	);
	assert.equal(choices.x, smart.x, "Your choices must share the Smart section's column");
	assert.equal(choices.width, smart.width, "Your choices must span the Smart section's width");
	await expect(page.locator(`${CHOICES} ~ *`)).toHaveCount(0);
	for (let position = 1; position <= SEEDED_CHOICES.length; position++) {
		const row = `${CHOICE_ROWS}:nth-child(${position})`;
		const [box, remove] = [await measuredBox(page, row), await measuredBox(page, `${row} ${CHOICE_REMOVE}`)];
		assert.ok(
			remove.x + remove.width <= box.x + box.width && remove.x + remove.width >= box.x + box.width - 24,
			`choice ${position} must end with its Remove, measured ${box.x + box.width - (remove.x + remove.width)}px short of the row's edge`,
		);
	}
}

function choicesListedCheckpoint(theme: (typeof THEMES)[number]): VisualCheckpoint {
	return {
		name: `readlist-preferences-choices-listed-${theme}`,
		settled: choicesListed,
		geometry: eachChoiceEndsWithItsRemove,
		target: CHOICES,
		capture: "element",
		pinnedText: [],
	};
}

async function openRememberedChoices(page: Page, stamp: string): Promise<void> {
	const { userId, slug } = await openPreferences(page, stamp);
	await seedPurpose(page, slug);
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-readlist-fit-overrides`, {
		data: { userId, readlist: slug, choices: SEEDED_CHOICES },
	});
	assert.equal(seeded.status(), 201, "the e2e choices fixture must answer the seed request");
	await reopenPreferences(page, { slug });
}

test.describe("Readlist preferences choices", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	for (const theme of THEMES) {
		test(`lists the reader's remembered choices, newest first, each with Remove (${theme})`, async ({
			page,
		}, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openRememberedChoices(page, `choices-listed-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await captureCheckpoint(page, choicesListedCheckpoint(theme));
		});
	}
});

test.describe("Readlist preferences inboxes", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	test("offers to create an inbox while the reader has none (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openPreferences(page, `inboxes-empty-light-${testInfo.workerIndex}-${Date.now()}`);
		await captureCheckpoint(page, INBOXES_EMPTY_LIGHT);
	});

	test("says an inbox that can't be routed isn't available (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const { slug } = await openPreferences(
			page,
			`inbox-unavailable-light-${testInfo.workerIndex}-${Date.now()}`,
		);
		await reopenPreferences(page, { slug, query: "?preferences_error=unknown-inbox" });
		await captureCheckpoint(page, INBOX_UNAVAILABLE_LIGHT);
	});
});

test.describe("Readlist preferences inboxes listed", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP_TALL });

	test("lists each inbox with where it goes and the one move that changes it (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const addresses = await openListedInboxes(
			page,
			`inboxes-listed-light-${testInfo.workerIndex}-${Date.now()}`,
		);
		await expect(page.locator(`${INBOX_ROWS} [data-test-inbox-destination]`)).toHaveText([
			"Saves to All",
			"Saves to All and New Readlist",
			"Saves to All and New Readlist 2",
		]);
		await captureCheckpoint(
			page,
			inboxesListedCheckpoint({ name: "readlist-preferences-inboxes-listed-light", addresses }),
		);
	});

	test("lists each inbox with where it goes and the one move that changes it (dark)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "dark" });
		const addresses = await openListedInboxes(
			page,
			`inboxes-listed-dark-${testInfo.workerIndex}-${Date.now()}`,
		);
		await captureCheckpoint(
			page,
			inboxesListedCheckpoint({ name: "readlist-preferences-inboxes-listed-dark", addresses }),
		);
	});
});

test.describe("Readlist preferences inboxes listed on a phone", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE_TALL });

	for (const theme of THEMES) {
		test(`lists each inbox with what it saves and where it goes on a phone (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			const addresses = await openListedInboxesByRequest(
				page,
				`inboxes-phone-${theme}-${testInfo.workerIndex}-${Date.now()}`,
			);
			await captureCheckpoint(
				page,
				inboxesListedCheckpoint({
					name: `readlist-preferences-inboxes-listed-phone${PHONE_SUFFIX[theme]}`,
					addresses,
				}),
			);
		});
	}
});

test.describe("Readlist preferences Gmail newsletters", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP_TALL });

	test("offers to connect Gmail while the mailbox is not connected (light)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		await openPreferences(page, `gmail-connect-light-${testInfo.workerIndex}-${Date.now()}`);
		await captureCheckpoint(page, GMAIL_CONNECT_LIGHT);
	});

	test("lists the mailbox's senders to tick for this readlist once Gmail is connected (light)", async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const stamp = `gmail-picker-light-${testInfo.workerIndex}-${Date.now()}`;
		const { userId, slug } = await openPreferences(page, stamp);
		await seedGmailSenders(page, { userId, namespace: `readlist-preferences-visual-${stamp}`, senders: GMAIL_NEWSLETTERS });
		await reopenPreferences(page, { slug });
		await captureCheckpoint(page, GMAIL_PICKER_LIGHT);
		await page.locator(`${GMAIL_SENDERS} [id="gmail-sender-dan@tldr.tech"]`).check();
		await expect(page.locator(STATUS_TOAST_MESSAGE)).toHaveText("Preferences saved");
	});

	test("opens the sender picker past the bottom of the Gmail card", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const stamp = `gmail-picker-open-${testInfo.workerIndex}-${Date.now()}`;
		const { userId, slug } = await openPreferences(page, stamp);
		await seedGmailSenders(page, {
			userId,
			namespace: `readlist-preferences-visual-${stamp}`,
			senders: GMAIL_NEWSLETTERS_PAST_THE_CARD,
		});
		await reopenPreferences(page, { slug });
		await expect(page.locator(GMAIL_CHECKLIST_ROWS)).toHaveCount(GMAIL_NEWSLETTERS_PAST_THE_CARD.length);
		await expect(page.locator("html")).toHaveAttribute("data-gmail-picker-attached", "");
		await page.locator(`${GMAIL_SENDER_PICKER} summary`).click();
		await expect(page.locator(GMAIL_SENDER_PICKER)).toHaveAttribute("open", "");
		await expect(page.locator(GMAIL_SENDER_OPTIONS)).toHaveCount(GMAIL_NEWSLETTERS_PAST_THE_CARD.length);
		await page.locator(GMAIL_SENDER_MENU).scrollIntoViewIfNeeded();
		await everySenderOptionPaintsPastTheCard(page);
	});

	test("keeps both senders ticked in quick succession once the page is reopened", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const stamp = `gmail-autosave-${testInfo.workerIndex}-${Date.now()}`;
		const { userId, slug } = await openPreferences(page, stamp);
		await seedGmailSenders(page, { userId, namespace: `readlist-preferences-visual-${stamp}`, senders: GMAIL_NEWSLETTERS });
		await reopenPreferences(page, { slug });
		await gmailPickerListed(page);
		await page.locator(`${GMAIL_SENDERS} [id="gmail-sender-dan@tldr.tech"]`).check();
		await page.locator(`${GMAIL_SENDERS} [id="gmail-sender-crew@morningbrew.com"]`).check();
		await expect(page.locator(STATUS_TOAST_MESSAGE)).toHaveText("Preferences saved");
		await reopenPreferences(page, { slug });
		await gmailPickerListed(page);
		await expect(page.locator(`${GMAIL_SENDERS} [id="gmail-sender-dan@tldr.tech"]`)).toBeChecked();
		await expect(page.locator(`${GMAIL_SENDERS} [id="gmail-sender-crew@morningbrew.com"]`)).toBeChecked();
	});
});

test.describe("Smart Readlist in the readlist sidebar", () => {
	test.use({ timezoneId: "UTC", viewport: DESKTOP });

	for (const theme of THEMES) {
		test(`marks the folder with a sparkle and keeps "${SMART_NAME}" in line with Hand Picked (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			const slug = await openSmartReadlist(page, { stamp: `rail-smart-${theme}-${testInfo.workerIndex}-${Date.now()}`, name: SMART_NAME, home: "all" });
			await captureCheckpoint(page, {
				name: `readlist-rail-smart-${theme}`,
				settled: smartRailSettled,
				geometry: (settled) => smartRowAlignsWithHandPicked(settled, slug),
				target: RAIL,
				capture: "element",
				pinnedText: [],
			});
		});
	}

	test("keeps a long Smart Readlist name, its Home badge and its menu apart (light)", async ({ page }, testInfo) => {
		await page.emulateMedia({ colorScheme: "light" });
		const slug = await openSmartReadlist(page, { stamp: `rail-smart-home-${testInfo.workerIndex}-${Date.now()}`, name: LONG_SMART_NAME, home: "smart" });
		await captureCheckpoint(page, {
			name: "readlist-rail-smart-home-light",
			settled: smartRailSettled,
			geometry: (settled) => longSmartHomeRowKeepsItsPartsApart(settled, slug),
			target: RAIL,
			capture: "element",
			pinnedText: [],
		});
	});
});

test.describe("Smart Readlist in the phone switcher", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	for (const theme of THEMES) {
		test(`marks the current Smart Readlist's folder in the collapsed switcher (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await openSmartReadlist(page, { stamp: `switcher-smart-${theme}-${testInfo.workerIndex}-${Date.now()}`, name: SMART_NAME, home: "all" });
			await captureCheckpoint(page, {
				name: `readlist-switcher-smart-${theme}`,
				settled: smartSwitcherSettled,
				geometry: phoneSwitcherMarksTheSmartReadlist,
				target: SWITCHER_TOGGLE,
				capture: "element",
				pinnedText: [],
			});
		});
	}
});

const APP_SAVED_TOAST = "#status-toast [data-test-toast]";

async function appSavedToastRestsInTheCorner(page: Page): Promise<void> {
	const box = await measuredBox(page, APP_SAVED_TOAST);
	assert.ok(box.x + box.width <= PHONE.width, "the saved toast stays inside the app sheet's width");
	assert.ok(box.y + box.height <= PHONE.height, "the saved toast sits above the bottom of the app sheet");
}

test.describe("Readlist preferences in the iOS and Android apps", () => {
	test.use({ timezoneId: "UTC", viewport: PHONE });

	for (const theme of THEMES) {
		test(`floats the saved toast over the app's preferences sheet (${theme})`, async ({ page }, testInfo) => {
			await page.emulateMedia({ colorScheme: theme });
			await page.route("**/client-dist/toast.client.js", (route) => route.abort());
			const { slug } = await openPreferencesByRequest(page, `app-saved-${theme}-${testInfo.workerIndex}-${Date.now()}`);
			await reopenPreferences(page, { slug, query: "?preferences_saved=1&platform=ios&shell=app" });
			await expect(page.locator("#toast-live-region")).toHaveCount(1);
			await captureCheckpoint(page, {
				name: `readlist-preferences-saved-toast-app-shell-${theme}`,
				settled: async (settledPage) => {
					await expect(settledPage.locator(`${APP_SAVED_TOAST} [data-test-toast-message]`)).toHaveText("Preferences saved");
					await waitForBrandFonts(settledPage, ["Inter"]);
				},
				geometry: appSavedToastRestsInTheCorner,
				target: APP_SAVED_TOAST,
				capture: "element",
				pinnedText: [],
			});
		});
	}
});
