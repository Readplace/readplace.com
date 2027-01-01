import assert from "node:assert/strict";
import { calculateReadTime } from "@packages/domain/article";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import request from "supertest";
import { BROWSER_REQUEST_HEADERS, useTestServer } from "../../../test-app";

const useApp = useTestServer();

const ARTICLE_URL = "https://example.com/post";

describe("/view — highlights", () => {
	it("gives a logged-out visitor the article with no highlight toolbar and no highlight script", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "A readable post", siteName: "Example", excerpt: "An excerpt.", wordCount: 6 },
			estimatedReadTime: calculateReadTime(6),
			savedAt: new Date("2026-11-01T00:00:00.000Z"),
		});
		await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>The first paragraph opens the article.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

		const response = await request(harness.server).get("/view/example.com/post").set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		assert.match(doc.querySelector("[data-test-reader-content]")?.textContent ?? "", /The first paragraph opens the article\./);
		assert.equal(doc.querySelector("[data-highlight-toolbar]"), null);
		const scripts = Array.from(doc.querySelectorAll("script[src]"), (script) => script.getAttribute("src") ?? "");
		assert(scripts.length > 0, "the page loads its other scripts");
		assert.deepEqual(scripts.filter((src) => src.includes("highlight")), []);
	});
});
