import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import request from "supertest";
import { strFromU8, unzipSync } from "fflate";
import { DOMParser } from "linkedom";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { calculateReadTime } from "@packages/domain/article";
import type { EpubBookDownloadedEvent, EpubBookStartedEvent } from "@packages/web-analytics";
import { EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER } from "@packages/viewer-identity";
import { MAX_POLLS } from "@packages/web-shell";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import {
	TEST_APP_ORIGIN,
	type TestAppFixture,
	createDefaultTestAppFixture,
	createFakeSummaryProvider,
} from "@packages/test-fixtures";
import { BROWSER_REQUEST_HEADERS, loginAgent, TEST_EDGE_SECRET, useTestServer } from "../../../../test-app";

const FIRST = "https://example.com/first";
const SECOND = "https://example.org/second";
const FAILED = "https://example.net/broken";
const WEBMAIL = "https://mail.google.com/mail/u/0/";
const NEW_LINK = "https://example.com/brand-new";
const ALIAS = "https://example.com/first-alias";

const useApp = useTestServer();
const useAppWithAlias = useTestServer({
	resolveCanonicalIdentity: async (url: string) => (url === ALIAS ? FIRST : url),
});

function bookPath(...urls: string[]): string {
	return `/view/book?${new URLSearchParams(urls.map((url) => ["url", url])).toString()}`;
}

function imageSrc(input: { articleUrl: string; filename: string }): string {
	return ArticleResourceUniqueId.parse(input.articleUrl).toImageCdnUrl({ baseUrl: "https://cdn.readplace.test", filename: input.filename });
}

function buildHarness(prepare: (fixture: TestAppFixture) => void = () => {}, mountApp: typeof useApp = useApp) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	const startedCrawls: string[] = [];
	fixture.summary = summary;
	fixture.events = {
		...fixture.events,
		publishSaveAnonymousLink: async (params) => {
			startedCrawls.push(params.url);
		},
	};
	prepare(fixture);
	const harness = mountApp(fixture);
	return { harness, fixture, summary, startedCrawls };
}

async function seedReady(fixture: TestAppFixture, input: { url: string; title: string; content?: string }): Promise<void> {
	await fixture.articleStore.saveArticleGlobally({
		url: input.url,
		metadata: { title: input.title, siteName: new URL(input.url).host, excerpt: `${input.title} excerpt`, wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: input.url, content: input.content ?? `<p>${input.title} body.</p>` });
	await fixture.articleCrawl.markCrawlReady({ url: input.url });
}

async function seedFailed(fixture: TestAppFixture): Promise<void> {
	await fixture.articleStore.saveArticleGlobally({
		url: FAILED,
		metadata: { title: "Broken page", siteName: "example.net", excerpt: "", wordCount: 0 },
		estimatedReadTime: calculateReadTime(0),
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
	});
	await fixture.articleCrawl.markCrawlFailed({ url: FAILED, reason: "blocked" });
}

async function seedWebmail(fixture: TestAppFixture): Promise<void> {
	await fixture.articleStore.saveArticleGlobally({
		url: WEBMAIL,
		metadata: { title: "Inbox (3) - private.person@example.com", siteName: "mail.google.com", excerpt: "PRIVATE-EXCERPT", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: WEBMAIL, content: "<p>PRIVATE-INBOX-BODY</p>" });
	await fixture.articleCrawl.markCrawlReady({ url: WEBMAIL });
}

function linksOf(html: string): { label: string; state: string; notes: string[]; actions: (string | null)[] }[] {
	const document = new JSDOM(html).window.document;
	return Array.from(document.querySelectorAll("[data-test-book-link]"), (item) => ({
		label: String(item.querySelector(".view-book__link-label")?.textContent),
		state: String(item.getAttribute("data-book-state")),
		notes: Array.from(item.querySelectorAll("[data-test-book-link-note]"), (note) => String(note.textContent)),
		actions: Array.from(item.querySelectorAll("[data-test-book-link-action]"), (action) => action.getAttribute("href")),
	}));
}

function statusOf(html: string): Element {
	const status = new JSDOM(html).window.document.querySelector("[data-test-view-book-status]");
	assert(status, "the book page must render its status region");
	return status;
}

function downloadOf(html: string): Element {
	const download = new JSDOM(html).window.document.querySelector("[data-test-view-book-download]");
	assert(download, "the book page must render its download panel");
	return download;
}

function binaryParser(res: unknown, callback: (err: Error | null, body: Buffer) => void): void {
	const stream = res as NodeJS.ReadableStream;
	const chunks: Buffer[] = [];
	stream.on("data", (chunk) => chunks.push(Buffer.from(chunk as Buffer)));
	stream.on("end", () => callback(null, Buffer.concat(chunks)));
}

async function downloadBook(server: Parameters<typeof request>[0], path: string, headers: Record<string, string> = {}) {
	return request(server).get(`${path}&format=epub`).set(BROWSER_REQUEST_HEADERS).set(headers).buffer().parse(binaryParser);
}

function chapterTextsOf(epub: Buffer): string[] {
	const files = unzipSync(new Uint8Array(epub));
	return Object.keys(files)
		.filter((path) => /^OEBPS\/chapter-\d+\.xhtml$/.test(path))
		.sort()
		.map((path) => {
			const body = new DOMParser().parseFromString(strFromU8(files[path]), "text/xml").querySelector("body");
			assert(body, `${path} must carry a body`);
			return String(body.textContent);
		});
}

describe("GET /view/book from the pasted form", () => {
	it("answers the pasted links with the canonical book address, keeping a line that is not a link", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get(
			`/view/book?links=${encodeURIComponent(`${FIRST}\n\n  ${SECOND}\nmy notes\n${FIRST}`)}`,
		);

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe(bookPath(FIRST, SECOND, "my notes"));
	});

	it("opens a single pasted link in the reader, as /view does", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get(`/view/book?links=${encodeURIComponent(`${FIRST}\n`)}`);

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/view/example.com/first");
	});

	it("refuses more than 10 links and refills the box with what was pasted", async () => {
		const { harness, startedCrawls } = buildHarness();
		const pasted = Array.from({ length: 11 }, (_, index) => `https://example.com/a-${index}`).join("\n");

		const response = await request(harness.server).get(`/view/book?links=${encodeURIComponent(pasted)}`);

		expect(response.status).toBe(422);
		const document = new JSDOM(response.text).window.document;
		const refusal = document.querySelector("[data-test-view-book-refusal]");
		assert(refusal, "the refusal must render");
		expect(refusal.getAttribute("data-test-view-book-refusal")).toBe("too-many");
		expect(refusal.textContent).toBe("That's more than 10 links. Split them into several books of up to 10 links each.");
		const box = document.querySelector("[data-test-view-book-links]");
		assert(box, "the links box must render");
		expect(box.textContent).toBe(pasted);
		expect(startedCrawls).toEqual([]);
	});

	it("refuses a book address of repeated url values that holds no link", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get("/view/book?url=not%20a%20link&url=");

		expect(response.status).toBe(422);
		const refusal = new JSDOM(response.text).window.document.querySelector("[data-test-view-book-refusal]");
		assert(refusal, "the refusal must render");
		expect(refusal.getAttribute("data-test-view-book-refusal")).toBe("empty");
	});

	it("answers a bare /view/book with the not-found page", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get("/view/book");

		expect(response.status).toBe(404);
	});
});

describe("GET /view/book with two or more links", () => {
	it("shows each link's state in list order and starts a crawl only for the link nobody stored", async () => {
		const { harness, fixture, startedCrawls } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await seedFailed(fixture);
		await seedWebmail(fixture);

		const response = await request(harness.server)
			.get(bookPath(FIRST, FAILED, WEBMAIL, NEW_LINK, "not a link"))
			.set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(linksOf(response.text).map(({ label, state }) => ({ label, state }))).toEqual([
			{ label: "First article", state: "ready" },
			{ label: "Broken page", state: "failed" },
			{ label: WEBMAIL, state: "failed" },
			{ label: "example.com", state: "reading" },
			{ label: "not a link", state: "not-link" },
		]);
		expect(startedCrawls).toEqual([NEW_LINK]);
		expect(response.text.includes("private.person@example.com")).toBe(false);
		const document = new JSDOM(response.text).window.document;
		expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
		expect(document.querySelector("[data-test-view-book-lede]")?.textContent).toBe("4 links. Each ready article becomes a chapter.");
		const status = statusOf(response.text);
		expect(status.getAttribute("data-book-status")).toBe("reading");
		expect(status.getAttribute("hx-get")).toBe(`${bookPath(FIRST, FAILED, WEBMAIL, NEW_LINK, "not a link").replace("/view/book?", "/view/book/status?")}&poll=1`);
		expect(downloadOf(response.text).classList.contains("view-book__download--hidden")).toBe(true);
	});

	it("records one epub_book_started event with its link, new-crawl and limited counts", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });

		await request(harness.server).get(bookPath(FIRST, NEW_LINK)).set(BROWSER_REQUEST_HEADERS);

		const events = harness.analytics.events.filter((e): e is EpubBookStartedEvent => e.event === "epub_book_started");
		expect(events).toEqual([
			expect.objectContaining({ link_count: 2, new_crawl_count: 1, limited_count: 0, path: "/view/book", is_authenticated: 0 }),
		]);
	});

	it("marks a link whose row carries media other than a book as one that cannot go into an EPUB", async () => {
		const { harness, fixture } = buildHarness((prepared) => {
			const findArticleByUrl = prepared.articleStore.findArticleByUrl;
			prepared.articleStore = {
				...prepared.articleStore,
				findArticleByUrl: async (url, viewer) => {
					const row = await findArticleByUrl(url, viewer);
					return row !== null && url === SECOND ? { ...row, media: { kind: "audio", fileName: "talk.mp3", routeId: row.id } } : row;
				},
			};
		});
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await seedReady(fixture, { url: SECOND, title: "A talk" });

		const response = await request(harness.server).get(bookPath(FIRST, SECOND)).set(BROWSER_REQUEST_HEADERS);

		expect(linksOf(response.text).map(({ state }) => state)).toEqual(["ready", "not-epub"]);
	});

	it("shows a link the crawl limiter refuses as waiting, with the wait and the sign-up and log-in links", async () => {
		const { harness, startedCrawls } = buildHarness((fixture) => {
			fixture.rateLimit = {
				...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date(1_700_000_000_000) }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 86_400 } },
			};
		});

		const response = await request(harness.server).get(bookPath(FIRST, SECOND)).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(startedCrawls).toEqual([FIRST]);
		expect(linksOf(response.text)[1]).toEqual({
			label: SECOND,
			state: "waiting",
			notes: ["This network has started its free reads for today.", "Try again in about 2 hours."],
			actions: [
				"/signup?utm_source=epub-book&utm_medium=internal&utm_content=signup",
				"/login?utm_source=epub-book&utm_medium=internal&utm_content=login",
			],
		});
		const events = harness.analytics.events.filter((e): e is EpubBookStartedEvent => e.event === "epub_book_started");
		expect(events.map((event) => event.limited_count)).toEqual([1]);
	});

	it("shows a signed-in reader's link the signed-in limiter refuses as waiting, with the wait only", async () => {
		const { harness } = buildHarness((fixture) => {
			fixture.rateLimit = {
				...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date(1_700_000_000_000) }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawlSignedIn: { limit: 1, windowSeconds: 120 } },
			};
		});
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(bookPath(FIRST, SECOND)).set(BROWSER_REQUEST_HEADERS);

		const [, waiting] = linksOf(response.text);
		assert(waiting, "the second link must render");
		expect([waiting.state, waiting.actions]).toEqual(["waiting", []]);
		expect(waiting.notes).toHaveLength(1);
		expect(waiting.notes[0]).toMatch(/^Try again in about \d+ minutes?\.$/);
	});

	it("shows a free reader's link past today's new saves as waiting, with the daily-limit line", async () => {
		const { harness, startedCrawls } = buildHarness((fixture) => {
			const limiter = initInMemoryRateLimit({ now: () => new Date() });
			fixture.rateLimit = {
				...fixture.rateLimit,
				consumeRateLimit: limiter.consumeRateLimit,
				claimRateLimitUnits: limiter.claimRateLimitUnits,
				rules: { ...fixture.rateLimit.rules, dailySaves: { limit: 1, windowSeconds: 86_400 } },
			};
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user, "the signed-in user must exist");
		await harness.subscriptionProviders.upsertActive({ userId: user.userId, subscriptionId: "sub_free", customerId: "cus_free" });
		await harness.subscriptionProviders.markCancelledByUserId({ userId: user.userId });

		const response = await agent.get(bookPath(FIRST, SECOND)).set(BROWSER_REQUEST_HEADERS);

		expect(startedCrawls).toEqual([FIRST]);
		const [, waiting] = linksOf(response.text);
		assert(waiting, "the second link must render");
		expect(waiting.state).toBe("waiting");
		expect(waiting.notes[0]).toBe("Links you already saved still open. You can open new links again after the daily reset.");
		expect(new JSDOM(response.text).window.document.querySelectorAll("[data-test-daily-save-action]")).toHaveLength(1);
		expect(waiting.notes[1]).toMatch(/^Try again in about \d+ (minutes?|hours?)\.$/);
		expect(waiting.actions).toEqual([]);
	});

	it("starts no crawl for a prefetch of the book page", async () => {
		const { harness, startedCrawls } = buildHarness();

		const response = await request(harness.server).get(bookPath(FIRST, SECOND)).set("Sec-Purpose", "prefetch");

		expect(response.status).toBe(200);
		expect(startedCrawls).toEqual([]);
		expect(linksOf(response.text).map(({ state, notes }) => ({ state, notes }))).toEqual([
			{ state: "waiting", notes: ["Open this page again later to start it."] },
			{ state: "waiting", notes: ["Open this page again later to start it."] },
		]);
	});

	it("shows a purged link as one that could not be read", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await seedReady(fixture, { url: SECOND, title: "Gone article" });
		await fixture.articleStore.setPurgedAt({ url: SECOND, at: new Date("2026-11-02T00:00:00.000Z") });

		const page = await request(harness.server).get(bookPath(FIRST, SECOND)).set(BROWSER_REQUEST_HEADERS);
		const status = await request(harness.server).get(`/view/book/status?${new URLSearchParams([["url", FIRST], ["url", SECOND]]).toString()}`);

		expect(linksOf(page.text).map(({ state }) => state)).toEqual(["ready", "failed"]);
		expect(linksOf(status.text).map(({ state }) => state)).toEqual(["ready", "failed"]);
	});

	it("offers the download once every link has settled, naming the links that will be left out", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await seedFailed(fixture);

		const response = await request(harness.server).get(bookPath(FIRST, FAILED, "not a link")).set(BROWSER_REQUEST_HEADERS);

		const status = statusOf(response.text);
		expect(status.getAttribute("data-book-status")).toBe("settled");
		expect(status.hasAttribute("hx-get")).toBe(false);
		const download = downloadOf(response.text);
		expect(download.classList.contains("view-book__download--visible")).toBe(true);
		const params = Array.from(download.querySelectorAll("input[type=hidden]"), (input) => [input.getAttribute("name"), input.getAttribute("value")]);
		expect(params).toEqual([
			["url", FIRST],
			["url", FAILED],
			["url", "not a link"],
			["format", "epub"],
			["utm_source", "epub-book"],
			["utm_medium", "internal"],
			["utm_content", "download"],
		]);
		expect(download.querySelector("[data-test-view-book-left-out-count]")?.textContent).toBe("2 links will be left out:");
		expect(Array.from(download.querySelectorAll("[data-test-view-book-left-out]"), (item) => item.textContent)).toEqual(["Broken page", "not a link"]);
		expect(download.textContent).toContain("Every article's text goes in. Images are added until the file reaches about 4 MB; the rest are left out.");
	});
});

describe("GET /view/book/status", () => {
	it("polls again while a link is reading and starts no crawl", async () => {
		const { harness, fixture, startedCrawls } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await fixture.articleStore.saveArticleGlobally({
			url: SECOND,
			metadata: { title: "Second", siteName: "example.org", excerpt: "", wordCount: 0 },
			estimatedReadTime: calculateReadTime(0),
			savedAt: new Date("2026-11-01T00:00:00.000Z"),
		});
		await fixture.articleCrawl.markCrawlPending({ url: SECOND, measured: false, meteredLegs: "run" });

		const response = await request(harness.server).get(`/view/book/status?${new URLSearchParams([["url", FIRST], ["url", SECOND], ["url", NEW_LINK], ["poll", "4"]]).toString()}`);

		expect(response.status).toBe(200);
		expect(startedCrawls).toEqual([]);
		expect(linksOf(response.text).map(({ state, actions }) => ({ state, actions: actions.length }))).toEqual([
			{ state: "ready", actions: 0 },
			{ state: "reading", actions: 0 },
			{ state: "waiting", actions: 2 },
		]);
		expect(statusOf(response.text).getAttribute("hx-get")).toBe(
			`/view/book/status?${new URLSearchParams([["url", FIRST], ["url", SECOND], ["url", NEW_LINK], ["poll", "5"]]).toString()}`,
		);
	});

	it("stops polling and says the link is still reading once the poll budget is spent", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await fixture.articleStore.saveArticleGlobally({
			url: SECOND,
			metadata: { title: "Second", siteName: "example.org", excerpt: "", wordCount: 0 },
			estimatedReadTime: calculateReadTime(0),
			savedAt: new Date("2026-11-01T00:00:00.000Z"),
		});
		await fixture.articleCrawl.markCrawlPending({ url: SECOND, measured: false, meteredLegs: "run" });

		const response = await request(harness.server).get(`/view/book/status?${new URLSearchParams([["url", FIRST], ["url", SECOND], ["poll", String(MAX_POLLS)]]).toString()}`);

		expect(linksOf(response.text).map(({ state }) => state)).toEqual(["ready", "stalled"]);
		expect(statusOf(response.text).hasAttribute("hx-get")).toBe(false);
		expect(downloadOf(response.text).classList.contains("view-book__download--visible")).toBe(true);
	});

	it("answers a status request that names fewer than two links with an empty 400", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get(`/view/book/status?url=${encodeURIComponent(FIRST)}`);

		expect([response.status, response.text]).toEqual([400, ""]);
	});
});

describe("GET /view/book?format=epub", () => {
	it("builds one book from the ready links in list order, opening on its contents page and leaving out a failed and a webmail link", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: SECOND, title: "Second article" });
		await seedFailed(fixture);
		await seedWebmail(fixture);
		await seedReady(fixture, { url: FIRST, title: "First article" });

		const response = await downloadBook(harness.server, bookPath(SECOND, FAILED, WEBMAIL, FIRST));

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("application/epub+zip");
		expect(response.headers["content-disposition"]).toMatch(/^attachment; filename="readplace-book-\d{4}-\d{2}-\d{2}\.epub"$/);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(response.headers["x-robots-tag"]).toBe("noindex");
		expect(response.headers["content-signal"]).toBe("search=no, ai-input=no, ai-train=no");
		const files = unzipSync(new Uint8Array(response.body));
		const opf = strFromU8(files["OEBPS/content.opf"]);
		expect(opf).toContain("<dc:title>Readplace book: 2 articles</dc:title>");
		expect(opf).toMatch(/<dc:identifier id="pub-id">urn:readplace:book:[0-9a-f]{64}<\/dc:identifier>/);
		expect(opf).toContain('<spine toc="ncx">\n<itemref idref="nav"/>\n<itemref idref="chapter-01"/>\n<itemref idref="chapter-02"/>');
		const [secondChapter, firstChapter, ...rest] = chapterTextsOf(response.body);
		expect(rest).toEqual([]);
		expect(secondChapter?.trim().startsWith(`Second articleexample.org${SECOND}`)).toBe(true);
		expect(firstChapter?.trim().startsWith(`First articleexample.com${FIRST}`)).toBe(true);
		expect(`${secondChapter}${firstChapter}`.includes("PRIVATE-INBOX-BODY")).toBe(false);
		const events = harness.analytics.events.filter((e): e is EpubBookDownloadedEvent => e.event === "epub_book_downloaded");
		expect(events).toEqual([
			expect.objectContaining({ chapter_count: 2, left_out_count: 2, skipped_count: 0, skipped_bytes: 0, embedded_bytes: 0 }),
		]);
	});

	it.each<{ name: string; headers: Record<string, string>; summaries: number }>([
		{ name: "a visitor outside China mainland", headers: {}, summaries: 2 },
		{ name: "a trusted edge stating CN", headers: { [EDGE_SECRET_HEADER]: TEST_EDGE_SECRET, [VIEWER_COUNTRY_HEADER]: "CN" }, summaries: 0 },
	])("writes the summary into each chapter for $name only where it may be shown", async ({ headers, summaries }) => {
		const { harness, fixture, summary } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });
		await seedReady(fixture, { url: SECOND, title: "Second article" });
		summary.markSummaryReady({ url: FIRST, summary: "First gist.", excerpt: "First lead." });
		summary.markSummaryReady({ url: SECOND, summary: "Second gist.", excerpt: "Second lead." });

		const response = await downloadBook(harness.server, bookPath(FIRST, SECOND), headers);

		expect(response.status).toBe(200);
		expect(chapterTextsOf(response.body).filter((text) => text.includes("Summary (TL;DR)"))).toHaveLength(summaries);
	});

	it("leaves an image past the budget out, counts it, and skips an image missing from the store", async () => {
		const { harness, fixture } = buildHarness();
		const fits = "1111111111111111.jpg";
		const over = "2222222222222222.jpg";
		const missing = "3333333333333333.jpg";
		await seedReady(fixture, { url: FIRST, title: "First article", content: `<p>One.</p><p><img src="${imageSrc({ articleUrl: FIRST, filename: fits })}"></p><p><img src="${imageSrc({ articleUrl: FIRST, filename: missing })}"></p>` });
		await seedReady(fixture, { url: SECOND, title: "Second article", content: `<p>Two.</p><p><img src="${imageSrc({ articleUrl: SECOND, filename: over })}"></p>` });
		await fixture.articleStore.writeImage({ url: FIRST, filename: fits, body: Buffer.alloc(3_000_000), contentType: "image/jpeg" });
		await fixture.articleStore.writeImage({ url: SECOND, filename: over, body: Buffer.alloc(1_000_000), contentType: "image/jpeg" });

		const response = await downloadBook(harness.server, bookPath(FIRST, SECOND));

		expect(response.status).toBe(200);
		const files = unzipSync(new Uint8Array(response.body));
		expect(Object.keys(files).filter((path) => path.startsWith("OEBPS/images/"))).toEqual([`OEBPS/images/01/${fits}`]);
		const events = harness.analytics.events.filter((e): e is EpubBookDownloadedEvent => e.event === "epub_book_downloaded");
		expect(events).toEqual([expect.objectContaining({ skipped_count: 1, skipped_bytes: 1_000_000, embedded_bytes: 3_000_000 })]);
	});

	it("makes one chapter of two links to one article", async () => {
		const { harness, fixture } = buildHarness(() => {}, useAppWithAlias);
		await seedReady(fixture, { url: FIRST, title: "First article" });

		const response = await downloadBook(harness.server, bookPath(FIRST, ALIAS));

		expect(response.status).toBe(200);
		expect(chapterTextsOf(response.body)).toHaveLength(1);
	});

	it("answers 204 to a prefetch of the download", async () => {
		const { harness, fixture } = buildHarness();
		await seedReady(fixture, { url: FIRST, title: "First article" });

		const response = await request(harness.server).get(`${bookPath(FIRST, SECOND)}&format=epub`).set("Sec-Purpose", "prefetch");

		expect(response.status).toBe(204);
	});

	it("answers the not-found page when no link is ready", async () => {
		const { harness, fixture } = buildHarness();
		await seedFailed(fixture);

		const response = await request(harness.server).get(`${bookPath(FAILED, SECOND)}&format=epub`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(404);
		expect(response.headers["content-disposition"]).toBeUndefined();
	});

	it("asks for two books when the articles' text alone is too long for one file", async () => {
		const { harness, fixture } = buildHarness();
		const longText = (seed: number) => `<p>${randomBytes(2_400_000 + seed).toString("base64")}</p>`;
		await seedReady(fixture, { url: FIRST, title: "First article", content: longText(1) });
		await seedReady(fixture, { url: SECOND, title: "Second article", content: longText(2) });

		const response = await request(harness.server).get(`${bookPath(FIRST, SECOND)}&format=epub`).set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(200);
		expect(response.headers["content-disposition"]).toBeUndefined();
		const notice = new JSDOM(response.text).window.document.querySelector("[data-test-view-book-notice]");
		expect(notice?.textContent).toBe("These articles are too long for one file. Split the list into two books.");
	});
});
