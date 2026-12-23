import assert from "node:assert/strict";
import { Logger, noopLogger } from "@packages/logger";
import { initCrawlArticle, rejectDocumentLandingPage, type ChargeOcrPages, type CrawlArticle, type CrawlFetch, type ExtractPdf } from "@packages/crawl-article";
import {
	markCrawlAwaitingReader,
	markCrawlBlocked,
	markCrawlExhausted,
	markCrawlFailed,
	markCrawlNotFound,
	markCrawlUnsupported,
} from "@packages/domain/article-aggregate";
import {
	type CrawlTrigger,
	RecrawlContentExtractedEvent,
	RefreshContentExtractedEvent,
	TierContentExtractedEvent,
} from "@packages/infra-components";
import { initComprehensiveCrawlHandler } from "./comprehensive-crawl-handler";
import { initFinalizeArticle, type FinalizeArticle, type FinalizedArticle } from "@packages/finalize-article";
import type { PutTierSource } from "@packages/tier-source";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(
	detail: {
		url: string;
		saveAttemptId?: string;
		candidates?: { id: string; tier: "tier-2" }[];
		userId?: string;
		trigger?: CrawlTrigger;
		previousBodyHash?: string;
		stagedPdf?: { key: string; httpStatus: number; finalUrl?: string };
	},
	opts: { receiveCount?: number } = {},
): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { saveAttemptId: "attempt-1", trigger: "save", ...detail } }),
			attributes: { ...stubAttributes, ApproximateReceiveCount: String(opts.receiveCount ?? 1) },
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:ComprehensiveCrawlCommand",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const successfulComprehensiveCrawl: CrawlArticle = async () => ({
	status: "fetched",
	html: "<html><body><p>Extracted PDF content</p></body></html>",
	bodyHash: "a".repeat(64),
});

const stubFinalizedArticle: FinalizedArticle = {
	html: "<p>Extracted PDF content</p>",
	metadata: {
		title: "Test",
		siteName: "example.com",
		excerpt: "test",
		wordCount: 10,
		estimatedReadTime: 1,
		imageUrl: undefined,
	},
};

const okFinalize: FinalizeArticle = async () => ({ ok: true, article: stubFinalizedArticle });

type HandlerDeps = Parameters<typeof initComprehensiveCrawlHandler>[0];

const fixedNow = () => new Date("2026-04-18T12:00:00.000Z");

function initRunMeteredLegOver(ledger: { isMeteredLegsDeferred: (url: string) => boolean }) {
	return initRunMeteredLeg({
		...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: ledger.isMeteredLegsDeferred, now: fixedNow }),
		logger: noopLogger,
		now: fixedNow,
	});
}

function createHandler({ crawlArticle = successfulComprehensiveCrawl, ...overrides }: Partial<HandlerDeps> & { crawlArticle?: CrawlArticle } = {}) {
	return initComprehensiveCrawlHandler({
		resolveOriginalUrl: async (url) => url,
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		crawlArticleWithPermit: ({ permit: _permit, ...params }) => crawlArticle(params),
		downloadStagedPdf: jest.fn().mockRejectedValue(new Error("this test stages no PDF")),
		savePdfImageFor: jest.fn(),
		chargeOcrPagesFor: () => async () => ({ allowed: true }),
		markOcrPagesHeld: jest.fn().mockResolvedValue(undefined),
		runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }),
		finalizeArticle: okFinalize,
		putTierSource: jest.fn().mockResolvedValue(undefined),
		updateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		transitionAndPersist: jest.fn().mockResolvedValue(undefined),
		markCrawlStage: jest.fn().mockResolvedValue(undefined),
		markCrawlProgress: jest.fn().mockResolvedValue(undefined),
		consumePaidCrawlBudget: jest.fn().mockResolvedValue({ allowed: true, consumed: true }),
		refundPaidCrawlBudget: jest.fn().mockResolvedValue(undefined),
		adoptCanonicalIdentity: jest.fn().mockResolvedValue(undefined),
		publishEvent: initRecordingPublishEvent().publishEvent,
		now: fixedNow,
		logger: noopLogger,
		logParseError: jest.fn(),
		logCrawlOutcome: jest.fn(),
		readTierSnapshot: jest.fn().mockResolvedValue({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
		...overrides,
	});
}

describe("initComprehensiveCrawlHandler", () => {
	it("writes a tier-1 source with the finalizer's metadata and emits TierContentExtractedEvent carrying userId", async () => {
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({ putTierSource, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example.com/doc.pdf",
			tier: "tier-1",
			html: stubFinalizedArticle.html,
			metadata: expect.objectContaining(stubFinalizedArticle.metadata),
		}));
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/doc.pdf",
			userId: "user-1",
			extractedAt: "2026-04-18T12:00:00.000Z",
		}) });
	});

	it("folds the recrawl and refresh triggers into the adopt re-adopt guard (false on a first crawl, true on either trigger)", async () => {
		const cases: Array<{ detail: { url: string; trigger: CrawlTrigger }; expected: boolean }> = [
			{ detail: { url: "https://example.com/doc.pdf", trigger: "save" }, expected: false },
			{ detail: { url: "https://example.com/doc.pdf", trigger: "refresh" }, expected: true },
			{ detail: { url: "https://example.com/doc.pdf", trigger: "recrawl" }, expected: true },
		];
		for (const { detail, expected } of cases) {
			const adoptCanonicalIdentity = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({ adoptCanonicalIdentity });

			await handler(createSqsEvent(detail), buildLambdaContext(), () => {});

			expect(adoptCanonicalIdentity).toHaveBeenCalledWith({
				url: "https://example.com/doc.pdf",
				finalUrl: undefined,
				outcome: { kind: "finalized", wordCount: 10 },
				recrawl: expected,
			});
		}
	});

	it("threads the crawler's html + pre-fetched thumbnail into finalizeArticle (same algorithm every path uses)", async () => {
		const resolvedImage = {
			body: Buffer.from([0xff]),
			contentType: "image/jpeg",
			url: "https://example.com/og.jpg",
			extension: ".jpg",
		};
		const crawlArticle: CrawlArticle = async () => ({
			status: "fetched",
			html: "<html><body>X</body></html>",
			thumbnail: { image: resolvedImage, provenUnusable: [], fetched: [resolvedImage.url] },
			bodyHash: "a".repeat(64),
		});
		const finalizeArticle = jest.fn(okFinalize);

		const handler = createHandler({ crawlArticle, finalizeArticle });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		expect(finalizeArticle).toHaveBeenCalledWith({
			url: "https://example.com/doc.pdf",
			writeContext: { url: "https://example.com/doc.pdf", attemptId: "attempt-1" },
			documentUrl: "https://example.com/doc.pdf",
			html: "<html><body>X</body></html>",
			resolvedThumbnail: { image: resolvedImage, provenUnusable: [], fetched: [resolvedImage.url] },
			mediaType: undefined,
		});
	});

	it("emits TierContentExtractedEvent without userId when none was provided (anonymous save path)", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({ publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/doc.pdf",
			userId: undefined,
			extractedAt: "2026-04-18T12:00:00.000Z",
		}) });
	});

	it("emits RecrawlContentExtractedEvent (and NOT TierContentExtractedEvent) when the command was dispatched with the recrawl trigger", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({ publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "recrawl" }), buildLambdaContext(), () => {});

		expect(published).toHaveLength(1);
		expect(published).toContainEqual({ detailType: RecrawlContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/doc.pdf",
			extractedAt: "2026-04-18T12:00:00.000Z",
		}) });
	});

	it("short-circuits to updateFetchTimestamp (carrying forward bodyHash) when crawlArticle returns not-modified — pre-parse byte gate", async () => {
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlArticle: CrawlArticle = async () => ({ status: "not-modified" });

		const handler = createHandler({
			crawlArticle,
			updateFetchTimestamp,
			publishEvent,
			putTierSource,
		});

		const result = await handler(
			createSqsEvent({
				url: "https://example.com/doc.pdf",
				trigger: "refresh",
				previousBodyHash: "h".repeat(64),
			}),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(updateFetchTimestamp).toHaveBeenCalledWith({
			url: "https://example.com/doc.pdf",
			contentFetchedAt: "2026-04-18T12:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("forwards previousBodyHash from the command into the crawl call so the byte-gate can fire", async () => {
		const crawlArticle = jest.fn<Promise<{ status: "fetched"; html: string; bodyHash: string }>, Parameters<CrawlArticle>>().mockResolvedValue({
			status: "fetched",
			html: "<html><body><p>x</p></body></html>",
			bodyHash: "a".repeat(64),
		});

		const handler = createHandler({ crawlArticle: crawlArticle as unknown as CrawlArticle });

		await handler(
			createSqsEvent({
				url: "https://example.com/doc.pdf",
				trigger: "refresh",
				previousBodyHash: "h".repeat(64),
			}),
			buildLambdaContext(),
			() => {},
		);

		expect(crawlArticle).toHaveBeenCalledWith(
			expect.objectContaining({ previousBodyHash: "h".repeat(64) }),
		);
	});

	it("emits RefreshContentExtractedEvent (with re-fetch freshness) and skips updateFetchTimestamp on the refresh trigger", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const crawlArticle = jest.fn().mockResolvedValue({
			status: "fetched",
			html: "<html><body><p>Refreshed PDF content</p></body></html>",
			etag: '"refreshed-pdf"',
			lastModified: "Sat, 17 May 2026 00:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});

		const handler = createHandler({ publishEvent, updateFetchTimestamp, crawlArticle });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(updateFetchTimestamp).not.toHaveBeenCalled();
		expect(published).toHaveLength(1);
		expect(published).toContainEqual({ detailType: RefreshContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/doc.pdf",
			etag: '"refreshed-pdf"',
			lastModified: "Sat, 17 May 2026 00:00:00 GMT",
			contentFetchedAt: "2026-04-18T12:00:00.000Z",
			bodyHash: "deadbeef".repeat(8),
		}) });
	});

	it("flips the row to terminal unsupported when crawlArticle reports unsupported (e.g. scanned PDF after OCR fallback failed)", async () => {
		const unsupportedComprehensiveCrawl: CrawlArticle = async () => ({
			status: "unsupported",
			reason: "pdf extraction failed: text-layer empty and OCR returned no text",
		});
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			crawlArticle: unsupportedComprehensiveCrawl,
			transitionAndPersist,
			publishEvent,
			putTierSource,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/scan.pdf", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlUnsupported, {
			url: "https://example.com/scan.pdf",
			input: { reason: { kind: "non-html-content", contentType: "pdf extraction failed: text-layer empty and OCR returned no text" }, saveAttemptId: "attempt-1" },
		});
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("persists the crawler's structured unsupported reason when present, rather than the non-html fallback", async () => {
		const tooLargeComprehensiveCrawl: CrawlArticle = async () => ({
			status: "unsupported",
			reason: "content body too large: 54090542 bytes (cap 29360128 bytes)",
			unsupportedReason: { kind: "content-too-large", bytes: 54090542 },
		});
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ crawlArticle: tooLargeComprehensiveCrawl, transitionAndPersist });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/huge", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlUnsupported, {
			url: "https://example.com/huge",
			input: { reason: { kind: "content-too-large", bytes: 54090542 }, saveAttemptId: "attempt-1" },
		});
	});

	it("emits a tier-1 failure crawl-outcome on terminal unsupported, snapshotting the other tier's state", async () => {
		const unsupportedComprehensiveCrawl: CrawlArticle = async () => ({
			status: "unsupported",
			reason: "non-pdf body",
		});
		const logCrawlOutcome = jest.fn();
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "not_attempted",
			pickedTier: "tier-0",
		});

		const handler = createHandler({
			crawlArticle: unsupportedComprehensiveCrawl,
			logCrawlOutcome,
			readTierSnapshot,
		});

		await handler(createSqsEvent({ url: "https://example.com/scan.pdf" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/scan.pdf",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "success",
			pickedTier: "tier-0",
		});
	});

	it("ends the row in process and consumes the message when crawlArticle returns 'failed'", async () => {
		const failingComprehensiveCrawl: CrawlArticle = async () => ({ status: "failed", decision: undefined, failure: { kind: "origin-unreachable", code: "ETIMEDOUT" } });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const logParseError = jest.fn();
		const logCrawlOutcome = jest.fn();

		const handler = createHandler({
			crawlArticle: failingComprehensiveCrawl,
			transitionAndPersist,
			publishEvent,
			logParseError,
			logCrawlOutcome,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: "https://example.com/doc.pdf",
			input: { reason: { kind: "origin-unreachable", code: "ETIMEDOUT" }, receiveCount: 1, saveAttemptId: "attempt-1" },
		});
		expect(logParseError).toHaveBeenCalledWith({ url: "https://example.com/doc.pdf", reason: "crawl-failed" });
		expect(logCrawlOutcome).toHaveBeenCalledWith(expect.objectContaining({ thisTier: "tier-1", thisTierStatus: "failed", pickedTier: "none" }));
		expect(published).toEqual([]);
	});

	it("warns for the remote fetch deadline and emits one terminal error when the comprehensive crawl is exhausted", async () => {
		const url = "https://example.com/doc.pdf";
		const timeout = Object.assign(new Error("no response headers within 145000ms"), { name: "TimeoutError" });
		const logWarn = jest.fn();
		const logError = jest.fn();
		const logParseError = jest.fn();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const crawlArticle = initCrawlArticle({
			now: Date.now,
			crawlFetch: async () => { throw timeout; },
			rejectDocumentLandingPage, siteRules: [], logInfo: noopLogger.info, logWarn, logError,
			logThumbnailNotDelivered: noopLogger.warn,
		});
		const handler = createHandler({ crawlArticle, logParseError, transitionAndPersist });

		expect(await handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect(logWarn).toHaveBeenCalledTimes(1);
		expect(JSON.parse(logWarn.mock.calls[0][0])).toMatchObject({ level: "WARN", url, name: "TimeoutError" });
		expect(logError).not.toHaveBeenCalled();
		expect(logParseError).toHaveBeenCalledTimes(1);
		expect(logParseError).toHaveBeenCalledWith({ url, reason: "crawl-failed" });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, expect.anything());
	});

	it.each([
		["unsupported content type: application/msword", "INFO"],
		["unsupported content type: application/octet-stream", "WARN"],
	])("records terminal %s at %s without a parse-error copy", async (reason, level) => {
		const info = jest.fn();
		const warn = jest.fn();
		const logParseError = jest.fn();
		const url = "https://example.com/document";
		const handler = createHandler({ crawlArticle: async () => ({ status: "unsupported", reason }), logger: { ...noopLogger, info, warn }, logParseError });
		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
		const writer = level === "INFO" ? info : warn;
		expect(writer).toHaveBeenCalledWith(expect.stringContaining('"event":"unsupported-crawl"'));
		expect(logParseError).not.toHaveBeenCalled();
	});

	it("reports the record as a batch failure when the terminal write for a failed crawl throws", async () => {
		const handler = createHandler({
			crawlArticle: async () => ({ status: "failed", decision: undefined }),
			transitionAndPersist: jest.fn().mockRejectedValue(new Error("ddb throttled")),
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("consumes the message (empty batchItemFailures, no SQS retry) and terminalises via markCrawlNotFound when the origin says the page is permanently gone — a retry can never resurrect a 404", async () => {
		const notFoundComprehensiveCrawl: CrawlArticle = async () => ({ status: "not-found", httpStatus: 404 });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const logParseError = jest.fn();

		const handler = createHandler({
			crawlArticle: notFoundComprehensiveCrawl,
			transitionAndPersist,
			publishEvent,
			logParseError,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/gone.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlNotFound, {
			url: "https://example.com/gone.pdf",
			input: { reason: { kind: "not-found", httpStatus: 404 }, saveAttemptId: "attempt-1" },
		});
		expect(transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(published).toEqual([]);
		expect(logParseError).toHaveBeenCalledTimes(0);
	});

	it.each([200, 403])("acknowledges a classified HTTP %d denial and persists the edge block", async (httpStatus) => {
		const blockedComprehensiveCrawl: CrawlArticle = async () => ({ status: "blocked", httpStatus });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const logParseError = jest.fn();

		const handler = createHandler({
			crawlArticle: blockedComprehensiveCrawl,
			transitionAndPersist,
			publishEvent,
			logParseError,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/walled.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlBlocked, {
			url: "https://example.com/walled.pdf",
			input: { reason: { kind: "blocked", cause: "edge-block" }, saveAttemptId: "attempt-1" },
		});
		expect(transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(published).toEqual([]);
		expect(logParseError).not.toHaveBeenCalled();
	});

	it("still consumes an edge-blocked message when the tier-1 failure outcome log fails — a telemetry hiccup must not dead-letter a row that is already terminal", async () => {
		const blockedComprehensiveCrawl: CrawlArticle = async () => ({ status: "blocked", httpStatus: 429 });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const readTierSnapshot = jest.fn().mockRejectedValue(new Error("DDB read timed out"));
		const logCrawlOutcome = jest.fn();

		const handler = createHandler({
			crawlArticle: blockedComprehensiveCrawl,
			transitionAndPersist,
			readTierSnapshot,
			logCrawlOutcome,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/walled.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlBlocked, {
			url: "https://example.com/walled.pdf",
			input: { reason: { kind: "blocked", cause: "rate-limited" }, saveAttemptId: "attempt-1" },
		});
		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/walled.pdf",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "not_attempted",
			pickedTier: "none",
		});
	});

	it("terminalises a refresh's 404 through the same markCrawlNotFound transition — its crawl-ready guard preserves a served row while a stuck-pending row still lands terminal", async () => {
		const notFoundComprehensiveCrawl: CrawlArticle = async () => ({ status: "not-found", httpStatus: 404 });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({
			crawlArticle: notFoundComprehensiveCrawl,
			transitionAndPersist,
			publishEvent,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/gone.pdf", trigger: "refresh" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlNotFound, {
			url: "https://example.com/gone.pdf",
			input: { reason: { kind: "not-found", httpStatus: 404 }, saveAttemptId: "attempt-1" },
		});
		expect(published).toEqual([]);
	});

	it("still consumes a permanently-gone message when the tier-1 failure outcome log fails — a telemetry hiccup must not dead-letter a row that is already terminal", async () => {
		const notFoundComprehensiveCrawl: CrawlArticle = async () => ({ status: "not-found", httpStatus: 404 });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const readTierSnapshot = jest.fn().mockRejectedValue(new Error("DDB read timed out"));
		const logCrawlOutcome = jest.fn();

		const handler = createHandler({
			crawlArticle: notFoundComprehensiveCrawl,
			transitionAndPersist,
			readTierSnapshot,
			logCrawlOutcome,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/gone.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlNotFound, {
			url: "https://example.com/gone.pdf",
			input: { reason: { kind: "not-found", httpStatus: 404 }, saveAttemptId: "attempt-1" },
		});
		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/gone.pdf",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "not_attempted",
			pickedTier: "none",
		});
	});

	it("still ends the failed row in process when the outcome emit degrades on a snapshot read error", async () => {
		const failingComprehensiveCrawl: CrawlArticle = async () => ({ status: "failed", decision: undefined });
		const readTierSnapshot = jest.fn().mockRejectedValue(new Error("KeyTooLongError: Your key is too long"));
		const logCrawlOutcome = jest.fn();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			crawlArticle: failingComprehensiveCrawl,
			readTierSnapshot,
			logCrawlOutcome,
			transitionAndPersist,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/doc.pdf",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "not_attempted",
			pickedTier: "none",
		});
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: "https://example.com/doc.pdf",
			input: { reason: { kind: "fetch-failed" }, receiveCount: 1, saveAttemptId: "attempt-1" },
		});
	});

	it("emits the failure outcome before the terminal unsupported write, so a persistence throw can no longer suppress the record", async () => {
		const unsupportedComprehensiveCrawl: CrawlArticle = async () => ({ status: "unsupported", reason: "non-pdf body" });
		const logCrawlOutcome = jest.fn();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			crawlArticle: unsupportedComprehensiveCrawl,
			logCrawlOutcome,
			transitionAndPersist,
		});

		await handler(createSqsEvent({ url: "https://example.com/scan.pdf" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome.mock.invocationCallOrder[0]).toBeLessThan(transitionAndPersist.mock.invocationCallOrder[0]);
	});

	it("emits the failure outcome before the terminal parse-error write, so a persistence throw can no longer suppress the record", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "Readability crashed on this DOM" });
		const logCrawlOutcome = jest.fn();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ finalizeArticle, logCrawlOutcome, transitionAndPersist });

		await handler(createSqsEvent({ url: "https://example.com/bad.pdf" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome.mock.invocationCallOrder[0]).toBeLessThan(transitionAndPersist.mock.invocationCallOrder[0]);
	});

	it("emits a tier-1 failure crawl-outcome on a permanently-gone page (HTTP 410), snapshotting the other tier's state", async () => {
		const notFoundComprehensiveCrawl: CrawlArticle = async () => ({ status: "not-found", httpStatus: 410 });
		const logCrawlOutcome = jest.fn();
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "not_attempted",
			pickedTier: "tier-0",
		});

		const handler = createHandler({
			crawlArticle: notFoundComprehensiveCrawl,
			logCrawlOutcome,
			readTierSnapshot,
		});

		await handler(createSqsEvent({ url: "https://example.com/gone.pdf" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/gone.pdf",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "success",
			pickedTier: "tier-0",
		});
	});

	it("routes terminal parse errors through markCrawlFailed via transitionAndPersist (same behavior as save-link-work)", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "Readability crashed on this DOM" });

		const handler = createHandler({ finalizeArticle, transitionAndPersist });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/bad.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/bad.pdf",
			input: { reason: { kind: "parse-error", detail: "Readability crashed on this DOM" }, saveAttemptId: "attempt-1" },
		});
	});

	it("latches comprehensive-extracting on the first onProgress callback so the bar advances inside the extractor but later parts do not re-write the stage", async () => {
		const crawlArticle: CrawlArticle = async ({ onProgress }) => {
			if (onProgress) {
				onProgress({ partIndex: 1, partCount: 3 });
				onProgress({ partIndex: 2, partCount: 3 });
				onProgress({ partIndex: 3, partCount: 3 });
			}
			return { status: "fetched", html: "<html><body><p>x</p></body></html>", bodyHash: "a".repeat(64) };
		};
		const markCrawlStage = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			crawlArticle,
			markCrawlStage,
		});

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});
		await new Promise((resolve) => setImmediate(resolve));

		const extractingWrites = markCrawlStage.mock.calls.filter(
			(call) => call[0].stage === "comprehensive-extracting",
		);
		expect(extractingWrites).toHaveLength(1);
	});

	it("logs a warning and continues when the comprehensive-extracting stage write fails (best-effort beacon)", async () => {
		const crawlArticle: CrawlArticle = async ({ onProgress }) => {
			if (onProgress) onProgress({ partIndex: 1, partCount: 1 });
			await new Promise((resolve) => setImmediate(resolve));
			return { status: "fetched", html: "<html><body><p>x</p></body></html>", bodyHash: "a".repeat(64) };
		};
		const markCrawlStage = jest.fn(async ({ stage }: { stage: string }) => {
			if (stage === "comprehensive-extracting") throw new Error("DynamoDB throttled");
		});
		const warn = jest.fn();
		const logger = { ...noopLogger, warn };

		const handler = createHandler({
			crawlArticle,
			markCrawlStage,
			logger,
		});

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		expect(warn).toHaveBeenCalledWith(
			"[ComprehensiveCrawlCommand] comprehensive-extracting stage write failed",
			expect.objectContaining({
				url: "https://example.com/doc.pdf",
				error: "Error: DynamoDB throttled",
			}),
		);
	});

	it("forwards per-part progress through markCrawlProgress (the throttle's first write lands immediately so the bar moves as soon as part 1 completes)", async () => {
		const crawlArticle: CrawlArticle = async ({ onProgress }) => {
			if (onProgress) onProgress({ partIndex: 1, partCount: 5 });
			return { status: "fetched", html: "<html><body><p>x</p></body></html>", bodyHash: "a".repeat(64) };
		};
		const markCrawlProgress = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ crawlArticle, markCrawlProgress });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		expect(markCrawlProgress).toHaveBeenCalledWith({
			url: "https://example.com/doc.pdf",
			partCurrent: 1,
			partTotal: 5,
		});
	});

	it("flushes the terminal progress value after crawlArticle returns so the final partCurrent === partTotal write always lands", async () => {
		const crawlArticle: CrawlArticle = async ({ onProgress }) => {
			if (onProgress) {
				onProgress({ partIndex: 1, partCount: 4 });
				onProgress({ partIndex: 2, partCount: 4 });
				onProgress({ partIndex: 3, partCount: 4 });
				onProgress({ partIndex: 4, partCount: 4 });
			}
			return { status: "fetched", html: "<html><body><p>x</p></body></html>", bodyHash: "a".repeat(64) };
		};
		const markCrawlProgress = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			crawlArticle,
			markCrawlProgress,
			progressIntervalMs: 10_000,
		});

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		const lastCall = markCrawlProgress.mock.calls[markCrawlProgress.mock.calls.length - 1];
		expect(lastCall[0]).toEqual({
			url: "https://example.com/doc.pdf",
			partCurrent: 4,
			partTotal: 4,
		});
	});

	it("records contentFetchedAt + etag + lastModified after a successful PDF extraction so future saves can short-circuit on TTL", async () => {
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const crawlArticle: CrawlArticle = async () => ({
			status: "fetched",
			html: "<html><body><p>x</p></body></html>",
			etag: '"pdf-abc123"',
			lastModified: "Wed, 15 Apr 2026 10:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});

		const handler = createHandler({ crawlArticle, updateFetchTimestamp });

		await handler(createSqsEvent({ url: "https://example.com/doc.pdf" }), buildLambdaContext(), () => {});

		expect(updateFetchTimestamp).toHaveBeenCalledWith({
			url: "https://example.com/doc.pdf",
			contentFetchedAt: "2026-04-18T12:00:00.000Z",
			etag: '"pdf-abc123"',
			lastModified: "Wed, 15 Apr 2026 10:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});
	});

	it("reports the record as a batch failure on invalid event detail (Zod failure)", async () => {
		const handler = createHandler();

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { wrong: "shape" } }),
				attributes: stubAttributes,
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:ComprehensiveCrawlCommand",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	describe("paid-crawl budget circuit-breaker", () => {
		it("fails the crawl gracefully past the budget: no crawl, terminal failed row, message consumed", async () => {
			const crawlArticle = jest.fn(successfulComprehensiveCrawl);
			const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
			const { publishEvent, published } = initRecordingPublishEvent();
			const logParseError = jest.fn();

			const handler = createHandler({
				crawlArticle,
				transitionAndPersist,
				publishEvent,
				logParseError,
				consumePaidCrawlBudget: jest.fn().mockResolvedValue({ allowed: false }),
			});

			const result = await handler(
				createSqsEvent({ url: "https://example.com/doc.pdf" }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(crawlArticle).not.toHaveBeenCalled();
			// One atomic cross-axis transition terminalises both axes (crawl=failed,
			// summary=skipped): the stub save left summary=pending and no
			// *-ContentExtracted event will fire here, so a partial two-write
			// terminalisation could strand the row half-terminal (the queue is
			// maxReceiveCount=1 → DLQ handler only advances crawl) and the
			// stuck-articles canary would page over a transient cap.
			expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlBlocked, {
				url: "https://example.com/doc.pdf",
				input: { reason: { kind: "blocked", cause: "spend-capped" }, saveAttemptId: "attempt-1" },
			});
			expect(transitionAndPersist).toHaveBeenCalledTimes(1);
			expect(published).toEqual([]);
			expect(logParseError).not.toHaveBeenCalled();
		});

		it("emits a tier-1 failure crawl-outcome when the budget blocks the crawl", async () => {
			const logCrawlOutcome = jest.fn();
			const readTierSnapshot = jest.fn().mockResolvedValue({
				tier0Status: "success",
				tier1Status: "not_attempted",
				pickedTier: "tier-0",
			});

			const handler = createHandler({
				logCrawlOutcome,
				readTierSnapshot,
				consumePaidCrawlBudget: jest.fn().mockResolvedValue({ allowed: false }),
			});

			await handler(
				createSqsEvent({ url: "https://example.com/doc.pdf" }),
				buildLambdaContext(),
				() => {},
			);

			expect(logCrawlOutcome).toHaveBeenCalledWith({
				url: "https://example.com/doc.pdf",
				thisTier: "tier-1",
				thisTierStatus: "failed",
				otherTierStatus: "success",
				pickedTier: "tier-0",
			});
		});

		it("leaves a refresh's row untouched past the budget — the prior canonical keeps serving", async () => {
			const crawlArticle = jest.fn(successfulComprehensiveCrawl);
			const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
			const { publishEvent, published } = initRecordingPublishEvent();

			const handler = createHandler({
				crawlArticle,
				transitionAndPersist,
				publishEvent,
				consumePaidCrawlBudget: jest.fn().mockResolvedValue({ allowed: false }),
			});

			const result = await handler(
				createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "refresh" }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(crawlArticle).not.toHaveBeenCalled();
			expect(transitionAndPersist).not.toHaveBeenCalled();
			expect(published).toEqual([]);
		});

		it("runs the crawl normally while the budget allows it, keying the consume on the message id", async () => {
			const consumePaidCrawlBudget = jest.fn().mockResolvedValue({ allowed: true, consumed: true });
			const { publishEvent, published } = initRecordingPublishEvent();

			const handler = createHandler({ consumePaidCrawlBudget, publishEvent });

			const result = await handler(
				createSqsEvent({ url: "https://example.com/doc.pdf" }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(consumePaidCrawlBudget).toHaveBeenCalledWith({ messageId: "msg-1" });
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
				url: "https://example.com/doc.pdf",
				userId: undefined,
				extractedAt: "2026-04-18T12:00:00.000Z",
			}) });
		});

		it("re-runs the budget gate on an SQS redelivery; an idempotent re-consume (consumed=false) still completes the crawl", async () => {
			// The provider makes a redelivered message's consume a no-op on the
			// counter (consumed=false). The handler still evaluates the gate every
			// receive rather than skipping it on ApproximateReceiveCount — so a
			// transient first-receive error can't let a later receive bypass the cap.
			const consumePaidCrawlBudget = jest.fn().mockResolvedValue({ allowed: true, consumed: false });
			const crawlArticle = jest.fn(successfulComprehensiveCrawl);
			const { publishEvent, published } = initRecordingPublishEvent();

			const handler = createHandler({ consumePaidCrawlBudget, crawlArticle, publishEvent });

			const result = await handler(
				createSqsEvent({ url: "https://example.com/doc.pdf" }, { receiveCount: 2 }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(consumePaidCrawlBudget).toHaveBeenCalledWith({ messageId: "msg-1" });
			expect(crawlArticle).toHaveBeenCalledTimes(1);
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
				url: "https://example.com/doc.pdf",
				userId: undefined,
				extractedAt: "2026-04-18T12:00:00.000Z",
			}) });
		});

		it("does not refund an idempotent re-consume (consumed=false) even when the crawl is not-modified — its slot was accounted on the first receive", async () => {
			const consumePaidCrawlBudget = jest.fn().mockResolvedValue({ allowed: true, consumed: false });
			const refundPaidCrawlBudget = jest.fn().mockResolvedValue(undefined);
			const crawlArticle: CrawlArticle = async () => ({ status: "not-modified" });

			const handler = createHandler({ consumePaidCrawlBudget, refundPaidCrawlBudget, crawlArticle });

			const result = await handler(
				createSqsEvent({
					url: "https://example.com/doc.pdf",
					trigger: "refresh",
					previousBodyHash: "h".repeat(64),
				}, { receiveCount: 2 }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(refundPaidCrawlBudget).not.toHaveBeenCalled();
		});

		it("refunds the slot when the crawl short-circuits as not-modified (cheap byte-gate, no OCR/LLM spend)", async () => {
			const refundPaidCrawlBudget = jest.fn().mockResolvedValue(undefined);
			const crawlArticle: CrawlArticle = async () => ({ status: "not-modified" });

			const handler = createHandler({ refundPaidCrawlBudget, crawlArticle });

			await handler(
				createSqsEvent({
					url: "https://example.com/doc.pdf",
					trigger: "refresh",
					previousBodyHash: "h".repeat(64),
				}),
				buildLambdaContext(),
				() => {},
			);

			expect(refundPaidCrawlBudget).toHaveBeenCalledTimes(1);
		});

		it("logs a warning and still consumes the message when the budget refund fails (best-effort, fails safe)", async () => {
			const refundPaidCrawlBudget = jest.fn().mockRejectedValue(new Error("DynamoDB throttled"));
			const crawlArticle: CrawlArticle = async () => ({ status: "not-modified" });
			const warn = jest.fn();
			const logger = { ...noopLogger, warn };

			const handler = createHandler({ refundPaidCrawlBudget, crawlArticle, logger });

			const result = await handler(
				createSqsEvent({
					url: "https://example.com/doc.pdf",
					trigger: "refresh",
					previousBodyHash: "h".repeat(64),
				}),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(warn).toHaveBeenCalledWith(
				"[ComprehensiveCrawlCommand] paid-crawl budget refund failed",
				expect.objectContaining({
					url: "https://example.com/doc.pdf",
					error: "Error: DynamoDB throttled",
				}),
			);
		});
	});
});

describe("deferred archive attempt completion", () => {
	const refs = [{ id: "immutable-wrapper", tier: "tier-2" as const }];
	it("retains the original evaluation when a deferred origin changes to plain text", async () => {
		const putTierSource = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ crawlArticle: async () => ({ status: "fetched", html: "<html><body><p>Converted live text</p></body></html>", evaluationHtml: "Raw live response", bodyHash: "hash", httpStatus: 200 }), putTierSource });
		await handler(createSqsEvent({ url: "https://example.com/report", saveAttemptId: "attempt", candidates: refs }), buildLambdaContext(), () => {});
		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ evaluationHtml: "Raw live response" }));
	});
	it("completes real PDF dispatch with the original wrapper references and fresh extracted live candidate", async () => {
		const pdf = Buffer.from(`%PDF-1.4\n${" ".repeat(64)}`);
		const extractPdf = jest.fn(async () => ({ kind: "fetched" as const, title: "PDF report", html: "<html><body><p>Complete PDF article</p></body></html>" }));
		const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async () => new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } }), siteRules: [], extractPdf, logWarn: () => {}, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} });
		const putTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle, putTierSource, publishEvent });
		expect(await handler(createSqsEvent({ url: "https://example.com/report.pdf", saveAttemptId: "original-attempt", candidates: refs, userId: "user-1" }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect(extractPdf).toHaveBeenCalledTimes(1);
		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ tier: "tier-1", evaluationHtml: "<html><body><p>Complete PDF article</p></body></html>", metadata: expect.objectContaining({ attemptId: "original-attempt", kind: "live", httpStatus: 200 }) }));
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ saveAttemptId: "original-attempt", candidates: [...refs, { tier: "tier-1", id: expect.any(String) }] }) });
	});
	it.each(["save", "recrawl"] as const)("publishes final no-body with the same wrapper refs after network failure (trigger=%s)", async (trigger) => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle: async () => ({ status: "failed", decision: undefined }), publishEvent });
		const response = await handler(createSqsEvent({ url: "https://example.com/article", saveAttemptId: "save", candidates: refs, trigger }), buildLambdaContext(), () => {});
		expect(response).toEqual({ batchItemFailures: [] });
		expect(published).toContainEqual({ detailType: (trigger === "recrawl" ? RecrawlContentExtractedEvent : TierContentExtractedEvent).detailType, detail: expect.objectContaining({ candidates: refs, saveAttemptId: "save", liveAttempt: { outcome: "no-body" } }) });
	});
	it("includes the received live body after its reader extraction fails", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource = jest.fn().mockResolvedValue(undefined);
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const logCrawlOutcome = jest.fn();
		const adoptCanonicalIdentity = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ finalizeArticle: async () => ({ ok: false, reason: "empty document" }), publishEvent, putTierSource, updateFetchTimestamp, logCrawlOutcome, adoptCanonicalIdentity });
		await handler(createSqsEvent({ url: "https://example.com/article", saveAttemptId: "save", candidates: refs }), buildLambdaContext(), () => {});
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [...refs, { id: expect.any(String), tier: "tier-1" }] }) });
		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ html: "", evaluationHtml: "<html><body><p>Extracted PDF content</p></body></html>" }));
		expect(updateFetchTimestamp).toHaveBeenCalledTimes(0);
		expect(logCrawlOutcome).toHaveBeenCalledWith(expect.objectContaining({ thisTier: "tier-1", thisTierStatus: "failed" }));
		expect(adoptCanonicalIdentity).toHaveBeenCalledWith(expect.objectContaining({ outcome: { kind: "crawl-failed" } }));
	});
	it.each([
		{ httpStatus: 403, tierStatus: "failed", outcome: { kind: "crawl-failed" }, freshnessWrites: 0 },
		{ httpStatus: 200, tierStatus: "success", outcome: { kind: "finalized", wordCount: 10 }, freshnessWrites: 1 },
	])("offers a retained HTTP $httpStatus live body for comparison and records its crawl as $tierStatus", async ({ httpStatus, tierStatus, outcome, freshnessWrites }) => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const logCrawlOutcome = jest.fn();
		const adoptCanonicalIdentity = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			crawlArticle: async () => ({ status: "fetched", html: "<html><body><p>Extracted PDF content</p></body></html>", bodyHash: "a".repeat(64), httpStatus }),
			publishEvent, updateFetchTimestamp, logCrawlOutcome, adoptCanonicalIdentity,
		});
		await handler(createSqsEvent({ url: "https://example.com/article", saveAttemptId: "save", candidates: refs }), buildLambdaContext(), () => {});
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [...refs, { id: expect.any(String), tier: "tier-1" }] }) });
		expect(updateFetchTimestamp).toHaveBeenCalledTimes(freshnessWrites);
		expect(logCrawlOutcome).toHaveBeenCalledWith(expect.objectContaining({ thisTier: "tier-1", thisTierStatus: tierStatus }));
		expect(adoptCanonicalIdentity).toHaveBeenCalledWith(expect.objectContaining({ outcome }));
	});
	it("completes wrapper comparison when paid PDF capacity is exhausted", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ consumePaidCrawlBudget: async () => ({ allowed: false }), publishEvent });
		await handler(createSqsEvent({ url: "https://example.com/article", candidates: refs }), buildLambdaContext(), () => {});
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: refs, liveAttempt: { outcome: "no-body" } }) });
	});
});

it.each([true, false])("recovers a legacy wrapper source before deferred live work when capture succeeds=%s", async (captureSucceeds) => {
	const url = "https://example.com/article";
	const captureUrl = `https://web.archive.org/web/20081203/${url}`;
	const { publishEvent, published } = initRecordingPublishEvent();
	const handler = createHandler({
		prepareArticleIdentity: async () => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: captureUrl, sourceOriginalUrl: url }),
		crawlArticle: async ({ url: requestedUrl }) => requestedUrl === captureUrl && captureSucceeds ? { status: "fetched", html: "<html><body>archived</body></html>", bodyHash: "hash" } : { status: "failed", decision: undefined },
		publishEvent,
	});
	const response = await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
	expect(response).toEqual({ batchItemFailures: [] });
	expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: captureSucceeds ? [{ id: expect.any(String), tier: "tier-2" }] : [], liveAttempt: { outcome: "no-body" } }) });
});

it("defers a wrapper save to the reader without fetching the capture while paid legs wait for a reader", async () => {
	const url = "https://example.com/article";
	const captureUrl = `https://web.archive.org/web/20081203/${url}`;
	const crawlArticle = jest.fn(successfulComprehensiveCrawl);
	const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
	const { publishEvent, published } = initRecordingPublishEvent();
	const handler = createHandler({
		prepareArticleIdentity: async () => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: captureUrl, sourceOriginalUrl: url }),
		crawlArticle,
		transitionAndPersist,
		publishEvent,
		runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => true }),
	});

	const response = await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

	expect(response).toEqual({ batchItemFailures: [] });
	expect(crawlArticle).not.toHaveBeenCalled();
	expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlAwaitingReader, { url, input: { deferredLeg: "comprehensive", saveAttemptId: "attempt-1", withdrawal: "unless-published" } });
	expect(published).toEqual([]);
});

describe("deferred refresh of a source-bound article", () => {
	const url = "https://example.com/doc.pdf";
	const captureUrl = `https://web.archive.org/web/20081203/${url}`;
	const sourceBound: HandlerDeps["prepareArticleIdentity"] = async () => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: captureUrl, sourceOriginalUrl: url });

	it("bumps freshness on an unchanged body without re-fetching the capture or starting a selection", async () => {
		const crawled: string[] = [];
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			prepareArticleIdentity: sourceBound,
			crawlArticle: async ({ url: requestedUrl }) => {
				crawled.push(requestedUrl);
				return { status: "not-modified" };
			},
			updateFetchTimestamp,
			publishEvent,
		});

		const response = await handler(createSqsEvent({ url, trigger: "refresh", previousBodyHash: "b".repeat(64) }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [] });
		expect(crawled).toEqual([url]);
		expect(updateFetchTimestamp).toHaveBeenCalledWith({ url, contentFetchedAt: "2026-04-18T12:00:00.000Z", bodyHash: "b".repeat(64) });
		expect(published).toEqual([]);
	});

	it("leaves the served row untouched past the paid-crawl budget", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const logParseError = jest.fn();
		const handler = createHandler({
			prepareArticleIdentity: sourceBound,
			consumePaidCrawlBudget: async () => ({ allowed: false }),
			publishEvent,
			transitionAndPersist,
			logParseError,
		});

		const response = await handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [] });
		expect(logParseError).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(transitionAndPersist).toHaveBeenCalledTimes(0);
	});
});

it.each<{ contentType: string; kind: "image" | "plain-text" }>([
	{ contentType: "image/png", kind: "image" },
	{ contentType: "text/plain", kind: "plain-text" },
])("finalizes a comprehensive $kind fetch with verified resource evidence", async ({ contentType, kind }) => {
	const url = "https://example.com/resource";
	const parseHtml = jest.fn();
	const putTierSource = jest.fn();
	const { publishEvent, published } = initRecordingPublishEvent();
	const finalizeArticle = initFinalizeArticle({
		parseHtml, downloadMedia: jest.fn(), processContent: jest.fn(), fetchThumbnailImage: jest.fn(),
		putImageObject: jest.fn(), imagesCdnBaseUrl: "https://cdn.example.com",
	});
	const crawlArticle = initCrawlArticle({
		now: Date.now,
		rejectDocumentLandingPage,
		crawlFetch: async () => new Response("resource bytes", { headers: { "content-type": contentType } }),
		siteRules: [], logWarn: () => {}, logError: jest.fn(), logInfo: jest.fn(), logThumbnailNotDelivered: () => {},
	});
	const handler = createHandler({ crawlArticle, finalizeArticle, putTierSource, publishEvent });
	await expect(handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
	expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({
		url, tier: "tier-1", metadata: expect.objectContaining({ directResourceKind: kind, kind: "live", attemptId: "attempt-1" }),
	}));
	expect(published).toContainEqual({ detailType: RefreshContentExtractedEvent.detailType, detail: expect.objectContaining({ url }) });
	expect(parseHtml).toHaveBeenCalledTimes(0);
});

describe("comprehensive crawl under the metered-leg ledger", () => {
	const url = "https://example.com/doc.pdf";
	const refs = [{ id: "immutable-wrapper", tier: "tier-2" as const }];

	it("hands the crawl the comprehensive permit claimed under the message id", async () => {
		const crawlArticleWithPermit = jest.fn(async ({ permit: _permit, ...params }: Parameters<HandlerDeps["crawlArticleWithPermit"]>[0]) => successfulComprehensiveCrawl(params));
		const handler = createHandler({ crawlArticleWithPermit });

		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(crawlArticleWithPermit).toHaveBeenCalledWith(expect.objectContaining({
			url,
			permit: expect.objectContaining({ leg: "comprehensive", claimId: "msg-1" }),
		}));
	});

	it("marks the row awaiting a reader without consuming budget or crawling when the leg is deferred", async () => {
		const crawlArticle = jest.fn(successfulComprehensiveCrawl);
		const consumePaidCrawlBudget = jest.fn().mockResolvedValue({ allowed: true, consumed: true });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			crawlArticle,
			consumePaidCrawlBudget,
			transitionAndPersist,
			runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => true }),
		});

		const result = await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlAwaitingReader, { url, input: { deferredLeg: "comprehensive", saveAttemptId: "attempt-1", withdrawal: "unless-published" } });
		expect(consumePaidCrawlBudget).not.toHaveBeenCalled();
		expect(crawlArticle).not.toHaveBeenCalled();
	});

	it("publishes the archive comparison over the carried candidates when the leg is deferred", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			publishEvent,
			transitionAndPersist,
			runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => true }),
		});

		await handler(createSqsEvent({ url, candidates: refs }), buildLambdaContext(), () => {});

		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: refs, liveAttempt: { outcome: "no-body" } }) });
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("leaves a refresh's row and events untouched when the leg is deferred", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			publishEvent,
			transitionAndPersist,
			runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => true }),
		});

		const result = await handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([]);
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("replays the committed tier-1 candidate instead of crawling again when the same inputs already settled", async () => {
		const crawlArticle = jest.fn(successfulComprehensiveCrawl);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle, publishEvent, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url, previousBodyHash: "hash-1" }), buildLambdaContext(), () => {});
		const committed = TierContentExtractedEvent.detailSchema.parse(published[0].detail).candidates;
		await handler(createSqsEvent({ url, previousBodyHash: "hash-1", candidates: refs, saveAttemptId: "attempt-2" }), buildLambdaContext(), () => {});

		expect(crawlArticle).toHaveBeenCalledTimes(1);
		expect(committed).toEqual([{ id: expect.any(String), tier: "tier-1" }]);
		expect(published.at(-1)).toEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			saveAttemptId: "attempt-2",
			candidates: [...refs, ...committed],
			liveAttempt: { outcome: "no-body" },
		}) });
	});

	it("replays the recorded candidate alone when the settled save carries no archive candidates", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ publishEvent, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
		const committed = TierContentExtractedEvent.detailSchema.parse(published[0].detail).candidates;
		await handler(createSqsEvent({ url, trigger: "recrawl" }), buildLambdaContext(), () => {});

		expect(published.at(-1)).toEqual({ detailType: RecrawlContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: committed }) });
	});

	it("crawls again once the previous body hash changes the leg's inputs", async () => {
		const crawlArticle = jest.fn(successfulComprehensiveCrawl);
		const handler = createHandler({ crawlArticle, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url, previousBodyHash: "hash-1" }), buildLambdaContext(), () => {});
		await handler(createSqsEvent({ url, previousBodyHash: "hash-2" }), buildLambdaContext(), () => {});

		expect(crawlArticle).toHaveBeenCalledTimes(2);
	});

	it("acks a settled refresh without publishing, since the served canonical already holds the recorded body", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ publishEvent, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {});
		const result = await handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toHaveLength(1);
		expect(published).toContainEqual({ detailType: RefreshContentExtractedEvent.detailType, detail: expect.objectContaining({ url }) });
	});

	it("records nothing for a crawl that committed no candidate, so the next delivery crawls again", async () => {
		const crawlArticle = jest.fn<ReturnType<CrawlArticle>, Parameters<CrawlArticle>>(async () => ({ status: "failed", decision: undefined }));
		const handler = createHandler({ crawlArticle, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(crawlArticle).toHaveBeenCalledTimes(2);
	});

	it("re-runs the budget gate on the next delivery after the budget refused the leg", async () => {
		const consumePaidCrawlBudget = jest.fn().mockResolvedValue({ allowed: false });
		const handler = createHandler({ consumePaidCrawlBudget, runMeteredLeg: initRunMeteredLegOver({ isMeteredLegsDeferred: () => false }) });

		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(consumePaidCrawlBudget).toHaveBeenCalledTimes(2);
	});

	it("acks without a write while another message holds the leg", async () => {
		const crawlArticle = jest.fn(successfulComprehensiveCrawl);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle, transitionAndPersist, publishEvent, runMeteredLeg: async () => ({ kind: "in-flight" }) });

		const result = await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(crawlArticle).not.toHaveBeenCalled();
		expect(transitionAndPersist).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});
});

describe("OCR page allowance", () => {
	const url = "https://example.com/scan.pdf";
	const refs = [{ id: "immutable-wrapper", tier: "tier-2" as const }];
	const retryAt = new Date("2026-04-19T09:00:00.000Z");
	const overQuota: CrawlArticle = async () => ({ status: "over-ocr-quota", pages: 40, pagesLeft: 12, retryAt });
	const awaitingSaver: CrawlArticle = async () => ({ status: "pdf-awaiting-saver" });

	it("charges the saver, keyed on the message, and no one when the command names no saver", async () => {
		const charges: { userId: string; claimId: string }[] = [];
		const seen: unknown[] = [];
		const charge: ChargeOcrPages = async () => ({ allowed: true });
		const crawlArticle: CrawlArticle = async (params) => {
			seen.push(params.chargeOcrPages);
			return successfulComprehensiveCrawl(params);
		};
		const handler = createHandler({
			crawlArticle,
			chargeOcrPagesFor: (params) => {
				charges.push(params);
				return charge;
			},
		});

		await handler(createSqsEvent({ url, userId: "user-1" }), buildLambdaContext(), () => {});
		await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});

		expect(charges).toEqual([{ userId: "user-1", claimId: "msg-1" }]);
		expect(seen).toEqual([charge, undefined]);
	});

	it("holds an over-quota PDF on the saver's row and leaves the crawl awaiting a reader, so a view resumes it", async () => {
		const markOcrPagesHeld = jest.fn().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const refundPaidCrawlBudget = jest.fn().mockResolvedValue(undefined);
		const infos: { message: string; context: unknown }[] = [];
		const logger = Logger.from({ ...noopLogger, info: (message: unknown, context?: unknown) => { infos.push({ message: String(message), context }); } });
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle: overQuota, markOcrPagesHeld, transitionAndPersist, refundPaidCrawlBudget, publishEvent, logger });

		const response = await handler(createSqsEvent({ url, userId: "user-1", saveAttemptId: "attempt-9" }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [] });
		expect(markOcrPagesHeld).toHaveBeenCalledWith({ userId: "user-1", url, hold: { pages: 40, pagesLeft: 12, retryAt } });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlAwaitingReader, { url, input: { deferredLeg: "comprehensive", saveAttemptId: "attempt-9", withdrawal: "unless-published" } });
		expect(published).toEqual([]);
		expect(refundPaidCrawlBudget).toHaveBeenCalledTimes(1);
		expect(infos).toContainEqual({
			message: "[ComprehensiveCrawlCommand] ocr_page_quota_held",
			context: { url, saveAttemptId: "attempt-9", pages: 40, pagesLeft: 12, retryAt: "2026-04-19T09:00:00.000Z" },
		});
	});

	it("holds an over-quota PDF on a refresh without marking the crawl row", async () => {
		const markOcrPagesHeld = jest.fn().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ crawlArticle: overQuota, markOcrPagesHeld, transitionAndPersist });

		await handler(createSqsEvent({ url, userId: "user-1", trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(markOcrPagesHeld).toHaveBeenCalledTimes(1);
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("holds an over-quota PDF and still compares the archive candidates", async () => {
		const markOcrPagesHeld = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle: overQuota, markOcrPagesHeld, publishEvent });

		await handler(createSqsEvent({ url, userId: "user-1", saveAttemptId: "save", candidates: refs }), buildLambdaContext(), () => {});

		expect(markOcrPagesHeld).toHaveBeenCalledTimes(1);
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: refs, saveAttemptId: "save" }) });
	});

	it("leaves a saved PDF with no saver awaiting a reader, refunding the paid slot", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const refundPaidCrawlBudget = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ crawlArticle: awaitingSaver, transitionAndPersist, refundPaidCrawlBudget });

		await handler(createSqsEvent({ url, trigger: "save" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlAwaitingReader, { url, input: { deferredLeg: "comprehensive", saveAttemptId: "attempt-1", withdrawal: "unless-published" } });
		expect(refundPaidCrawlBudget).toHaveBeenCalledTimes(1);
	});

	it("lets an operator's recrawl, which names no saver, run OCR without charging an account", async () => {
		const chargeOcrPagesFor = jest.fn();
		const charges: unknown[] = [];
		const crawlArticle: CrawlArticle = async (params) => {
			assert.ok(params.chargeOcrPages);
			charges.push(await params.chargeOcrPages({ pages: 300 }));
			return successfulComprehensiveCrawl(params);
		};
		const handler = createHandler({ crawlArticle, chargeOcrPagesFor });

		await handler(createSqsEvent({ url, trigger: "recrawl" }), buildLambdaContext(), () => {});

		expect(charges).toEqual([{ allowed: true }]);
		expect(chargeOcrPagesFor).not.toHaveBeenCalled();
	});

	it("writes nothing for a refresh of a PDF with no saver", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ crawlArticle: awaitingSaver, transitionAndPersist });

		await handler(createSqsEvent({ url, trigger: "refresh" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("compares the archive candidates for a PDF with no saver, without marking it awaiting a reader", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ crawlArticle: awaitingSaver, transitionAndPersist, publishEvent });

		await handler(createSqsEvent({ url, saveAttemptId: "save", candidates: refs }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).not.toHaveBeenCalledWith(markCrawlAwaitingReader, expect.anything());
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: refs, saveAttemptId: "save" }) });
	});

	it("retries the record when the charge itself fails", async () => {
		const crawlArticle: CrawlArticle = async (params) => {
			assert.ok(params.chargeOcrPages);
			await params.chargeOcrPages({ pages: 3 });
			return successfulComprehensiveCrawl(params);
		};
		const handler = createHandler({
			crawlArticle,
			chargeOcrPagesFor: () => async () => { throw new Error("rate-limits table down"); },
		});

		const response = await handler(createSqsEvent({ url, userId: "user-1" }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

describe("a comprehensive crawl handed the PDF the render tier fetched", () => {
	const PDF_URL = "https://example.com/report.pdf";
	const STAGED_KEY = "pdf-rasterise-staging/11-28/source.pdf";
	const RENDERED_PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(481_453 - 9, 0x20)]);
	const stagedPdf = { key: STAGED_KEY, httpStatus: 200, finalUrl: PDF_URL };

	it("extracts the 481,453-byte PDF from the 2026-11-28 run without fetching the article URL", async () => {
		const downloadStagedPdf = jest.fn().mockResolvedValue(RENDERED_PDF);
		const crawlFetch = jest.fn<ReturnType<CrawlFetch>, Parameters<CrawlFetch>>();
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({
			kind: "fetched",
			title: "Report",
			html: "<html><body><p>Report body read by OCR.</p></body></html>",
		}));
		const crawlArticle = initCrawlArticle({
			now: Date.now,
			rejectDocumentLandingPage,
			crawlFetch,
			siteRules: [],
			extractPdf,
			logWarn: () => {},
			logError: () => {},
			logInfo: () => {},
			logThumbnailNotDelivered: () => {},
		});
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const savePdfImage = jest.fn();
		const savePdfImageFor = jest.fn().mockReturnValue(savePdfImage);
		const handler = createHandler({ crawlArticle, downloadStagedPdf, putTierSource, publishEvent, savePdfImageFor });

		const response = await handler(createSqsEvent({ url: PDF_URL, userId: "user-1", stagedPdf }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [] });
		expect(downloadStagedPdf).toHaveBeenCalledWith({ key: STAGED_KEY });
		expect(crawlFetch).not.toHaveBeenCalled();
		expect(extractPdf.mock.calls[0][0].buffer).toBe(RENDERED_PDF);
		expect(savePdfImageFor).toHaveBeenCalledWith({ url: PDF_URL, attemptId: "attempt-1" });
		expect(extractPdf.mock.calls[0][0].savePdfImage).toBe(savePdfImage);
		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ url: PDF_URL, tier: "tier-1" }));
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ url: PDF_URL }) });
	});

	it("fetches as today, downloading nothing, when the command carries no staged PDF", async () => {
		const downloadStagedPdf = jest.fn();
		const crawlArticle = jest.fn<ReturnType<CrawlArticle>, Parameters<CrawlArticle>>(successfulComprehensiveCrawl);
		const handler = createHandler({ crawlArticle, downloadStagedPdf });

		await handler(createSqsEvent({ url: PDF_URL, userId: "user-1" }), buildLambdaContext(), () => {});

		expect(downloadStagedPdf).not.toHaveBeenCalled();
		expect(crawlArticle).toHaveBeenCalledTimes(1);
		expect(crawlArticle.mock.calls[0][0]).not.toHaveProperty("prefetchedPdf");
	});

	it("downloads nothing when the paid-crawl budget is exhausted", async () => {
		const downloadStagedPdf = jest.fn();
		const handler = createHandler({
			downloadStagedPdf,
			consumePaidCrawlBudget: jest.fn().mockResolvedValue({ allowed: false }),
		});

		await handler(createSqsEvent({ url: PDF_URL, userId: "user-1", stagedPdf }), buildLambdaContext(), () => {});

		expect(downloadStagedPdf).not.toHaveBeenCalled();
	});

	it("fails the record without crawling when the staged PDF cannot be read", async () => {
		const crawlArticle = jest.fn<ReturnType<CrawlArticle>, Parameters<CrawlArticle>>(successfulComprehensiveCrawl);
		const handler = createHandler({
			crawlArticle,
			downloadStagedPdf: jest.fn().mockRejectedValue(new Error("NoSuchKey")),
		});

		const response = await handler(createSqsEvent({ url: PDF_URL, userId: "user-1", stagedPdf }), buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(crawlArticle).not.toHaveBeenCalled();
	});
});
