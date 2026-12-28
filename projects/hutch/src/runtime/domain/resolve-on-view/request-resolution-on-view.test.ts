import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import { ANONYMOUS_VIEWER, SaveAttemptIdSchema, type ShownSummary, shownSummary } from "@packages/domain/article";
import type { Logger } from "@packages/logger";
import { UserIdSchema } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { ResolveOnViewSurface } from "@packages/provider-contracts/events";
import { initInMemoryArticleCrawl, initInMemoryClaimResolutionOnView } from "@packages/test-fixtures/providers/article-crawl";
import { initInMemoryGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { initInMemoryResolveArticleOnView } from "@packages/test-fixtures/providers/events";
import { initRequestResolutionOnView, overlayResolution } from "./request-resolution-on-view";

const AWAITING = JSON.stringify({ kind: "awaiting-reader", deferredLeg: "comprehensive" });
const EDGE_BLOCK = JSON.stringify({ kind: "blocked", cause: "edge-block" });
const PARSE_ERROR = JSON.stringify({ kind: "parse-error" });
const NOW = new Date("2026-11-05T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const ONE_HOUR_AGO = "2026-11-05T11:00:00.000Z";

function setup(overrides: { publishFails?: boolean } = {}) {
	const crawl = initInMemoryArticleCrawl({ now: () => NOW });
	const summary = initInMemoryGeneratedSummary({ findItemOwner: async () => undefined });
	const claimResolutionOnView = initInMemoryClaimResolutionOnView({ crawl, summary, findItemOwner: async () => undefined, now: () => NOW });
	const publisher = initInMemoryResolveArticleOnView({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() } });
	const logger: Logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
	const publishError = new Error("eventbridge down");
	const requestResolutionOnView = initRequestResolutionOnView({
		claimResolutionOnView,
		publishResolveArticleOnView: overrides.publishFails
			? async () => {
					throw publishError;
				}
			: publisher.publishResolveArticleOnView,
		findArticleCrawlStatus: crawl.findArticleCrawlStatus,
		findGeneratedSummary: summary.findGeneratedSummary,
		logger,
		now: () => NOW,
	});
	const rowOf = async (url: string) => ({
		url,
		crawl: await crawl.findArticleCrawlStatus(url),
		summary: await summary.findGeneratedSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer: ANONYMOUS_VIEWER }),
	});
	return { crawl, summary, publisher, logger, publishError, requestResolutionOnView, rowOf };
}

describe("initRequestResolutionOnView", () => {
	it("claims a parked crawl, publishes one crawl-and-summary command, and returns the pending state", async () => {
		const t = setup();
		const url = "https://example.com/parked";
		await t.crawl.markCrawlUnsupported({ url, reason: AWAITING });
		await t.summary.markSummarySkipped({ url, reason: "awaiting-reader" });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-html",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.get(url)?.crawl).toEqual({ status: "pending", startedAt: NOW_ISO, resolutionOnViewClaimedAt: NOW_ISO });
		expect(resolved.get(url)?.summary).toEqual({ status: "pending" });
		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url, axes: "crawl-and-summary", surface: "readlist-html", saveAttemptId: expect.any(String), userId: undefined },
		]);
		expect(SaveAttemptIdSchema.safeParse(t.publisher.publishedResolveArticleOnView[0]?.saveAttemptId).success).toBe(true);
	});

	it("publishes the signed-in viewer with the command so the crawl can charge them", async () => {
		const t = setup();
		const url = "https://example.com/parked-for-reader";
		const userId = UserIdSchema.parse("usr_viewer");
		await t.crawl.markCrawlUnsupported({ url, reason: AWAITING });
		await t.summary.markSummarySkipped({ url, reason: "awaiting-reader" });

		await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "reader",
			viewer: { kind: "reader", userId },
			viewerCanCapture: false,
			articles: [await t.rowOf(url)],
		});

		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url, axes: "crawl-and-summary", surface: "reader", saveAttemptId: expect.any(String), userId },
		]);
	});

	it.each<{ surface: ResolveOnViewSurface; opensAPage: boolean }>([
		{ surface: "readlist-html", opensAPage: true },
		{ surface: "readlist-siren", opensAPage: false },
		{ surface: "readlist-offline-download", opensAPage: false },
		{ surface: "reader", opensAPage: true },
		{ surface: "reader-capture-gave-up", opensAPage: true },
		{ surface: "queue-digest", opensAPage: false },
		{ surface: "weekly-book", opensAPage: false },
	])("records the crawl a $surface request starts as opened by a reader: $opensAPage", async ({ surface, opensAPage }) => {
		const t = setup();
		const url = "https://example.com/failed";
		await t.crawl.markCrawlFailed({ url, reason: PARSE_ERROR });

		await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface,
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [await t.rowOf(url)],
		});

		const [published] = t.publisher.publishedResolveArticleOnView;
		expect(published?.surface).toBe(surface);
		expect(t.crawl.readerOpenedAttemptId(url)).toBe(opensAPage ? published?.saveAttemptId : undefined);
	});

	it("claims only the summary of a ready crawl whose summary failed", async () => {
		const t = setup();
		const url = "https://example.com/summary-failed";
		await t.crawl.markCrawlReady({ url });
		await t.summary.markSummaryFailed({ url, reason: "boom" });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "reader",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.get(url)).toEqual({ crawl: { status: "ready", resolutionOnViewClaimedAt: NOW_ISO }, summary: { status: "pending" } });
		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url, axes: "summary", surface: "reader", saveAttemptId: expect.any(String), userId: undefined },
		]);
	});

	it("leaves a device-first row and a settled row untouched and publishes nothing for them", async () => {
		const t = setup();
		const blocked = "https://example.com/blocked";
		const settled = "https://example.com/settled";
		await t.crawl.markCrawlFailed({ url: blocked, reason: EDGE_BLOCK });
		await t.crawl.markCrawlReady({ url: settled });
		await t.summary.markSummaryReady({ url: settled, summary: "s" });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-siren",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(blocked), await t.rowOf(settled)],
		});

		expect(resolved.size).toBe(0);
		expect(t.publisher.publishedResolveArticleOnView).toEqual([]);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "readlist-siren",
			viewerCanCapture: true,
			seen: 2,
			eligible: 0,
			deviceFirst: 1,
			coolingDown: 0,
			claimed: 0,
			lostRace: 0,
		});
	});

	it("re-reads the row when another tab already claimed it, so the losing tab renders pending too", async () => {
		const t = setup();
		const url = "https://example.com/raced";
		await t.crawl.markCrawlUnsupported({ url, reason: AWAITING });
		await t.summary.markSummarySkipped({ url, reason: "awaiting-reader" });
		const staleRow = await t.rowOf(url);
		await t.requestResolutionOnView({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, surface: "reader", viewer: ANONYMOUS_VIEWER, viewerCanCapture: false, articles: [staleRow] });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-html",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [staleRow],
		});

		expect(resolved.get(url)).toEqual({ crawl: { status: "pending", startedAt: NOW_ISO, resolutionOnViewClaimedAt: NOW_ISO }, summary: { status: "pending" } });
		expect(t.publisher.publishedResolveArticleOnView).toHaveLength(1);
		expect(t.logger.info).toHaveBeenLastCalledWith("[ResolveOnView] requested", {
			surface: "readlist-html",
			viewerCanCapture: false,
			seen: 1,
			eligible: 1,
			deviceFirst: 0,
			coolingDown: 0,
			claimed: 0,
			lostRace: 1,
		});
	});

	it("logs a publish failure without rethrowing and still returns the claimed state", async () => {
		const t = setup({ publishFails: true });
		const url = "https://example.com/publish-fails";
		await t.crawl.markCrawlFailed({ url, reason: EDGE_BLOCK });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "queue-digest",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.get(url)?.crawl).toEqual({ status: "pending", startedAt: NOW_ISO, resolutionOnViewClaimedAt: NOW_ISO });
		expect(t.logger.error).toHaveBeenCalledWith("[ResolveOnView] publish failed", {
			url,
			axes: "crawl-and-summary",
			surface: "queue-digest",
			error: t.publishError,
		});
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "queue-digest",
			viewerCanCapture: false,
			seen: 1,
			eligible: 1,
			deviceFirst: 0,
			coolingDown: 0,
			claimed: 1,
			lostRace: 0,
		});
	});

	it("skips a row claimed within the cool-down, publishing nothing and counting it as cooling down", async () => {
		const t = setup();
		const url = "https://example.com/failed-again";
		await t.crawl.markCrawlFailed({ url, reason: PARSE_ERROR });
		t.crawl.stampResolutionOnViewClaim({ url, claimedAt: ONE_HOUR_AGO, readerOpenedAttemptId: undefined });
		const forceMarkCrawlPending = jest.spyOn(t.crawl, "forceMarkCrawlPending");

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-siren",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(forceMarkCrawlPending).not.toHaveBeenCalled();
		expect(resolved.size).toBe(0);
		expect(t.publisher.publishedResolveArticleOnView).toEqual([]);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "readlist-siren",
			viewerCanCapture: true,
			seen: 1,
			eligible: 0,
			deviceFirst: 0,
			coolingDown: 1,
			claimed: 0,
			lostRace: 0,
		});
	});

	it("claims a row whose last claim is older than the cool-down", async () => {
		const t = setup();
		const url = "https://example.com/cooled";
		await t.crawl.markCrawlFailed({ url, reason: PARSE_ERROR });
		t.crawl.stampResolutionOnViewClaim({ url, claimedAt: "2026-11-04T11:59:59.999Z", readerOpenedAttemptId: undefined });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-siren",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.get(url)?.crawl).toEqual({ status: "pending", startedAt: NOW_ISO, resolutionOnViewClaimedAt: NOW_ISO });
		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url, axes: "crawl-and-summary", surface: "readlist-siren", saveAttemptId: expect.any(String), userId: undefined },
		]);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "readlist-siren",
			viewerCanCapture: true,
			seen: 1,
			eligible: 1,
			deviceFirst: 0,
			coolingDown: 0,
			claimed: 1,
			lostRace: 0,
		});
	});

	it("cools the summary axis of a ready row claimed within the cool-down", async () => {
		const t = setup();
		const url = "https://example.com/summary-cooling";
		await t.crawl.markCrawlReady({ url });
		await t.summary.markSummaryFailed({ url, reason: "boom" });
		t.crawl.stampResolutionOnViewClaim({ url, claimedAt: ONE_HOUR_AGO, readerOpenedAttemptId: undefined });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "reader",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.size).toBe(0);
		expect(t.publisher.publishedResolveArticleOnView).toEqual([]);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "reader",
			viewerCanCapture: true,
			seen: 1,
			eligible: 0,
			deviceFirst: 0,
			coolingDown: 1,
			claimed: 0,
			lostRace: 0,
		});
	});

	it("leaves a device-first row to the device even within the cool-down", async () => {
		const t = setup();
		const url = "https://example.com/blocked-cooling";
		await t.crawl.markCrawlFailed({ url, reason: EDGE_BLOCK });
		t.crawl.stampResolutionOnViewClaim({ url, claimedAt: ONE_HOUR_AGO, readerOpenedAttemptId: undefined });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-siren",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.size).toBe(0);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "readlist-siren",
			viewerCanCapture: true,
			seen: 1,
			eligible: 0,
			deviceFirst: 1,
			coolingDown: 0,
			claimed: 0,
			lostRace: 0,
		});
	});

	it("claims nothing for a legacy row with no crawl record", async () => {
		const t = setup();
		const url = "https://example.com/legacy";

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-html",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [{ url, crawl: undefined, summary: undefined }],
		});

		expect(resolved.size).toBe(0);
		expect(t.logger.info).toHaveBeenCalledWith("[ResolveOnView] requested", {
			surface: "readlist-html",
			viewerCanCapture: false,
			seen: 1,
			eligible: 0,
			deviceFirst: 0,
			coolingDown: 0,
			claimed: 0,
			lostRace: 0,
		});
	});
});

const PRIVATE_URLS = ["http://localhost:3000/queue", "http://localhost:3500/", "https://cd.home.arpa/"];

function privateCrawlIgnoredWarnings(logger: Logger): unknown[] {
	return jest.mocked(logger.warn).mock.calls
		.map(([line]) => JSON.parse(String(line)))
		.filter((fields) => fields.event === "private-crawl-ignored");
}

describe("initRequestResolutionOnView for a private destination", () => {
	it("claims and publishes nothing for private rows in a mixed readlist, warns once with their distinct count, and still dispatches the public row", async () => {
		const t = setup();
		const publicUrl = "https://example.com/public-failed";
		for (const url of [...PRIVATE_URLS, publicUrl]) {
			await t.crawl.markCrawlFailed({ url, reason: PARSE_ERROR });
		}
		const forceMarkCrawlPending = jest.spyOn(t.crawl, "forceMarkCrawlPending");
		const privateRows = await Promise.all(PRIVATE_URLS.map((url) => t.rowOf(url)));
		const storedBefore = await Promise.all(PRIVATE_URLS.map((url) => t.crawl.findArticleCrawlStatus(url)));

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-html",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [...privateRows, privateRows[0], await t.rowOf(publicUrl)],
		});

		expect([...resolved.keys()]).toEqual([publicUrl]);
		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url: publicUrl, axes: "crawl-and-summary", surface: "readlist-html", saveAttemptId: expect.any(String), userId: undefined },
		]);
		expect(forceMarkCrawlPending.mock.calls.map(([params]) => params.url)).toEqual([publicUrl]);
		expect(await Promise.all(PRIVATE_URLS.map((url) => t.crawl.findArticleCrawlStatus(url)))).toEqual(storedBefore);
		expect(storedBefore.map((crawl) => crawl?.status)).toEqual(["failed", "failed", "failed"]);
		expect(privateCrawlIgnoredWarnings(t.logger)).toEqual([
			{ level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "before-claim", surface: "readlist-html", count: 3 },
		]);
	});

	it("warns once for a reader open of a private row and leaves its state as loaded", async () => {
		const t = setup();
		const url = "http://localhost:3500/";
		await t.crawl.markCrawlUnsupported({ url, reason: AWAITING });
		await t.summary.markSummarySkipped({ url, reason: "awaiting-reader" });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "reader",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: false,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.size).toBe(0);
		expect(t.publisher.publishedResolveArticleOnView).toEqual([]);
		expect(privateCrawlIgnoredWarnings(t.logger)).toEqual([
			{ level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "before-claim", surface: "reader", count: 1 },
		]);
	});

	it.each([
		["a display with nothing to schedule", async (t: ReturnType<typeof setup>, url: string) => {
			await t.crawl.markCrawlReady({ url });
			await t.summary.markSummaryReady({ url, summary: "s" });
		}],
		["a row within the cool-down", async (t: ReturnType<typeof setup>, url: string) => {
			await t.crawl.markCrawlFailed({ url, reason: PARSE_ERROR });
			t.crawl.stampResolutionOnViewClaim({ url, claimedAt: ONE_HOUR_AGO, readerOpenedAttemptId: undefined });
		}],
		["a device-first row", async (t: ReturnType<typeof setup>, url: string) => {
			await t.crawl.markCrawlFailed({ url, reason: EDGE_BLOCK });
		}],
	])("does not warn for %s, which would have scheduled no crawl", async (_label, seed) => {
		const t = setup();
		const url = "https://cd.home.arpa/";
		await seed(t, url);

		await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "readlist-siren",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(t.publisher.publishedResolveArticleOnView).toEqual([]);
		expect(privateCrawlIgnoredWarnings(t.logger)).toEqual([]);
	});

	it("still claims only the summary of a captured private article", async () => {
		const t = setup();
		const url = "http://localhost:3000/queue";
		await t.crawl.markCrawlReady({ url });
		await t.summary.markSummaryFailed({ url, reason: "boom" });

		const resolved = await t.requestResolutionOnView({
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			surface: "reader",
			viewer: ANONYMOUS_VIEWER,
			viewerCanCapture: true,
			articles: [await t.rowOf(url)],
		});

		expect(resolved.get(url)).toEqual({ crawl: { status: "ready", resolutionOnViewClaimedAt: NOW_ISO }, summary: { status: "pending" } });
		expect(t.publisher.publishedResolveArticleOnView).toEqual([
			{ url, axes: "summary", surface: "reader", saveAttemptId: expect.any(String), userId: undefined },
		]);
		expect(privateCrawlIgnoredWarnings(t.logger)).toEqual([]);
	});
});

describe("overlayResolution", () => {
	it("replaces the resolved urls' crawl and summary and keeps every other url as loaded", () => {
		const pending: ArticleCrawl = { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" };
		const ready: ArticleCrawl = { status: "ready" };
		const failedSummary = shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url: "https://b.example/", summary: { status: "failed", reason: "boom" }, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined });
		const crawlByUrl = new Map<string, ArticleCrawl | undefined>([
			["https://a.example/", { status: "unsupported", reason: AWAITING }],
			["https://b.example/", ready],
		]);
		const summaryByUrl = new Map<string, ShownSummary | undefined>([
			["https://a.example/", undefined],
			["https://b.example/", failedSummary],
		]);

		const overlaid = overlayResolution(crawlByUrl, summaryByUrl, new Map([["https://a.example/", { crawl: pending, summary: undefined }]]));

		expect(overlaid.crawlByUrl).toEqual(new Map<string, ArticleCrawl | undefined>([["https://a.example/", pending], ["https://b.example/", ready]]));
		expect(overlaid.summaryByUrl).toEqual(new Map<string, ShownSummary | undefined>([["https://a.example/", undefined], ["https://b.example/", failedSummary]]));
		expect(crawlByUrl.get("https://a.example/")).toEqual({ status: "unsupported", reason: AWAITING });
	});
});
