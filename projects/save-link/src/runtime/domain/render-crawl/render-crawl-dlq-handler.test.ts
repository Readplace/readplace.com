import { noopLogger, type Logger } from "@packages/logger";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import { type CrawlTrigger, RecrawlContentExtractedEvent, TierContentExtractedEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { initRenderCrawlDlqHandler } from "./render-crawl-dlq-handler";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { initSettlePreviewAttempt, type SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";

function attributes(receiveCount: number): SQSRecordAttributes {
	return {
		ApproximateReceiveCount: String(receiveCount),
		SentTimestamp: "1620000000000",
		SenderId: "TESTID",
		ApproximateFirstReceiveTimestamp: "1620000000001",
	};
}

function createSqsEvent(
	detail: { url: string; userId?: string; trigger?: CrawlTrigger; candidates?: Array<{ id: string; tier: "tier-2" }> },
	receiveCount = 3,
): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ "detail-type": "RenderCrawlCommand", detail: { trigger: "save", ...detail, saveAttemptId: "attempt-1", unsupportedReason: "javascript-required" } }),
			attributes: attributes(receiveCount),
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:render-crawl-command-dlq",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const unusedSettle: SettlePreviewAttempt = async () => {
	throw new Error("a render crawl dead letter settles no preview attempt");
};

describe("initRenderCrawlDlqHandler", () => {
	it("dispatches the markCrawlExhausted transition with the URL, reason, and receiveCount from the DLQ record", async () => {
		const transitionAndPersist: TransitionAndPersist = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = initRenderCrawlDlqHandler({
			settlePreviewAttempt: unusedSettle,
			transitionAndPersist,
			publishEvent: async () => {},
			logger: noopLogger,
			now: () => new Date(),
		});

		await handler(
			createSqsEvent({ url: "https://example-spa.test/post", userId: "user-1" }, 4),
			buildLambdaContext(),
			() => {},
		);

		expect(transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: "https://example-spa.test/post",
			input: {
				reason: { kind: "exhausted-retries", receiveCount: 4 },
				receiveCount: 4,
				saveAttemptId: "attempt-1",
			},
		});
	});

	it("reports the record as a batch failure on invalid command envelope (Zod failure) and does NOT dispatch the transition", async () => {
		const transitionAndPersist: TransitionAndPersist = jest.fn();

		const handler = initRenderCrawlDlqHandler({
			settlePreviewAttempt: unusedSettle,
			transitionAndPersist,
			publishEvent: async () => {},
			logger: noopLogger,
			now: () => new Date(),
		});

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ "detail-type": "RenderCrawlCommand", detail: { invalid: true } }),
				attributes: attributes(3),
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:render-crawl-command-dlq",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("logs one structured ERROR line with the URL, receive count and messageId after the exhausted transition", async () => {
		const calls: unknown[][] = [];
		const transitionAndPersist: TransitionAndPersist = jest.fn(async () => {
			calls.push(["transition"]);
		});
		const logger: Logger = {
			...noopLogger,
			error: (...args) => {
				calls.push(args);
			},
		};
		const handler = initRenderCrawlDlqHandler({
			settlePreviewAttempt: unusedSettle,
			transitionAndPersist,
			publishEvent: async () => {},
			logger,
			now: () => new Date("2026-10-15T04:43:01.000Z"),
		});

		await handler(createSqsEvent({ url: "https://example-spa.test/app" }, 4), buildLambdaContext(), () => {});

		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual(["transition"]);
		expect(calls[1]).toEqual(["[RenderCrawlDlq] dead-lettered after 4 receives (messageId msg-1); marking crawl exhausted", { url: "https://example-spa.test/app" }]);
	});

	it("a throwing transition logs only the record-failed line", async () => {
		const calls: unknown[][] = [];
		const transitionAndPersist: TransitionAndPersist = jest.fn(async () => {
			throw new Error("ddb down");
		});
		const logger: Logger = {
			...noopLogger,
			error: (...args) => {
				calls.push(args);
			},
		};
		const handler = initRenderCrawlDlqHandler({
			settlePreviewAttempt: unusedSettle,
			transitionAndPersist,
			publishEvent: async () => {},
			logger,
			now: () => new Date("2026-10-15T04:43:01.000Z"),
		});

		const result = await handler(createSqsEvent({ url: "https://example-spa.test/app" }, 4), buildLambdaContext(), () => {});

		expect(calls.map((c) => c[0])).toEqual(["[RenderCrawlDlq] record failed"]);
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

describe("initRenderCrawlDlqHandler with stored candidates", () => {
	const wrapper = { id: "wrapper-candidate", tier: "tier-2" as const };

	function createHandler(publishEvent: PublishEvent = async () => {}) {
		const published: Array<{ detailType: string; detail: unknown }> = [];
		const logged: unknown[][] = [];
		const transitionAndPersist = jest.fn(async () => {});
		const handler = initRenderCrawlDlqHandler({
			settlePreviewAttempt: unusedSettle,
			transitionAndPersist,
			publishEvent: async (event, detail) => {
				await publishEvent(event, detail);
				published.push({ detailType: event.detailType, detail });
			},
			logger: { ...noopLogger, error: (...args) => { logged.push(args); } },
			now: () => new Date("2026-10-15T04:43:01.000Z"),
		});
		return { handler, published, logged, transitionAndPersist };
	}

	it("selects over the stored candidates with an exhausted-retries live attempt instead of marking the crawl exhausted", async () => {
		const { handler, published, logged, transitionAndPersist } = createHandler();

		const result = await handler(createSqsEvent({ url: "https://example-spa.test/post", userId: "user-1", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([{
			detailType: TierContentExtractedEvent.detailType,
			detail: {
				url: "https://example-spa.test/post",
				userId: "user-1",
				saveAttemptId: "attempt-1",
				candidates: [wrapper],
				liveAttempt: { outcome: "no-body", failureReason: { kind: "exhausted-retries", receiveCount: 1 } },
				extractedAt: "2026-10-15T04:43:01.000Z",
			},
		}]);
		expect(transitionAndPersist.mock.calls).toEqual([]);
		expect(logged.map((args) => args[0])).toEqual([
			"[RenderCrawlDlq] dead-lettered after 1 receives (messageId msg-1); selecting over stored candidates",
		]);
	});

	it("publishes the recrawl selection when the dead-lettered message is a recrawl", async () => {
		const { handler, published } = createHandler();

		await handler(createSqsEvent({ url: "https://example-spa.test/post", trigger: "recrawl", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(published.map((p) => p.detailType)).toEqual([RecrawlContentExtractedEvent.detailType]);
	});

	it("drains a dead letter published before the trigger field existed, comparing its stored candidates as a save", async () => {
		const { handler, published } = createHandler();

		const event = createSqsEvent({ url: "https://example-spa.test/post" }, 1);
		event.Records[0].body = JSON.stringify({ "detail-type": "RenderCrawlCommand", detail: { url: "https://example-spa.test/post", recrawl: true, candidates: [wrapper], saveAttemptId: "attempt-1", unsupportedReason: "javascript-required" } });

		const result = await handler(event, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published.map((p) => p.detailType)).toEqual([TierContentExtractedEvent.detailType]);
	});

	it("marks the crawl exhausted when the message carries an empty candidate list", async () => {
		const { handler, published, transitionAndPersist } = createHandler();

		await handler(createSqsEvent({ url: "https://example-spa.test/post", candidates: [] }, 2), buildLambdaContext(), () => {});

		expect(published).toEqual([]);
		expect(transitionAndPersist.mock.calls).toEqual([[markCrawlExhausted, {
			url: "https://example-spa.test/post",
			input: { reason: { kind: "exhausted-retries", receiveCount: 2 }, receiveCount: 2, saveAttemptId: "attempt-1" },
		}]]);
	});

	it("reports the record as a batch failure when the selection publish throws", async () => {
		const { handler } = createHandler(async () => {
			throw new Error("eventbridge down");
		});

		const result = await handler(createSqsEvent({ url: "https://example-spa.test/post", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

describe("a dead-lettered email link preview render", () => {
	const USER = UserIdSchema.parse("user-1");
	const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
	const ORDINAL = formatEmailLinkOrdinal(3);
	const ATTEMPT = "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11";
	const ids = { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT };
	const previewBody = (detail: Record<string, unknown>) => JSON.stringify({ "detail-type": "EmailLinkPreviewDeferredToRender", detail });

	async function setup() {
		const store = initInMemoryInboxEmailLink();
		await store.putLink({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			url: "https://link.mail.beehiiv.com/ss/c/tok_SECRET123/abc",
			resolvedUrl: undefined,
			status: "pending",
			title: undefined,
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: undefined,
			skipReason: undefined,
			anchorText: undefined,
		});
		await store.failPendingLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, failureReason: "crawl-failed" });
		await store.claimLinkPreviewAttempt({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			expectedGeneration: IMPORT_PREVIEW_GENERATION,
			expectedStatus: "failed",
			sweepId: LinkSweepIdSchema.parse("3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a"),
			attemptId: PreviewAttemptIdSchema.parse(ATTEMPT),
			claimedAt: "2026-11-29T10:00:00.000Z",
			leaseUntil: "2026-11-29T13:00:00.000Z",
			cooldownCutoff: "2026-11-29T09:00:00.000Z",
		});
		const published: Array<{ detailType: string; detail: unknown }> = [];
		const transitionAndPersist: TransitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = initRenderCrawlDlqHandler({
			transitionAndPersist,
			publishEvent: async () => {},
			logger: noopLogger,
			now: () => new Date(),
			settlePreviewAttempt: initSettlePreviewAttempt({
				settleLinkPreviewAttempt: store.settleLinkPreviewAttempt,
				publishEvent: async (event, detail) => {
					published.push({ detailType: event.detailType, detail });
				},
				now: () => new Date("2026-11-29T11:00:00.000Z"),
				logger: noopLogger,
			}),
		});
		const run = (body: string) => handler(buildSqsEvent([{ messageId: "m-1", body }]), buildLambdaContext(), () => {});
		return { store, published, transitionAndPersist, run };
	}

	it("settles the attempt as retries-exhausted at the dead-letter stage and touches no article", async () => {
		const { store, published, transitionAndPersist, run } = await setup();

		const result = await run(previewBody({ ...ids, fetchUrl: "https://publisher.example/story", unsupportedReason: "blocked" }));

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([
			{ detailType: "EmailLinkPreviewAttemptSettled", detail: { ...ids, stage: "dead-letter", outcome: "retries-exhausted" } },
		]);
		expect(transitionAndPersist).not.toHaveBeenCalled();
		const link = await store.getLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL });
		expect(link?.previewAttempt?.state).toBe("settled");
	});

	it("settles from the ids alone when the rest of the dead letter cannot be read", async () => {
		const { published, run } = await setup();

		const result = await run(previewBody({ ...ids, fetchUrl: 7 }));

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toHaveLength(1);
	});

	it("fails a dead letter whose ids cannot be read", async () => {
		const { published, run } = await setup();

		const result = await run(previewBody({ ...ids, attemptId: "not-a-uuid" }));

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-1" }] });
		expect(published).toEqual([]);
	});
});
