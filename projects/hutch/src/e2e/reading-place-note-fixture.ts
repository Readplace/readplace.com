import assert from "node:assert/strict";
import { expect, test } from "@packages/e2e-harness";
import { BASE_URL, createReader, login, openReader, seedArticle } from "./reader-delete-fixture";
import { scrollToShareOf, shareAboveEdge } from "./reader-text-size.browser";

const CONTENT = "[data-test-reader-content]";
const RESTED = `${CONTENT} p:nth-of-type(31)`;
const REST_AND_A_SECOND_MS = 4_000;
const END = `${CONTENT} p:last-of-type`;

const ARTICLE = Array.from(
	{ length: 60 },
	(_, index) => `<p>Paragraph ${index}. ${"The same words fill a few lines on a phone and on a desktop. ".repeat(4).trim()}</p>`,
).join("");

export function readingPlaceNoteSpec(engine: string): void {
	test.describe(`Noting where the reader stops in ${engine}`, () => {
		test.use({ viewport: { width: 390, height: 844 } });

		for (const surface of [
			{ name: "the web reader", key: "web", query: "" },
			{ name: "the app page", key: "app", query: "?platform=android" },
		]) {
			test(`reopens where the reader rested in ${surface.name}, and at the top after the end`, async ({ page }) => {
				const key = `place-note-${surface.key}-${engine}`;
				const reader = await createReader(page, key);
				const { articleId } = await seedArticle(page, { reader, slug: key, content: ARTICLE });
				await login(page, reader);
				await openReader(page, { articleId, query: surface.query });
				const placeAnswer = () =>
					page.waitForResponse((response) => new URL(response.url()).pathname === `/queue/${articleId}/place`);
				const shareAtEdge = () => page.evaluate(shareAboveEdge, RESTED);

				const noted = placeAnswer();
				await page.evaluate(scrollToShareOf, { selector: RESTED, share: 0.4 });
				assert.equal((await noted).status(), 204, "the place must be stored");
				const rested = await shareAtEdge();

				await openReader(page, { articleId, query: surface.query });
				await expect.poll(async () => Math.abs((await shareAtEdge()) - rested)).toBeLessThan(0.02);

				const cleared = placeAnswer();
				await page.keyboard.press("Shift");
				await page.evaluate(scrollToShareOf, { selector: END, share: 1 });
				assert.equal((await cleared).status(), 204, "the place must be cleared");
				await openReader(page, { articleId, query: surface.query });
				expect(await page.evaluate(() => window.scrollY)).toBe(0);
			});
		}

		test("a reload keeps a newer place from another device until the reader moves", async ({ page }) => {
			const key = `place-reload-${engine}`;
			const reader = await createReader(page, key);
			const { articleId } = await seedArticle(page, { reader, slug: key, content: ARTICLE });
			await login(page, reader);
			await openReader(page, { articleId });
			const sent: string[] = [];
			page.on("request", (request) => {
				if (new URL(request.url()).pathname === `/queue/${articleId}/place`) sent.push(request.method());
			});
			const placeAnswer = () =>
				page.waitForResponse((response) => new URL(response.url()).pathname === `/queue/${articleId}/place`);
			const noted = placeAnswer();
			await page.evaluate(scrollToShareOf, { selector: RESTED, share: 0.4 });
			assert.equal((await noted).status(), 204, "the place must be stored");
			const offset = await page.evaluate(() => window.scrollY);
			const newer = await page.request.post(`${BASE_URL}/queue/${articleId}/place`, {
				form: { words: "Paragraph 50.", block: 50, within: 0 },
			});
			assert.equal(newer.status(), 204, "the other device's place must be stored");

			await page.reload();
			await expect.poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - offset)).toBeLessThan(2);
			await page.waitForTimeout(REST_AND_A_SECOND_MS);
			expect(sent).toEqual(["POST"]);

			const moved = placeAnswer();
			await page.mouse.move(200, 400);
			await page.mouse.wheel(0, 900);
			assert.equal((await moved).status(), 204, "the reader's own move must be stored");
		});
	});
}
