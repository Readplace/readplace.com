import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { calculateReadTime, type Minutes } from "@packages/domain/article";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import { MAX_POLLS } from "@packages/web-shell";
import {
	TEST_APP_ORIGIN,
	type TestAppFixture,
	createDefaultTestAppFixture,
	createFakeSummaryProvider,
} from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { useTestServer, BROWSER_REQUEST_HEADERS, loginAgent } from "../../../test-app";
import { readerFailedExplanation } from "../../shared/article-body/reader-slot/reader-failed.component";

const ARTICLE_URL = "https://example.com/post";
const NEW_URL = "https://example.com/new";

const useApp = useTestServer();

const ON_THE_HOUR = () => new Date("2026-11-29T03:00:00.000Z");

function statusPath(params: Record<string, string>): string {
	return `/view/epub-status?${new URLSearchParams(params).toString()}`;
}

function buildHarness(prepare: (fixture: TestAppFixture) => void = () => {}) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const publishedUrls: string[] = [];
	fixture.events.publishSaveAnonymousLink = async (params) => {
		publishedUrls.push(params.url);
	};
	const rateLimitBuckets: string[] = [];
	const consumeRateLimit: ConsumeRateLimit = async (params) => {
		rateLimitBuckets.push(params.bucket);
		return fixture.rateLimit.consumeRateLimit(params);
	};
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	prepare(fixture);
	const harness = useApp({ ...fixture, summary, rateLimit: { ...fixture.rateLimit, consumeRateLimit } });
	return { harness, fixture, summary, publishedUrls, rateLimitBuckets };
}

async function seedRow(fixture: TestAppFixture, url: string = ARTICLE_URL) {
	await fixture.articleStore.saveArticleGlobally({
		url,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3) as Minutes,
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
	});
}

async function seedReadyArticle(fixture: TestAppFixture) {
	await seedRow(fixture);
	await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Body copy.</p>" });
	await fixture.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
}

interface RenderedStatus {
	state: string | null;
	message: string | null;
	detail: string | null;
	pollUrl: string | null;
	links: Record<string, string | null>;
	action: Element;
	region: Element;
}

function parseStatus(response: request.Response, form = "hero"): RenderedStatus {
	expect(response.status).toBe(200);
	const document = new JSDOM(`<body>${response.text}</body>`).window.document;
	const region = document.querySelector(`#lp-epub-status-${form}`);
	assert(region, "the fragment must replace the form's status region");
	const action = document.querySelector(`#lp-epub-action-${form}`);
	assert(action, "the fragment must swap the form's button out of band");
	expect(action.getAttribute("hx-swap-oob")).toBe("outerHTML");
	return {
		state: region.getAttribute("data-test-epub-status"),
		message: region.querySelector("[data-test-epub-status-message]")?.textContent ?? null,
		detail: region.querySelector("[data-test-epub-status-detail]")?.textContent ?? null,
		pollUrl: region.getAttribute("hx-get"),
		links: Object.fromEntries(
			Array.from(region.querySelectorAll("[data-test-epub-status-link]"), (link) => [
				link.getAttribute("data-test-epub-status-link"),
				link.getAttribute("href"),
			]),
		),
		action,
		region,
	};
}

function expectSubmitButton(action: Element) {
	expect(action.localName).toBe("button");
	expect(action.getAttribute("type")).toBe("submit");
	expect(action.textContent).toBe("Convert to EPUB");
}

describe("GET /view/epub-status", () => {
	it("announces every state in a polite live status region", async () => {
		const { harness } = buildHarness();

		const status = parseStatus(await request(harness.server).get(statusPath({ url: "not a link", form: "hero" })));

		expect(status.region.getAttribute("role")).toBe("status");
		expect(status.region.getAttribute("aria-live")).toBe("polite");
	});

	it("starts the crawl for a new link and keeps polling without UTM parameters while the page is read", async () => {
		const { harness, publishedUrls } = buildHarness();

		const status = parseStatus(
			await request(harness.server)
				.get(statusPath({ url: NEW_URL, form: "hero", utm_source: "lp-article-to-epub-hero", utm_content: "try-epub" }))
				.set(BROWSER_REQUEST_HEADERS),
		);

		expect(publishedUrls).toEqual([NEW_URL]);
		expect(status.state).toBe("pending");
		expect(status.message).toBe("Reading the page…");
		expect(status.detail).toBe("Readplace is taking the article out of the page. Keep this tab open: the download appears here.");
		expect(status.pollUrl).toBe(`/view/epub-status?url=${encodeURIComponent(NEW_URL)}&form=hero&poll=1`);
		expect(status.region.getAttribute("hx-trigger")).toBe("every 3s [document.visibilityState === 'visible']");
		expect(status.region.hasAttribute("data-background-request")).toBe(true);
		expect(status.action.localName).toBe("button");
		expect(status.action.getAttribute("type")).toBe("button");
		expect(status.action.getAttribute("aria-disabled")).toBe("true");
		expect(status.action.textContent).toBe("Preparing EPUB…");
	});

	it("counts the next poll on from the one that asked", async () => {
		const { harness, fixture, publishedUrls } = buildHarness();
		await seedRow(fixture);
		await fixture.articleCrawl.markCrawlPending({ url: ARTICLE_URL, measured: false, meteredLegs: "run" });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "close", poll: "4" })), "close");

		expect(status.pollUrl).toBe(`/view/epub-status?url=${encodeURIComponent(ARTICLE_URL)}&form=close&poll=5`);
		expect(status.action.getAttribute("class")).toBe("btn btn--primary");
		expect(publishedUrls).toEqual([]);
	});

	it("stops polling at the poll cap and says reader view is slow, offering the reader view", async () => {
		const { harness, fixture } = buildHarness();
		await seedRow(fixture);
		await fixture.articleCrawl.markCrawlPending({ url: ARTICLE_URL, measured: false, meteredLegs: "run" });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: String(MAX_POLLS) })));

		expect(status.state).toBe("failed");
		expect(status.message).toBe("Reader view is taking longer than usual.");
		expect(status.pollUrl).toBeNull();
		expect(status.links.reader).toBe("/view/example.com/post?utm_source=lp-article-to-epub-hero&utm_medium=internal&utm_content=open-reader");
		expectSubmitButton(status.action);
	});

	it("records only the ready response for the visitor, without the submitted link", async () => {
		const { harness, fixture, summary } = buildHarness();
		await seedReadyArticle(fixture);
		await summary.markSummaryPending({ url: ARTICLE_URL });
		const agent = request.agent(harness.server);
		const path = statusPath({ url: ARTICLE_URL, form: "hero", poll: "1" });
		const waiting = parseStatus(await agent.get(path).set(BROWSER_REQUEST_HEADERS));
		assert(waiting.pollUrl);
		summary.markSummaryReady({ url: ARTICLE_URL, summary: "First point.", excerpt: "Blurb." });

		await agent.get(waiting.pollUrl).set(BROWSER_REQUEST_HEADERS).set("Purpose", "prefetch");
		const ready = parseStatus(await agent.get(waiting.pollUrl).set(BROWSER_REQUEST_HEADERS).set("HX-Request", "true"));

		expect(ready.state).toBe("ready");
		expect(harness.analytics.events.filter((e) => e.event === "epub_ready")).toEqual([{
			stream: "analytics",
			event: "epub_ready",
			timestamp: expect.any(String),
			visitor_id: expect.any(String),
			is_authenticated: 0,
		}]);
	});

	it("turns the button into a focused Download EPUB link once the text and the summary are ready", async () => {
		const { harness, fixture, summary } = buildHarness();
		await seedReadyArticle(fixture);
		summary.markSummaryReady({ url: ARTICLE_URL, summary: "First point.", excerpt: "Blurb." });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "3" })));

		expect(status.state).toBe("ready");
		expect(status.message).toBe("The EPUB is ready.");
		expect(status.pollUrl).toBeNull();
		expect(status.action.localName).toBe("a");
		expect(status.action.hasAttribute("autofocus")).toBe(true);
		expect(status.action.getAttribute("data-test-cta")).toBe("download-epub");
		expect(status.action.textContent).toBe("Download EPUB");
		expect(status.action.getAttribute("href")).toBe(
			"/view/example.com/post?format=epub&utm_source=lp-article-to-epub-hero&utm_medium=internal&utm_content=download-epub",
		);
		expect(status.links.reader).toBe("/view/example.com/post?utm_source=lp-article-to-epub-hero&utm_medium=internal&utm_content=open-reader");
	});

	it("offers the download of an article already read at once, re-checking its freshness", async () => {
		const { harness, fixture, summary, publishedUrls } = buildHarness();
		await seedReadyArticle(fixture);
		summary.markSummaryReady({ url: ARTICLE_URL, summary: "First point.", excerpt: "Blurb." });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero" })).set(BROWSER_REQUEST_HEADERS));

		expect(status.state).toBe("ready");
		expect(publishedUrls).toEqual([]);
	});

	it("waits for a pending summary, preparing the EPUB, for at most ten polls", async () => {
		const { harness, fixture, summary } = buildHarness();
		await seedReadyArticle(fixture);
		await summary.markSummaryPending({ url: ARTICLE_URL });

		const waiting = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "7", wait: "2" })));
		const gaveUp = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "8", wait: "10" })));

		expect(waiting.state).toBe("pending");
		expect(waiting.message).toBe("Preparing EPUB…");
		expect(waiting.pollUrl).toBe(`/view/epub-status?url=${encodeURIComponent(ARTICLE_URL)}&form=hero&poll=8&wait=3`);
		expect(waiting.action.textContent).toBe("Preparing EPUB…");
		expect(gaveUp.state).toBe("ready");
	});

	it("waits for a summary that has not been asked for yet", async () => {
		const { harness, fixture } = buildHarness();
		await seedReadyArticle(fixture);

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "2" })));

		expect(status.state).toBe("pending");
		expect(status.pollUrl).toBe(`/view/epub-status?url=${encodeURIComponent(ARTICLE_URL)}&form=hero&poll=3&wait=1`);
	});

	it.each([
		{ name: "blocked", reason: { kind: "blocked", cause: "edge-block" }, variant: "blocked" as const },
		{ name: "not found", reason: { kind: "not-found", httpStatus: 404 }, variant: "not-found" as const },
	])("shows the reader's sentence for a $name crawl and gives the submit button back", async ({ reason, variant }) => {
		const { harness, fixture } = buildHarness();
		await seedRow(fixture);
		await fixture.articleCrawl.markCrawlFailed({ url: ARTICLE_URL, reason: JSON.stringify(reason) });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "2" })));

		expect(status.state).toBe("failed");
		expect(status.message).toBe(readerFailedExplanation(variant));
		expect(status.links.reader).toBe("/view/example.com/post?utm_source=lp-article-to-epub-hero&utm_medium=internal&utm_content=open-reader");
		expectSubmitButton(status.action);
	});

	it("shows the unsupported sentence for a page reader view cannot render", async () => {
		const { harness, fixture } = buildHarness();
		await seedRow(fixture);
		await fixture.articleCrawl.markCrawlUnsupported({ url: ARTICLE_URL, reason: "image" });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "2" })));

		expect(status.message).toBe("This type of page isn't supported in the Readplace reader yet. You can still open it on the original site.");
	});

	it("refuses a webmail tab without spending the rate limit or starting a crawl", async () => {
		const { harness, publishedUrls, rateLimitBuckets } = buildHarness();

		const status = parseStatus(
			await request(harness.server).get(statusPath({ url: "https://mail.google.com/mail/u/0/", form: "hero" })).set(BROWSER_REQUEST_HEADERS),
		);

		expect(status.state).toBe("failed");
		expect(status.message).toBe("This link isn't an article, so it can't be shown in reader view.");
		expect(status.links).toEqual({});
		expect(rateLimitBuckets).toEqual([]);
		expect(publishedUrls).toEqual([]);
	});

	it("shows the crawl-limit wording, with sign-up links the dashboard counts, past an anonymous visitor's limit", async () => {
		const { harness, publishedUrls } = buildHarness((fixture) => {
			fixture.rateLimit = {
				...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: ON_THE_HOUR }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawl: { limit: 1, windowSeconds: 3600 } },
			};
		});

		await request(harness.server).get(statusPath({ url: NEW_URL, form: "hero" })).set(BROWSER_REQUEST_HEADERS);
		const status = parseStatus(
			await request(harness.server).get(statusPath({ url: "https://example.com/second", form: "hero" })).set(BROWSER_REQUEST_HEADERS),
		);

		expect(status.state).toBe("limit");
		expect(status.message).toBe("You've reached the daily limit for new links");
		expect(status.detail).toBe("Create a free account to keep reading. We'll save this article to your readlist so it's waiting for you.");
		expect(status.region.querySelector("[data-test-epub-status-wait]")?.textContent).toBe("Or come back in about 60 minutes.");
		expect(status.links).toEqual({
			signup: "/signup?utm_source=view-crawl-limit&utm_medium=internal&utm_content=signup",
			login: "/login?utm_source=view-crawl-limit&utm_medium=internal&utm_content=login",
		});
		expectSubmitButton(status.action);
		expect(publishedUrls).toEqual([NEW_URL]);
		expect(harness.analytics.events.filter((event) => event.event === "view_crawl_limited")).toEqual([
			expect.objectContaining({ path: "/view/epub-status" }),
		]);
	});

	it("tells a signed-in visitor past the signed-in limit when to try again, with no sign-up link", async () => {
		const { harness } = buildHarness((fixture) => {
			fixture.rateLimit = {
				...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: ON_THE_HOUR }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, viewCrawlSignedIn: { limit: 1, windowSeconds: 3600 } },
			};
		});
		const agent = await loginAgent(harness.server, harness.auth);

		await agent.get(statusPath({ url: NEW_URL, form: "hero" }));
		const status = parseStatus(await agent.get(statusPath({ url: "https://example.com/second", form: "hero" })));

		expect(status.state).toBe("signed-in-limit");
		expect(status.message).toBe("Too many new links from your network. Try again in about 60 minutes.");
		expect(status.links).toEqual({});
		expectSubmitButton(status.action);
	});

	it("keeps the last-save notice across conversion polls and replaces it on a refused new save", async () => {
		const now = new Date();
		const { harness } = buildHarness((fixture) => {
			fixture.shared.now = () => now;
			const limiter = initInMemoryRateLimit({ now: fixture.shared.now });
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
		await harness.subscriptionProviders.upsertActive({ userId: user.userId, subscriptionId: "sub_meter", customerId: "cus_meter" });
		await harness.subscriptionProviders.markCancelledByUserId({ userId: user.userId });

		const first = await agent.get(statusPath({ url: NEW_URL, form: "hero" }));
		const conversion = parseStatus(first);
		assert(conversion.pollUrl, "the new link starts a conversion");
		const notice = conversion.region.querySelector("[data-test-epub-allowance]");
		assert(notice?.id, "the last save's notice can be preserved");
		const poll = parseStatus(await agent.get(conversion.pollUrl));
		expect(poll.region.querySelector("[data-test-epub-allowance][hx-preserve]")?.id).toBe(notice.id);

		const refused = await agent.get(statusPath({ url: "https://example.com/second", form: "hero" }));
		for (const response of [first, refused]) {
			expect(new JSDOM(response.text).window.document.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
		}
		const status = parseStatus(refused);
		expect(status.state).toBe("daily-save-limit");
		expect(status.region.querySelectorAll("[hx-preserve]")).toHaveLength(0);
		expect(status.message).toBe("You've reached today's limit for new saves");
		expect(status.detail).toBe("Links you already saved still open. You can open new links again after the daily reset.");

		now.setUTCDate(now.getUTCDate() + 1);
		const nextDay = parseStatus(await agent.get(conversion.pollUrl));
		expect(nextDay.region.querySelectorAll(`#${notice.id}`)).toHaveLength(0);
	});

	it("gives the generic failure sentence for a tracker link whose article cannot be resolved", async () => {
		const { harness, publishedUrls } = buildHarness();

		const status = parseStatus(
			await request(harness.server).get(statusPath({ url: "https://javascriptweekly.com/link/100000/rss", form: "hero" })),
		);

		expect(status.state).toBe("failed");
		expect(status.message).toBe(readerFailedExplanation("failed"));
		expect(publishedUrls).toEqual([]);
	});

	it("says a link that is not a web address is invalid", async () => {
		const { harness } = buildHarness();

		const status = parseStatus(await request(harness.server).get(statusPath({ url: "not a link", form: "hero" })));

		expect(status.state).toBe("invalid");
		expect(status.message).toBe("That isn't a link to a web page. Paste an address that starts with https://.");
		expectSubmitButton(status.action);
	});

	it("says a link whose row carries media other than a book has no text for an EPUB", async () => {
		const { harness, fixture } = buildHarness((fixture) => {
			const findArticleByUrl = fixture.articleStore.findArticleByUrl;
			fixture.articleStore = {
				...fixture.articleStore,
				findArticleByUrl: async (url, viewer) => {
					const row = await findArticleByUrl(url, viewer);
					return row === null ? null : { ...row, media: { kind: "audio", fileName: "talk.mp3", routeId: row.id } };
				},
			};
		});
		await seedRow(fixture);

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero", poll: "1" })));

		expect(status.state).toBe("no-text");
		expect(status.message).toBe("This link has no text to put in an EPUB.");
	});

	it("says a purged link no longer exists", async () => {
		const { harness, fixture } = buildHarness();
		await seedRow(fixture);
		await fixture.articleStore.setPurgedAt({ url: ARTICLE_URL, at: new Date("2026-11-02T00:00:00.000Z") });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "hero" })));

		expect(status.message).toBe("This page no longer appears to exist, so Readplace couldn't retrieve the article content.");
	});

	it("says a tracker link whose article was purged no longer exists, and starts no crawl", async () => {
		const tracker = "https://javascriptweekly.com/link/100000/rss";
		const { harness, fixture, publishedUrls } = buildHarness((fixture) => {
			fixture.wrapperTarget.targets.set(tracker, ARTICLE_URL);
		});
		await seedRow(fixture);
		await fixture.articleStore.setPurgedAt({ url: ARTICLE_URL, at: new Date("2026-11-02T00:00:00.000Z") });

		const status = parseStatus(await request(harness.server).get(statusPath({ url: tracker, form: "hero" })));

		expect(status.message).toBe("This page no longer appears to exist, so Readplace couldn't retrieve the article content.");
		expect(publishedUrls).toEqual([]);
	});

	it.each([
		{ name: "a HEAD request", send: (agent: request.Agent) => agent.head(statusPath({ url: NEW_URL, form: "hero" })) },
		{ name: "a prefetch", send: (agent: request.Agent) => agent.get(statusPath({ url: NEW_URL, form: "hero" })).set("Sec-Purpose", "prefetch") },
	])("starts no crawl for $name", async ({ send }) => {
		const { harness, publishedUrls } = buildHarness();

		const response = await send(request.agent(harness.server));

		expect(response.status).toBe(200);
		expect(publishedUrls).toEqual([]);
	});

	it("refuses a request that names no form", async () => {
		const { harness } = buildHarness();

		const response = await request(harness.server).get(statusPath({ url: ARTICLE_URL, form: "sidebar" }));

		expect(response.status).toBe(400);
	});
});
