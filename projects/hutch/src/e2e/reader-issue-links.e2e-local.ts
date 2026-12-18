import assert from "node:assert/strict";
import { expect, pinCdnFixtures, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import type { APIRequestContext, Page } from "@playwright/test";
import { z } from "zod";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const POLL_SETTLE_MS = 20000;

const PANEL = "[data-test-reader-issue-links]";
const POLLING_PANEL = `${PANEL}[data-test-issue-links-poll]`;
const TRACKED_ORDINAL = "0000";
const BLOCKED_ORDINAL = "0001";
const TRACKER_URL = "https://link.mail.beehiiv.com/ss/c/u001.issue-story";
const BLOCKED_URL = "https://tracker.news.test/c/the-blocked-one";
const PUBLISHER_URL = "https://publisher.test/the-story";

const rowOf = (ordinal: string) => `${PANEL} [data-test-issue-link="${ordinal}"]`;
const linkOf = (ordinal: string) => `${rowOf(ordinal)} a.issue-links__link`;
const hostOf = (ordinal: string) => `${rowOf(ordinal)} [data-test-issue-link-host]`;
const saveOf = (ordinal: string) => `${rowOf(ordinal)} [data-test-issue-link-save-state]`;

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededIssue = z.object({ articleId: z.string() });
const SettledPreview = z.object({ settled: z.literal("settled") });

interface SeededReader {
	userId: string;
	receivedAtMessageId: string;
	readerPath: string;
}

async function seedIssueAndLogIn(page: Page, stamp: string): Promise<SeededReader> {
	const email = `reader-issue-links-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password: PASSWORD, verified: true } });
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	const receivedAtMessageId = `2026-11-28T09:00:00.000Z#<issue-${stamp}@news.test>`;
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-email-issue`, {
		data: {
			userId,
			receivedAtMessageId,
			senderEmail: "news@news.test",
			subject: "Weekly links",
			content: "<p>This week's links.</p>",
			links: [
				{ url: TRACKER_URL, anchorText: "The story", status: "failed", failureReason: "blocked" },
				{ url: BLOCKED_URL, anchorText: "The blocked one", status: "failed", failureReason: "blocked" },
			],
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must save the email issue");
	const { articleId } = SeededIssue.parse(await seeded.json());
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return { userId, receivedAtMessageId, readerPath: `/queue/${articleId}/view` };
}

async function settlePreview(
	request: APIRequestContext,
	params: { reader: SeededReader; ordinal: string; result: Record<string, unknown> },
): Promise<void> {
	const response = await request.post(`${BASE_URL}/e2e/settle-email-link-preview`, {
		data: {
			userId: params.reader.userId,
			receivedAtMessageId: params.reader.receivedAtMessageId,
			ordinal: params.ordinal,
			result: params.result,
		},
	});
	assert.equal(response.status(), 200, "the settle endpoint must answer");
	SettledPreview.parse(await response.json());
}

async function openReader(page: Page, readerPath: string): Promise<void> {
	await page.goto(`${BASE_URL}${readerPath}`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector("body.page-reader");
	await expect(page.locator(PANEL)).toHaveCount(1);
}

test.describe("The reader's Links in this issue panel", () => {
	test.use({ viewport: { width: 1280, height: 900 } });

	test("a tracker row follows its resolved destination live, keeps a blocked row, and saves", async ({ page, browser, context }, testInfo) => {
		const reader = await seedIssueAndLogIn(page, `${testInfo.workerIndex}-${testInfo.repeatEachIndex}-${Date.now()}`);
		await openReader(page, reader.readerPath);

		await expect(page.locator(POLLING_PANEL)).toHaveCount(1);
		await expect(page.locator(PANEL)).toHaveAttribute("hx-trigger", "every 3s");
		await expect(page.locator(linkOf(TRACKED_ORDINAL))).toHaveAttribute("href", TRACKER_URL);
		await expect(page.locator(hostOf(TRACKED_ORDINAL))).toHaveText("link.mail.beehiiv.com");
		await expect(page.locator(linkOf(BLOCKED_ORDINAL))).toHaveAttribute("href", BLOCKED_URL);

		await settlePreview(page.request, {
			reader,
			ordinal: TRACKED_ORDINAL,
			result: { kind: "resolved", destination: PUBLISHER_URL, metadata: { title: "The publisher's story", excerpt: "An excerpt.", siteName: "Publisher" } },
		});
		await expect
			.poll(() => page.locator(linkOf(TRACKED_ORDINAL)).getAttribute("href"), { timeout: POLL_SETTLE_MS })
			.toBe(PUBLISHER_URL);
		await expect(page.locator(hostOf(TRACKED_ORDINAL))).toHaveText("publisher.test");
		await expect(page.locator(POLLING_PANEL)).toHaveCount(1);

		await settlePreview(page.request, { reader, ordinal: BLOCKED_ORDINAL, result: { kind: "unavailable", outcome: "blocked" } });
		await expect.poll(() => page.locator(POLLING_PANEL).count(), { timeout: POLL_SETTLE_MS }).toBe(0);
		await expect(page.locator(PANEL)).toHaveAttribute("data-issue-links-state", "ready");
		await expect(page.locator(linkOf(BLOCKED_ORDINAL))).toHaveAttribute("href", BLOCKED_URL);
		await expect(page.locator(hostOf(BLOCKED_ORDINAL))).toHaveText("tracker.news.test");

		const noScript = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState() });
		await pinCdnFixtures(noScript);
		const staticPage = await noScript.newPage();
		await openReader(staticPage, reader.readerPath);
		await expect(staticPage.locator(linkOf(TRACKED_ORDINAL))).toHaveAttribute("href", PUBLISHER_URL);
		await expect(staticPage.locator(linkOf(BLOCKED_ORDINAL))).toHaveAttribute("href", BLOCKED_URL);
		await expect(staticPage.locator(POLLING_PANEL)).toHaveCount(0);
		await noScript.close();

		const save = page.locator(saveOf(TRACKED_ORDINAL));
		await expect(save).toHaveAttribute("data-test-issue-link-save-state", "unsaved");
		await save.click();
		await expect(page.locator(saveOf(TRACKED_ORDINAL))).toHaveAttribute("data-test-issue-link-save-state", "saved");
		await expect(page.locator(saveOf(BLOCKED_ORDINAL))).toHaveAttribute("data-test-issue-link-save-state", "unsaved");
		await expect(page.locator(linkOf(TRACKED_ORDINAL))).toHaveAttribute("href", PUBLISHER_URL);

		const rowBox = await page.locator(rowOf(TRACKED_ORDINAL)).boundingBox();
		const linkBox = await page.locator(linkOf(TRACKED_ORDINAL)).boundingBox();
		const saveBox = await page.locator(saveOf(TRACKED_ORDINAL)).boundingBox();
		assert(rowBox && linkBox && saveBox, "the saved row, its link and its save control are laid out");
		for (const inner of [linkBox, saveBox]) {
			expect(inner.width).toBeGreaterThan(0);
			expect(inner.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
			expect(inner.x + inner.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
			expect(inner.y).toBeGreaterThanOrEqual(rowBox.y - 0.5);
			expect(inner.y + inner.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
		}

		await page.goto(`${BASE_URL}/queue`, { waitUntil: "domcontentloaded" });
		await expect(page.locator(`[data-test-article] [data-test-open-original][href="${TRACKER_URL}"]`)).toBeVisible();
	});
});
