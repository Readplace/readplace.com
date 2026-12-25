import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { DOMParser } from "linkedom";
import request from "supertest";
import { strFromU8, unzipSync } from "fflate";
import type { ParseArticle } from "@packages/web-test-harness";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { calculateReadTime, type Minutes } from "@packages/domain/article";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import type { EpubImagesOverBudgetEvent } from "@packages/web-analytics";
import { useTestServer, BROWSER_REQUEST_HEADERS } from "../../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	createFakeSummaryProvider,
} from "@packages/test-fixtures";

const ARTICLE_URL = "https://example.com/post";
const CANONICAL_PATH = "example.com/post";
const EPUB_PATH = `/view/${CANONICAL_PATH}?format=epub`;
const IMAGE_FILENAME = "abcdef0123456789.jpg";
const IMAGE_SRC = ArticleResourceUniqueId.parse(ARTICLE_URL).toImageCdnUrl({
	baseUrl: "https://cdn.readplace.test",
	filename: IMAGE_FILENAME,
});

const useApp = useTestServer();

function buildDownloadHarness() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const contentReads: string[] = [];
	const readArticleContent = fixture.articleStore.readArticleContent;
	fixture.articleStore = {
		...fixture.articleStore,
		readArticleContent: async (request) => {
			contentReads.push(request.url);
			return readArticleContent(request);
		},
	};
	const staleChecks: { url: string }[] = [];
	const parseArticle: ParseArticle = async () => ({
		ok: false,
		reason: "no-content",
	}) as Awaited<ReturnType<ParseArticle>>;
	const noop = async () => {};
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	const harness = useApp({
		...fixture,
		summary,
		parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
		events: {
			...fixture.events,
			publishLinkSaved: noop,
			publishSaveAnonymousLink: noop,
			publishStaleCheckRequested: async (params: { url: string }) => {
				staleChecks.push(params);
				await fixture.events.publishStaleCheckRequested(params);
			},
		},
	});
	return { harness, fixture, staleChecks, summary, contentReads };
}

async function seedReadyArticle(fixture: ReturnType<typeof createDefaultTestAppFixture>) {
	await fixture.articleStore.saveArticleGlobally({
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3) as Minutes,
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({
		url: ARTICLE_URL,
		content: `<p>Body copy.</p><p><img src="${IMAGE_SRC}"></p>`,
	});
	await fixture.articleStore.writeImage({
		url: ARTICLE_URL,
		filename: IMAGE_FILENAME,
		body: Buffer.from([1, 2, 3]),
		contentType: "image/jpeg",
	});
}

const FITS_FILENAME = "1111111111111111.jpg";
const OVER_FILENAME = "2222222222222222.jpg";

function imageSrc(filename: string): string {
	return ArticleResourceUniqueId.parse(ARTICLE_URL).toImageCdnUrl({ baseUrl: "https://cdn.readplace.test", filename });
}

async function seedCappedArticle(fixture: ReturnType<typeof createDefaultTestAppFixture>) {
	await fixture.articleStore.saveArticleGlobally({
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3) as Minutes,
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({
		url: ARTICLE_URL,
		content: `<p>Body copy.</p><p><img src="${imageSrc(FITS_FILENAME)}"></p><p><img src="${imageSrc(OVER_FILENAME)}"></p>`,
	});
	await fixture.articleStore.writeImage({
		url: ARTICLE_URL,
		filename: FITS_FILENAME,
		body: Buffer.alloc(3_000_000),
		contentType: "image/jpeg",
	});
	await fixture.articleStore.writeImage({
		url: ARTICLE_URL,
		filename: OVER_FILENAME,
		body: Buffer.alloc(1_000_000),
		contentType: "image/jpeg",
	});
}

function overBudgetEvents(events: { event: string }[]): EpubImagesOverBudgetEvent[] {
	return events.filter((e): e is EpubImagesOverBudgetEvent => e.event === "epub_images_over_budget");
}

function lastViewCookie(response: request.Response): string | undefined {
	const setCookie = response.headers["set-cookie"];
	return (Array.isArray(setCookie) ? setCookie : []).find((c) => c.startsWith("hutch_lastview="));
}

function contentOutline(epub: Uint8Array): [string, string][] {
	const xhtml = strFromU8(unzipSync(epub)["OEBPS/content.xhtml"]);
	const document = new DOMParser().parseFromString(xhtml, "text/xml");
	const body = document.querySelector("body");
	assert(body, "content.xhtml must carry a body");
	return Array.from(body.children, (element) => [element.localName, element.textContent]);
}

function binaryParser(res: unknown, callback: (err: Error | null, body: Buffer) => void): void {
	const stream = res as NodeJS.ReadableStream;
	const chunks: Buffer[] = [];
	stream.on("data", (chunk) => chunks.push(Buffer.from(chunk as Buffer)));
	stream.on("end", () => callback(null, Buffer.concat(chunks)));
}

describe("GET /view/<url>?format=<download>", () => {
	it("serves a ready article as an EPUB file with the embedded image and no-index headers", async () => {
		const { harness, fixture, staleChecks } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("application/epub+zip");
		expect(response.headers["content-disposition"]).toBe('attachment; filename="hello-world.epub"');
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(response.headers["x-robots-tag"]).toBe("noindex");
		expect(response.headers["content-signal"]).toBe("search=no, ai-input=no, ai-train=no");

		const body: Buffer = response.body;
		expect([body[0], body[1], body[2], body[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);

		const files = unzipSync(new Uint8Array(body));
		expect(strFromU8(files.mimetype)).toBe("application/epub+zip");
		const contentXhtml = strFromU8(files["OEBPS/content.xhtml"]);
		expect(contentXhtml).toContain("Body copy.");
		expect(contentXhtml).toContain(`images/${IMAGE_FILENAME}`);
		expect(files[`OEBPS/images/${IMAGE_FILENAME}`]).toEqual(new Uint8Array([1, 2, 3]));

		expect(staleChecks).toEqual([]);
		expect(harness.analytics.events.filter((e) => e.event === "view_opened")).toEqual([]);
		expect(harness.analytics.events.filter((e) => e.event === "epub_images_over_budget")).toEqual([]);
		expect(harness.analytics.events.filter((e) => e.event === "epub_downloaded")).toEqual([{
			stream: "analytics",
			event: "epub_downloaded",
			timestamp: expect.any(String),
			visitor_id: expect.any(String),
			is_authenticated: 0,
		}]);
		expect(lastViewCookie(response)).toBeUndefined();
	});

	it("serves the same EPUB to the download from the Keep this one block", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server)
			.get(`${EPUB_PATH}&utm_source=view-end-cta&utm_medium=internal&utm_content=download-epub&utm_term=reader-public`)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);

		expect(response.status).toBe(200);
		expect(response.headers["content-disposition"]).toBe('attachment; filename="hello-world.epub"');
		const files = unzipSync(new Uint8Array(response.body));
		expect(strFromU8(files["OEBPS/content.xhtml"])).toContain("Body copy.");
	});

	it("records one epub_images_over_budget event when a browser's download leaves an image out", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedCappedArticle(fixture);

		const response = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("application/epub+zip");
		const files = unzipSync(new Uint8Array(response.body));
		expect(files[`OEBPS/images/${FITS_FILENAME}`]).toBeDefined();
		expect(files[`OEBPS/images/${OVER_FILENAME}`]).toBeUndefined();
		const events = overBudgetEvents(harness.analytics.events);
		assert.equal(events.length, 1, "exactly one epub_images_over_budget");
		expect(events[0]).toMatchObject({
			stream: "analytics",
			event: "epub_images_over_budget",
			path: "/view/example.com/post",
			article_host: "example.com",
			skipped_count: 1,
			skipped_bytes: 1_000_000,
			embedded_bytes: 3_000_000,
			is_authenticated: 0,
		});
		expect(typeof events[0].visitor_id).toBe("string");
		expect(harness.analytics.events.filter((e) => e.event === "view_opened")).toEqual([]);
	});

	it("records no epub_images_over_budget event for a bot user agent's capped download", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedCappedArticle(fixture);

		const response = await request(harness.server)
			.get(EPUB_PATH)
			.set({ ...BROWSER_REQUEST_HEADERS, "User-Agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" })
			.buffer()
			.parse(binaryParser);

		expect(response.status).toBe(200);
		expect(overBudgetEvents(harness.analytics.events)).toEqual([]);
		expect(harness.analytics.events.filter((e) => e.event === "epub_downloaded")).toEqual([]);
	});

	it("counts a signed-in reader's capped download as authenticated", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedCappedArticle(fixture);
		await harness.auth.createUser({ email: "reader@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent.post("/login").type("form").send({ email: "reader@example.com", password: "password123" });

		const response = await agent.get(EPUB_PATH).set(BROWSER_REQUEST_HEADERS).buffer().parse(binaryParser);

		expect(response.status).toBe(200);
		const events = overBudgetEvents(harness.analytics.events);
		assert.equal(events.length, 1, "exactly one epub_images_over_budget");
		expect(events[0].is_authenticated).toBe(1);
		expect(harness.analytics.events).toContainEqual(expect.objectContaining({
			event: "epub_downloaded", visitor_id: events[0].visitor_id, is_authenticated: 1,
		}));
	});

	it("opens the EPUB with the title, site name and parsed excerpt while the summary is pending", async () => {
		const { harness, fixture, summary } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		await summary.markSummaryPending({ url: ARTICLE_URL });

		const response = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);

		expect(response.status).toBe(200);
		expect(contentOutline(new Uint8Array(response.body))).toEqual([
			["h1", "Hello World"],
			["p", "example.com"],
			["p", ARTICLE_URL],
			["p", "x"],
			["hr", ""],
			["p", "Body copy."],
			["p", ""],
			["hr", ""],
			["p", "Read the Web, not the Slop."],
			["p", "Made with Readplace · readplace.com"],
		]);
	});

	it("adds the generated excerpt and the summary to a download taken after the summary lands", async () => {
		const { harness, fixture, summary } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		await summary.markSummaryPending({ url: ARTICLE_URL });

		const beforeSummary = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);
		summary.markSummaryReady({
			url: ARTICLE_URL,
			summary: "First point.\n\nSecond point.",
			excerpt: "Generated blurb.",
		});
		const afterSummary = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.buffer()
			.parse(binaryParser);

		expect(contentOutline(new Uint8Array(beforeSummary.body))).toEqual([
			["h1", "Hello World"],
			["p", "example.com"],
			["p", ARTICLE_URL],
			["p", "x"],
			["hr", ""],
			["p", "Body copy."],
			["p", ""],
			["hr", ""],
			["p", "Read the Web, not the Slop."],
			["p", "Made with Readplace · readplace.com"],
		]);
		expect(contentOutline(new Uint8Array(afterSummary.body))).toEqual([
			["h1", "Hello World"],
			["p", "example.com"],
			["p", ARTICLE_URL],
			["p", "Generated blurb."],
			["h2", "Summary (TL;DR)"],
			["p", "First point."],
			["p", "Second point."],
			["hr", ""],
			["p", "Body copy."],
			["p", ""],
			["hr", ""],
			["p", "Read the Web, not the Slop."],
			["p", "Made with Readplace · readplace.com"],
		]);
	});

	it("records no download row for the sample's Download link", async () => {
		const { harness, fixture, summary } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		summary.markSummaryReady({ url: ARTICLE_URL, summary: "First point.", excerpt: "Blurb." });
		const downloadFrom = async (form: string) => {
			const status = await request(harness.server)
				.get(`/view/epub-status?url=${encodeURIComponent(ARTICLE_URL)}&form=${form}&poll=1`)
				.set(BROWSER_REQUEST_HEADERS);
			const href = new JSDOM(status.text).window.document.querySelector('[data-test-cta="download-epub"]')?.getAttribute("href");
			assert(href, "a ready status offers the download");
			await request(harness.server).get(href).set(BROWSER_REQUEST_HEADERS).expect(200).expect("Content-Type", "application/epub+zip");
		};
		const downloadRows = () => harness.analytics.events.filter((e) => e.event === "epub_downloaded");

		await downloadFrom("sample");
		expect(downloadRows()).toEqual([]);

		await downloadFrom("hero");
		expect(downloadRows()).toHaveLength(1);
	});

	it("does not count HEAD or a cache validation without a response body as a download", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		await request(harness.server).head(EPUB_PATH).set(BROWSER_REQUEST_HEADERS).expect(200);
		await request(harness.server).get(EPUB_PATH).set(BROWSER_REQUEST_HEADERS).set("If-None-Match", "*").expect(304);

		expect(harness.analytics.events.filter((e) => e.event === "epub_downloaded")).toEqual([]);
	});

	it("does not build a download requested by a browser prefetch", async () => {
		const { harness, fixture, contentReads } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server)
			.get(EPUB_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.set("Sec-Purpose", "prefetch");

		expect(response.status).toBe(204);
		expect(contentReads).toEqual([]);
	});

	it("returns 404 without saving a stub or publishing a stale check for an unknown article", async () => {
		const { harness, fixture, staleChecks } = buildDownloadHarness();

		const response = await request(harness.server).get(EPUB_PATH).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(404);
		expect(await fixture.articleStore.findArticleByUrl(ARTICLE_URL)).toBeNull();
		expect(staleChecks).toEqual([]);
		expect(harness.analytics.events.filter((e) => e.event === "view_opened")).toEqual([]);
		expect(lastViewCookie(response)).toBeUndefined();
	});

	it("returns 404 while an article has no content", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Pending", siteName: "example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: calculateReadTime(0) as Minutes,
			savedAt: new Date("2026-09-02T00:00:00.000Z"),
		});

		const response = await request(harness.server).get(EPUB_PATH).set(BROWSER_REQUEST_HEADERS);
		expect(response.status).toBe(404);
	});

	it("returns 404 when the article is purged", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		await fixture.articleStore.setPurgedAt({ url: ARTICLE_URL, at: new Date("2026-09-02T01:00:00.000Z") });

		const response = await request(harness.server).get(EPUB_PATH).set(BROWSER_REQUEST_HEADERS);
		expect(response.status).toBe(404);
	});

	it("answers a logged-out EPUB download of a webmail URL with the not-found page and no attachment", async () => {
		const url = "https://mail.google.com/mail/u/2/";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
		const harness = useApp({ ...fixture, summary });
		await fixture.articleStore.saveArticleGlobally({
			url,
			metadata: {
				title: "Inbox (12) - private.person@example.com",
				siteName: "mail.google.com",
				excerpt: "PRIVATE-PARSED-EXCERPT",
				wordCount: 9,
				imageUrl: "https://cdn.readplace.test/media/private-avatar.png",
			},
			estimatedReadTime: calculateReadTime(9),
			savedAt: new Date("2026-08-01T00:00:00.000Z"),
		});
		await fixture.articleStore.writeContent({ url, content: "<p>PRIVATE-INBOX-BODY</p>" });
		summary.markSummaryReady({ url, summary: "PRIVATE-SUMMARY of the inbox", excerpt: "PRIVATE-SUMMARY-EXCERPT" });

		const response = await request(harness.server)
			.get("/view/mail.google.com/mail/u/2/?format=epub")
			.set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(404);
		expect(response.type).toBe("text/html");
		expect(response.headers["content-disposition"]).toBeUndefined();
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("main.not-found h1")?.textContent).toBe("Page not found");
		const markers = ["private.person@example.com", "PRIVATE-INBOX-BODY", "PRIVATE-SUMMARY", "PRIVATE-PARSED-EXCERPT", "private-avatar"];
		expect(markers.filter((marker) => response.text.includes(marker))).toEqual([]);
	});

	describe("for a private upload", () => {
		const privateUrl = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const privateEpubPath = "/view/uploads.readplace.invalid/0123456789abcdef0123456789abcdef?format=epub";

		async function seedPrivateUpload() {
			const { harness, fixture } = buildDownloadHarness();
			const created = await harness.auth.createUser({ email: "owner@example.com", password: "password123" });
			assert(created.ok, "owner should be created");
			await fixture.articleStore.saveArticleGlobally({
				url: privateUrl,
				metadata: { title: "A private book", siteName: "uploads.readplace.invalid", excerpt: "", wordCount: 3 },
				estimatedReadTime: calculateReadTime(3),
				savedAt: new Date("2026-09-01T00:00:00.000Z"),
			});
			await fixture.articleStore.writeContent({ url: privateUrl, content: "<p>PRIVATE-BOOK-BODY</p>" });
			await fixture.articleStore.recordItemOwner({ url: privateUrl, ownerUserId: created.userId });
			return harness;
		}

		it("serves the owner an EPUB holding the private body", async () => {
			const harness = await seedPrivateUpload();
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({ email: "owner@example.com", password: "password123" });

			const response = await agent.get(privateEpubPath).set(BROWSER_REQUEST_HEADERS).buffer().parse(binaryParser);

			expect(response.status).toBe(200);
			expect(response.headers["content-type"]).toBe("application/epub+zip");
			const files = unzipSync(new Uint8Array(response.body));
			expect(strFromU8(files["OEBPS/content.xhtml"])).toContain("PRIVATE-BOOK-BODY");
			expect(strFromU8(files["OEBPS/content.opf"])).toContain("<dc:title>A private book</dc:title>");
		});

		it("answers another signed-in reader with the not-found page and no private body", async () => {
			const harness = await seedPrivateUpload();
			await harness.auth.createUser({ email: "other@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({ email: "other@example.com", password: "password123" });

			const response = await agent.get(privateEpubPath).set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(404);
			expect(response.headers["content-disposition"]).toBeUndefined();
			expect(response.text).not.toContain("PRIVATE-BOOK-BODY");
		});

		it("answers a signed-out download with the not-found page and no private body", async () => {
			const harness = await seedPrivateUpload();

			const response = await request(harness.server).get(privateEpubPath).set(BROWSER_REQUEST_HEADERS);

			expect(response.status).toBe(404);
			expect(response.headers["content-disposition"]).toBeUndefined();
			expect(response.text).not.toContain("PRIVATE-BOOK-BODY");
		});
	});

	it("treats an unrecognised format as a normal reader request", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?format=pdf`);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the Download slot must render");
		expect(slot.classList.contains("article-body__downloads-slot--visible")).toBe(true);
	});

	it("shows the EPUB download to everyone when the article is ready", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the Download slot must render");
		expect(slot.classList.contains("article-body__downloads-slot--visible")).toBe(true);
		expect(
			Array.from(doc.querySelectorAll("[data-test-download]"), (link) => ({
				format: link.getAttribute("data-test-download"),
				href: link.getAttribute("href"),
			})),
		).toEqual([
			{
				format: "epub",
				href: "/view/example.com/post?format=epub&utm_source=view-article&utm_medium=internal&utm_content=download-epub&utm_term=reader-public",
			},
		]);
	});

	it("keeps the Download slot hidden while the article is pending", async () => {
		const { harness } = buildDownloadHarness();

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the Download slot must render");
		expect(slot.classList.contains("article-body__downloads-slot--hidden")).toBe(true);
	});

	it.each(["reader", "summary"])("reveals Download when the %s poll receives ready content", async (poll) => {
		const { harness, fixture } = buildDownloadHarness();
		const initial = await request(harness.server).get(`/view/${CANONICAL_PATH}`);
		const initialDocument = new JSDOM(initial.text).window.document;
		const initialSlot = initialDocument.querySelector("[data-test-downloads-slot]");
		assert(initialSlot, "the pending page must render a Download slot");
		const initialTarget = initialSlot.closest("#reader-downloads-slot");
		assert(initialTarget, "the pending Download slot must have a stable swap target");
		expect(initialSlot.classList.contains("article-body__downloads-slot--hidden")).toBe(true);
		await seedReadyArticle(fixture);
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		const response = await request(harness.server).get(
			`/view/${poll}?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`,
		);

		expect(response.status).toBe(200);
		const document = new JSDOM(response.text).window.document;
		const slot = document.querySelector("[data-test-downloads-slot]");
		assert(slot, "a ready poll must update the Download slot");
		const target = slot.closest("#reader-downloads-slot");
		assert(target, "a ready poll must target the pending Download wrapper");
		expect(target.id).toBe(initialTarget.id);
		expect(target.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(slot.classList.contains("article-body__downloads-slot--visible")).toBe(true);
		expect(Array.from(slot.querySelectorAll("[data-test-download]"), (link) => ({
			format: link.getAttribute("data-test-download"),
			href: link.getAttribute("href"),
		}))).toEqual([
			{
				format: "epub",
				href: "/view/example.com/post?format=epub&utm_source=view-article&utm_medium=internal&utm_content=download-epub&utm_term=reader-public",
			},
		]);
	});

	it.each([
		{ poll: "reader", settledSiblingOob: ["article-body-summary-slot", "table-of-contents"], shareOob: ["share-panel-dialog", "share-panel-toolbar"] },
		{ poll: "summary", settledSiblingOob: [], shareOob: [] },
	])("swaps the Download slot alongside the $poll poll on a ready article", async ({ poll, settledSiblingOob, shareOob }) => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		const response = await request(harness.server).get(`/view/${poll}?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`);

		expect(response.status).toBe(200);
		const document = new JSDOM(response.text).window.document;
		expect(Array.from(document.querySelectorAll("[hx-swap-oob]"), (element) => element.id)).toEqual([
			...settledSiblingOob,
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"reader-downloads-slot",
			...shareOob,
			"article-body-reader-notice",
		]);
	});
});

const PUBLIC_EPUB_HREF =
	"/view/example.com/post?format=epub&utm_source=view-article&utm_medium=internal&utm_content=download-epub&utm_term=reader-public";

function publicDownloads(doc: Document) {
	const slot = doc.querySelector("[data-test-downloads-slot]");
	assert(slot, "the Download slot must render");
	return {
		children: Array.from(slot.children, (child) => child.tagName),
		links: Array.from(doc.querySelectorAll('[data-test-download="epub"], [data-test-download="epub-fallback"]'), (link) => ({
			format: link.getAttribute("data-test-download"),
			href: link.getAttribute("href"),
		})),
	};
}

describe("GET /view/<url> Download on a platform with no EPUB reader", () => {
	it("opens a guide before the download, holding the public download in the dialog and the fallback", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(response.headers.vary).toContain("User-Agent");
		const doc = new JSDOM(response.text).window.document;
		expect(publicDownloads(doc)).toEqual({
			children: ["BUTTON", "DETAILS"],
			links: [
				{ format: "epub-fallback", href: PUBLIC_EPUB_HREF },
				{ format: "epub", href: PUBLIC_EPUB_HREF },
			],
		});
		const dialog = doc.querySelector('[data-test-confirm-popover="download-guide"]');
		assert(dialog, "the public reader must carry the download guide");
		expect(dialog.querySelector("[data-test-download-learn-more]")?.getAttribute("href")).toBe(
			"/blog/read-your-saved-articles-on-a-kindle-or-kobo?utm_source=view-article&utm_medium=internal&utm_content=epub-guide-kindle-kobo&utm_term=reader-public",
		);
	});

	it("re-renders the guide's opener when a poll swaps the slot in", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server)
			.get(`/view/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`)
			.set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(response.headers.vary).toContain("User-Agent");
		expect(publicDownloads(new JSDOM(response.text).window.document)).toEqual({
			children: ["BUTTON", "DETAILS"],
			links: [{ format: "epub-fallback", href: PUBLIC_EPUB_HREF }],
		});
	});

	it("keeps the bare download link on an app surface whatever the User-Agent", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}?shell=app`).set(BROWSER_REQUEST_HEADERS);

		expect(publicDownloads(new JSDOM(response.text).window.document)).toEqual({
			children: ["A"],
			links: [{ format: "epub", href: PUBLIC_EPUB_HREF }],
		});
	});

	it("keeps the bare download link for a browser that names no platform", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);

		const response = await request(harness.server).get(`/view/${CANONICAL_PATH}`);

		expect(publicDownloads(new JSDOM(response.text).window.document)).toEqual({
			children: ["A"],
			links: [{ format: "epub", href: PUBLIC_EPUB_HREF }],
		});
	});
});

const UPLOAD_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const UPLOAD_VIEW_PATH = "/view/uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const TRANSCRIPT_HTML = '<h2>00:00</h2><p><a href="?t=0">00:00</a> Welcome to the talk, which runs for a while.</p>';

async function openTranscribedUpload(media: { kind: "audio" | "video" | "book"; fileName: string }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const created = await harness.auth.createUser({ email: "owner@example.com", password: "password123" });
	assert(created.ok, "owner should be created");
	const sessionId = await harness.auth.createSession({ userId: created.userId, emailVerified: true });
	await fixture.articleStore.savePrivateItem({
		url: UPLOAD_URL,
		ownerUserId: created.userId,
		media,
		savedAt: new Date("2026-11-05T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: UPLOAD_URL, content: TRANSCRIPT_HTML });
	await fixture.articleCrawl.markCrawlReady({ url: UPLOAD_URL });
	return { harness, sessionCookie: `${SESSION_COOKIE_NAME}=${sessionId}` };
}

describe("GET /view/<url> Download on an uploaded audio or video item", () => {
	it.each([
		{ kind: "audio" as const, fileName: "talk.mp3" },
		{ kind: "video" as const, fileName: "talk.mp4" },
	])("keeps the Download slot hidden for a transcribed $kind upload", async (media) => {
		const { harness, sessionCookie } = await openTranscribedUpload(media);

		const response = await request(harness.server)
			.get(UPLOAD_VIEW_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.body.textContent).toContain("Welcome to the talk");
		expect(
			Array.from(doc.querySelectorAll("[data-test-downloads-slot]"), (slot) =>
				slot.classList.contains("article-body__downloads-slot--visible"),
			),
		).not.toContain(true);
		expect(doc.querySelectorAll("[data-test-download]")).toHaveLength(0);
		expect(doc.querySelector('[data-test-confirm-popover="download-guide"]')).toBeNull();
	});

	it.each([
		["reader", `/view/reader?url=${encodeURIComponent(UPLOAD_URL)}&poll=1`],
		["summary", `/view/summary?url=${encodeURIComponent(UPLOAD_URL)}&poll=1`],
	])("keeps it hidden on the %s poll that reveals Download when the transcript lands", async (_name, path) => {
		const { harness, sessionCookie } = await openTranscribedUpload({ kind: "audio", fileName: "talk.mp3" });

		const response = await request(harness.server).get(path).set(BROWSER_REQUEST_HEADERS).set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const oobIds = Array.from(new JSDOM(response.text).window.document.querySelectorAll("[hx-swap-oob]"), (element) => element.id);
		expect(oobIds).not.toContain("reader-downloads-slot");
		expect(oobIds).not.toContain("reader-menu-downloads-slot");
	});

	it("still offers the EPUB download for a book upload", async () => {
		const { harness, sessionCookie } = await openTranscribedUpload({ kind: "book", fileName: "dune.epub" });

		const response = await request(harness.server).get(UPLOAD_VIEW_PATH).set("Cookie", sessionCookie);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(
			Array.from(doc.querySelectorAll("[data-test-downloads-slot]"), (slot) =>
				slot.classList.contains("article-body__downloads-slot--visible"),
			),
		).toContain(true);
		expect(doc.querySelector('[data-test-download="epub"]')).not.toBeNull();
	});
});

describe("GET /view/<url>?lead=epub while the article is pending", () => {
	it("polls with lead=epub, so the download the poll swaps in is labelled", async () => {
		const { harness, fixture } = buildDownloadHarness();
		const initial = await request(harness.server).get(`/view/${CANONICAL_PATH}?lead=epub`);
		const pollUrl = new JSDOM(initial.text).window.document
			.querySelector('[hx-get^="/view/reader?"]')
			?.getAttribute("hx-get");
		assert(pollUrl, "a pending page must poll the reader");
		expect(new URL(pollUrl, "http://localhost").searchParams.get("lead")).toBe("epub");
		await seedReadyArticle(fixture);
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

		const response = await request(harness.server).get(pollUrl);

		const download = new JSDOM(response.text).window.document.querySelector('#reader-downloads-slot [data-test-download="epub"]');
		assert(download, "a ready poll must swap in the EPUB download");
		expect([download.classList.contains("btn--primary"), download.querySelector("span")?.classList.contains("sr-only")]).toEqual([
			true,
			false,
		]);
	});

	it("labels the guide button and its fallback on a platform with no EPUB reader", async () => {
		const { harness, fixture } = buildDownloadHarness();
		await seedReadyArticle(fixture);
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

		const response = await request(harness.server)
			.get(`/view/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1&lead=epub`)
			.set(BROWSER_REQUEST_HEADERS);

		const slot = new JSDOM(response.text).window.document.querySelector("#reader-downloads-slot");
		assert(slot, "a ready poll must swap in the downloads slot");
		expect(
			Array.from(slot.querySelectorAll(".article-body__download-open, .article-body__download-fallback > summary"), (control) => [
				control.classList.contains("btn--primary"),
				control.querySelector("span")?.textContent,
				control.querySelector("span")?.classList.contains("sr-only"),
			]),
		).toEqual([
			[true, "Download EPUB", false],
			[true, "Download EPUB", false],
		]);
	});
});
