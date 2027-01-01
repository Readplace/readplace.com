import { noopLogger } from "@packages/logger";
import { markCrawlExhausted, markCrawlFailed, markCrawlNotFound } from "@packages/domain/article-aggregate";
import { TierContentExtractedEvent } from "@packages/infra-components";
import { initSaveAnonymousLinkCommandHandler } from "./save-anonymous-link-command-handler";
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

function createSqsEvent(detail: { url: string; captureUrl?: string; userId?: string }): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { ...detail, saveAttemptId: "attempt-1" } }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveAnonymousLinkCommand",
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

type HandlerDeps = Parameters<typeof initSaveAnonymousLinkCommandHandler>[0];

const fixedNow = () => new Date("2026-04-30T12:00:00.000Z");

function createHandler(overrides: Partial<HandlerDeps> = {}) {
	return initSaveAnonymousLinkCommandHandler({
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

describe("initSaveAnonymousLinkCommandHandler", () => {
	it("writes a tier-1 source and emits TierContentExtractedEvent without userId", async () => {
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = createHandler({ putTierSource, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/article" }), buildLambdaContext(), () => {});

		expect(putTierSource).toHaveBeenCalledWith(
			expect.objectContaining({ url: "https://example.com/article", tier: "tier-1" }),
		);
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/article",
			liveAttempt: { outcome: "body" },
			extractedAt: "2026-04-30T12:00:00.000Z",
		}) });
	});

	it("terminalises an origin failure in-process with its classified reason and writes no tier source, so a refused origin never dead-letters", async () => {
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ crawlAndFinalizeArticle, putTierSource, publishEvent, transitionAndPersist });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/unreachable" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: "https://example.com/unreachable",
			input: { reason: { kind: "fetch-failed" }, receiveCount: 1, saveAttemptId: "attempt-1" },
		});
		expect(putTierSource).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});

	it("reports a batch failure when terminalising the origin failure itself fails, so the record is not lost", async () => {
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });
		const transitionAndPersist = jest.fn().mockRejectedValue(new Error("dynamodb down"));

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/unreachable" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("does not report a tier-1 crawl-failed via logParseError (a network fetch failure is not a parse defect, so it stays off the parse-errors stream)", async () => {
		const logParseError = jest.fn();
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, logParseError });

		await handler(createSqsEvent({ url: "https://example.com/unreachable" }), buildLambdaContext(), () => {});

		expect(logParseError).not.toHaveBeenCalled();
	});

	it("routes terminal parse-error failures through markCrawlFailed via transitionAndPersist so /view + /admin/recrawl polling see failure at t+0", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "Readability crashed on this DOM" });

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist });

		await handler(createSqsEvent({ url: "https://example.com/bad" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/bad",
			input: { reason: { kind: "parse-error", detail: "Readability crashed on this DOM" }, saveAttemptId: "attempt-1" },
		});
	});

	it("terminalises a permanently-dead link (HTTP 410) via markCrawlNotFound and neither emits TierContentExtractedEvent nor reports a batch failure — an SQS retry can never revive a page the origin no longer serves", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "not-found", httpStatus: 410 });

		const handler = createHandler({ crawlAndFinalizeArticle, transitionAndPersist, publishEvent, putTierSource });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/gone" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlNotFound, {
			url: "https://example.com/gone",
			input: { reason: { kind: "not-found", httpStatus: 410 }, saveAttemptId: "attempt-1" },
		});
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("defers an edge-blocked link (HTTP 451) to the render ladder and reports no batch failure", async () => {
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "blocked", httpStatus: 451 });

		const handler = createHandler({ emitSimpleCrawlUnsupported, crawlAndFinalizeArticle, transitionAndPersist, publishEvent, putTierSource });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/walled" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({ unsupportedReason: "blocked" }));
		expect(transitionAndPersist).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(putTierSource).not.toHaveBeenCalled();
	});

	it("emits SimpleCrawlUnsupportedEvent without userId when the crawl returns unsupported (anonymous path)", async () => {
		const emitSimpleCrawlUnsupported = jest.fn<
			ReturnType<EmitSimpleCrawlUnsupported>,
			Parameters<EmitSimpleCrawlUnsupported>
		>().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "non-html content type: application/pdf",
		});

		const handler = createHandler({
			crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported,
			transitionAndPersist,
			publishEvent,
			putTierSource,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/blob" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledTimes(1);
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example.com/blob",
			userId: undefined,
			trigger: "save",
		}));
		expect(transitionAndPersist).not.toHaveBeenCalled();
		expect(putTierSource).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});

	it("carries the signed-in viewer to the deferred crawl so its comprehensive leg can charge them", async () => {
		const emitSimpleCrawlUnsupported = jest.fn<
			ReturnType<EmitSimpleCrawlUnsupported>,
			Parameters<EmitSimpleCrawlUnsupported>
		>().mockResolvedValue(undefined);
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "non-html content type: application/pdf",
		});
		const handler = createHandler({ crawlAndFinalizeArticle, emitSimpleCrawlUnsupported });

		const result = await handler(createSqsEvent({ url: "https://example.com/blob", userId: "viewer-1" }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/blob", userId: "viewer-1" }));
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
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveAnonymousLinkCommand",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("logs a tier-1 crawl-failed at warn (not error) so it stays off the errors dashboard", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

		const handler = createHandler({ crawlAndFinalizeArticle, logger });

		await handler(createSqsEvent({ url: "https://example.com/article" }), buildLambdaContext(), () => {});

		expect(logger.warn).toHaveBeenCalledWith(
			"[SaveAnonymousLinkCommand] crawl failed — terminalising in-process",
			expect.objectContaining({ url: "https://example.com/article" }),
		);
		expect(logger.error).not.toHaveBeenCalled();
	});

	it("logs a genuine unexpected failure at error (not warn) so real bugs still surface on the dashboard", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const publishEvent = jest.fn().mockRejectedValue(new Error("eventbridge down"));

		const handler = createHandler({ logger, publishEvent });

		await handler(createSqsEvent({ url: "https://example.com/article" }), buildLambdaContext(), () => {});

		expect(logger.error).toHaveBeenCalledWith(
			"[SaveAnonymousLinkCommand] record failed",
			expect.objectContaining({ messageId: "msg-1" }),
		);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	describe("a command carrying an archive capture", () => {
		const capture = "https://web.archive.org/web/20081203185222/https://example.com/article";

		it("crawls the capture into the archive tier and announces it to the content judge", async () => {
			const putTierSource = jest.fn().mockResolvedValue(undefined);
			const { publishEvent, published } = initRecordingPublishEvent();
			const handler = createHandler({ putTierSource, publishEvent });

			await handler(createSqsEvent({ url: "https://example.com/article", captureUrl: capture }), buildLambdaContext(), () => {});

			expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/article", tier: "tier-2" }));
			expect(putTierSource).toHaveBeenCalledTimes(2);
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
				url: "https://example.com/article",
				extractedAt: expect.any(String),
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

			const result = await handler(createSqsEvent({ url: "https://example.com/article", captureUrl: capture }), buildLambdaContext(), () => {});

			expect(result).toEqual({ batchItemFailures: [] });
			expect(emitSimpleCrawlUnsupported.mock.calls).toEqual([[expect.objectContaining({
				url: "https://example.com/article",
				unsupportedReason: "blocked",
				candidates: [{ id: expect.any(String), tier: "tier-2" }],
			})]]);
			expect(published).toEqual([]);
		});

		it("carries the signed-in viewer to the deferred crawl of a capture", async () => {
			const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				crawlAndFinalizeArticle: async (params) => params.fetchUrl === capture ? fetchedResult : { status: "blocked", httpStatus: 403 },
				emitSimpleCrawlUnsupported,
			});

			const result = await handler(createSqsEvent({ url: "https://example.com/article", captureUrl: capture, userId: "viewer-1" }), buildLambdaContext(), () => {});

			expect(result).toEqual({ batchItemFailures: [] });
			expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/article", userId: "viewer-1" }));
		});

		it("announces a completed no-body attempt when neither source serves a body", async () => {
			const { publishEvent, published } = initRecordingPublishEvent();
			const handler = createHandler({
				crawlAndFinalizeArticle: async () => ({ status: "not-found", httpStatus: 404 }),
				publishEvent,
			});

			await handler(createSqsEvent({ url: "https://example.com/article", captureUrl: capture }), buildLambdaContext(), () => {});

			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [], liveAttempt: { outcome: "no-body" } }) });
		});
	});
});

it("uses a recovered source binding for old anonymous wrapper work", async () => {
	const url = "https://example.com/article";
	const captureUrl = `https://web.archive.org/web/20081203/${url}`;
	const { publishEvent, published } = initRecordingPublishEvent();
	const handler = createHandler({ prepareArticleIdentity: async () => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: captureUrl, sourceOriginalUrl: url }), publishEvent });
	await handler(createSqsEvent({ url }), buildLambdaContext(), () => {});
	expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [{ id: expect.any(String), tier: "tier-1" }, { id: expect.any(String), tier: "tier-2" }] }) });
});
