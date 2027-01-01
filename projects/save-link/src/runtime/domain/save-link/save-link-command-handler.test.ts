import { noopLogger } from "@packages/logger";
import { markCrawlFailed, markCrawlNotFound } from "@packages/domain/article-aggregate";
import { TierContentExtractedEvent } from "@packages/infra-components";
import { initSaveLinkCommandHandler } from "./save-link-command-handler";
import type {
	CrawlAndFinalizeArticle,
	CrawlAndFinalizeResult,
	FinalizedArticle,
} from "@packages/finalize-article";
import type { PutTierSource } from "@packages/tier-source";
import type { EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(detail: { url: string; userId: string; captureUrl?: string }): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { ...detail, saveAttemptId: "attempt-1" } }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveLinkCommand",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const stubFinalizedArticle: FinalizedArticle = {
	html: "<p>Article content</p>",
	metadata: {
		title: "Test",
		siteName: "example.com",
		excerpt: "test",
		wordCount: 10,
		estimatedReadTime: 1,
		imageUrl: undefined,
	},
};

const fetchedResult: CrawlAndFinalizeResult = {
	status: "fetched",
	article: stubFinalizedArticle,
	evaluationHtml: stubFinalizedArticle.html,
	bodyHash: "a".repeat(64),
};

const rejectingEmitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = async () => {
	throw new Error("emitSimpleCrawlUnsupported invoked unexpectedly");
};

type HandlerDeps = Parameters<typeof initSaveLinkCommandHandler>[0];

const fixedNow = () => new Date("2026-04-18T12:00:00.000Z");

function createHandler(overrides: Partial<HandlerDeps> = {}) {
	return initSaveLinkCommandHandler({
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		resolveOriginalUrl: async (url) => url,
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		delay: async () => {},
		crawlAndFinalizeArticle: (async () => fetchedResult) as CrawlAndFinalizeArticle,
		emitSimpleCrawlUnsupported: rejectingEmitSimpleCrawlUnsupported,
		stagePdf: async () => { throw new Error("stagePdf invoked unexpectedly"); },
		putTierSource: jest.fn().mockResolvedValue(undefined),
		updateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		transitionAndPersist: jest.fn().mockResolvedValue(undefined),
		markCrawlStage: jest.fn().mockResolvedValue(undefined),
		adoptCanonicalIdentity: jest.fn().mockResolvedValue(undefined),
		isSiteRuleUrl: () => false,
		publishEvent: initRecordingPublishEvent().publishEvent,
		now: fixedNow,
		logger: noopLogger,
		logParseError: jest.fn(),
		logCrawlOutcome: jest.fn(),
		readTierSnapshot: jest.fn().mockResolvedValue({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
		...overrides,
	});
}

describe("initSaveLinkCommandHandler", () => {
	it("writes a tier-1 source with the finalizer's metadata and emits TierContentExtractedEvent carrying userId", async () => {
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({ putTierSource, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example.com/article",
			tier: "tier-1",
			html: stubFinalizedArticle.html,
			metadata: expect.objectContaining(stubFinalizedArticle.metadata),
		}));
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/article",
			liveAttempt: { outcome: "body" },
			userId: "user-1",
			extractedAt: "2026-04-18T12:00:00.000Z",
		}) });
	});

	it("writes the tier-1 source before publishing TierContentExtractedEvent (selector relies on the source being listable)", async () => {
		const calls: string[] = [];
		const publishEvent = jest.fn(async () => { calls.push("publishEvent"); });
		const putTierSource: PutTierSource = jest.fn(async (params: Parameters<PutTierSource>[0]) => { calls.push("putTierSource"); return params.metadata; });

		const handler = createHandler({ publishEvent, putTierSource });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(calls).toEqual(["putTierSource", "publishEvent"]);
	});

	it("records contentFetchedAt + etag + lastModified after a successful fetch so future saves can short-circuit on TTL", async () => {
		const updateFetchTimestamp = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "fetched",
			article: stubFinalizedArticle,
			etag: '"v1"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});
		const handler = createHandler({ crawlAndFinalizeArticle, updateFetchTimestamp });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(updateFetchTimestamp).toHaveBeenCalledWith({
			url: "https://example.com/article",
			contentFetchedAt: fixedNow().toISOString(),
			etag: '"v1"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});
	});

	it("does not write a tier source or publish anything when the crawl fails (record reported as batch failure for SQS redelivery)", async () => {
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, putTierSource, publishEvent });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(putTierSource).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});

	it("reports failures via logParseError so the parse-errors dashboard reflects them", async () => {
		const logParseError = jest.fn();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "readability crashed" });

		const handler = createHandler({ crawlAndFinalizeArticle, logParseError });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(logParseError).toHaveBeenCalledWith({
			url: "https://example.com/article",
			reason: "readability crashed",
		});
	});

	it("emits a tier-1 success crawl-outcome on successful save, snapshotting the other tier's state", async () => {
		const logCrawlOutcome = jest.fn();
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "success",
			pickedTier: "tier-1",
		});

		const handler = createHandler({ logCrawlOutcome, readTierSnapshot });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/article",
			thisTier: "tier-1",
			thisTierStatus: "success",
			otherTierStatus: "success",
			pickedTier: "tier-1",
		});
	});

	it("emits a tier-1 failure crawl-outcome when the crawl fails, reflecting tier-0's snapshot at emission time", async () => {
		const logCrawlOutcome = jest.fn();
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "not_attempted",
			pickedTier: "tier-0",
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, logCrawlOutcome, readTierSnapshot });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/article",
			thisTier: "tier-1",
			thisTierStatus: "failed",
			otherTierStatus: "success",
			pickedTier: "tier-0",
		});
	});

	it("routes terminal parse-error failures through markCrawlFailed via transitionAndPersist so readers see failure at t+0 instead of waiting ~90s for the DLQ", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "Readability returned null" });

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/article",
			input: { reason: { kind: "parse-error", detail: "Readability returned null" }, saveAttemptId: "attempt-1" },
		});
	});

	it("terminalises a permanently-dead link (HTTP 404) via markCrawlNotFound and neither emits TierContentExtractedEvent nor reports a batch failure — an SQS retry can never revive a page the origin no longer serves", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "not-found", httpStatus: 404 });

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist, publishEvent, putTierSource });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/gone", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlNotFound, {
			url: "https://example.com/gone",
			input: { reason: { kind: "not-found", httpStatus: 404 }, saveAttemptId: "attempt-1" },
		});
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("defers an edge-blocked link (HTTP 403) to the render ladder and reports no batch failure", async () => {
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "blocked", httpStatus: 403 });

		const handler = createHandler({ emitSimpleCrawlUnsupported, crawlAndFinalizeArticle, transitionAndPersist, publishEvent, putTierSource });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/walled", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({ unsupportedReason: "blocked" }));
		expect(transitionAndPersist).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("persists the crawl failure inline via markCrawlFailed before the record dead-letters, so the reader sees a terminal row on the next poll instead of after the DLQ delay", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist });

		const result = await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/article",
			input: { reason: { kind: "fetch-failed" }, saveAttemptId: "attempt-1" },
		});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("persists the classified origin-unreachable reason inline when the crawl carries one", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "failed", decision: undefined,
			reason: "crawl-failed",
			failure: { kind: "origin-unreachable", httpStatus: 522 },
		});

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/article",
			input: { reason: { kind: "origin-unreachable", httpStatus: 522 }, saveAttemptId: "attempt-1" },
		});
	});

	it("emits SimpleCrawlUnsupportedEvent carrying the userId when the crawl reports unsupported (the policy Lambda dispatches ComprehensiveCrawlCommand)", async () => {
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "unsupported", reason: "non-html content type: application/pdf" });

		const handler = createHandler({ crawlAndFinalizeArticle, emitSimpleCrawlUnsupported, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example.com/article",
			userId: "user-1",
			trigger: "save",
		}));
		expect(published).toEqual([]);
	});

	it("emits SimpleCrawlUnsupportedEvent carrying the javascript-required reason so the policy dispatches the render crawl", async () => {
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "unsupported", reason: "javascript-required", unsupportedReason: { kind: "javascript-required" } });

		const handler = createHandler({ crawlAndFinalizeArticle, emitSimpleCrawlUnsupported });

		await handler(createSqsEvent({ url: "https://example-spa.test/post", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example-spa.test/post",
			unsupportedReason: "javascript-required",
			userId: "user-1",
		}));
	});

	it("marks comprehensive-fetching between the simple bail-out and the event emission so the reader's progress bar advances during the policy + comprehensive Lambda's cold-start", async () => {
		const calls: string[] = [];
		const markCrawlStage = jest.fn(async ({ stage }: { stage: string }) => { calls.push(`stage:${stage}`); });
		const emitSimpleCrawlUnsupported = jest.fn(async () => { calls.push("emit"); });
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "unsupported", reason: "non-html" });

		const handler = createHandler({ crawlAndFinalizeArticle, markCrawlStage, emitSimpleCrawlUnsupported });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(calls).toEqual([
			"stage:crawl-fetching",
			"stage:comprehensive-fetching",
			"emit",
		]);
	});

	it("treats a not-modified result as an unreachable bug (save-link-work never passes conditional headers, so the crawler should never short-circuit here)", async () => {
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "not-modified" });
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ crawlAndFinalizeArticle, putTierSource });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("reports the record as a batch failure when publishEvent throws so SQS retries the whole record (the inner work is idempotent)", async () => {
		const publishEvent = jest.fn().mockRejectedValue(new Error("eventbridge down"));

		const handler = createHandler({ publishEvent });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("reports the record as a batch failure on invalid event detail (Zod failure surfaces before the worker runs)", async () => {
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
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveLinkCommand",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("logs a tier-1 crawl-failed at warn with messageId (not error, and no parse-error line) so it stays off the errors dashboard yet stays DLQ-correlatable, still reporting a batch failure for retry", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const logParseError = jest.fn();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, logger, logParseError });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(logger.warn).toHaveBeenCalledWith("[SaveLinkCommand] tier-1 crawl failed", {
			url: "https://example.com/article",
			messageId: "msg-1",
		});
		expect(logger.error).not.toHaveBeenCalled();
		expect(logParseError).not.toHaveBeenCalled();
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("keeps the tier-1 crawl-failed classification (warn, not an opaque record failure) and still emits one outcome record when the snapshot read throws", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const logCrawlOutcome = jest.fn();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });
		const readTierSnapshot = jest.fn().mockRejectedValue(new Error("KeyTooLongError: Your key is too long"));

		const handler = createHandler({ crawlAndFinalizeArticle, logger, logCrawlOutcome, readTierSnapshot });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/presigned.pdf", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(logger.warn).toHaveBeenCalledWith("[SaveLinkCommand] tier-1 crawl failed", {
			url: "https://example.com/presigned.pdf",
			messageId: "msg-1",
		});
		expect(logger.error).not.toHaveBeenCalled();
		expect(logCrawlOutcome).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("logs a genuine unexpected failure at error (not warn) so real bugs still surface on the dashboard", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const publishEvent = jest.fn().mockRejectedValue(new Error("eventbridge down"));

		const handler = createHandler({ logger, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(logger.error).toHaveBeenCalledWith(
			"[SaveLinkCommand] record failed",
			expect.objectContaining({ messageId: "msg-1" }),
		);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	describe("a command carrying an archive capture", () => {
		const capture = "https://web.archive.org/web/20081203185222/https://example.com/article";

		it("crawls the capture into the archive tier and announces it to the content judge, together with the live crawl", async () => {
			const crawls: Parameters<CrawlAndFinalizeArticle>[0][] = [];
			const putTierSource = jest.fn().mockResolvedValue(undefined);
			const { publishEvent, published } = initRecordingPublishEvent();
			const markCrawlStage = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				crawlAndFinalizeArticle: async (params) => {
					crawls.push(params);
					return fetchedResult;
				},
				putTierSource,
				publishEvent,
				markCrawlStage,
			});

			const result = await handler(
				createSqsEvent({ url: "https://example.com/article", userId: "user-1", captureUrl: capture }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			const writeContext = { url: "https://example.com/article", attemptId: "attempt-1" };
			expect(crawls).toEqual(expect.arrayContaining([{ url: "https://example.com/article", fetchUrl: capture, retainResponseBody: true, writeContext }, { url: "https://example.com/article", retainResponseBody: true, writeContext }]));
			expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/article", tier: "tier-2" }));
			expect(markCrawlStage).toHaveBeenCalled();
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
				url: "https://example.com/article",
				userId: "user-1",
				extractedAt: "2026-04-18T12:00:00.000Z",
			}) });
		});

		it("hands the capture to the deferred crawl without a tier event when the live fetch is deferred, so the content judge runs once", async () => {
			const { publishEvent, published } = initRecordingPublishEvent();
			const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				crawlAndFinalizeArticle: async (params) => params.fetchUrl === capture ? fetchedResult : { status: "blocked", httpStatus: 403 },
				publishEvent,
				emitSimpleCrawlUnsupported,
			});

			const result = await handler(
				createSqsEvent({ url: "https://example.com/article", userId: "user-1", captureUrl: capture }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(emitSimpleCrawlUnsupported.mock.calls).toEqual([[expect.objectContaining({
				url: "https://example.com/article",
				userId: "user-1",
				unsupportedReason: "blocked",
				candidates: [{ id: expect.any(String), tier: "tier-2" }],
			})]]);
			expect(published).toEqual([]);
		});

		it("announces a completed no-body attempt when neither source serves a body", async () => {
			const { publishEvent, published } = initRecordingPublishEvent();
			const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				crawlAndFinalizeArticle: async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" }),
				publishEvent,
				transitionAndPersist,
			});

			const result = await handler(
				createSqsEvent({ url: "https://example.com/article", userId: "user-1", captureUrl: capture }),
				buildLambdaContext(),
				() => {},
			);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [], liveAttempt: { outcome: "no-body", failureReason: { kind: "fetch-failed" } } }) });
			expect(transitionAndPersist).not.toHaveBeenCalled();
		});
	});
});

it("rebuilds a repaired old wrapper command from both the recovered capture and original", async () => {
	const url = "https://example.com/article";
	const captureUrl = `https://web.archive.org/web/20081203/${url}`;
	const { publishEvent, published } = initRecordingPublishEvent();
	const handler = createHandler({ prepareArticleIdentity: async () => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: captureUrl, sourceOriginalUrl: url }), publishEvent });
	await handler(createSqsEvent({ url, userId: "user" }), buildLambdaContext(), () => {});
	expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [{ id: expect.any(String), tier: "tier-1" }, { id: expect.any(String), tier: "tier-2" }] }) });
});
