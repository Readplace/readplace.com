import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { calculateReadTime } from "@packages/domain/article";
import { createDefaultTestAppFixture, createFakeSummaryProvider, TEST_APP_ORIGIN } from "@packages/test-fixtures";
import { EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import { useLoopbackServer } from "@packages/web-test-harness";
import type { MetaConversion } from "../../../meta-conversions";
import type { MetaEpubEnrollment } from "../../../meta-epub-enrollment";
import { BROWSER_REQUEST_HEADERS, createTestApp, TEST_EDGE_SECRET } from "../../../test-app";
import { EPUB_SAMPLE } from "./article-to-epub.content";

const serve = useLoopbackServer();
const PAGE = "/article-to-epub";
const OWN_LINK = "https://example.com/own-article";
const AU = {
	...BROWSER_REQUEST_HEADERS,
	[EDGE_SECRET_HEADER]: TEST_EDGE_SECRET,
	[VIEWER_COUNTRY_HEADER]: "AU",
	[VIEWER_HOST_HEADER]: new URL(TEST_APP_ORIGIN).hostname,
	[VIEWER_IP_HEADER]: "192.0.2.5",
	"Sec-Fetch-Site": "none",
};

function initEnrollment(): MetaEpubEnrollment {
	const enrolled = new Set<string>();
	const claims = new Set<string>();
	return {
		active: async (id) => (enrolled.has(id) ? true : undefined),
		async enroll({ id }) {
			enrolled.add(id);
			return true;
		},
		async claim({ id, eventName }) {
			const key = `${id}/${eventName}`;
			if (!enrolled.has(id) || claims.has(key)) return false;
			claims.add(key);
			return true;
		},
		revoke: async (id) => {
			enrolled.delete(id);
		},
	};
}

async function setupReportedVisit() {
	const sent: MetaConversion[] = [];
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	for (const url of [EPUB_SAMPLE.url, OWN_LINK]) {
		await fixture.articleStore.saveArticleGlobally({
			url,
			metadata: { title: "Title", siteName: "example.com", excerpt: "Excerpt", wordCount: 2 },
			estimatedReadTime: calculateReadTime(2),
			savedAt: fixture.shared.now(),
		});
		await fixture.articleStore.writeContent({ url, content: "<p>Body copy.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url });
		summary.markSummaryReady({ url, summary: "First point.", excerpt: "Blurb." });
	}
	const harness = createTestApp({ ...fixture, summary }, {
		metaEpubEnrollment: initEnrollment(),
		sendMetaConversion: async (event) => {
			sent.push(event);
		},
	});
	const browser = request.agent(serve(harness.app)).set(AU);
	await browser.get(PAGE).expect(200);
	await browser
		.post(`${PAGE}/pageview`)
		.set({ Origin: TEST_APP_ORIGIN, "HX-Request": "true", "Sec-Fetch-Site": "same-origin" })
		.expect(204);
	return {
		sentNames: () => sent.map(({ eventName }) => eventName),
		async convertAndDownload({ url, form }: { url: string; form: "hero" | "sample" }) {
			const status = await browser
				.get(`/view/epub-status?url=${encodeURIComponent(url)}&form=${form}`)
				.set("HX-Request", "true")
				.expect(200);
			const href = new JSDOM(status.text).window.document.querySelector('[data-test-cta="download-epub"]')?.getAttribute("href");
			assert(href, "a ready status offers the download");
			await browser.get(href).expect(200).expect("Content-Type", "application/epub+zip");
		},
	};
}

describe("Meta reporting for the /article-to-epub sample", () => {
	it("sends Meta no EpubReady and no EpubDownloaded for a sample conversion and its download", async () => {
		const { sentNames, convertAndDownload } = await setupReportedVisit();

		await convertAndDownload({ url: EPUB_SAMPLE.url, form: "sample" });

		expect(sentNames()).toEqual(["PageView"]);
	});

	it("still sends EpubReady for the visitor's own link after a sample", async () => {
		const { sentNames, convertAndDownload } = await setupReportedVisit();

		await convertAndDownload({ url: EPUB_SAMPLE.url, form: "sample" });
		await convertAndDownload({ url: OWN_LINK, form: "hero" });

		expect(sentNames()).toEqual(["PageView", "EpubReady", "EpubDownloaded"]);
	});
});
