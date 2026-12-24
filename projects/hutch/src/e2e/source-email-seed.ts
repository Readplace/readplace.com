import assert from "node:assert/strict";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { requireEnv } from "@packages/require-env";
import { disableLocalTimeTick } from "./reader-failed-notice-visual.browser";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const CONTENT_FETCHED_AT = "2026-07-10T09:14:00.000Z";
const RECEIVED_AT = "2026-07-10T09:00:00.000Z";
const CATALOG_COOKIE = "e2e_catalog_ns";
const CATALOG_AT = "2026-09-01T00:00:00.000Z";
const EXCERPT = "A fixed excerpt, long enough to fill the card's excerpt line on a phone and on a desktop alike.";

export const NAMED_NEWSLETTER = { name: "The Weekly Dispatch", address: "hello@weekly-dispatch.example.com" };
const INBOX_ADDRESS = "inbox-abc123@read.place";

export interface EmailedArticle {
	key: string;
	title: string;
	senderEmail: string;
	subject?: string;
	channel: "gmail" | "inbox";
	summaryPending?: true;
}

const CreatedUser = z.object({ ok: z.literal(true), userId: z.string() });
const SeededArticle = z.object({ articleId: z.string() });

function receivedAtMessageId(key: string): string {
	return `${RECEIVED_AT}#<${key}@example.com>`;
}

export function emailPath(key: string): string {
	return `/inbox/${encodeURIComponent(receivedAtMessageId(key))}`;
}

function deliveryOf(article: EmailedArticle): object {
	const delivery = { channel: article.channel, receivedAtMessageId: receivedAtMessageId(article.key) };
	return article.channel === "inbox" ? { ...delivery, inboxAddress: INBOX_ADDRESS } : delivery;
}

async function seedCatalog(page: Page, namespace: string): Promise<void> {
	await page.context().addCookies([{ name: CATALOG_COOKIE, value: namespace, url: BASE_URL }]);
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-newsletter-catalog`, {
		data: {
			namespace,
			records: [
				{
					from: NAMED_NEWSLETTER.address,
					name: NAMED_NEWSLETTER.name,
					status: "approved",
					evidence: [],
					createdAt: CATALOG_AT,
					updatedAt: CATALOG_AT,
				},
			],
		},
	});
	assert.equal(seeded.status(), 201, "the newsletter catalog seed must be accepted");
}

async function seedEmailedArticle(page: Page, input: { article: EmailedArticle; userId: string; stamp: string }): Promise<string> {
	const { article, userId, stamp } = input;
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: `https://example.com/source-email-${article.key}-${stamp}`,
			title: article.title,
			content: "<p>Seeded body for the source email checks.</p>".repeat(12),
			contentFetchedAt: CONTENT_FETCHED_AT,
			savedByUserId: userId,
			provenance: {
				kind: "email",
				senderEmail: article.senderEmail,
				subject: article.subject,
				delivery: deliveryOf(article),
			},
			excerpt: EXCERPT,
			...(article.summaryPending
				? { summaryState: { status: "pending" } }
				: { generatedSummary: { summary: "Seeded summary.", excerpt: EXCERPT } }),
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the crawled article");
	return SeededArticle.parse(await seeded.json()).articleId;
}

export async function signInWithEmailedArticles(
	page: Page,
	input: { stamp: string; articles: readonly EmailedArticle[] },
): Promise<Map<string, string>> {
	await seedCatalog(page, `source-email-${input.stamp}`);
	const email = `source-email-${input.stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, {
		data: { email, password: PASSWORD, verified: true },
	});
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	const ids = new Map<string, string>();
	for (const article of input.articles) {
		ids.set(article.key, await seedEmailedArticle(page, { article, userId, stamp: input.stamp }));
	}
	await page.addInitScript(disableLocalTimeTick);
	await page.goto(`${BASE_URL}/login?return=%2Fqueue`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return ids;
}
