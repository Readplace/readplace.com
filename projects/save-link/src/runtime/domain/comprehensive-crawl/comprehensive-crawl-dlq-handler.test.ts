import { noopLogger, type Logger } from "@packages/logger";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import { type CrawlTrigger, RecrawlContentExtractedEvent, TierContentExtractedEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { initComprehensiveCrawlDlqHandler } from "./comprehensive-crawl-dlq-handler";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { formatEmailLinkOrdinal } from "@packages/domain/inbox";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";

const settleNoPreviewAttempt: SettlePreviewAttempt = async () => "settled";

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
			body: JSON.stringify({ "detail-type": "ComprehensiveCrawlCommand", detail: { trigger: "save", ...detail, saveAttemptId: "attempt-1" } }),
			attributes: attributes(receiveCount),
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:comprehensive-crawl-command-dlq",
			awsRegion: "ap-southeast-2",
		}],
	};
}

describe("initComprehensiveCrawlDlqHandler", () => {
	it("dispatches the markCrawlExhausted transition with the URL, reason, and receiveCount from the DLQ record", async () => {
		const transitionAndPersist: TransitionAndPersist = jest
			.fn()
			.mockResolvedValue(undefined);

		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: settleNoPreviewAttempt,
			transitionAndPersist,
			publishEvent: async () => {},
			logger: noopLogger,
			now: () => new Date(),
		});

		await handler(
			createSqsEvent({ url: "https://example.com/scan.pdf", userId: "user-1" }, 4),
			buildLambdaContext(),
			() => {},
		);

		expect(transitionAndPersist).toHaveBeenCalledTimes(1);
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: "https://example.com/scan.pdf",
			input: {
				reason: { kind: "exhausted-retries", receiveCount: 4 },
				receiveCount: 4,
				saveAttemptId: "attempt-1",
			},
		});
	});

	it("reports the record as a batch failure on invalid command envelope (Zod failure) and does NOT dispatch the transition", async () => {
		const transitionAndPersist: TransitionAndPersist = jest.fn();

		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: settleNoPreviewAttempt,
			transitionAndPersist,
			publishEvent: async () => {},
			logger: noopLogger,
			now: () => new Date(),
		});

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ "detail-type": "ComprehensiveCrawlCommand", detail: { invalid: true } }),
				attributes: attributes(3),
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:comprehensive-crawl-command-dlq",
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
		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: settleNoPreviewAttempt,
			transitionAndPersist,
			publishEvent: async () => {},
			logger,
			now: () => new Date("2026-10-15T04:43:01.000Z"),
		});

		await handler(createSqsEvent({ url: "https://example.com/failed" }, 4), buildLambdaContext(), () => {});

		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual(["transition"]);
		expect(calls[1]).toEqual(["[ComprehensiveCrawlDlq] dead-lettered after 4 receives (messageId msg-1); marking crawl exhausted", { url: "https://example.com/failed" }]);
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
		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: settleNoPreviewAttempt,
			transitionAndPersist,
			publishEvent: async () => {},
			logger,
			now: () => new Date("2026-10-15T04:43:01.000Z"),
		});

		const result = await handler(createSqsEvent({ url: "https://example.com/failed" }, 4), buildLambdaContext(), () => {});

		expect(calls.map((c) => c[0])).toEqual(["[ComprehensiveCrawlDlq] record failed"]);
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

describe("initComprehensiveCrawlDlqHandler with stored candidates", () => {
	const wrapper = { id: "wrapper-candidate", tier: "tier-2" as const };

	function createHandler(publishEvent: PublishEvent = async () => {}) {
		const published: Array<{ detailType: string; detail: unknown }> = [];
		const logged: unknown[][] = [];
		const transitionAndPersist = jest.fn(async () => {});
		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: settleNoPreviewAttempt,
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

		const result = await handler(createSqsEvent({ url: "https://example.com/scan.pdf", userId: "user-1", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([{
			detailType: TierContentExtractedEvent.detailType,
			detail: {
				url: "https://example.com/scan.pdf",
				userId: "user-1",
				saveAttemptId: "attempt-1",
				candidates: [wrapper],
				liveAttempt: { outcome: "no-body", failureReason: { kind: "exhausted-retries", receiveCount: 1 } },
				extractedAt: "2026-10-15T04:43:01.000Z",
			},
		}]);
		expect(transitionAndPersist.mock.calls).toEqual([]);
		expect(logged.map((args) => args[0])).toEqual([
			"[ComprehensiveCrawlDlq] dead-lettered after 1 receives (messageId msg-1); selecting over stored candidates",
		]);
	});

	it("publishes the recrawl selection when the dead-lettered message is a recrawl", async () => {
		const { handler, published } = createHandler();

		await handler(createSqsEvent({ url: "https://example.com/scan.pdf", trigger: "recrawl", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(published.map((p) => p.detailType)).toEqual([RecrawlContentExtractedEvent.detailType]);
	});

	it("drains a dead letter published before the trigger field existed, comparing its stored candidates as a save", async () => {
		const { handler, published } = createHandler();

		const event = createSqsEvent({ url: "https://example.com/scan.pdf" }, 1);
		event.Records[0].body = JSON.stringify({ "detail-type": "ComprehensiveCrawlCommand", detail: { url: "https://example.com/scan.pdf", recrawl: true, candidates: [wrapper], saveAttemptId: "attempt-1" } });

		const result = await handler(event, buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published.map((p) => p.detailType)).toEqual([TierContentExtractedEvent.detailType]);
	});

	it("marks the crawl exhausted when the message carries an empty candidate list", async () => {
		const { handler, published, transitionAndPersist } = createHandler();

		await handler(createSqsEvent({ url: "https://example.com/scan.pdf", candidates: [] }, 2), buildLambdaContext(), () => {});

		expect(published).toEqual([]);
		expect(transitionAndPersist.mock.calls).toEqual([[markCrawlExhausted, {
			url: "https://example.com/scan.pdf",
			input: { reason: { kind: "exhausted-retries", receiveCount: 2 }, receiveCount: 2, saveAttemptId: "attempt-1" },
		}]]);
	});

	it("reports the record as a batch failure when the selection publish throws", async () => {
		const { handler } = createHandler(async () => {
			throw new Error("eventbridge down");
		});

		const result = await handler(createSqsEvent({ url: "https://example.com/scan.pdf", candidates: [wrapper] }, 1), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

describe("initComprehensiveCrawlDlqHandler for an email-link preview", () => {
	const ids = {
		userId: "user-1",
		receivedAtMessageId: "2026-11-29T10:00:00.000Z#msg-1",
		ordinal: formatEmailLinkOrdinal(3),
		generation: 2,
		attemptId: "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11",
	};

	function createPreviewHandler() {
		const settles: Array<Parameters<SettlePreviewAttempt>[0]> = [];
		const logged: unknown[][] = [];
		const transitionAndPersist = jest.fn(async () => {});
		const handler = initComprehensiveCrawlDlqHandler({
			settlePreviewAttempt: async (params) => {
				settles.push(params);
				return "settled";
			},
			transitionAndPersist,
			publishEvent: async () => {},
			logger: { ...noopLogger, error: (...args) => { logged.push(args); } },
			now: () => new Date("2026-11-29T10:00:00.000Z"),
		});
		return { handler, settles, logged, transitionAndPersist };
	}

	it("settles the attempt as retries-exhausted from its ids alone, without touching an article", async () => {
		const { handler, settles, logged, transitionAndPersist } = createPreviewHandler();
		const body = JSON.stringify({
			"detail-type": "EmailLinkPreviewDeferredToComprehensive",
			detail: { ...ids, fetchUrl: "https://publisher.example/story?tok_SECRET123" },
		});

		const result = await handler(buildSqsEvent([{ messageId: "m-1", body }]), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(settles).toEqual([{
			attempt: ids,
			stage: "dead-letter",
			result: { kind: "unavailable", outcome: "retries-exhausted" },
		}]);
		expect(transitionAndPersist.mock.calls).toEqual([]);
		expect(JSON.stringify(logged)).not.toContain("tok_SECRET123");
		expect(logged.map((args) => args[0])).toEqual(["[ComprehensiveCrawlDlq] email-link-preview dead-lettered after 1 receives"]);
	});

	it("fails the record when the ids do not parse", async () => {
		const { handler, settles } = createPreviewHandler();
		const body = JSON.stringify({ "detail-type": "EmailLinkPreviewDeferredToComprehensive", detail: { userId: "user-1" } });

		const result = await handler(buildSqsEvent([{ messageId: "m-1", body }]), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-1" }] });
		expect(settles).toEqual([]);
	});
});
