import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { expect, test, waitForBrandFonts } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { measureBoxes, measureTextFit, pageOverflowsSideways } from "./page-measurements.browser";
import { withoutPopoverSupport } from "./reader-delete-fixture";
import { stampNode } from "./reader-poll-stability.browser";
import { measurePanelPlacement, type PanelPlacement, panelPartsMissedByAHit } from "./source-email-panel.browser";
import { type EmailedArticle, emailPath, signInWithEmailedArticles } from "./source-email-seed";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const SETTLE_MS = 30_000;
const SCREEN_MARGIN = 8;
const LABEL_GAP = 4;
const TOLERANCE = 0.5;
const ONE_LINE_MAX_HEIGHT = 24;

const SMALL_PHONE = { width: 320, height: 640 };
const SCREENS_WITH_ROOM = [
	{ width: 390, height: 844 },
	{ width: 768, height: 1024 },
	{ width: 1280, height: 900 },
];

const PANEL = "[data-test-source-email]";
const OPEN_PANEL = `${PANEL}:popover-open`;
const OPEN_EMAIL = "[data-test-source-email-open]";
const FACTS_TOGGLE = "#article-header [data-test-reader-facts-toggle]";
const POLL_STAMP = { name: "data-test-poll-stamp", value: "before-polls" };

const OLDEST: EmailedArticle = {
	key: "oldest",
	title: "Sent to the custom email first",
	senderEmail: "stories@local.example.com",
	subject: "Fwd: New Local Stories",
	channel: "inbox",
};
const LONG_SUBJECT: EmailedArticle = {
	key: "long",
	title: "Between the other two",
	senderEmail: "the-friday-long-read@newsletters.example.com",
	subject:
		"Fwd: Re: The Friday Long Read, issue 214: how a small coastal town rebuilt its library after the flood and what happened next",
	channel: "gmail",
};
const NEWEST: EmailedArticle = {
	key: "newest",
	title: "Saved from an email without a stored subject",
	senderEmail: "reader@example.com",
	channel: "inbox",
};
const SAVED_OLDEST_FIRST = [OLDEST, LONG_SUBJECT, NEWEST];

interface Surface {
	name: string;
	source: string;
	label: string;
	trigger: string;
	fallback: string;
	open: (page: Page, articleId: string) => Promise<string>;
}

const CARD: Surface = {
	name: "a readlist card",
	source: "queue-card",
	label: ".readlist-article__via-label",
	trigger: "[data-test-article-via]",
	fallback: "[data-test-article-via-fallback]",
	open: async (page, articleId) => {
		await page.goto(`${BASE_URL}/queue`, { waitUntil: "load" });
		await waitForBrandFonts(page, ["Inter"]);
		return `[data-test-article="${articleId}"]`;
	},
};

const READER: Surface = {
	name: "the reader's header",
	source: "reader",
	label: ".article-body__fact-label",
	trigger: "[data-test-reader-provenance]",
	fallback: "[data-test-reader-provenance-fallback]",
	open: async (page, articleId) => {
		await page.goto(`${BASE_URL}/queue/${articleId}/view`, { waitUntil: "load" });
		await waitForBrandFonts(page, ["Inter"]);
		if (await page.locator(FACTS_TOGGLE).isVisible()) await page.locator(FACTS_TOGGLE).click();
		return "#article-header";
	},
};

function idOf(ids: Map<string, string>, article: EmailedArticle): string {
	const id = ids.get(article.key);
	assert.ok(id, `the article "${article.key}" must have been seeded`);
	return id;
}

function stampFor(name: string, workerIndex: number): string {
	return `${name}-${workerIndex}-${Date.now()}`;
}

async function expectWholeAndReachable(page: Page, scope: string, trigger: string): Promise<PanelPlacement> {
	const placement = await page.evaluate(measurePanelPlacement, {
		trigger: `${scope} ${trigger}`,
		panel: `${scope} ${OPEN_PANEL}`,
	});
	const { panel, viewport } = placement;
	const measured = JSON.stringify(placement);
	assert.ok(panel.x >= SCREEN_MARGIN - TOLERANCE, `the panel keeps its margin on the left, measured ${measured}`);
	assert.ok(
		panel.x + panel.width <= viewport.width - SCREEN_MARGIN + TOLERANCE,
		`the panel keeps its margin on the right, measured ${measured}`,
	);
	assert.ok(panel.y >= 0 && panel.y + panel.height <= viewport.height, `the panel is whole on screen, measured ${measured}`);
	assert.equal(placement.widerThanItself, false, "nothing in the panel runs past its side");
	assert.deepEqual(
		await page.evaluate(panelPartsMissedByAHit, `${scope} ${OPEN_PANEL}`),
		[],
		"a click anywhere in the panel lands on the panel",
	);
	return placement;
}

function assertBesideLabel(placement: PanelPlacement): void {
	const { panel, trigger } = placement;
	const above = trigger.y - (panel.y + panel.height);
	const below = panel.y - (trigger.y + trigger.height);
	assert.ok(
		[above, below].some((gap) => Math.abs(gap - LABEL_GAP) <= TOLERANCE),
		`the panel opens ${LABEL_GAP}px above or below its label, measured ${JSON.stringify(placement)}`,
	);
}

for (const surface of [CARD, READER]) {
	test.describe(`The email an article came from, on ${surface.name}`, () => {
		test("is named on one line at every width, and a long subject gives way with an ellipsis", async ({ page }, testInfo) => {
			const ids = await signInWithEmailedArticles(page, {
				stamp: stampFor(`line-${surface.source}`, testInfo.workerIndex),
				articles: SAVED_OLDEST_FIRST,
			});
			for (const viewport of [SMALL_PHONE, ...SCREENS_WITH_ROOM]) {
				await page.setViewportSize(viewport);
				const scope = await surface.open(page, idOf(ids, LONG_SUBJECT));
				const label = await page.evaluate(measureTextFit, `${scope} ${surface.trigger} ${surface.label}`);
				assert.ok(label.height <= ONE_LINE_MAX_HEIGHT, `the label is one line at ${viewport.width}px, measured ${label.height}px`);
				assert.ok(label.needed > label.painted, `the long subject is cut at ${viewport.width}px, measured ${JSON.stringify(label)}`);
				await expect(page.locator(`${scope} ${surface.trigger} ${surface.label}`)).toHaveCSS("text-overflow", "ellipsis");
				assert.equal(await page.evaluate(pageOverflowsSideways), false, `the page never scrolls sideways at ${viewport.width}px`);
			}
		});

		test("opens beside its label, whole and clickable past the edges around it", async ({ page }, testInfo) => {
			const ids = await signInWithEmailedArticles(page, {
				stamp: stampFor(`beside-${surface.source}`, testInfo.workerIndex),
				articles: SAVED_OLDEST_FIRST,
			});
			for (const viewport of SCREENS_WITH_ROOM) {
				await page.setViewportSize(viewport);
				for (const article of SAVED_OLDEST_FIRST) {
					const scope = await surface.open(page, idOf(ids, article));
					await page.locator(`${scope} ${surface.trigger}`).click();
					await expect(page.locator(`${scope} ${OPEN_PANEL}`)).toHaveCount(1);
					assertBesideLabel(await expectWholeAndReachable(page, scope, surface.trigger));
				}
			}
		});

		test("opens in the middle of a small phone when neither side of its label has room", async ({ page }, testInfo) => {
			const ids = await signInWithEmailedArticles(page, {
				stamp: stampFor(`middle-${surface.source}`, testInfo.workerIndex),
				articles: SAVED_OLDEST_FIRST,
			});
			await page.setViewportSize(SMALL_PHONE);
			const scope = await surface.open(page, idOf(ids, LONG_SUBJECT));
			await page.locator(`${scope} ${surface.trigger}`).click();
			await expect(page.locator(`${scope} ${OPEN_PANEL}`)).toHaveCount(1);
			const { panel, viewport } = await expectWholeAndReachable(page, scope, surface.trigger);
			const centre = { x: panel.x + panel.width / 2, y: panel.y + panel.height / 2 };
			assert.ok(
				Math.abs(centre.x - viewport.width / 2) <= TOLERANCE && Math.abs(centre.y - viewport.height / 2) <= TOLERANCE,
				`the panel sits in the middle of the screen, measured ${JSON.stringify({ panel, viewport })}`,
			);
		});

		test("opens from the keyboard on Open email, and Escape hands focus back to the label", async ({ page }, testInfo) => {
			const ids = await signInWithEmailedArticles(page, {
				stamp: stampFor(`keyboard-${surface.source}`, testInfo.workerIndex),
				articles: [OLDEST],
			});
			const scope = await surface.open(page, idOf(ids, OLDEST));
			const trigger = page.locator(`${scope} ${surface.trigger}`);
			await trigger.focus();
			await page.keyboard.press("Enter");
			await expect(page.locator(`${scope} ${OPEN_PANEL} ${OPEN_EMAIL}`)).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(page.locator(`${scope} ${OPEN_PANEL}`)).toHaveCount(0);
			await expect(trigger).toBeFocused();
			await trigger.press("Space");
			await expect(page.locator(`${scope} ${OPEN_PANEL} ${OPEN_EMAIL}`)).toBeFocused();
		});

		test("links straight to the email in a browser without popovers", async ({ page }, testInfo) => {
			const ids = await signInWithEmailedArticles(page, {
				stamp: stampFor(`fallback-${surface.source}`, testInfo.workerIndex),
				articles: [OLDEST],
			});
			await withoutPopoverSupport(page);
			const scope = await surface.open(page, idOf(ids, OLDEST));
			await expect(page.locator(`${scope} ${surface.trigger}`)).toBeHidden();
			await expect(page.locator(`${scope} ${surface.fallback}`)).toBeVisible();
			await expect(page.locator(`${scope} ${surface.fallback}`)).toHaveAttribute(
				"href",
				`${emailPath(OLDEST.key)}?utm_source=${surface.source}&utm_medium=internal&utm_content=open-source-email`,
			);
		});
	});
}

test.describe("The source email panel over what surrounds it", () => {
	test("opens the email from a click that lands outside the card it belongs to", async ({ page }, testInfo) => {
		const ids = await signInWithEmailedArticles(page, {
			stamp: stampFor("overhang", testInfo.workerIndex),
			articles: SAVED_OLDEST_FIRST,
		});
		await page.setViewportSize({ width: 1280, height: 900 });
		const scope = await CARD.open(page, idOf(ids, LONG_SUBJECT));
		await page.locator(`${scope} ${CARD.trigger}`).click();
		const subject = `${scope} ${OPEN_PANEL} [data-test-source-email-subject]`;
		const [card, covering] = await page.evaluate(measureBoxes, [scope, subject]);
		assert.ok(
			covering.y + covering.height / 2 < card.y,
			`the panel must hang over the card above for this click to mean anything, measured ${JSON.stringify({ card, covering })}`,
		);
		await page.locator(subject).click();
		await expect(page.locator(`${scope} ${OPEN_PANEL}`)).toHaveCount(1);
		const navigation = page.waitForRequest((request) => request.isNavigationRequest());
		await page.locator(`${scope} ${OPEN_PANEL} ${OPEN_EMAIL}`).click();
		assert.equal(new URL((await navigation).url()).pathname, emailPath(LONG_SUBJECT.key));
	});

	test("stays open while the reader's polls replace the row its label sits in, and hands focus to the new label when it closes", async ({ page }, testInfo) => {
		const pending: EmailedArticle = { ...OLDEST, summaryPending: true };
		const ids = await signInWithEmailedArticles(page, {
			stamp: stampFor("polls", testInfo.workerIndex),
			articles: [pending],
		});
		const scope = await READER.open(page, idOf(ids, pending));
		await page.locator(READER.trigger).evaluate(stampNode, POLL_STAMP);
		await page.locator(READER.trigger).click();
		await expect(page.locator(OPEN_PANEL)).toHaveCount(1);
		await expect(page.locator(`${READER.trigger}[${POLL_STAMP.name}]`)).toHaveCount(0, { timeout: SETTLE_MS });
		await expect(page.locator(READER.trigger)).toHaveCount(1);
		await expect(page.locator(OPEN_PANEL)).toHaveCount(1);
		assertBesideLabel(await expectWholeAndReachable(page, scope, READER.trigger));
		await page.keyboard.press("Escape");
		await expect(page.locator(OPEN_PANEL)).toHaveCount(0);
		await expect(page.locator(READER.trigger)).toBeFocused();
	});
});
