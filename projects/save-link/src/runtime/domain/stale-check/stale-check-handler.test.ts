import assert from "node:assert";
import { initPrepareArticleIdentity } from "@packages/save-article";
import { initCrawlArticle, rejectDocumentLandingPage, initFetchPinnedCrawl } from "@packages/crawl-article";
import { initCrawlAndFinalizeArticle, initFinalizeArticle } from "@packages/finalize-article";
import { parseHTML } from "linkedom";
import { initEventBridgeRefreshArticleContent } from "@packages/refresh-article-content";
import { initRefreshArticleContentHandler } from "../save-link/refresh-article-content-handler";
import type { LoadArticle, TransitionAndPersist } from "@packages/domain/article-aggregate";
import { noopLogger } from "@packages/logger";
import type {
	ArticleCrawl,
	FindArticleCrawlStatus,
} from "@packages/test-fixtures/providers/article-crawl";
import type {
	FindArticleFreshness,
} from "@packages/test-fixtures/providers/article-store";
import type {
	PublishRefreshArticleContent,
	PublishSaveAnonymousLink,
	PublishUpdateFetchTimestamp,
} from "@packages/test-fixtures/providers/events";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import type {
	CrawlAndFinalizeArticle,
	CrawlAndFinalizeResult,
	FinalizedArticle,
} from "@packages/finalize-article";
import type { MarkCrawlStage } from "../../providers/article-crawl/mark-crawl-stage";
import type { EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { initStaleCheckHandler } from "./stale-check-handler";

const STALE_TTL_MS = 86_400_000;
const URL_UNDER_TEST = "https://example.com/article";
const REFRESH_ATTEMPT_ID = "40cc800b-d6e5-49e9-a6c8-2b07936c5062";


const noopLoadArticle: LoadArticle = async () => undefined;
const noopTransitionAndPersist: TransitionAndPersist = async () => {};
const fixedNow = () => new Date("2026-05-18T12:00:00.000Z");

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(detail: { url: string }): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
			awsRegion: "ap-southeast-2",
		}],
	};
}

type HandlerDeps = Parameters<typeof initStaleCheckHandler>[0];

const failingCrawlAndFinalize: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });

const noopFindArticleFreshness: FindArticleFreshness = async () => null;
const noopFindArticleCrawlStatus: FindArticleCrawlStatus = async () => undefined;

function createHandler(overrides: Partial<HandlerDeps> = {}) {
	return initStaleCheckHandler({
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		findArticlePurgedAt: async () => undefined,
		findArticleFreshness: noopFindArticleFreshness,
		findArticleCrawlStatus: noopFindArticleCrawlStatus,
		crawlAndFinalizeArticle: failingCrawlAndFinalize,
		publishRefreshArticleContent: jest.fn().mockResolvedValue(undefined),
		publishUpdateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		publishSaveAnonymousLink: jest.fn().mockResolvedValue(undefined),
		emitSimpleCrawlUnsupported: jest.fn().mockResolvedValue(undefined),
		markCrawlStage: jest.fn().mockResolvedValue(undefined),
		loadArticle: noopLoadArticle,
		transitionAndPersist: noopTransitionAndPersist,
		now: fixedNow,
		newSaveAttemptId: () => SaveAttemptIdSchema.parse(REFRESH_ATTEMPT_ID),
		staleTtlMs: STALE_TTL_MS,
		logger: noopLogger,
		...overrides,
	});
}

describe("initStaleCheckHandler", () => {
	it("publishes SaveAnonymousLinkCommand when the row is missing (e.g. evicted between view and worker)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => null;
		const publishSaveAnonymousLink: PublishSaveAnonymousLink = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({ findArticleFreshness, publishSaveAnonymousLink });

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(publishSaveAnonymousLink).toHaveBeenCalledTimes(1);
		expect(publishSaveAnonymousLink).toHaveBeenCalledWith({ url: URL_UNDER_TEST, saveAttemptId: REFRESH_ATTEMPT_ID });
	});

	it("does nothing when the crawl status is terminal-skip (failed)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({
			status: "failed",
			outcomeRevision: 1,
			reason: "parse-error",
		});
		const crawlAndFinalizeArticle = jest.fn(failingCrawlAndFinalize);
		const publishSaveAnonymousLink: PublishSaveAnonymousLink = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			findArticleCrawlStatus,
			crawlAndFinalizeArticle,
			publishSaveAnonymousLink,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(crawlAndFinalizeArticle).not.toHaveBeenCalled();
		expect(publishSaveAnonymousLink).not.toHaveBeenCalled();
	});

	it("does nothing when the row is within the TTL window (no crawl fired)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-05-18T11:30:00.000Z",
		});
		const crawlAndFinalizeArticle = jest.fn(failingCrawlAndFinalize);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(crawlAndFinalizeArticle).not.toHaveBeenCalled();
	});

	it.each<ArticleCrawl>([
		{ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
		{ status: "pending", startedAt: "2026-11-05T10:00:00.000Z", stage: "comprehensive-fetching" },
	])("leaves a pending row that was never fetched to its first save, before reading its identity: %j", async (crawl) => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: undefined,
			bodyHash: undefined,
		});
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => crawl;
		const prepareArticleIdentity = jest.fn<
			ReturnType<HandlerDeps["prepareArticleIdentity"]>,
			Parameters<HandlerDeps["prepareArticleIdentity"]>
		>(async (url) => ({ status: "resolved", url, originalUrl: url }));
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "fetched",
			article: {
				html: "<p>The article</p>",
				metadata: { title: "Article", siteName: "example.com", excerpt: "Article", wordCount: 2, estimatedReadTime: 1 },
			},
			evaluationHtml: "<html><body><p>The article</p></body></html>",
			bodyHash: "a".repeat(64),
		});
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

		const handler = createHandler({ findArticleFreshness, findArticleCrawlStatus, prepareArticleIdentity, crawlAndFinalizeArticle, logger });

		const result = await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logger.info).toHaveBeenCalledWith("[StaleCheckRequested] no-op", { url: URL_UNDER_TEST, action: "first-save-in-flight" });
		expect(prepareArticleIdentity).toHaveBeenCalledTimes(0);
	});

	it("still refreshes a pending row that was fetched before once its contentFetchedAt is past the TTL", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({ etag: undefined, lastModified: undefined, contentFetchedAt: "2026-04-01T00:00:00.000Z" });
		const findArticleCrawlStatus: FindArticleCrawlStatus = async () => ({ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" });
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "fetched",
			article: {
				html: "<p>The article</p>",
				metadata: { title: "Article", siteName: "example.com", excerpt: "Article", wordCount: 2, estimatedReadTime: 1 },
			},
			evaluationHtml: "<html><body><p>The article</p></body></html>",
			bodyHash: "a".repeat(64),
		});
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

		const handler = createHandler({ findArticleFreshness, findArticleCrawlStatus, crawlAndFinalizeArticle, logger });

		const result = await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logger.info).toHaveBeenCalledWith("[StaleCheckRequested] no-op", { url: URL_UNDER_TEST, action: "refreshed" });
	});

	it("publishes UpdateFetchTimestamp on 304 Not Modified with only the url and the new clock", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: '"abc"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "not-modified" });
		const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			publishUpdateFetchTimestamp,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(publishUpdateFetchTimestamp).toHaveBeenCalledTimes(1);
		expect(publishUpdateFetchTimestamp).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			contentFetchedAt: fixedNow().toISOString(),
		});
	});

	it("forwards the row's bodyHash as previousBodyHash so the crawl library can short-circuit the byte gate", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle = jest.fn<
			Promise<CrawlAndFinalizeResult>,
			Parameters<CrawlAndFinalizeArticle>
		>().mockResolvedValue({ status: "not-modified" });

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(crawlAndFinalizeArticle).toHaveBeenCalledWith({
			includeEvaluationHtml: true,
			url: URL_UNDER_TEST,
			etag: undefined,
			lastModified: undefined,
			previousBodyHash: "h".repeat(64),
			writeContext: { url: URL_UNDER_TEST, attemptId: REFRESH_ATTEMPT_ID },
		});
	});

	it("emits SimpleCrawlUnsupportedEvent with previousBodyHash so the comprehensive Lambda can re-fire the byte gate on PDF re-fetch", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "non-html content type: application/pdf",
		});
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			saveAttemptId: REFRESH_ATTEMPT_ID,
			trigger: "refresh",
			previousBodyHash: "h".repeat(64),
		});
	});

	it("forwards the javascript-required reason so the policy routes a refreshed client-rendered shell to the render crawl", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "javascript-required",
			unsupportedReason: { kind: "javascript-required" },
		});
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			unsupportedReason: "javascript-required",
			saveAttemptId: REFRESH_ATTEMPT_ID,
			trigger: "refresh",
		});
	});

	it("forwards the stored etag/lastModified into crawlAndFinalize so the crawler can short-circuit on 304", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: '"abc"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const crawlAndFinalizeArticle = jest.fn<
			Promise<CrawlAndFinalizeResult>,
			Parameters<CrawlAndFinalizeArticle>
		>().mockResolvedValue({ status: "not-modified" });

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(crawlAndFinalizeArticle).toHaveBeenCalledWith({
			includeEvaluationHtml: true,
			url: URL_UNDER_TEST,
			etag: '"abc"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			previousBodyHash: undefined,
			writeContext: { url: URL_UNDER_TEST, attemptId: REFRESH_ATTEMPT_ID },
		});
	});

	it("emits SimpleCrawlUnsupportedEvent with the refresh trigger and marks comprehensive-fetching stage when crawl returns unsupported (e.g. PDF body)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "non-html content type: application/pdf",
		});
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);
		const markCrawlStage: MarkCrawlStage = jest.fn().mockResolvedValue(undefined);
		const publishRefreshArticleContent: PublishRefreshArticleContent = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported,
			markCrawlStage,
			publishRefreshArticleContent,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(markCrawlStage).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			stage: "comprehensive-fetching",
		});
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			saveAttemptId: REFRESH_ATTEMPT_ID,
			trigger: "refresh",
		});
		expect(publishRefreshArticleContent).not.toHaveBeenCalled();
	});

	it("backs off (keeping the served content) instead of deferring when a refreshed page is now content-too-large", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "unsupported",
			reason: "content body too large: 54090542 bytes (cap 29360128 bytes)",
			unsupportedReason: { kind: "content-too-large", bytes: 54090542 },
		});
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const markCrawlStage: MarkCrawlStage = jest.fn().mockResolvedValue(undefined);
		const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			emitSimpleCrawlUnsupported,
			markCrawlStage,
			publishUpdateFetchTimestamp,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(publishUpdateFetchTimestamp).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			contentFetchedAt: fixedNow().toISOString(),
		});
		expect(emitSimpleCrawlUnsupported).not.toHaveBeenCalled();
		expect(markCrawlStage).not.toHaveBeenCalledWith({ url: URL_UNDER_TEST, stage: "comprehensive-fetching" });
	});

	it("backs off when crawl returns failed: resets the freshness clock so the next attempt waits a full TTL", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });
		const publishRefreshArticleContent: PublishRefreshArticleContent = jest
			.fn()
			.mockResolvedValue(undefined);
		const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest
			.fn()
			.mockResolvedValue(undefined);
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			publishRefreshArticleContent,
			publishUpdateFetchTimestamp,
			emitSimpleCrawlUnsupported,
			logger,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(publishUpdateFetchTimestamp).toHaveBeenCalledTimes(1);
		expect(publishUpdateFetchTimestamp).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			contentFetchedAt: fixedNow().toISOString(),
		});
		expect(logger.info).toHaveBeenCalledWith("[StaleCheckRequested] backed off after refresh failure", {
			url: URL_UNDER_TEST,
		});
		expect(publishRefreshArticleContent).not.toHaveBeenCalled();
		expect(emitSimpleCrawlUnsupported).not.toHaveBeenCalled();
	});

	it("backs off when crawl returns blocked: an origin edge block resets the freshness clock just like a failed refresh", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
			bodyHash: "h".repeat(64),
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "blocked",
			httpStatus: 403,
		});
		const publishRefreshArticleContent: PublishRefreshArticleContent = jest
			.fn()
			.mockResolvedValue(undefined);
		const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest
			.fn()
			.mockResolvedValue(undefined);
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			publishRefreshArticleContent,
			publishUpdateFetchTimestamp,
			emitSimpleCrawlUnsupported,
			logger,
		});

		const result = await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(publishUpdateFetchTimestamp).toHaveBeenCalledTimes(1);
		expect(publishUpdateFetchTimestamp).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			contentFetchedAt: fixedNow().toISOString(),
		});
		expect(logger.info).toHaveBeenCalledWith("[StaleCheckRequested] backed off after refresh failure", {
			url: URL_UNDER_TEST,
		});
		expect(publishRefreshArticleContent).not.toHaveBeenCalled();
		expect(emitSimpleCrawlUnsupported).not.toHaveBeenCalled();
	});

	it("skips when crawl returns not-found (the prior served content stays; no refresh, timestamp bump, or deferral)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({ status: "not-found", httpStatus: 404 });
		const publishRefreshArticleContent: PublishRefreshArticleContent = jest
			.fn()
			.mockResolvedValue(undefined);
		const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest
			.fn()
			.mockResolvedValue(undefined);
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest
			.fn()
			.mockResolvedValue(undefined);
		const markCrawlStage: MarkCrawlStage = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			publishRefreshArticleContent,
			publishUpdateFetchTimestamp,
			emitSimpleCrawlUnsupported,
			markCrawlStage,
		});

		const result = await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(publishRefreshArticleContent).not.toHaveBeenCalled();
		expect(publishUpdateFetchTimestamp).not.toHaveBeenCalled();
		expect(emitSimpleCrawlUnsupported).not.toHaveBeenCalled();
		expect(markCrawlStage).not.toHaveBeenCalled();
	});

	it("publishes RefreshArticleContent with the finalizer's metadata + freshness when the crawl returns fetched", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: '"prev"',
			lastModified: "Wed, 01 Apr 2026 00:00:00 GMT",
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		});
		const finalizedArticle: FinalizedArticle = {
			html: "<p>hi</p>",
			metadata: {
				title: "Hi",
				siteName: "example.com",
				excerpt: "Hi excerpt",
				wordCount: 200,
				estimatedReadTime: 1,
				imageUrl: "https://cdn.example.com/content/x/images/abc.png",
				publishedOn: "2025-10-08",
			},
		};
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async () => ({
			status: "fetched",
			article: finalizedArticle,
			evaluationHtml: "<html><body><p>hi</p></body></html>",
			etag: '"new"',
			lastModified: "Sat, 17 May 2026 00:00:00 GMT",
			bodyHash: "deadbeef".repeat(8),
		});
		const publishRefreshArticleContent: PublishRefreshArticleContent = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			crawlAndFinalizeArticle,
			publishRefreshArticleContent,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(publishRefreshArticleContent).toHaveBeenCalledWith({
			url: URL_UNDER_TEST,
			saveAttemptId: REFRESH_ATTEMPT_ID,
			sourceUrl: URL_UNDER_TEST,
			sourceOriginalUrl: URL_UNDER_TEST,
			evaluationHtml: "<html><body><p>hi</p></body></html>",
			html: "<p>hi</p>",
			metadata: {
				title: "Hi",
				siteName: "example.com",
				excerpt: "Hi excerpt",
				wordCount: 200,
				imageUrl: "https://cdn.example.com/content/x/images/abc.png",
				publishedOn: "2025-10-08",
			},
			estimatedReadTime: 1,
			etag: '"new"',
			lastModified: "Sat, 17 May 2026 00:00:00 GMT",
			contentFetchedAt: fixedNow().toISOString(),
			bodyHash: "deadbeef".repeat(8),
		});
	});

	it("processes every record in a batch", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => null;
		const publishSaveAnonymousLink: PublishSaveAnonymousLink = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({ findArticleFreshness, publishSaveAnonymousLink });

		const batch: SQSEvent = {
			Records: [
				{
					messageId: "msg-1",
					receiptHandle: "receipt-1",
					body: JSON.stringify({ detail: { url: "https://a.example.com/" } }),
					attributes: stubAttributes,
					messageAttributes: {},
					md5OfBody: "",
					eventSource: "aws:sqs",
					eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
					awsRegion: "ap-southeast-2",
				},
				{
					messageId: "msg-2",
					receiptHandle: "receipt-2",
					body: JSON.stringify({ detail: { url: "https://b.example.com/" } }),
					attributes: stubAttributes,
					messageAttributes: {},
					md5OfBody: "",
					eventSource: "aws:sqs",
					eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
					awsRegion: "ap-southeast-2",
				},
			],
		};

		const result = await handler(batch, buildLambdaContext(), () => {});

		expect(publishSaveAnonymousLink).toHaveBeenNthCalledWith(1, { url: "https://a.example.com/", saveAttemptId: REFRESH_ATTEMPT_ID });
		expect(publishSaveAnonymousLink).toHaveBeenNthCalledWith(2, { url: "https://b.example.com/", saveAttemptId: REFRESH_ATTEMPT_ID });
		expect(result).toEqual({ batchItemFailures: [] });
	});

	it("reports the failed record (and only that record) when checkAndRefresh throws mid-batch", async () => {
		const findArticleFreshness = jest
			.fn<ReturnType<FindArticleFreshness>, Parameters<FindArticleFreshness>>()
			.mockResolvedValueOnce(null)
			.mockRejectedValueOnce(new Error("DDB throttled"));
		const publishSaveAnonymousLink: PublishSaveAnonymousLink = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness: findArticleFreshness as unknown as FindArticleFreshness,
			publishSaveAnonymousLink,
		});

		const batch: SQSEvent = {
			Records: [
				{
					messageId: "msg-1",
					receiptHandle: "receipt-1",
					body: JSON.stringify({ detail: { url: "https://a.example.com/" } }),
					attributes: stubAttributes,
					messageAttributes: {},
					md5OfBody: "",
					eventSource: "aws:sqs",
					eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
					awsRegion: "ap-southeast-2",
				},
				{
					messageId: "msg-2",
					receiptHandle: "receipt-2",
					body: JSON.stringify({ detail: { url: "https://b.example.com/" } }),
					attributes: stubAttributes,
					messageAttributes: {},
					md5OfBody: "",
					eventSource: "aws:sqs",
					eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
					awsRegion: "ap-southeast-2",
				},
			],
		};

		const result = await handler(batch, buildLambdaContext(), () => {});

		expect(publishSaveAnonymousLink).toHaveBeenCalledTimes(1);
		expect(publishSaveAnonymousLink).toHaveBeenCalledWith({ url: "https://a.example.com/", saveAttemptId: REFRESH_ATTEMPT_ID });
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-2" }] });
	});

	it("reports the record as a batch failure when the event detail fails zod validation", async () => {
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
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:StaleCheckRequested",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("reprimes a failed summary via incrementSummaryAutoHealAttempt when decideSummaryAutoHeal says 'reprime'", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-05-18T11:30:00.000Z",
		});
		const loadArticle: LoadArticle = async () => ({
			url: URL_UNDER_TEST,
			metadata: { title: "t", siteName: "s", excerpt: "e", wordCount: 1 },
			freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
			estimatedReadTime: 1,
			crawl: { kind: "ready" },
			summary: { kind: "failed", reason: { kind: "model-overload" } },
			summaryAutoHeal: { attempts: 0 },
		});
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			loadArticle,
			transitionAndPersist,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(transitionAndPersist).toHaveBeenCalledWith(
			expect.any(Function),
			expect.objectContaining({
				url: URL_UNDER_TEST,
				input: { now: fixedNow().toISOString() },
			}),
		);
	});

	it("does not call transitionAndPersist when the article is summary=ready (decideSummaryAutoHeal returns 'skip')", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: "2026-05-18T11:30:00.000Z",
		});
		const loadArticle: LoadArticle = async () => ({
			url: URL_UNDER_TEST,
			metadata: { title: "t", siteName: "s", excerpt: "e", wordCount: 1 },
			freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
			estimatedReadTime: 1,
			crawl: { kind: "ready" },
			summary: { kind: "ready", summary: "abc" },
			summaryAutoHeal: { attempts: 0 },
		});
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			loadArticle,
			transitionAndPersist,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("does not call transitionAndPersist when loadArticle returns undefined (row not yet persisted)", async () => {
		const findArticleFreshness: FindArticleFreshness = async () => null;
		const loadArticle: LoadArticle = async () => undefined;
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);

		const handler = createHandler({
			findArticleFreshness,
			loadArticle,
			transitionAndPersist,
		});

		await handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).not.toHaveBeenCalled();
	});
});


it.each([
	"https://web.archive.org/web/20250101000000/https://example.com/article",
	"https://old.example.com/adopted-article",
])("refreshes the verified original while preserving the existing storage key %s", async (storedUrl) => {
	const finalUrl = "https://example.com/article?edition=current";
	const evaluationHtml = "<html><body><main>The actual origin response</main></body></html>";
	const crawlAndFinalizeArticle = jest.fn<ReturnType<CrawlAndFinalizeArticle>, Parameters<CrawlAndFinalizeArticle>>().mockResolvedValue({
		status: "fetched", bodyHash: "a".repeat(64), finalUrl, evaluationHtml,
		article: { html: "<p>The actual origin response</p>", metadata: { title: "Origin", siteName: "Example", excerpt: "Origin", wordCount: 5, estimatedReadTime: 1 } },
	});
	const publishRefreshArticleContent = jest.fn();
	const handler = createHandler({
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: URL_UNDER_TEST }),
		findArticleFreshness: async () => ({ contentFetchedAt: "2025-01-01T00:00:00.000Z", etag: "etag", bodyHash: "b".repeat(64) }),
		crawlAndFinalizeArticle, publishRefreshArticleContent,
	});
	await expect(handler(createSqsEvent({ url: storedUrl }), buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
	expect(crawlAndFinalizeArticle).toHaveBeenCalledWith({ url: URL_UNDER_TEST, etag: "etag", lastModified: undefined, previousBodyHash: "b".repeat(64), includeEvaluationHtml: true, writeContext: { url: storedUrl, attemptId: REFRESH_ATTEMPT_ID } });
	expect(publishRefreshArticleContent).toHaveBeenCalledWith(expect.objectContaining({ url: storedUrl, saveAttemptId: REFRESH_ATTEMPT_ID, sourceOriginalUrl: URL_UNDER_TEST, sourceUrl: finalUrl, evaluationHtml, html: "<p>The actual origin response</p>" }));
});

it("backs off without fetching or staging when the stored wrapper identity cannot be resolved", async () => {
	const wrapperUrl = "https://archive.ph/abc12";
	const crawlAndFinalizeArticle = jest.fn();
	const publishRefreshArticleContent = jest.fn();
	const publishUpdateFetchTimestamp = jest.fn();
	const handler = createHandler({
		findArticleFreshness: async () => ({ contentFetchedAt: "2025-01-01T00:00:00.000Z", bodyHash: "b".repeat(64) }),
		prepareArticleIdentity: async () => ({ status: "unresolved", cause: "missing-original-evidence" }),
		crawlAndFinalizeArticle, publishRefreshArticleContent, publishUpdateFetchTimestamp,
	});
	await expect(handler(createSqsEvent({ url: wrapperUrl }), buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
	expect(crawlAndFinalizeArticle).toHaveBeenCalledTimes(0);
	expect(publishRefreshArticleContent).toHaveBeenCalledTimes(0);
	expect(publishUpdateFetchTimestamp).toHaveBeenCalledTimes(1);
	expect(publishUpdateFetchTimestamp).toHaveBeenCalledWith({ url: wrapperUrl, contentFetchedAt: fixedNow().toISOString() });
});


it.each([
	{ storedUrl: "https://web.archive.org/web/20250101000000/https://example.com/article", original: "https://web.archive.org/web/20250101000000/https://example.com/article" },
	{ storedUrl: "https://web.archive.org/web/20250101000000/https://example.com/article", original: URL_UNDER_TEST },
	{ storedUrl: "https://old.example.com/adopted-article", original: URL_UNDER_TEST },
])("carries the original fetch through repair, stale pin lookup, finalization, and staging: %j", async ({ storedUrl, original }) => {
	let storedOriginal = original;
	const prepareIdentity = initPrepareArticleIdentity({
		findIdentityRow: async () => ({ kind: "article", originalUrl: storedOriginal }),
		resolveWrapperTarget: async () => undefined,
		repairWrapperIdentity: async ({ originalUrl }) => { storedOriginal = originalUrl; return true; },
	});
	const resolveOriginalUrl = async (url: string) => {
		const identity = await prepareIdentity(url);
		assert(identity.status === "resolved");
		return identity.originalUrl;
	};
	const raw = "<html><body><main>The real original article with navigation</main></body></html>";
	const html = "<p>The real original article</p>";
	const fetched: string[] = [];
	const crawlArticle = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch: async (url) => { fetched.push(url); return new Response(raw, { headers: { "content-type": "text/html" } }); }, siteRules: [], logWarn: () => {}, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} });
	const pinnedCrawl = initFetchPinnedCrawl({ crawlArticle, findAdoptedFetchUrl: async () => undefined });
	const crawlAndFinalizeArticle = initCrawlAndFinalizeArticle({ crawlArticle: pinnedCrawl, finalizeArticle: async ({ url }) => {
		expect(url).toBe(URL_UNDER_TEST);
		return { ok: true, article: { html, metadata: { title: "Origin", siteName: "Example", excerpt: "Origin", wordCount: 5, estimatedReadTime: 1 } } };
	} });
	let staged: { html: string; evaluationHtml: string } | undefined;
	const putTierSource = jest.fn();
	const refresh = initRefreshArticleContentHandler({
		findRefreshAdmissionRow: async () => ({ crawlStatus: "ready", contentFetchedAt: "2025-01-01T00:00:00.000Z" }),
		resolveOriginalUrl,
		readRefreshHtml: async (_url, options) => { assert(staged); return options?.representation === "evaluation" ? staged.evaluationHtml : staged.html; },
		putTierSource, publishEvent: initRecordingPublishEvent().publishEvent, logger: noopLogger,
	});
	const { publishRefreshArticleContent } = initEventBridgeRefreshArticleContent({
		putRefreshHtml: async (params) => { staged = params; },
		publishEvent: async (_event, detail) => {
			const event = createSqsEvent({ url: storedUrl });
			event.Records[0].body = JSON.stringify({ detail });
			await expect(refresh(event, buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
		},
	});
	const handler = createHandler({ prepareArticleIdentity: prepareIdentity, crawlAndFinalizeArticle, publishRefreshArticleContent, findArticleFreshness: async () => ({ contentFetchedAt: "2025-01-01T00:00:00.000Z" }) });
	await expect(handler(createSqsEvent({ url: storedUrl }), buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
	expect(fetched).toEqual([URL_UNDER_TEST]);
	expect(storedOriginal).toBe(URL_UNDER_TEST);
	expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({ url: storedUrl, html, evaluationHtml: raw, metadata: expect.objectContaining({ kind: "live", originalUrl: URL_UNDER_TEST, sourceUrl: URL_UNDER_TEST }) }));
});

it.each<{ kind: "image" | "plain-text" | "feed"; extension: string; contentType: string; body: string }>([
	{ kind: "image", extension: "png", contentType: "image/png", body: "captured image bytes" },
	{ kind: "plain-text", extension: "txt", contentType: "text/plain", body: '\n\t  0 < 1 && café\n  "data"\n' },
	{
		kind: "feed",
		extension: "xml",
		contentType: "application/rss+xml",
		body: "<rss><channel><title>Notes</title><item><title>One</title><link>https://example.com/one</link></item></channel></rss>",
	},
])("preserves verified $kind through fetching, finalization, refresh serialization, and candidate storage", async ({ kind, extension, contentType, body }) => {
	const url = `https://example.com/resource.${extension}`;
	const parseHtml = jest.fn();
	const putImageObject = jest.fn();
	const finalizeArticle = initFinalizeArticle({
		parseHtml,
		downloadMedia: jest.fn(),
		processContent: jest.fn(),
		fetchThumbnailImage: jest.fn(),
		putImageObject,
		imagesCdnBaseUrl: "https://cdn.example.com",
	});
	const crawlArticle = initCrawlArticle({
		now: Date.now,
		rejectDocumentLandingPage,
		crawlFetch: async () => new Response(body, { headers: { "content-type": contentType } }),
		siteRules: [], logWarn: () => {}, logError: jest.fn(), logInfo: jest.fn(), logThumbnailNotDelivered: () => {},
	});
	let staged: { html: string; evaluationHtml: string } | undefined;
	const putTierSource = jest.fn();
	const refresh = initRefreshArticleContentHandler({
		findRefreshAdmissionRow: async () => ({ crawlStatus: "ready", contentFetchedAt: "2025-01-01T00:00:00.000Z" }),
		resolveOriginalUrl: async () => url,
		readRefreshHtml: async (_url, options) => {
			assert(staged);
			return options?.representation === "evaluation" ? staged.evaluationHtml : staged.html;
		},
		putTierSource, publishEvent: initRecordingPublishEvent().publishEvent, logger: noopLogger,
	});
	const { publishRefreshArticleContent } = initEventBridgeRefreshArticleContent({
		putRefreshHtml: async (params) => { staged = params; },
		publishEvent: async (_event, detail) => {
			const event = createSqsEvent({ url });
			event.Records[0].body = JSON.stringify({ detail });
			await expect(refresh(event, buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
		},
	});
	const handler = createHandler({
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle, finalizeArticle }),
		publishRefreshArticleContent,
		findArticleFreshness: async () => ({ contentFetchedAt: "2025-01-01T00:00:00.000Z" }),
	});
	await expect(handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).resolves.toEqual({ batchItemFailures: [] });
	expect(putTierSource).toHaveBeenCalledTimes(1);
	expect(putTierSource).toHaveBeenCalledWith(expect.objectContaining({
		url, tier: "tier-1",
		metadata: expect.objectContaining({ directResourceKind: kind, attemptId: REFRESH_ATTEMPT_ID, originalUrl: url, sourceUrl: url, kind: "live" }),
	}));
	assert(staged);
	if (kind === "plain-text") {
		const { document } = parseHTML(staged.html);
		const code = document.querySelector("pre code");
		assert(code);
		expect(code.textContent).toBe(body);
		expect(staged.evaluationHtml).toBe(body);
		expect(putImageObject).toHaveBeenCalledTimes(0);
	} else if (kind === "feed") {
		expect(staged.html).toBe('<div data-feed-links="true">\n<ol>\n<li><a href="https://example.com/one">One</a></li>\n</ol>\n</div>');
		expect(putImageObject).toHaveBeenCalledTimes(0);
	} else {
		expect(putImageObject).toHaveBeenCalledWith(expect.objectContaining({ body: Buffer.from(body), contentType }));
		expect(staged.html).toContain('<figure><img src="https://cdn.example.com/');
	}
	expect(parseHtml).toHaveBeenCalledTimes(0);
});

type StoredRow = {
	url: string;
	purgedAt?: string;
	crawlStatus: "ready";
	summaryStatus: "skipped" | "ready";
	contentFetchedAt?: string;
	crawlStage?: string;
};

const PURGED_AT = "2026-05-17T09:00:00.000Z";

function tombstoneRow(): StoredRow {
	return { url: URL_UNDER_TEST, purgedAt: PURGED_AT, crawlStatus: "ready", summaryStatus: "skipped" };
}

function createRowBackedHandler(row: StoredRow, overrides: Partial<HandlerDeps> = {}) {
	const crawlAndFinalizeArticle = jest.fn(failingCrawlAndFinalize);
	const publishRefreshArticleContent: PublishRefreshArticleContent = jest.fn().mockResolvedValue(undefined);
	const publishSaveAnonymousLink: PublishSaveAnonymousLink = jest.fn().mockResolvedValue(undefined);
	const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
	const publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp = jest.fn(async ({ contentFetchedAt }) => {
		row.contentFetchedAt = contentFetchedAt;
	});
	const markCrawlStage: MarkCrawlStage = jest.fn(async ({ stage }) => {
		row.crawlStage = stage;
	});
	const handler = createHandler({
		findArticlePurgedAt: async () => row.purgedAt,
		findArticleFreshness: async () => ({
			etag: undefined,
			lastModified: undefined,
			contentFetchedAt: row.contentFetchedAt,
		}),
		findArticleCrawlStatus: async () => ({ status: row.crawlStatus }),
		crawlAndFinalizeArticle,
		publishRefreshArticleContent,
		publishSaveAnonymousLink,
		emitSimpleCrawlUnsupported,
		publishUpdateFetchTimestamp,
		markCrawlStage,
		...overrides,
	});
	return {
		handler,
		crawlAndFinalizeArticle,
		publishRefreshArticleContent,
		publishSaveAnonymousLink,
		emitSimpleCrawlUnsupported,
		publishUpdateFetchTimestamp,
		markCrawlStage,
	};
}

describe("a tombstoned article", () => {
	it("does not crawl, publish or mark a tombstone whose message was queued before the purge", async () => {
		const row = tombstoneRow();
		const deps = createRowBackedHandler(row);

		const result = await deps.handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(row).toEqual(tombstoneRow());
		expect(deps.crawlAndFinalizeArticle).not.toHaveBeenCalled();
		expect(deps.publishRefreshArticleContent).not.toHaveBeenCalled();
		expect(deps.publishSaveAnonymousLink).not.toHaveBeenCalled();
		expect(deps.emitSimpleCrawlUnsupported).not.toHaveBeenCalled();
		expect(deps.publishUpdateFetchTimestamp).not.toHaveBeenCalled();
		expect(deps.markCrawlStage).not.toHaveBeenCalled();
	});

	it("does not re-publish a save for a tombstone that projects no freshness attributes", async () => {
		const row = tombstoneRow();
		const deps = createRowBackedHandler(row, { findArticleFreshness: async () => null });

		await deps.handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(deps.publishSaveAnonymousLink).not.toHaveBeenCalled();
		expect(row).toEqual(tombstoneRow());
	});

	it("logs the purged action", async () => {
		const logged: unknown[][] = [];
		const deps = createRowBackedHandler(tombstoneRow(), {
			logger: { ...noopLogger, info: (...args) => { logged.push(args); } },
		});

		await deps.handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(logged).toContainEqual(["[StaleCheckRequested] no-op", { url: URL_UNDER_TEST, action: "purged" }]);
	});

	it("leaves the row identical when the same message runs twice", async () => {
		const row = tombstoneRow();
		const deps = createRowBackedHandler(row);
		const event = createSqsEvent({ url: URL_UNDER_TEST });

		const first = await deps.handler(event, buildLambdaContext(), () => {});
		const second = await deps.handler(event, buildLambdaContext(), () => {});

		expect(first).toEqual({ batchItemFailures: [] });
		expect(second).toEqual({ batchItemFailures: [] });
		expect(row).toEqual(tombstoneRow());
		expect(deps.crawlAndFinalizeArticle).not.toHaveBeenCalled();
	});

	it("does not reprime a tombstone's skipped summary", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const loadArticle: LoadArticle = async () => ({
			url: URL_UNDER_TEST,
			metadata: { title: "t", siteName: "s", excerpt: "e", wordCount: 1 },
			freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
			estimatedReadTime: 1,
			crawl: { kind: "ready" },
			summary: { kind: "skipped", reason: "content-purged" },
			summaryAutoHeal: { attempts: 0 },
		});
		const deps = createRowBackedHandler(tombstoneRow(), { loadArticle, transitionAndPersist });

		await deps.handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("retries the record when the purge read fails", async () => {
		const deps = createRowBackedHandler(tombstoneRow(), {
			findArticlePurgedAt: async () => {
				throw new Error("throttled");
			},
		});

		const result = await deps.handler(createSqsEvent({ url: URL_UNDER_TEST }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.crawlAndFinalizeArticle).not.toHaveBeenCalled();
	});
});

describe("a stale check run again after a conflicting later fact", () => {
	it("skips a stale message after the purge landed", async () => {
		const row: StoredRow = {
			url: URL_UNDER_TEST,
			crawlStatus: "ready",
			summaryStatus: "ready",
			contentFetchedAt: "2026-04-01T00:00:00.000Z",
		};
		const deps = createRowBackedHandler(row);
		const event = createSqsEvent({ url: URL_UNDER_TEST });

		await deps.handler(event, buildLambdaContext(), () => {});
		expect(deps.crawlAndFinalizeArticle).toHaveBeenCalledTimes(1);

		row.purgedAt = PURGED_AT;
		row.summaryStatus = "skipped";
		delete row.contentFetchedAt;

		const result = await deps.handler(event, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.crawlAndFinalizeArticle).toHaveBeenCalledTimes(1);
		expect(row).toEqual(tombstoneRow());
	});
});
