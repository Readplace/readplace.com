import { inspect } from "node:util";
import type { SQSEvent } from "aws-lambda";
import { type DeepseekCallFailedLogLine, initCreateDeepseekMessage, initDeepseekClient } from "@packages/ai-message";
import { type Article, initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { Logger, noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initGenerateSummaryHandler } from "./generate-summary-handler";
import { initLinkSummariser } from "./link-summariser";
import { GENERATE_SUMMARY_MAX_RECEIVE_COUNT } from "./max-receive-count";

const URL = "https://example.com/longer-than-the-context";
const NOW = new Date("2026-12-24T00:00:00.000Z");
const PENDING: Article["summary"] = { kind: "pending", pendingSince: "2026-12-20T00:00:00.000Z" };

const CONTEXT_LENGTH_REFUSAL = {
	status: 400,
	message:
		"This model's maximum context length is 1048565 tokens. However, you requested 1049192 tokens (1041000 in the messages, 8192 in the completion). Please reduce the length of the messages or completion.",
};

function commandOnReceive(receiveCount: number): SQSEvent {
	return {
		Records: [{
			messageId: `msg-${receiveCount}`,
			receiptHandle: "receipt",
			body: JSON.stringify({ detail: { url: URL } }),
			attributes: {
				ApproximateReceiveCount: String(receiveCount),
				SentTimestamp: "1",
				SenderId: "sender",
				ApproximateFirstReceiveTimestamp: "1",
			},
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:generate-summary",
			awsRegion: "ap-southeast-2",
		}],
	};
}

function summaryPipeline(refusal: { status: number; message: string }) {
	const store = initInMemoryArticleStore();
	store.seed({
		url: URL,
		metadata: { title: "A very long article", siteName: "Example", excerpt: "", wordCount: 400_000 },
		freshness: { contentFetchedAt: "2026-12-20T00:00:00.000Z" },
		estimatedReadTime: 1,
		crawl: { kind: "ready" },
		summary: PENDING,
		summaryAutoHeal: { attempts: 0 },
	});
	const { transitionAndPersist } = initTransitionAndPersist({
		store,
		dispatchEffect: async () => {},
		logCrawlSettled: () => {},
		now: () => NOW,
	});
	const logged: string[] = [];
	const record = (...args: unknown[]) => { logged.push(inspect(args)); };
	const logger = Logger.from({ info: record, warn: record, error: record, debug: record });
	const failedCalls: DeepseekCallFailedLogLine[] = [];
	const requests: string[] = [];
	const client = initDeepseekClient({
		apiKey: "test-key",
		timeoutMs: 60_000,
		maxRetries: 0,
		logger,
		logLevel: "info",
		callTimeoutMs: null,
		fetch: async (url) => {
			requests.push(String(url));
			return Response.json({ error: { message: refusal.message } }, { status: refusal.status });
		},
		logUsage: () => {},
		now: () => NOW,
	});
	const { summarizeArticle } = initLinkSummariser({
		createMessage: initCreateDeepseekMessage({ client }),
		markSummaryStage: async () => {},
		logger,
		cleanContent: (html) => html,
		isTooShortToSummarize: () => false,
		fitSummaryInput: ({ html }) => html,
	});
	const handler = initGenerateSummaryHandler({
		summarizeArticle,
		runMeteredLeg: initRunMeteredLeg({
			...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW }),
			logger,
			now: () => NOW,
		}),
		findArticleContent: async () => ({ content: "<p>A very long article.</p>" }),
		loadArticle: store.load,
		transitionAndPersist,
		now: () => NOW,
		logger,
		deepseekCallFailedLog: { ...noopLogger, error: (line) => { failedCalls.push(line); } },
	});
	return {
		deliver: (receiveCount: number) => handler(commandOnReceive(receiveCount), buildLambdaContext(), () => {}),
		summaryOf: async () => (await store.load(URL))?.summary,
		requests,
		failedCalls,
		logged,
	};
}

describe("an article longer than DeepSeek's context never dead-letters its summary", () => {
	it("skips the summary and acknowledges the command on the first receive, reporting no failed call and none of DeepSeek's text", async () => {
		const pipeline = summaryPipeline(CONTEXT_LENGTH_REFUSAL);

		expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [] });

		expect(await pipeline.summaryOf()).toEqual({ kind: "skipped", reason: "content-too-long" });
		expect(pipeline.requests).toHaveLength(1);
		expect(pipeline.failedCalls).toEqual([]);
		expect(pipeline.logged.join("\n")).not.toContain("maximum context length");
	});

	it("does not ask DeepSeek again when the same command is delivered twice", async () => {
		const pipeline = summaryPipeline(CONTEXT_LENGTH_REFUSAL);

		await pipeline.deliver(1);
		expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [] });

		expect(await pipeline.summaryOf()).toEqual({ kind: "skipped", reason: "content-too-long" });
		expect(pipeline.requests).toHaveLength(1);
	});

	it.each([
		{ refusal: "a 400 about anything else", status: 400, message: "Invalid request body format" },
		{ refusal: "a 402 for a low balance", status: 402, message: "Insufficient Balance" },
	])("still retries $refusal and fails the summary on the final receive", async ({ status, message }) => {
		const pipeline = summaryPipeline({ status, message });

		expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(await pipeline.summaryOf()).toEqual(PENDING);

		expect(await pipeline.deliver(GENERATE_SUMMARY_MAX_RECEIVE_COUNT)).toEqual({
			batchItemFailures: [{ itemIdentifier: `msg-${GENERATE_SUMMARY_MAX_RECEIVE_COUNT}` }],
		});
		expect((await pipeline.summaryOf())?.kind).toBe("failed");
		expect(pipeline.failedCalls.map((line) => line.status)).toEqual([status, status]);
	});
});
