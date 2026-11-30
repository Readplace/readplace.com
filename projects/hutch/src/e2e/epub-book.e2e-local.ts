import { expect, test } from "@packages/e2e-harness";
import { requireEnv } from "@packages/require-env";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { clickAndWaitForPageReload } from "./page-interactions";

const BASE_URL = `http://127.0.0.1:${requireEnv("E2E_PORT")}`;

test("three links pasted into the second /article-to-epub form download as one book with a contents page", async ({ page }, testInfo) => {
	const stamp = `${testInfo.workerIndex}-${Date.now()}`;
	const links = [1, 2, 3].map((n) => `${BASE_URL}/e2e/article/epub-book-${stamp}-${n}`);

	await page.goto(`${BASE_URL}/article-to-epub`, { waitUntil: "domcontentloaded" });
	await page.locator('[data-test-section="lp-form-section"] textarea[name="links"]').fill(links.join("\n"));
	await clickAndWaitForPageReload(page, page.locator('[data-test-cta="try-epub-book"]'));

	await page.waitForSelector("body.page-view-book");
	await expect(page.locator('[data-test-book-link][data-book-state="ready"]')).toHaveCount(3, { timeout: 60_000 });
	const download = page.locator('[data-test-view-book-action="download"]');
	await expect(download).toBeVisible();

	const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
	const path = await file.path();
	const files = unzipSync(new Uint8Array(await readFile(path)));
	const opf = strFromU8(files["OEBPS/content.opf"]);
	expect(opf).toContain('<itemref idref="nav"/>\n<itemref idref="chapter-01"/>');
	expect(Object.keys(files).filter((name) => /^OEBPS\/chapter-\d+\.xhtml$/.test(name)).sort()).toEqual([
		"OEBPS/chapter-01.xhtml",
		"OEBPS/chapter-02.xhtml",
		"OEBPS/chapter-03.xhtml",
	]);
	expect(strFromU8(files["OEBPS/nav.xhtml"]).match(/<li>/g)).toHaveLength(3);
});
