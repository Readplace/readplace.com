import { articleDestinationUrl } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import type { DeepseekCallFailedLogLine } from "@packages/ai-message";
import { type Logger, noopLogger } from "@packages/logger";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type {
	MarkRelatedArticlesOutcome,
	RelatedArticles,
	RelatedCandidate,
	RelatedTargetArticle,
	RelatedTargetLookup,
} from "@packages/provider-contracts/related-articles";
import type { RelatedCandidatePools } from "./related-articles-candidates";
import type { PlanAccess } from "@packages/subscription-access";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { initComputeRelatedArticlesHandler } from "./compute-related-articles-handler";
import { RelatedArticlesComputedEvent } from "./index";
import type { RelatedArticlesComputedDetail } from "./index";
import { COMPUTE_RELATED_ARTICLES_MAX_RECEIVE_COUNT } from "./max-receive-count";
import type {
	SelectRelatedArticles,
	SelectRelatedArticlesParams,
} from "./related-articles-selector";

const USER_ID = UserIdSchema.parse("00000000000000000000000000000001");
const TARGET_URL = "https://example.com/target";
const NOW = new Date("2026-08-04T10:00:00.000Z");

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(body: string, receiveCount = 1): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body,
			attributes: { ...stubAttributes, ApproximateReceiveCount: String(receiveCount) },
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:ComputeRelatedArticles",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const queueEntryBody = JSON.stringify({ detail: { url: TARGET_URL, userId: USER_ID } });
const queueEntryEvent = createSqsEvent(queueEntryBody);
const finalReceiveEvent = createSqsEvent(queueEntryBody, COMPUTE_RELATED_ARTICLES_MAX_RECEIVE_COUNT);
const PRIVATE_UPLOAD_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const privateUploadFinalReceiveEvent = createSqsEvent(
	JSON.stringify({ detail: { url: PRIVATE_UPLOAD_URL, userId: USER_ID } }),
	COMPUTE_RELATED_ARTICLES_MAX_RECEIVE_COUNT,
);

function crawledTarget(overrides: Partial<RelatedTargetArticle> = {}): RelatedTargetArticle {
	return {
		destinationUrl: articleDestinationUrl({ url: "https://example.com/target", displayUrl: undefined }),
		hasSummary: false,
		crawlStatus: "ready",
		title: "The target",
		siteName: "Example",
		description: "An excerpt",
		hasStubMetadata: false,
		...overrides,
	};
}

function candidates(prefix: string, count: number): RelatedCandidate[] {
	return Array.from({ length: count }, (_unused, index) => ({
		destinationUrl: articleDestinationUrl({ url: `https://example.com/${prefix}-${index}`, displayUrl: undefined }),
		url: `https://example.com/${prefix}-${index}`,
		title: `${prefix} ${index}`,
		siteName: "Example",
		description: "",
	}));
}

interface HandlerOverrides {
	existing?: RelatedArticles;
	targetLookup?: RelatedTargetLookup;
	pools?: RelatedCandidatePools;
	selectRelatedArticles?: SelectRelatedArticles;
	markOutcome?: MarkRelatedArticlesOutcome;
	logger?: Logger;
	deepseekCallFailedLog?: Logger.Typed<DeepseekCallFailedLogLine>;
	planAccess?: PlanAccess;
}

function createHandler(overrides: HandlerOverrides = {}) {
	const ready: Array<{ url: string; relatedArticles: readonly { url: string }[] }> = [];
	const skipped: Array<{ url: string; at: Date }> = [];
	const published: RelatedArticlesComputedDetail[] = [];
	const selected: SelectRelatedArticlesParams[] = [];
	const gathered: string[] = [];
	const planLookups: string[] = [];
	const publishEvent: PublishEvent = async (_event, detail) => {
		published.push(RelatedArticlesComputedEvent.detailSchema.parse(detail));
	};

	const handler = initComputeRelatedArticlesHandler({
		findRelatedArticles: async () => overrides.existing ?? { status: "pending" },
		findRelatedTargetArticle: async () =>
			overrides.targetLookup ?? { state: "found", article: crawledTarget() },
		findPlanAccess: async ({ userId }) => {
			planLookups.push(userId);
			return overrides.planAccess ?? "paid";
		},
		gatherRelatedCandidatePools: async ({ excludeUrl }) => {
			gathered.push(excludeUrl);
			return overrides.pools ?? {
				unreadCandidates: candidates("earlier", 150),
				readCandidates: [],
				awaitingCrawl: 0,
			};
		},
		selectRelatedArticles: async (params) => {
			selected.push(params);
			return overrides.selectRelatedArticles
				? overrides.selectRelatedArticles(params)
				: {
						kind: "ready", samples: [], droppedNoSharedWord: 0, droppedReasonNotAboutPick: 0,
						related: [{ url: "https://example.com/earlier-0", reason: "Same argument" }],
						inputTokens: 120,
						outputTokens: 30,
						cacheHitInputTokens: 80,
						cacheMissInputTokens: 40,
					};
		},
		markRelatedArticlesReady: async (params) => {
			ready.push({ url: params.url, relatedArticles: params.relatedArticles });
			return overrides.markOutcome ?? "stored";
		},
		markRelatedArticlesSkipped: async (params) => {
			skipped.push({ url: params.url, at: params.at });
			return overrides.markOutcome ?? "stored";
		},
		publishEvent,
		now: () => NOW,
		logger: overrides.logger ?? noopLogger,
		deepseekCallFailedLog: overrides.deepseekCallFailedLog ?? noopLogger,
	});

	return { handler, ready, skipped, published, selected, gathered, planLookups };
}

describe("initComputeRelatedArticlesHandler", () => {
	it("skips a free account's save without gathering candidates", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, ready, published, selected, gathered, planLookups } = createHandler({
			logger,
			planAccess: "free",
		});

		expect(await handler(queueEntryEvent, buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });

		expect(planLookups).toEqual([USER_ID]);
		expect(gathered).toEqual([]);
		expect(selected).toEqual([]);
		expect(ready).toEqual([]);
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published).toEqual([{ url: TARGET_URL, userId: USER_ID, outcome: "skipped", relatedCount: 0, inputTokens: 0, outputTokens: 0 }]);
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: TARGET_URL,
			reason: "paid-plan",
			receiveCount: 1,
			crawlStatus: "ready",
		});
	});

	it.each<PlanAccess>(["paid", "trial"])("gathers candidates for a %s account's save", async (planAccess) => {
		const { handler, ready, gathered } = createHandler({ planAccess });

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(gathered).toEqual([TARGET_URL]);
		expect(ready).toHaveLength(1);
	});

	it.each([true, false])("marks a floor skip terminal with zero tokens and logs summary availability %s", async (hasSummary) => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const article = { ...crawledTarget(), hasSummary };
		const { handler, skipped, ready, published } = createHandler({
			logger,
			targetLookup: { state: "found", article },
			selectRelatedArticles: async () => ({ kind: "no-shared-words", bestScore: 7.4, candidateCount: 150 }),
		});
		expect(await handler(queueEntryEvent, buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(ready).toEqual([]);
		expect(published).toEqual([{ url: TARGET_URL, userId: USER_ID, outcome: "skipped", relatedCount: 0, inputTokens: 0, outputTokens: 0 }]);
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: TARGET_URL,
			reason: "no earlier save shares the saved article's words",
			receiveCount: 1,
			crawlStatus: "ready",
			bestScore: 7.4,
			candidateCount: 150,
			hasSummary,
		});
	});

	it("stores the selected relations and announces the outcome", async () => {
		const { handler, ready, published } = createHandler();

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(ready).toEqual([
			{
				url: TARGET_URL,
				relatedArticles: [{ url: "https://example.com/earlier-0", reason: "Same argument" }],
			},
		]);
		expect(published).toEqual([
			{
				url: TARGET_URL,
				userId: USER_ID,
				outcome: "ready",
				relatedCount: 1,
				inputTokens: 120,
				outputTokens: 30,
			},
		]);
	});

	it("logs the cache hit/miss split of the input tokens the selection cost", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler } = createHandler({ logger });

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] completed", { trigger: "reader-request", sampleCount: 0, samples: [], agreement: undefined,
			droppedNoSharedWord: 0,
			droppedReasonNotAboutPick: 0,
			url: TARGET_URL,
			relatedCount: 1,
			inputTokens: 120,
			outputTokens: 30,
			cacheHitInputTokens: 80,
			cacheMissInputTokens: 40,
		});
	});

	it("still completes, logging an unknown split, when the selection carried no cache split", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, published } = createHandler({
			logger,
			selectRelatedArticles: async () => ({
				kind: "ready", samples: [], droppedNoSharedWord: 1, droppedReasonNotAboutPick: 2,
				related: [{ url: "https://example.com/earlier-0", reason: "Same argument" }],
				inputTokens: 120,
				outputTokens: 30,
			}),
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published[0]?.relatedCount).toBe(1);
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] completed", { trigger: "reader-request", sampleCount: 0, samples: [], agreement: undefined,
			droppedNoSharedWord: 1,
			droppedReasonNotAboutPick: 2,
			url: TARGET_URL,
			relatedCount: 1,
			inputTokens: 120,
			outputTokens: 30,
			cacheHitInputTokens: "unknown",
			cacheMissInputTokens: "unknown",
		});
	});

	it("announces nothing when another computation had already settled the row", async () => {
		const { handler, ready, published } = createHandler({ markOutcome: "superseded" });

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(ready).toHaveLength(1);
		expect(published).toEqual([]);
	});

	it("announces no skip when another computation had already settled the row", async () => {
		const { handler, skipped, published } = createHandler({
			targetLookup: {
				state: "found",
				article: crawledTarget({ crawlStatus: "failed", hasStubMetadata: true }),
			},
			markOutcome: "superseded",
		});

		const result = await handler(finalReceiveEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(skipped).toHaveLength(1);
		expect(published).toEqual([]);
	});

	it("stores an empty result as a completed computation", async () => {
		const { handler, ready, published } = createHandler({
			selectRelatedArticles: async () => ({
				kind: "ready", samples: [], droppedNoSharedWord: 0, droppedReasonNotAboutPick: 0,
				related: [],
				inputTokens: 90,
				outputTokens: 5,
				cacheHitInputTokens: 60,
				cacheMissInputTokens: 30,
			}),
		});

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(ready).toEqual([{ url: TARGET_URL, relatedArticles: [] }]);
		expect(published[0]?.relatedCount).toBe(0);
	});

	it("leaves an already-computed row alone so a re-save never pays for a second call", async () => {
		const { handler, ready, skipped, published } = createHandler({
			existing: { status: "ready", items: [] },
		});

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect({ ready, skipped, published }).toEqual({ ready: [], skipped: [], published: [] });
	});

	it("leaves a previously skipped row alone", async () => {
		const { handler, ready, skipped } = createHandler({ existing: { status: "skipped" } });

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect({ ready, skipped }).toEqual({ ready: [], skipped: [] });
	});

	it("logs the wait at info while the crawl is still filling in the article's metadata, so a redelivery that is working as designed stays off the errors dashboard, and still retries", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const deepseekCallFailed = jest.fn();
		const { handler, ready, skipped } = createHandler({
			targetLookup: { state: "found", article: crawledTarget({ crawlStatus: "pending" }) },
			logger,
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(logger.info).toHaveBeenCalledWith(
			"[ComputeRelatedArticles] waiting for crawl metadata; redelivery scheduled",
			{ url: TARGET_URL, messageId: "msg-1", receiveCount: 1, crawlStatus: "pending" },
		);
		expect(logger.error).not.toHaveBeenCalled();
		expect(deepseekCallFailed).not.toHaveBeenCalled();
		expect({ ready, skipped }).toEqual({ ready: [], skipped: [] });
	});

	it("logs the same info wait while the article row has not appeared yet, and still retries", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const deepseekCallFailed = jest.fn();
		const { handler } = createHandler({
			targetLookup: { state: "absent" },
			logger,
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(logger.info).toHaveBeenCalledWith(
			"[ComputeRelatedArticles] waiting for crawl metadata; redelivery scheduled",
			{ url: TARGET_URL, messageId: "msg-1", receiveCount: 1, crawlStatus: undefined },
		);
		expect(logger.error).not.toHaveBeenCalled();
		expect(deepseekCallFailed).not.toHaveBeenCalled();
	});

	it("skips terminally when the article was purged before its related links were computed, so the message never dead-letters", async () => {
		const { handler, skipped, published } = createHandler({
			targetLookup: { state: "purged" },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published).toEqual([
			{
				url: TARGET_URL,
				userId: USER_ID,
				outcome: "skipped",
				relatedCount: 0,
				inputTokens: 0,
				outputTokens: 0,
			},
		]);
	});

	it("skips a webmail page terminally without asking for a selection", async () => {
		const { handler, skipped, selected, ready } = createHandler({
			targetLookup: { state: "not-an-article" },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(selected).toEqual([]);
		expect(ready).toEqual([]);
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
	});

	it("skips on the final receive when the crawl gave up before writing anything to compare", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, published } = createHandler({
			targetLookup: {
				state: "found",
				article: crawledTarget({ crawlStatus: "failed", hasStubMetadata: true }),
			},
			logger,
		});

		const result = await handler(finalReceiveEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: TARGET_URL,
			reason: "crawl produced no metadata to compare",
			receiveCount: 3,
			crawlStatus: "failed",
		});
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published).toEqual([
			{
				url: TARGET_URL,
				userId: USER_ID,
				outcome: "skipped",
				relatedCount: 0,
				inputTokens: 0,
				outputTokens: 0,
			},
		]);
	});

	it("dead-letters on the final receive when the article row of a link that is not a private upload is gone", async () => {
		const { handler, skipped, published } = createHandler({ targetLookup: { state: "absent" } });

		const result = await handler(finalReceiveEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect({ skipped, published }).toEqual({ skipped: [], published: [] });
	});

	it("skips on the final receive when a deleted private upload's article row is gone", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, published } = createHandler({
			targetLookup: { state: "absent" },
			logger,
		});

		const result = await handler(privateUploadFinalReceiveEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: PRIVATE_UPLOAD_URL,
			reason: "private upload row gone after the wait",
			receiveCount: 3,
		});
		expect(skipped).toEqual([{ url: PRIVATE_UPLOAD_URL, at: NOW }]);
		expect(published).toEqual([
			{
				url: PRIVATE_UPLOAD_URL,
				userId: USER_ID,
				outcome: "skipped",
				relatedCount: 0,
				inputTokens: 0,
				outputTokens: 0,
			},
		]);
	});

	it("skips on the final receive when the crawl is still pending", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, published } = createHandler({
			targetLookup: {
				state: "found",
				article: crawledTarget({ crawlStatus: "pending", hasStubMetadata: true }),
			},
			logger,
		});

		const result = await handler(finalReceiveEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: TARGET_URL,
			reason: "crawl still pending after the wait",
			receiveCount: 3,
			crawlStatus: "pending",
		});
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published).toEqual([
			{
				url: TARGET_URL,
				userId: USER_ID,
				outcome: "skipped",
				relatedCount: 0,
				inputTokens: 0,
				outputTokens: 0,
			},
		]);
	});

	it.each([1, 2])("waits on receive %i for the reader's capture when the crawl failed with nothing to compare", async (receiveCount) => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, published } = createHandler({
			targetLookup: {
				state: "found",
				article: crawledTarget({ crawlStatus: "failed", hasStubMetadata: true }),
			},
			logger,
		});

		const result = await handler(createSqsEvent(queueEntryBody, receiveCount), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect({ skipped, published }).toEqual({ skipped: [], published: [] });
		expect(logger.info).toHaveBeenCalledWith(
			"[ComputeRelatedArticles] waiting for crawl metadata; redelivery scheduled",
			{ url: TARGET_URL, messageId: "msg-1", receiveCount, crawlStatus: "failed" },
		);
	});

	it.each(["unsupported", "ready"] as const)("skips at once when a crawl that ended %s left nothing to compare", async (crawlStatus) => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, published } = createHandler({
			targetLookup: {
				state: "found",
				article: crawledTarget({ crawlStatus, hasStubMetadata: true }),
			},
			logger,
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published).toEqual([{ url: TARGET_URL, userId: USER_ID, outcome: "skipped", relatedCount: 0, inputTokens: 0, outputTokens: 0 }]);
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			trigger: "reader-request",
			url: TARGET_URL,
			reason: "crawl produced no metadata to compare",
			receiveCount: 1,
			crawlStatus,
		});
	});

	it("skips while the reader has fewer than fifty other saves, unread and read together", async () => {
		const { handler, skipped, published } = createHandler({
			pools: {
				unreadCandidates: candidates("earlier", 20),
				readCandidates: candidates("finished", 20),
				awaitingCrawl: 0,
			},
		});

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(published[0]?.outcome).toBe("skipped");
	});

	it("proceeds to selection with a full pile even while other saves are still crawling", async () => {
		const { handler, ready, skipped } = createHandler({
			pools: {
				unreadCandidates: candidates("earlier", 60),
				readCandidates: [],
				awaitingCrawl: 15,
			},
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(skipped).toEqual([]);
		expect(ready).toHaveLength(1);
		expect(result).toEqual({ batchItemFailures: [] });
	});

	it("waits instead of skipping when the pile is thin only because a batch of saves is still crawling", async () => {
		const { handler, skipped, published } = createHandler({
			pools: {
				unreadCandidates: candidates("earlier", 20),
				readCandidates: candidates("finished", 20),
				awaitingCrawl: 40,
			},
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(skipped).toEqual([]);
		expect(published).toEqual([]);
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("counts past reads toward the comparison floor a thin unread pile cannot reach alone", async () => {
		const pools = {
			unreadCandidates: candidates("earlier", 30),
			readCandidates: candidates("finished", 25),
			awaitingCrawl: 0,
		};
		const { handler, skipped, selected } = createHandler({ pools });

		await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(skipped).toEqual([]);
		expect(selected).toEqual([
			{
				attempt: { userId: USER_ID, trigger: "reader-request", messageId: "msg-1", receiveCount: 1 },
				target: crawledTarget(),
				unreadCandidates: pools.unreadCandidates,
				readCandidates: pools.readCandidates,
			},
		]);
	});

	it("retries at error when the model answers with nothing readable, so a genuine failure still reaches the errors dashboard", async () => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const deepseekCallFailed = jest.fn();
		const { handler, ready } = createHandler({
			selectRelatedArticles: async () => ({ kind: "no-text-block" }),
			logger,
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(logger.error).toHaveBeenCalledWith(
			"[ComputeRelatedArticles] record failed",
			expect.objectContaining({ messageId: "msg-1" }),
		);
		expect(logger.info).not.toHaveBeenCalled();
		expect(deepseekCallFailed).not.toHaveBeenCalled();
		expect(ready).toEqual([]);
	});

	it("writes one deepseek-call-failed line for a provider error and still fails the record", async () => {
		const deepseekCallFailed = jest.fn();
		const providerError = Object.assign(new Error("402 Insufficient Balance"), { status: 402, requestID: null });
		const { handler } = createHandler({
			selectRelatedArticles: async () => {
				throw providerError;
			},
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deepseekCallFailed).toHaveBeenCalledTimes(1);
		const line = deepseekCallFailed.mock.calls[0][0];
		expect(line).toMatchObject({ feature: "compute-related-articles", status: 402, kind: "http", receiveCount: 1, messageId: "msg-1" });
		expect(line).not.toHaveProperty("url");
	});

	it("skips a save whose text turned out to be a block page shared across sites", async () => {
		const { handler, ready, skipped, published } = createHandler({
			selectRelatedArticles: async () => ({ kind: "shared-boilerplate" }),
		});

		const result = await handler(queueEntryEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(ready).toEqual([]);
		expect(skipped).toHaveLength(1);
		expect(published).toEqual([
			expect.objectContaining({ outcome: "skipped", relatedCount: 0 }),
		]);
	});

	it("retries a message whose payload does not match the command", async () => {
		const { handler } = createHandler();

		const result = await handler(
			createSqsEvent(JSON.stringify({ detail: { url: TARGET_URL } })),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});


it("logs both agreement samples while publishing only first-call tokens", async () => {
	const logger = { ...noopLogger, info: jest.fn() };
	const samples = [{ inputTokens: 120, outputTokens: 30, cacheHitInputTokens: 80, cacheMissInputTokens: 40, durationMs: 50 }, { inputTokens: 120, outputTokens: 10, cacheHitInputTokens: 120, cacheMissInputTokens: 0, durationMs: 20 }];
	const agreement = { agreed: 1, firstOnly: 1, laterOnly: 0 };
	const { handler, published } = createHandler({ logger, selectRelatedArticles: async () => ({ kind: "ready", related: [{ url: "https://example.com/earlier-0", reason: "Queues" }], inputTokens: 120, outputTokens: 30, droppedNoSharedWord: 0, droppedReasonNotAboutPick: 0, samples, agreement }) });
	await handler(queueEntryEvent, buildLambdaContext(), () => {});
	expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] completed", expect.objectContaining({ sampleCount: 2, samples, agreement }));
	expect(published).toEqual([{ url: TARGET_URL, userId: USER_ID, outcome: "ready", relatedCount: 1, inputTokens: 120, outputTokens: 30 }]);
});

describe("initComputeRelatedArticlesHandler selection attempt", () => {
	it("hands the selector the reader-request attempt", async () => {
		const { handler, selected } = createHandler();

		await handler(createSqsEvent(queueEntryBody, 3), buildLambdaContext(), () => {});

		expect(selected.map((params) => params.attempt)).toEqual([
			{ userId: USER_ID, trigger: "reader-request", messageId: "msg-1", receiveCount: 3 },
		]);
	});

	it("ends a spent daily budget as a skipped computation that names when the budget resets", async () => {
		const resetsAt = new Date("2026-08-05T00:00:00.000Z");
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
		const { handler, skipped, ready, published } = createHandler({
			logger,
			selectRelatedArticles: async () => ({ kind: "budget-limited", resetsAt }),
		});

		expect(await handler(queueEntryEvent, buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect(skipped).toEqual([{ url: TARGET_URL, at: NOW }]);
		expect(ready).toEqual([]);
		expect(published).toEqual([{ url: TARGET_URL, userId: USER_ID, outcome: "skipped", relatedCount: 0, inputTokens: 0, outputTokens: 0 }]);
		expect(logger.info).toHaveBeenCalledWith("[ComputeRelatedArticles] skipped", {
			url: TARGET_URL,
			reason: "daily recommendation budget spent",
			receiveCount: 1,
			crawlStatus: "ready",
			budgetResetsAt: resetsAt,
			trigger: "reader-request",
		});
	});
});
