import assert from "node:assert/strict";
import type { Logger } from "@packages/logger";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import type { CrawlAndFinalizeArticle, CrawlAndFinalizeResult } from "@packages/finalize-article";
import { UNAVAILABLE_CAPTURE_RETRY_DELAYS_MS, withUnavailableCaptureRetry } from "./retry-unavailable-capture";

const ORIGINAL = "https://www.example.com/article";
const CAPTURE = "https://web.archive.org/web/https://www.example.com/article";

const refused: CrawlAndFinalizeResult = {
	status: "failed",
	decision: undefined,
	reason: "crawl-failed",
	failure: { kind: "origin-unreachable", code: "ECONNREFUSED" },
};

const fetched: CrawlAndFinalizeResult = {
	status: "fetched",
	httpStatus: 200,
	bodyHash: "hash",
	article: {
		html: "<p>From the archive</p>",
		metadata: { title: "T", siteName: "example.com", excerpt: "e", wordCount: 300, estimatedReadTime: 2, imageUrl: undefined },
	},
	evaluationHtml: "<html><body><p>From the archive</p></body></html>",
};

const offlinePage: CrawlAndFinalizeResult = { ...fetched, httpStatus: 503 };

function createCrawl(results: CrawlAndFinalizeResult[]) {
	const crawls: Parameters<CrawlAndFinalizeArticle>[0][] = [];
	const delays: number[] = [];
	const warns: unknown[][] = [];
	const logger: Logger = {
		info: () => {},
		warn: (...args) => warns.push(args),
		error: () => {},
		debug: () => {},
	};
	const crawl = withUnavailableCaptureRetry({
		crawlAndFinalizeArticle: async (params) => {
			crawls.push(params);
			const result = results[crawls.length - 1];
			assert(result, "crawled more often than the test expects");
			return result;
		},
		delay: async (milliseconds) => {
			delays.push(milliseconds);
		},
		logger,
	});
	const params = { writeContext: { url: ORIGINAL, attemptId: SaveAttemptIdSchema.parse("6f1c2a4e-1b9d-4c7a-9e2f-3a5b7c9d1e2f") }, url: ORIGINAL, fetchUrl: CAPTURE, retainResponseBody: true };
	return { crawl, crawls, delays, warns, params };
}

describe("withUnavailableCaptureRetry", () => {
	it("crawls again after a pause when the origin refused the connection, and returns the second result", async () => {
		const { crawl, crawls, delays, warns, params } = createCrawl([refused, fetched]);

		const result = await crawl(params);

		assert.equal(result, fetched);
		assert.deepEqual(crawls, [params, params]);
		assert.deepEqual(delays, [5_000]);
		assert.deepEqual(warns, [["[ArchiveCapture] archive unavailable, retrying", { url: ORIGINAL, fetchUrl: CAPTURE, retry: 1, delayMs: 5_000 }]]);
	});

	it("keeps retrying with longer pauses while the origin goes on refusing, and returns the first result that is not a refusal", async () => {
		const { crawl, crawls, delays, params } = createCrawl([refused, refused, refused, fetched]);

		const result = await crawl(params);

		assert.equal(result, fetched);
		assert.equal(crawls.length, 4);
		assert.deepEqual(delays, [5_000, 10_000, 20_000]);
	});

	it("returns the last refusal once every retry was refused", async () => {
		const { crawl, crawls, delays, params } = createCrawl([refused, refused, refused, refused, refused]);

		const result = await crawl(params);

		assert.equal(result, refused);
		assert.equal(crawls.length, 5);
		assert.deepEqual(delays, UNAVAILABLE_CAPTURE_RETRY_DELAYS_MS);
	});

	it("crawls again when the archive answered with its HTTP 503 offline page, and returns the capture", async () => {
		const { crawl, crawls, delays, params } = createCrawl([offlinePage, offlinePage, fetched]);

		const result = await crawl(params);

		assert.equal(result, fetched);
		assert.equal(crawls.length, 3);
		assert.deepEqual(delays, [5_000, 10_000]);
	});

	it("returns the offline page once every retry answered HTTP 503", async () => {
		const { crawl, delays, params } = createCrawl([offlinePage, offlinePage, offlinePage, offlinePage, offlinePage]);

		assert.equal(await crawl(params), offlinePage);
		assert.deepEqual(delays, UNAVAILABLE_CAPTURE_RETRY_DELAYS_MS);
	});

	it("does not retry a page the archive answered with another error status", async () => {
		const missing: CrawlAndFinalizeResult = { ...fetched, httpStatus: 404 };
		const { crawl, delays, params } = createCrawl([missing]);

		assert.equal(await crawl(params), missing);
		assert.deepEqual(delays, []);
	});

	it("does not retry a failure that is not a refused connection", async () => {
		const unavailable: CrawlAndFinalizeResult = { status: "failed", decision: undefined, reason: "crawl-failed", failure: { kind: "origin-unreachable", httpStatus: 503 } };
		const { crawl, crawls, delays, params } = createCrawl([unavailable]);

		const result = await crawl(params);

		assert.equal(result, unavailable);
		assert.equal(crawls.length, 1);
		assert.deepEqual(delays, []);
	});

	it("does not retry a failure the crawler could not classify", async () => {
		const unclassified: CrawlAndFinalizeResult = { status: "failed", decision: undefined, reason: "crawl-failed" };
		const { crawl, crawls, delays, params } = createCrawl([unclassified]);

		await crawl(params);

		assert.equal(crawls.length, 1);
		assert.deepEqual(delays, []);
	});

	it("does not pause when the first crawl fetched the page", async () => {
		const { crawl, crawls, delays, params } = createCrawl([fetched]);

		const result = await crawl(params);

		assert.equal(result, fetched);
		assert.equal(crawls.length, 1);
		assert.deepEqual(delays, []);
	});
});
