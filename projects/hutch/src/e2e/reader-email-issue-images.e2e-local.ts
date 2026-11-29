import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import type { Page, TestInfo } from "@playwright/test";
import { z } from "zod";
import { emailIssueArticleUrl, sanitizeEmailHtml } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { contrastRatio, expect, type Rgb, test, textMinimum } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;
const PASSWORD = "password123";
const CONTENT_FETCHED_AT = "2026-11-24T09:14:00.000Z";
const SENDER_HOST = "https://manager-mail.readplace.test";
const CDN = "https://cdn.readplace.test/email-images";
const TRACKING_LINK = "https://tracking.readplace.test/CL0/opaque/1";
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 640 };
const WHITE: Rgb = { red: 255, green: 255, blue: 255 };

const READER_CONTENT = "[data-test-reader-content]";
const ICON = `${READER_CONTENT} img[alt="in"]`;
const FOOTER_LINK = `${READER_CONTENT} a[href="${TRACKING_LINK}"]`;

function pngChunk(chunk: { type: string; data: Buffer }): Buffer {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(chunk.data.length);
	const typed = Buffer.concat([Buffer.from(chunk.type, "ascii"), chunk.data]);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(typed));
	return Buffer.concat([length, typed, checksum]);
}

function png(size: { width: number; height: number; pixel: (x: number, y: number) => number[] }): Buffer {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size.width, 0);
	header.writeUInt32BE(size.height, 4);
	header.writeUInt8(8, 8);
	header.writeUInt8(6, 9);
	const rows = Array.from({ length: size.height }, (_, y) =>
		Buffer.from([0, ...Array.from({ length: size.width }, (_, x) => size.pixel(x, y)).flat()]),
	);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk({ type: "IHDR", data: header }),
		pngChunk({ type: "IDAT", data: deflateSync(Buffer.concat(rows)) }),
		pngChunk({ type: "IEND", data: Buffer.alloc(0) }),
	]);
}

function whiteMarkOnTransparent(size: { width: number; height: number }): Buffer {
	return png({
		...size,
		pixel: (x, y) => {
			const inside = x > size.width * 0.2 && x < size.width * 0.8 && y > size.height * 0.2 && y < size.height * 0.8;
			return inside ? [255, 255, 255, 255] : [0, 0, 0, 0];
		},
	});
}

function gray(size: { width: number; height: number }): Buffer {
	return png({ ...size, pixel: () => [128, 128, 128, 255] });
}

const IMAGE_BYTES: Record<string, Buffer> = {
	"icon.png": whiteMarkOnTransparent({ width: 840, height: 871 }),
	"icon-22.png": whiteMarkOnTransparent({ width: 22, height: 22 }),
	"illustration-wide.png": gray({ width: 1200, height: 900 }),
	"illustration-tall.png": gray({ width: 1200, height: 675 }),
	"small.png": gray({ width: 40, height: 30 }),
	"square.png": gray({ width: 300, height: 300 }),
};

type IssueImages = { icon: string };

function storedIssue(images: IssueImages): string {
	const sent = `<div>
<p>Nobody asked you to protect me — an essay on managers who shield their teams.</p>
<p><img src="${SENDER_HOST}/illustration-wide.png" alt="Illustration of a shield" width="600"></p>
<p>A second section about the cost of shielding.</p>
<p><img src="${SENDER_HOST}/illustration-tall.png" alt="Illustration of a team" width="600" height="auto"></p>
<p>The last recommendation: let the team see the weather.</p>
<table width="100%" style="background-color: #1a1a1a"><tbody><tr><td align="center">
<table><tbody><tr><td height="40">&nbsp;</td></tr><tr>
<td><a href="${TRACKING_LINK}"><img src="${SENDER_HOST}/${images.icon}" alt="in" width="22" height="22"></a></td>
</tr><tr><td height="40">&nbsp;</td></tr></tbody></table>
</td></tr></tbody></table>
<img src="${SENDER_HOST}/open-pixel.gif" alt="" width="1" height="1">
<p>Unsubscribe from Manager.dev at any time.</p>
</div>`;
	return sanitizeEmailHtml({
		html: sent,
		rehostedImages: Object.fromEntries(
			["illustration-wide.png", "illustration-tall.png", images.icon].map((file) => [`${SENDER_HOST}/${file}`, `${CDN}/${file}`]),
		),
	});
}

const CreatedUser = z.object({ ok: z.literal(true), userId: UserIdSchema });
const SeededArticle = z.object({ articleId: z.string() });

async function serveImages(page: Page, options: { broken: readonly string[] }): Promise<void> {
	await page.route(`${CDN}/**`, async (route) => {
		const file = new URL(route.request().url()).pathname.split("/").pop();
		assert(file, "every fixture image URL names a file");
		if (options.broken.includes(file)) {
			await route.fulfill({ status: 404, contentType: "text/plain", body: "missing" });
			return;
		}
		const body = IMAGE_BYTES[file];
		assert(body, `the fixture must hold the bytes of ${file}`);
		await route.fulfill({ status: 200, contentType: "image/png", body });
	});
}

async function signIn(page: Page, stamp: string) {
	const email = `reader-email-issue-images-${stamp}@example.com`;
	const created = await page.request.post(`${BASE_URL}/e2e/users`, { data: { email, password: PASSWORD, verified: true } });
	assert.equal(created.status(), 201, "the e2e user fixture must answer the create request");
	const { userId } = CreatedUser.parse(await created.json());
	await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
	await page.locator("#email").fill(email);
	await page.locator("#password").fill(PASSWORD);
	await page.locator('[data-test-form="login"] button[type="submit"]').click();
	await page.waitForSelector("body.page-readlist");
	return userId;
}

async function seed(page: Page, input: { url: string; userId: string; content: string }): Promise<string> {
	const seeded = await page.request.post(`${BASE_URL}/e2e/seed-crawled-article`, {
		data: {
			url: input.url,
			title: "Nobody asked you to protect me",
			content: input.content,
			contentFetchedAt: CONTENT_FETCHED_AT,
			savedByUserId: input.userId,
			siteName: "Manager.dev",
			provenance: { kind: "email", senderEmail: "editor@manager.readplace.test" },
			generatedSummary: { summary: "A fixed summary.", excerpt: "A fixed excerpt." },
		},
	});
	assert.equal(seeded.status(), 201, "the seed endpoint must create the save");
	return SeededArticle.parse(await seeded.json()).articleId;
}

function issueUrl(input: { userId: string; stamp: string; name: string }): string {
	return emailIssueArticleUrl({
		userId: UserIdSchema.parse(input.userId),
		receivedAtMessageId: `2026-11-24T09:00:00.000Z#<${input.name}-${input.stamp}@manager.dev>`,
	});
}

async function openReader(page: Page, articleId: string): Promise<void> {
	await page.goto(`${BASE_URL}/queue/${articleId}/view`, { waitUntil: "domcontentloaded" });
	await page.waitForSelector('[data-test-reader-slot][data-reader-status="ready"]');
	await expect
		.poll(() =>
			page.locator(READER_CONTENT).evaluate((content) => Array.from(content.querySelectorAll("img[src]")).every((image) => image instanceof HTMLImageElement && image.complete)),
		)
		.toBe(true);
	await page.waitForFunction(() =>
		Array.from(document.fonts).some((font) => font.family.replace(/^["']|["']$/g, "") === "Inter" && font.status === "loaded"),
	);
}

type Box = { width: number; height: number };

function boxOf(page: Page, selector: string): Promise<Box> {
	return page.locator(selector).evaluate((element) => {
		const rect = element.getBoundingClientRect();
		return { width: rect.width, height: rect.height };
	});
}

function footerGap(page: Page): Promise<number> {
	return page.locator(READER_CONTENT).evaluate((content) => {
		const paragraphs = Array.from(content.querySelectorAll("p"));
		const last = paragraphs.find((paragraph) => paragraph.textContent?.startsWith("The last recommendation"));
		const unsubscribe = paragraphs.find((paragraph) => paragraph.textContent?.startsWith("Unsubscribe"));
		if (last === undefined || unsubscribe === undefined) throw new Error("the fixture's footer paragraphs must render");
		return unsubscribe.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
	});
}

function expectBox(actual: Box, expected: Box): void {
	expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(0.5);
	expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(0.5);
}

function rgbOf(colour: string): Rgb {
	const channels = colour.match(/\d+(\.\d+)?/g)?.map(Number);
	assert(channels && channels.length >= 3, `a computed colour must carry three channels, got ${colour}`);
	const [red, green, blue] = channels;
	return { red, green, blue };
}

async function expectLabelledFooterLink(page: Page): Promise<void> {
	const link = page.locator(FOOTER_LINK);
	await expect(link).toHaveAccessibleName("in");
	await expect(page.getByRole("link", { name: "in", exact: true })).toHaveCount(1);
	const seen = await link.evaluate((anchor) => {
		const own = getComputedStyle(anchor);
		const label = getComputedStyle(anchor, "::after");
		return {
			label: label.content,
			labelColour: label.color,
			backing: own.backgroundColor,
			fontSizePx: Number.parseFloat(label.fontSize),
			fontWeight: Number(label.fontWeight),
			width: anchor.getBoundingClientRect().width,
		};
	});
	expect(seen.label).toBe('"in" / ""');
	expect(seen.width).toBeGreaterThan(22 + 8);
	const backing = rgbOf(seen.backing);
	expect(contrastRatio({ ink: WHITE, surface: backing })).toBeGreaterThanOrEqual(3);
	expect(contrastRatio({ ink: rgbOf(seen.labelColour), surface: backing })).toBeGreaterThanOrEqual(textMinimum(seen));

	await link.focus();
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Tab");
	await expect(link).toBeFocused();
	expect(await link.evaluate((anchor) => anchor.matches(":focus-visible") && getComputedStyle(anchor).outlineStyle !== "none")).toBe(true);
}

function stampOf(testInfo: TestInfo, name: string): string {
	return `${name}-${testInfo.workerIndex}-${testInfo.retry}-${Date.now()}`;
}

async function openIssueAndControl(page: Page, input: { stamp: string; broken?: readonly string[] }) {
	await serveImages(page, { broken: input.broken ?? [] });
	const userId = await signIn(page, input.stamp);
	const issueId = await seed(page, { url: issueUrl({ userId, stamp: input.stamp, name: "issue" }), userId, content: storedIssue({ icon: "icon.png" }) });
	const controlId = await seed(page, { url: issueUrl({ userId, stamp: input.stamp, name: "control" }), userId, content: storedIssue({ icon: "icon-22.png" }) });
	await openReader(page, controlId);
	const controlGap = await footerGap(page);
	await openReader(page, issueId);
	return { userId, controlGap };
}

for (const viewport of [DESKTOP, PHONE]) {
	for (const colorScheme of ["light", "dark"] as const) {
		test.describe(`Saved newsletter issue images at ${viewport.width}px (${colorScheme})`, () => {
			test.use({ viewport, colorScheme });

			test("shows the footer icon at the sender's 22 × 22 size, without the large gap, behind a labelled link", async ({ page }, testInfo) => {
				const { controlGap } = await openIssueAndControl(page, { stamp: stampOf(testInfo, `${viewport.width}-${colorScheme}`) });

				expectBox(await boxOf(page, ICON), { width: 22, height: 22 });
				expect(Math.abs((await footerGap(page)) - controlGap)).toBeLessThanOrEqual(1);
				await expectLabelledFooterLink(page);
			});
		});
	}
}

test.describe("Saved newsletter issue images in a narrow column", () => {
	test.use({ viewport: NARROW });

	test("shrinks a declared editorial width to the column and keeps the illustration's own proportions", async ({ page }, testInfo) => {
		await openIssueAndControl(page, { stamp: stampOf(testInfo, "narrow") });
		const column = await boxOf(page, READER_CONTENT);
		expect(column.width).toBeLessThan(600);

		const wide = await boxOf(page, `${READER_CONTENT} img[alt="Illustration of a shield"]`);
		const tall = await boxOf(page, `${READER_CONTENT} img[alt="Illustration of a team"]`);
		expectBox(wide, { width: column.width, height: (column.width * 900) / 1200 });
		expectBox(tall, { width: column.width, height: (column.width * 675) / 1200 });
		expectBox(await boxOf(page, ICON), { width: 22, height: 22 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(NARROW.width);
	});
});

test.describe("Saved newsletter issue with a broken footer icon", () => {
	test.use({ viewport: DESKTOP });

	test("keeps the icon's declared box and the link's visible label and single name", async ({ page }, testInfo) => {
		await openIssueAndControl(page, { stamp: stampOf(testInfo, "broken"), broken: ["icon.png", "icon-22.png"] });

		expectBox(await boxOf(page, ICON), { width: 22, height: 22 });
		await expectLabelledFooterLink(page);
	});
});

test.describe("Saved newsletter issue images without JavaScript", () => {
	test.use({ viewport: DESKTOP, javaScriptEnabled: false });

	test("applies the sender's sizes from the server-rendered page alone", async ({ page }, testInfo) => {
		const { controlGap } = await openIssueAndControl(page, { stamp: stampOf(testInfo, "no-js") });

		expectBox(await boxOf(page, ICON), { width: 22, height: 22 });
		expect(Math.abs((await footerGap(page)) - controlGap)).toBeLessThanOrEqual(1);
		await expect(page.locator(FOOTER_LINK)).toHaveAccessibleName("in");
	});
});

const HINTS = `<p><img src="${CDN}/small.png" alt="pair beyond the bounds" width="1" height="99999"></p>
<p><img src="${CDN}/small.png" alt="excessive height only" height="9999"></p>
<p><img src="${CDN}/square.png" alt="portrait" width="600" height="1200"></p>
<p><img src="${CDN}/square.png" alt="height only" height="40"></p>
<p><img src="${CDN}/small.png" alt="malformed" width="4O" height="3O"></p>
<p><a href="https://manager.readplace.test/essay"><img src="${CDN}/illustration-wide.png" alt="linked illustration" width="600" height="450"></a></p>
<p><img alt="" width="1" height="1"></p>`;

test.describe("Saved newsletter issue sender hints", () => {
	test.use({ viewport: DESKTOP });

	test("honours only the hints inside the bounds, and an ordinary web save keeps its responsive sizes", async ({ page }, testInfo) => {
		const stamp = stampOf(testInfo, "hints");
		await serveImages(page, { broken: [] });
		const userId = await signIn(page, stamp);
		const issueId = await seed(page, { url: issueUrl({ userId, stamp, name: "hints" }), userId, content: HINTS });
		const articleId = await seed(page, { url: `https://manager.readplace.test/p/hints-${stamp}`, userId, content: HINTS });
		const read = (alt: string) => boxOf(page, `${READER_CONTENT} img[alt="${alt}"]`);

		await openReader(page, issueId);
		const column = await boxOf(page, READER_CONTENT);
		const issue = {
			beyondBounds: await read("pair beyond the bounds"),
			heightOnly: await read("excessive height only"),
			portrait: await read("portrait"),
			shortHeight: await read("height only"),
			malformed: await read("malformed"),
			linked: await read("linked illustration"),
		};
		expectBox(issue.beyondBounds, { width: 40, height: 30 });
		expectBox(issue.heightOnly, { width: 40, height: 30 });
		expectBox(issue.portrait, { width: 600, height: 1200 });
		expectBox(issue.shortHeight, { width: 40, height: 40 });
		expectBox(issue.malformed, { width: 40, height: 30 });
		expectBox(issue.linked, { width: 600, height: 450 });
		await expect(page.locator(`${READER_CONTENT} img[alt=""]`)).toHaveCount(0);
		expect(column.width).toBeGreaterThan(600);
		await expect(page.locator(`${READER_CONTENT} a[href="https://manager.readplace.test/essay"]`)).toHaveAccessibleName("linked illustration");

		await openReader(page, articleId);
		expectBox(await read("pair beyond the bounds"), { width: 40, height: 30 });
		expectBox(await read("portrait"), { width: 300, height: 300 });
		expectBox(await read("height only"), { width: 300, height: 300 });
		expectBox(await read("linked illustration"), { width: column.width, height: (column.width * 900) / 1200 });
	});

	test("reproduces the oversized footer only where the issue's markup is saved as an ordinary web page", async ({ page }, testInfo) => {
		const stamp = stampOf(testInfo, "web-footer");
		const { userId } = await openIssueAndControl(page, { stamp });
		const issueGap = await footerGap(page);
		const articleId = await seed(page, { url: `https://manager.readplace.test/p/footer-${stamp}`, userId, content: storedIssue({ icon: "icon.png" }) });

		await openReader(page, articleId);

		expect((await boxOf(page, ICON)).width).toBeGreaterThan(300);
		expect((await footerGap(page)) - issueGap).toBeGreaterThan(300);
	});
});
