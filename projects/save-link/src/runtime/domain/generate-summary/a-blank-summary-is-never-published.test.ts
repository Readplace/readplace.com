import type { SQSEvent } from "aws-lambda";
import type { CreateAiMessage } from "@packages/ai-message";
import { CandidateIdSchema } from "@packages/domain/article";
import { type Article, initTransitionAndPersist, markSummaryPending } from "@packages/domain/article-aggregate";
import { noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { computeCanonicalContentHash } from "./compute-canonical-content-hash";
import { initGenerateSummaryHandler } from "./generate-summary-handler";
import { initLinkSummariser } from "./link-summariser";
import { GENERATE_SUMMARY_MAX_RECEIVE_COUNT } from "./max-receive-count";

const URL = "https://example.com/readable-article";
const BODY = "<p>A readable article whose canonical body readers can open while its summary is repaired.</p>";
const BODY_HASH = computeCanonicalContentHash(BODY);
const NOW = new Date("2026-12-04T00:00:00.000Z");
const ORIGINAL_PENDING_SINCE = "2026-11-11T13:40:00.000Z";

type ModelPayload = { summary: string; excerpt?: string };

function readableArticle(summary: Article["summary"]): Article {
	return {
		url: URL,
		metadata: { title: "A readable article", siteName: "Example", excerpt: "", wordCount: 14 },
		freshness: { contentFetchedAt: "2026-11-11T13:39:00.000Z", canonicalContentHash: BODY_HASH },
		contentSelection: { revision: 1, candidateId: CandidateIdSchema.parse("canonical"), contentLocation: "s3://bucket/canonical.html" },
		estimatedReadTime: 1,
		crawl: { kind: "ready" },
		summary,
		summaryAutoHeal: { attempts: 0 },
	};
}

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

function summaryPipeline(params: { seed: Article; answers: ModelPayload[] }) {
	const store = initInMemoryArticleStore();
	store.seed(params.seed);
	const effects: { kind: string }[] = [];
	const { transitionAndPersist } = initTransitionAndPersist({
		store,
		dispatchEffect: async (effect) => { effects.push(effect); },
		logCrawlSettled: () => {},
		now: () => NOW,
	});
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW });
	const settlements: string[] = [];
	const runMeteredLeg = initRunMeteredLeg({
		...ledger,
		settleMeteredLeg: async (settle) => {
			await ledger.settleMeteredLeg(settle);
			settlements.push(settle.outcome);
		},
		logger: noopLogger,
		now: () => NOW,
	});
	const answers = [...params.answers];
	const createMessage: CreateAiMessage = async () => {
		const answer = answers.shift();
		if (!answer) throw new Error("the model was called more times than the test answers");
		return {
			content: [{ type: "text", text: JSON.stringify(answer) }],
			usage: { input_tokens: 607914, output_tokens: 10 },
		};
	};
	const { summarizeArticle } = initLinkSummariser({
		createMessage,
		markSummaryStage: async () => {},
		logger: noopLogger,
		cleanContent: (html) => html,
		isTooShortToSummarize: () => false,
		fitSummaryInput: ({ html }) => html,
	});
	const handler = initGenerateSummaryHandler({
		summarizeArticle,
		runMeteredLeg,
		findArticleContent: async () => ({ content: BODY }),
		loadArticle: store.load,
		transitionAndPersist,
		now: () => NOW,
		logger: noopLogger,
		deepseekCallFailedLog: noopLogger,
	});
	return {
		deliver: (receiveCount: number) => handler(commandOnReceive(receiveCount), buildLambdaContext(), () => {}),
		summaryOf: async () => (await store.load(URL))?.summary,
		store,
		runMeteredLeg,
		transitionAndPersist,
		effects,
		settlements,
		modelCallsLeft: () => answers.length,
	};
}

describe("a blank summary is never published", () => {
	const pending: Article["summary"] = { kind: "pending", pendingSince: ORIGINAL_PENDING_SINCE };

	it.each([
		{ answer: "an empty summary", payload: { summary: "" } },
		{ answer: "a whitespace summary", payload: { summary: " \n " } },
		{ answer: "a blank summary beside a valid excerpt", payload: { summary: "  ", excerpt: "A readable teaser." } },
	])("returns $answer for redelivery on receives before the final one, writing nothing and settling nothing", async ({ payload }) => {
		const pipeline = summaryPipeline({ seed: readableArticle(pending), answers: [payload, payload] });

		expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(await pipeline.deliver(2)).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-2" }] });

		expect(await pipeline.summaryOf()).toEqual(pending);
		expect(pipeline.effects).toEqual([]);
		expect(pipeline.settlements).toEqual([]);
	});

	it("takes the error path on the final receive: the summary is marked failed, the record fails and the purchase is never settled", async () => {
		const pipeline = summaryPipeline({ seed: readableArticle(pending), answers: [{ summary: " ", excerpt: "A readable teaser." }] });

		const result = await pipeline.deliver(GENERATE_SUMMARY_MAX_RECEIVE_COUNT);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: `msg-${GENERATE_SUMMARY_MAX_RECEIVE_COUNT}` }] });
		expect((await pipeline.summaryOf())?.kind).toBe("failed");
		expect(pipeline.effects.map((effect) => effect.kind)).toEqual(["publish-summary-generation-failed"]);
		expect(pipeline.settlements).toEqual([]);
	});

	it("reaches a readable ready summary when a later response for the same canonical is valid", async () => {
		const pipeline = summaryPipeline({
			seed: readableArticle(pending),
			answers: [{ summary: "" }, { summary: "  A readable summary.  " }],
		});

		await pipeline.deliver(1);
		expect(await pipeline.deliver(2)).toEqual({ batchItemFailures: [] });

		expect(await pipeline.summaryOf()).toEqual({
			kind: "ready",
			summary: "A readable summary.",
			excerpt: "A readable summary.",
			inputTokens: 607914,
			outputTokens: 10,
			sourceContentHash: BODY_HASH,
		});
		expect(pipeline.settlements).toEqual([BODY_HASH]);
	});

	describe("repairing a row a blank summary already reached", () => {
		const brokenReady: Article["summary"] = {
			kind: "ready",
			summary: "",
			excerpt: "",
			inputTokens: 607914,
			outputTokens: 10,
			sourceContentHash: BODY_HASH,
		};
		const REPAIR_PENDING_SINCE = "2026-12-04T00:00:00.000Z";

		async function brokenRowWithSettledLedger(answers: ModelPayload[]) {
			const pipeline = summaryPipeline({ seed: readableArticle(brokenReady), answers });
			await pipeline.runMeteredLeg({
				url: URL,
				leg: "summary",
				inputs: [BODY_HASH, ORIGINAL_PENDING_SINCE],
				claimId: "original-message",
				claimTtlMs: 60_000,
				run: async () => ({ kind: "succeeded", outcome: BODY_HASH }),
			});
			pipeline.settlements.length = 0;
			return pipeline;
		}

		it("generates once under the repair's pending epoch, and a redelivered command pays nothing more", async () => {
			const pipeline = await brokenRowWithSettledLedger([{ summary: "A readable summary.", excerpt: "A readable teaser." }]);

			await pipeline.transitionAndPersist(markSummaryPending, { url: URL, input: { now: REPAIR_PENDING_SINCE } });
			expect(await pipeline.summaryOf()).toEqual({ kind: "pending", pendingSince: REPAIR_PENDING_SINCE });

			expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [] });
			expect(await pipeline.deliver(1)).toEqual({ batchItemFailures: [] });

			expect(await pipeline.summaryOf()).toEqual({
				kind: "ready",
				summary: "A readable summary.",
				excerpt: "A readable teaser.",
				inputTokens: 607914,
				outputTokens: 10,
				sourceContentHash: BODY_HASH,
			});
			expect(pipeline.settlements).toEqual([BODY_HASH]);
			expect(pipeline.modelCallsLeft()).toBe(0);
		});
	});
});
