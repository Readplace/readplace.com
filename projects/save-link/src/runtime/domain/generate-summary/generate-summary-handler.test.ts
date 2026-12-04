import { CandidateIdSchema } from "@packages/domain/article";
import { initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import {
	type Article,
	markSummaryExhausted,
	markSummaryReady,
	markSummarySkipped,
} from "@packages/domain/article-aggregate";
import { noopLogger } from "@packages/logger";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initGenerateSummaryHandler } from "./generate-summary-handler";
import { initLinkSummariser, type SummarizeArticle } from "./link-summariser";
import type { CreateAiMessage } from "@packages/ai-message";
import type { FindArticleContent } from "../save-link/article-content.types";
import { computeCanonicalContentHash } from "./compute-canonical-content-hash";
import { GENERATE_SUMMARY_MAX_RECEIVE_COUNT } from "./max-receive-count";
import { initRunMeteredLeg, type RunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";

const cid = (id: string) => CandidateIdSchema.parse(id);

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
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:GenerateGlobalSummary",
			awsRegion: "ap-southeast-2",
		}],
	};
}

function createSqsEventOnReceive(detail: { url: string }, receiveCount: number): SQSEvent {
	const event = createSqsEvent(detail);
	return {
		Records: event.Records.map((record) => ({
			...record,
			attributes: { ...record.attributes, ApproximateReceiveCount: String(receiveCount) },
		})),
	};
}

function pendingArticle(url: string): Article {
	return {
		url,
		metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 },
		freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
		estimatedReadTime: 1,
		crawl: { kind: "ready" },
		summary: { kind: "pending", pendingSince: "2026-01-01T00:00:00.000Z" },
		summaryAutoHeal: { attempts: 0 },
	};
}

function crawlFailedArticle(url: string): Article {
	return {
		...pendingArticle(url),
		crawl: { kind: "failed", reason: { kind: "fetch-failed" } },
	};
}

function crawlUnsupportedArticle(url: string): Article {
	return {
		...pendingArticle(url),
		crawl: { kind: "unsupported", reason: { kind: "paywall" } },
	};
}

function crawlPendingArticle(url: string): Article {
	return {
		...pendingArticle(url),
		crawl: { kind: "pending", pendingSince: "2026-01-01T00:00:00.000Z" },
	};
}

type HandlerDeps = Parameters<typeof initGenerateSummaryHandler>[0];

const NOW = new Date("2026-05-30T12:00:00.000Z");

function createRunMeteredLeg(isMeteredLegsDeferred: (url: string) => boolean = () => false): RunMeteredLeg {
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred, now: () => NOW });
	return initRunMeteredLeg({ ...ledger, logger: noopLogger, now: () => NOW });
}

function readySummary(): Awaited<ReturnType<SummarizeArticle>> {
	return { kind: "ready", summary: "A summary.", excerpt: "A blurb.", inputTokens: 10, outputTokens: 5 };
}

function createHandler(overrides: Partial<HandlerDeps> = {}) {
	const deps: HandlerDeps = {
		summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>(),
		runMeteredLeg: createRunMeteredLeg(),
		findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue({ content: "<p>content</p>" }),
		loadArticle: jest.fn().mockResolvedValue(pendingArticle("https://example.com/x")),
		transitionAndPersist: jest.fn().mockResolvedValue(undefined),
		now: () => NOW,
		logger: noopLogger,
		deepseekCallFailedLog: noopLogger,
		...overrides,
	};
	return { handler: initGenerateSummaryHandler(deps), deps };
}

describe("initGenerateSummaryHandler", () => {
	it("fires markSummaryReady with summary/excerpt/inputTokens/outputTokens + sourceContentHash on the happy path", async () => {
		const URL = "https://example.com/article";
		const html = "<p>article content</p>";
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "ready",
				summary: "A summary.",
				excerpt: "A blurb.",
				inputTokens: 100,
				outputTokens: 50,
				cacheHitInputTokens: 64,
				cacheMissInputTokens: 36,
			}),
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue({ content: html }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryReady, {
			url: URL,
			selectionExpected: { scope: "canonical-content", snapshot: undefined },
			input: {
				summary: "A summary.",
				excerpt: "A blurb.",
				inputTokens: 100,
				outputTokens: 50,
				sourceContentHash: computeCanonicalContentHash(html),
				now: NOW.toISOString(),
			},
		});
	});

	it("logs the cache hit/miss split of the input tokens the summary cost", async () => {
		const URL = "https://example.com/split";
		const info = jest.fn();
		const { handler } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "ready",
				summary: "A summary.",
				excerpt: "A blurb.",
				inputTokens: 100,
				outputTokens: 50,
				cacheHitInputTokens: 64,
				cacheMissInputTokens: 36,
			}),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, info },
		});

		await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(info).toHaveBeenCalledWith("[GenerateSummary] completed", {
			url: URL,
			inputTokens: 100,
			outputTokens: 50,
			cacheHitInputTokens: 64,
			cacheMissInputTokens: 36,
		});
	});

	it("still completes, logging an unknown split, when the summary carried no cache split", async () => {
		const URL = "https://example.com/no-split";
		const info = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "ready",
				summary: "A summary.",
				excerpt: "A blurb.",
				inputTokens: 100,
				outputTokens: 50,
			}),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, info },
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryReady, expect.objectContaining({ url: URL }));
		expect(info).toHaveBeenCalledWith("[GenerateSummary] completed", {
			url: URL,
			inputTokens: 100,
			outputTokens: 50,
			cacheHitInputTokens: "unknown",
			cacheMissInputTokens: "unknown",
		});
	});

	it("short-circuits without calling the summariser when the cached row is summary=ready", async () => {
		const URL = "https://example.com/cached-ready";
		const cached: Article = {
			...pendingArticle(URL),
			summary: { kind: "ready", summary: "cached", excerpt: "cached blurb" },
		};
		const { handler, deps } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(cached),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
		expect(deps.findArticleContent).not.toHaveBeenCalled();
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("short-circuits without calling the summariser when the cached row is summary=skipped", async () => {
		const URL = "https://example.com/cached-skipped";
		const cached: Article = {
			...pendingArticle(URL),
			summary: { kind: "skipped", reason: "content-too-short" },
		};
		const { handler, deps } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(cached),
		});

		await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(deps.summarizeArticle).not.toHaveBeenCalled();
		expect(deps.findArticleContent).not.toHaveBeenCalled();
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("regenerates a candidate-less ready summary whose source hash no longer matches the canonical content", async () => {
		const URL = "https://example.com/legacy-stale";
		const html = "<p>content</p>";
		const cached: Article = {
			...pendingArticle(URL),
			freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(html) },
			summary: { kind: "ready", summary: "stale", sourceContentHash: "old" },
		};
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "ready",
				summary: "Fresh.",
				excerpt: "Fresh blurb.",
				inputTokens: 100,
				outputTokens: 50,
			}),
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue({ content: html }),
			loadArticle: jest.fn().mockResolvedValue(cached),
		});

		await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryReady, expect.objectContaining({ url: URL }));
	});

	it("does not short-circuit when the cached row is summary=failed (redrive scenario)", async () => {
		const URL = "https://example.com/cached-failed";
		const cached: Article = {
			...pendingArticle(URL),
			summary: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 4 } },
		};
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "ready",
				summary: "Recovered.",
				excerpt: "Recovered blurb.",
				inputTokens: 100,
				outputTokens: 50,
				cacheHitInputTokens: 64,
				cacheMissInputTokens: 36,
			}),
			loadArticle: jest.fn().mockResolvedValue(cached),
		});

		await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryReady, expect.objectContaining({ url: URL }));
	});

	it("fires markSummarySkipped with reason='content-too-short' when the summariser skips", async () => {
		const URL = "https://example.com/short";
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({
				kind: "skipped",
				reason: "content-too-short",
			}),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummarySkipped, {
			url: URL,
			selectionExpected: { scope: "canonical-content", snapshot: undefined },
			input: { reason: "content-too-short", now: NOW.toISOString() },
		});
	});

	it("hands a declined summary back for redelivery without writing the row, logging the retry at INFO and no ERROR", async () => {
		const URL = "https://example.com/declined";
		const info = jest.fn();
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "declined" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, info, error },
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(info).toHaveBeenCalledWith("[GenerateSummary] declined — leaving the message for redelivery", { url: URL, receiveCount: 1 });
		expect(error).not.toHaveBeenCalled();
	});

	it("reports batchItemFailures without writing the row when the summariser declines on the receive before the final one, so the last retry still runs", async () => {
		const URL = "https://example.com/declined-penultimate";
		const info = jest.fn();
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "declined" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, info, error },
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT - 1),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(info).toHaveBeenCalledWith("[GenerateSummary] declined — leaving the message for redelivery", {
			url: URL,
			receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT - 1,
		});
		expect(error).not.toHaveBeenCalled();
	});

	it("marks the summary skipped (reason='declined') when the summariser declines on the final receive, instead of DLQing it as failed", async () => {
		const URL = "https://example.com/declined-final";
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "declined" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, error },
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummarySkipped, {
			url: URL,
			selectionExpected: { scope: "canonical-content", snapshot: undefined },
			input: { reason: "declined", now: NOW.toISOString() },
		});
		expect(deps.transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(error).not.toHaveBeenCalled();
	});

	it("hands an unusable answer back for redelivery without writing the row, logging the retry at WARN and no ERROR", async () => {
		const URL = "https://example.com/unusable";
		const warn = jest.fn();
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "unusable-answer" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, warn, error },
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith("[GenerateSummary] unusable-answer — leaving the message for redelivery", { url: URL, receiveCount: 1 });
	});

	it("still hands an unusable answer back on the receive before the final one, so the last retry runs", async () => {
		const URL = "https://example.com/unusable-penultimate";
		const warn = jest.fn();
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "unusable-answer" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, warn, error },
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT - 1),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith("[GenerateSummary] unusable-answer — leaving the message for redelivery", {
			url: URL,
			receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT - 1,
		});
	});

	it("reports an unusable answer on the final receive as a failed record at ERROR and marks the summary exhausted", async () => {
		const URL = "https://example.com/unusable-final";
		const warn = jest.fn();
		const error = jest.fn();
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "unusable-answer" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, warn, error },
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryExhausted, {
			url: URL,
			input: { reason: { kind: "exhausted-retries", receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT }, receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT },
		});
		expect(warn).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith(
			"[GenerateSummary] record failed",
			expect.objectContaining({
				messageId: "msg-1",
				url: URL,
				error: expect.objectContaining({ message: expect.stringContaining("unusable-answer") }),
			}),
		);
	});

	it("still reports batchItemFailures for no-text-block on the final receive and marks the summary exhausted", async () => {
		const URL = "https://example.com/no-text-block-final";
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "no-text-block" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryExhausted, {
			url: URL,
			input: { reason: { kind: "exhausted-retries", receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT }, receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT },
		});
	});

	it("marks the summary exhausted on the final receive of a provider error and still fails the record", async () => {
		const URL = "https://example.com/provider-error-final";
		const providerError = Object.assign(new Error("402 Insufficient Balance"), { status: 402, requestID: null });
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockRejectedValue(providerError),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryExhausted, {
			url: URL,
			input: { reason: { kind: "exhausted-retries", receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT }, receiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT },
		});
	});

	it("marks nothing for a schema-rejected body on the final receive", async () => {
		const { handler, deps } = createHandler();
		const event = createSqsEventOnReceive({ url: "https://example.com/x" }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT);
		const invalidEvent: SQSEvent = {
			Records: event.Records.map((record) => ({ ...record, body: JSON.stringify({ detail: { invalid: true } }) })),
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});

	it.each([
		["an Error", new Error("DynamoDB unavailable")],
		["a string", "DynamoDB unavailable"],
	])("logs the exhausted-mark line when the mark throws %s and still fails the record", async (_label, thrown) => {
		const URL = "https://example.com/mark-throws";
		const error = jest.fn();
		const { handler } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "no-text-block" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			transitionAndPersist: jest.fn().mockRejectedValue(thrown),
			logger: { ...noopLogger, error },
		});

		const result = await handler(
			createSqsEventOnReceive({ url: URL }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(error).toHaveBeenCalledWith(
			"[GenerateSummary] exhausted-mark record failed on receive 3 (messageId msg-1)",
			{ url: URL, error: thrown },
		);
	});

	it("reports batchItemFailures when the summariser returns no-text-block so SQS redelivers and eventually DLQs", async () => {
		const URL = "https://example.com/no-text-block";
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "no-text-block" }),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("writes one deepseek-call-failed line for a provider error and still fails the record", async () => {
		const URL = "https://example.com/provider-error";
		const deepseekCallFailed = jest.fn();
		const providerError = Object.assign(new Error("402 Insufficient Balance"), { status: 402, requestID: null });
		const { handler, deps } = createHandler({
			summarizeArticle: jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockRejectedValue(providerError),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(createSqsEventOnReceive({ url: URL }, 1), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(deepseekCallFailed).toHaveBeenCalledTimes(1);
		const line = deepseekCallFailed.mock.calls[0][0];
		expect(line).toMatchObject({ feature: "generate-summary", status: 402, kind: "http", receiveCount: 1, messageId: "msg-1" });
		expect(line).not.toHaveProperty("url");
		expect(line).not.toHaveProperty("requestId");
	});

	it("reports batchItemFailures when article content is not found (assert in handler)", async () => {
		const URL = "https://example.com/missing";
		const error = jest.fn();
		const deepseekCallFailed = jest.fn();
		const { handler, deps } = createHandler({
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue(undefined),
			loadArticle: jest.fn().mockResolvedValue(pendingArticle(URL)),
			logger: { ...noopLogger, error },
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(deepseekCallFailed).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith(
			"[GenerateSummary] record failed",
			expect.objectContaining({
				messageId: "msg-1",
				error: expect.objectContaining({
					message: expect.stringContaining("Article content not found"),
				}),
			}),
		);
	});

	it("marks the summary skipped (reason='crawl-failed') when content is absent and the crawl terminally failed, instead of DLQing forever", async () => {
		const URL = "https://example.com/crawl-failed";
		const { handler, deps } = createHandler({
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue(undefined),
			loadArticle: jest.fn().mockResolvedValue(crawlFailedArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummarySkipped, {
			url: URL,
			selectionExpected: { scope: "canonical-content", snapshot: undefined },
			input: { reason: "crawl-failed", now: NOW.toISOString() },
		});
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
	});

	it("marks the summary skipped (reason='crawl-unsupported') when content is absent and the crawl is unsupported", async () => {
		const URL = "https://example.com/crawl-unsupported";
		const { handler, deps } = createHandler({
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue(undefined),
			loadArticle: jest.fn().mockResolvedValue(crawlUnsupportedArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummarySkipped, {
			url: URL,
			selectionExpected: { scope: "canonical-content", snapshot: undefined },
			input: { reason: "crawl-unsupported", now: NOW.toISOString() },
		});
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
	});

	it("keeps the assert → DLQ path when content is absent and the crawl is still pending (genuine race — content may still land, not a terminal crawl)", async () => {
		const URL = "https://example.com/crawl-pending";
		const { handler, deps } = createHandler({
			findArticleContent: jest.fn<ReturnType<FindArticleContent>, Parameters<FindArticleContent>>().mockResolvedValue(undefined),
			loadArticle: jest.fn().mockResolvedValue(crawlPendingArticle(URL)),
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
	});

	it("acknowledges the message without summarising when the article row is gone (a released private upload's row is hard-deleted)", async () => {
		const URL = "https://uploads.readplace.invalid/416aae4eaadc6421de29e0d087e0e931";
		const info = jest.fn();
		const { handler, deps } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(undefined),
			logger: { ...noopLogger, info },
		});

		const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(info).toHaveBeenCalledWith("[GenerateSummary] skipped — article row is gone", { url: URL, outcome: "row-absent" });
		expect(deps.findArticleContent).not.toHaveBeenCalled();
		expect(deps.summarizeArticle).not.toHaveBeenCalled();
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("reports batchItemFailures on invalid command schema (Zod failure)", async () => {
		const { handler, deps } = createHandler();

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { invalid: true } }),
				attributes: stubAttributes,
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:GenerateGlobalSummary",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.transitionAndPersist).not.toHaveBeenCalled();
	});
	it.each(["<p>Original private content</p>", "<p>Replacement public content</p>"])("rejects a stale summary completion after canonical replacement even with an equal readable hash: %s", async (replacement) => {
		const url = "https://example.com/erased";
		const original = "<p>Original private content</p>";
		const store = initInMemoryArticleStore();
		store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(original) }, contentSelection: { revision: 1, candidateId: cid("old"), contentLocation: "s3://bucket/old.html" } });
		const effects: unknown[] = [];
		const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async (effect) => { effects.push(effect); }, logCrawlSettled: () => {}, now: () => NOW });
		const { handler } = createHandler({ loadArticle: store.load, transitionAndPersist, findArticleContent: async () => ({ content: original }), summarizeArticle: async () => {
			store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(replacement) }, contentSelection: { revision: 2, candidateId: cid("new"), contentLocation: "s3://bucket/new.html", revokedCandidateIds: [cid("old")] } });
			return { kind: "ready", summary: "Private erased summary", excerpt: "Private excerpt", inputTokens: 1, outputTokens: 1 };
		} });
		expect(await handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect((await store.load(url))?.summary.kind).toBe("pending");
		expect(effects).toEqual([]);
	});

	it("records the summary when a competing selector re-committed the same canonical while it was generating", async () => {
		const url = "https://example.com/re-selected";
		const content = "<p>Same canonical content</p>";
		const canonical = { candidateId: cid("same"), contentLocation: "s3://bucket/same.html" };
		const store = initInMemoryArticleStore();
		store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(content) }, contentSelection: { revision: 1, ...canonical } });
		const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async () => {}, logCrawlSettled: () => {}, now: () => NOW });
		const { handler } = createHandler({ loadArticle: store.load, transitionAndPersist, findArticleContent: async () => ({ content }), summarizeArticle: async () => {
			store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(content) }, contentSelection: { revision: 2, ...canonical } });
			return { kind: "ready", summary: "Summary", excerpt: "Excerpt", inputTokens: 1, outputTokens: 1 };
		} });

		expect(await handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect((await store.load(url))?.summary.kind).toBe("ready");
	});

	it("retries before generation if the pointer read returns a different body from the loaded snapshot", async () => {
		const url = "https://example.com/raced";
		const summarizeArticle: SummarizeArticle = jest.fn();
		const { handler } = createHandler({ summarizeArticle, loadArticle: async () => ({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: "older-hash" } }) });
		expect(await handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(summarizeArticle).not.toHaveBeenCalled();
	});

	it.each([
		{ candidateId: cid("new"), revokedCandidateIds: [cid("old")] },
		{ candidateId: cid("old"), revokedCandidateIds: [cid("old")] },
	])("does not cache an unbound or revoked canonical summary: %j", async (contentSelection) => {
		const url = "https://example.com/unbound";
		const findArticleContent: FindArticleContent = jest.fn(async () => undefined);
		const { handler } = createHandler({ loadArticle: async () => ({ ...pendingArticle(url), summary: { kind: "ready", summary: "Private stale summary" }, freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: "current-hash" }, contentSelection }), findArticleContent });
		expect(await handler(createSqsEvent({ url }), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(findArticleContent).toHaveBeenCalled();
	});

	describe("a blank model summary on a readable article", () => {
		const url = "https://example.com/readable";
		const content = "<p>A readable article whose canonical body has plenty of prose.</p>";
		const usage = { input_tokens: 607914, output_tokens: 10, cache_hit_input_tokens: 0, cache_miss_input_tokens: 607914 };

		function modelAnswering(answers: readonly { summary: string; excerpt?: string }[]): CreateAiMessage {
			let call = 0;
			return async () => {
				const answer = answers[Math.min(call, answers.length - 1)];
				call += 1;
				return { content: [{ type: "text", text: JSON.stringify(answer) }], usage };
			};
		}

		function pipeline(answers: readonly { summary: string; excerpt?: string }[]) {
			const store = initInMemoryArticleStore();
			store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(content) } });
			const effects: { kind: string }[] = [];
			const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async (effect) => { effects.push(effect); }, logCrawlSettled: () => {}, now: () => NOW });
			const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW });
			const settledOutcomes: string[] = [];
			const runMeteredLeg = initRunMeteredLeg({
				...ledger,
				settleMeteredLeg: async (params) => {
					settledOutcomes.push(params.outcome);
					await ledger.settleMeteredLeg(params);
				},
				logger: noopLogger,
				now: () => NOW,
			});
			const { summarizeArticle } = initLinkSummariser({
				createMessage: modelAnswering(answers),
				markSummaryStage: async () => {},
				logger: noopLogger,
				cleanContent: (html) => html,
				isTooShortToSummarize: () => false,
				fitSummaryInput: ({ html }) => html,
			});
			const { handler } = createHandler({ summarizeArticle, runMeteredLeg, loadArticle: store.load, transitionAndPersist, findArticleContent: async () => ({ content }) });
			return { store, effects, settledOutcomes, handler };
		}

		it.each([
			{ answer: { summary: "" }, shape: "empty" },
			{ answer: { summary: " \n " }, shape: "whitespace" },
			{ answer: { summary: " ", excerpt: "A valid teaser." }, shape: "blank beside a valid excerpt" },
		])("returns the record for redelivery on receives one and two, leaving the summary pending and the meter unsettled ($shape)", async ({ answer }) => {
			const { store, effects, settledOutcomes, handler } = pipeline([answer]);

			for (const receive of [1, 2]) {
				expect(await handler(createSqsEventOnReceive({ url }, receive), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
			}

			expect((await store.load(url))?.summary).toEqual({ kind: "pending", pendingSince: "2026-01-01T00:00:00.000Z" });
			expect(effects).toEqual([]);
			expect(settledOutcomes).toEqual([]);
		});

		it("takes the error path on the final receive, marking the summary exhausted, never ready, and the meter unsettled", async () => {
			const { store, effects, settledOutcomes, handler } = pipeline([{ summary: "  " }]);

			const result = await handler(createSqsEventOnReceive({ url }, GENERATE_SUMMARY_MAX_RECEIVE_COUNT), buildLambdaContext(), () => {});

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
			expect((await store.load(url))?.summary.kind).toBe("failed");
			expect(effects.filter((effect) => effect.kind === "publish-summary-generated")).toEqual([]);
			expect(settledOutcomes).toEqual([]);
		});

		it("reaches a readable ready summary, settled once, when a later receive gets a valid answer for the same canonical", async () => {
			const { store, effects, settledOutcomes, handler } = pipeline([{ summary: "" }, { summary: "  A valid summary.  " }]);

			await handler(createSqsEventOnReceive({ url }, 1), buildLambdaContext(), () => {});
			const second = await handler(createSqsEventOnReceive({ url }, 2), buildLambdaContext(), () => {});

			expect(second).toEqual({ batchItemFailures: [] });
			expect((await store.load(url))?.summary).toEqual({
				kind: "ready",
				summary: "A valid summary.",
				excerpt: "A valid summary.",
				inputTokens: 607914,
				outputTokens: 10,
				sourceContentHash: computeCanonicalContentHash(content),
			});
			expect(effects.filter((effect) => effect.kind === "publish-summary-generated")).toHaveLength(1);
			expect(settledOutcomes).toEqual([computeCanonicalContentHash(content)]);
		});

		it("refuses a blank ready result at the writer, releasing the meter so the next receive summarises again", async () => {
			const store = initInMemoryArticleStore();
			store.seed({ ...pendingArticle(url), freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(content) } });
			const effects: unknown[] = [];
			const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async (effect) => { effects.push(effect); }, logCrawlSettled: () => {}, now: () => NOW });
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue({ kind: "ready", summary: " ", excerpt: "", inputTokens: 607914, outputTokens: 10 });
			const { handler } = createHandler({ summarizeArticle, loadArticle: store.load, transitionAndPersist, findArticleContent: async () => ({ content }) });

			const first = await handler(createSqsEventOnReceive({ url }, 1), buildLambdaContext(), () => {});
			await handler(createSqsEventOnReceive({ url }, 2), buildLambdaContext(), () => {});

			expect(first).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
			expect(summarizeArticle).toHaveBeenCalledTimes(2);
			expect((await store.load(url))?.summary.kind).toBe("pending");
			expect(effects).toEqual([]);
		});
	});

	describe("under the metered-leg ledger", () => {
		const URL = "https://example.com/metered";
		const html = "<p>metered content</p>";

		it("hands the summariser a summary permit claimed for the canonical content hash", async () => {
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue(readySummary());
			const { handler } = createHandler({ summarizeArticle, findArticleContent: async () => ({ content: html }), loadArticle: async () => pendingArticle(URL) });

			await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(summarizeArticle).toHaveBeenCalledWith({
				url: URL,
				textContent: html,
				permit: expect.objectContaining({ leg: "summary", claimId: "msg-1" }),
			});
		});

		it("marks the summary skipped awaiting a reader without calling the summariser when the row defers metered legs", async () => {
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>();
			const { handler, deps } = createHandler({
				summarizeArticle,
				runMeteredLeg: createRunMeteredLeg(() => true),
				findArticleContent: async () => ({ content: html }),
				loadArticle: async () => pendingArticle(URL),
			});

			const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(result).toEqual({ batchItemFailures: [] });
			expect(summarizeArticle).not.toHaveBeenCalled();
			expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummarySkipped, {
				url: URL,
				selectionExpected: { scope: "canonical-content", snapshot: undefined },
				input: { reason: "awaiting-reader", now: NOW.toISOString() },
			});
		});

		it("acks without summarising again when the summary leg already settled for the same content", async () => {
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue(readySummary());
			const { handler, deps } = createHandler({ summarizeArticle, findArticleContent: async () => ({ content: html }), loadArticle: async () => pendingArticle(URL) });

			await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});
			const second = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(second).toEqual({ batchItemFailures: [] });
			expect(summarizeArticle).toHaveBeenCalledTimes(1);
			expect(deps.transitionAndPersist).toHaveBeenCalledTimes(1);
		});

		it("summarises again when a ready summary is reset to pending for the same content", async () => {
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue(readySummary());
			const loadArticle = jest.fn<Promise<Article>, [string]>()
				.mockResolvedValueOnce(pendingArticle(URL))
				.mockResolvedValueOnce({ ...pendingArticle(URL), summary: { kind: "pending", pendingSince: "2026-06-01T00:00:00.000Z" } });
			const { handler, deps } = createHandler({ summarizeArticle, loadArticle, findArticleContent: async () => ({ content: html }) });

			await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});
			const reset = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(reset).toEqual({ batchItemFailures: [] });
			expect(summarizeArticle).toHaveBeenCalledTimes(2);
			expect(deps.transitionAndPersist).toHaveBeenNthCalledWith(2, markSummaryReady, expect.objectContaining({ url: URL }));
		});

		it("leaves the message for redelivery while another message holds the summary claim", async () => {
			const runMeteredLeg = createRunMeteredLeg();
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>().mockResolvedValue(readySummary());
			const { handler, deps } = createHandler({ summarizeArticle, runMeteredLeg, findArticleContent: async () => ({ content: html }), loadArticle: async () => pendingArticle(URL) });
			const holding = new Promise<void>((resolve) => {
				void runMeteredLeg({
					url: URL,
					leg: "summary",
					inputs: [computeCanonicalContentHash(html), "2026-01-01T00:00:00.000Z"],
					claimId: "other-message",
					claimTtlMs: 60_000,
					run: async () => {
						resolve();
						await new Promise(() => {});
						return { kind: "unsucceeded" };
					},
				});
			});
			await holding;

			const result = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
			expect(summarizeArticle).not.toHaveBeenCalled();
			expect(deps.transitionAndPersist).not.toHaveBeenCalled();
		});

		it("releases the claim when the summariser does not produce a summary, so the next receive summarises again", async () => {
			const summarizeArticle = jest.fn<ReturnType<SummarizeArticle>, Parameters<SummarizeArticle>>()
				.mockResolvedValueOnce({ kind: "declined" })
				.mockResolvedValueOnce(readySummary());
			const { handler, deps } = createHandler({ summarizeArticle, findArticleContent: async () => ({ content: html }), loadArticle: async () => pendingArticle(URL) });

			const first = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});
			const second = await handler(createSqsEvent({ url: URL }), buildLambdaContext(), () => {});

			expect(first).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
			expect(second).toEqual({ batchItemFailures: [] });
			expect(summarizeArticle).toHaveBeenCalledTimes(2);
			expect(deps.transitionAndPersist).toHaveBeenCalledWith(markSummaryReady, expect.objectContaining({ url: URL }));
		});
	});

});
