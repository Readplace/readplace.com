import { noopLogger } from "@packages/logger";
import type { Article } from "@packages/domain/article-aggregate";
import { markCrawlExhausted, markSummaryExhausted } from "@packages/domain/article-aggregate";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import { initSettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import { initSubmitLinkDlqHandler } from "./submit-link-dlq-handler";

const POST_URL = "https://example.com/post";

function commandBody(detail: Record<string, unknown>): string {
	return JSON.stringify({ "detail-type": "SubmitLinkCommand", detail });
}

function resolutionBody(url: string): string {
	return JSON.stringify({
		"detail-type": "ResolveArticleOnViewCommand",
		detail: { url, saveAttemptId: "attempt-1", axes: "crawl-and-summary", surface: "reader" },
	});
}

const PENDING = { kind: "pending", pendingSince: "2026-11-05T09:00:00.000Z" } as const;

function storedArticle(axes: { crawl: Article["crawl"]; summary: Article["summary"] }): Article {
	return {
		url: POST_URL,
		metadata: { title: "Title", siteName: "example.com", excerpt: "x", wordCount: 10 },
		freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
		estimatedReadTime: 1,
		crawl: axes.crawl,
		summary: axes.summary,
		summaryAutoHeal: { attempts: 0 },
	};
}

function createHandler(
	publishEvent = async () => {},
	stored?: Article,
	settlePreviewAttempt: SettlePreviewAttempt = async () => "settled",
): {
	published: Array<{ detailType: string; detail: unknown }>;
	transitions: Array<{ transition: unknown; params: unknown }>;
	run: (bodies: string[]) => ReturnType<ReturnType<typeof initSubmitLinkDlqHandler>>;
} {
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const transitions: Array<{ transition: unknown; params: unknown }> = [];
	const handler = initSubmitLinkDlqHandler({
		exhaustBookmark: async ({ attemptId }) => attemptId === "retained",
		settlePreviewAttempt,
		publishEvent: async (event, detail) => {
			await publishEvent();
			published.push({ detailType: event.detailType, detail });
		},
		loadArticle: async (url) => (url === POST_URL ? stored : undefined),
		transitionAndPersist: async (transition, params) => {
			transitions.push({ transition, params });
		},
		logger: noopLogger,
	});
	const run = (bodies: string[]) =>
		handler(
			buildSqsEvent(bodies.map((body, index) => ({ messageId: `m-${index}`, body }))),
			buildLambdaContext(),
			() => {},
		);
	return { published, transitions, run };
}

describe("submitLinkDlqHandler", () => {
	it("terminalises a retained bookmark and ignores a delayed dead letter after resolution", async () => {
		const { published, run } = createHandler();
		const result = await run([
			commandBody({ url: POST_URL, userId: "user-1", saveAttemptId: "retained" }),
			commandBody({ url: POST_URL, userId: "user-1", saveAttemptId: "deleted", bookmarkCommitted: true }),
			commandBody({ url: POST_URL, userId: "user-1", saveAttemptId: "legacy" }),
		]);
		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toHaveLength(1);
	});

	it("publishes the save failure with the dead-lettered url and its receive count", async () => {
		const { published, run } = createHandler();

		const result = await run([commandBody({ url: POST_URL, userId: "user-1" })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([
			{
				detailType: "LinkQueueFailed",
				detail: {
					url: POST_URL,
					userId: "user-1",
					reason: "accept-retries-exhausted",
					receiveCount: 1,
				},
			},
		]);
	});

	it("publishes nothing for an anonymous command, which has no read model to correct", async () => {
		const { published, run } = createHandler();

		const result = await run([commandBody({ url: POST_URL })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([]);
	});

	it("fails a malformed record so its visibility is restored and the alarm can fire", async () => {
		const { published, run } = createHandler();

		const result = await run(["not json"]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(published).toEqual([]);
	});

	it("fails the record when publishing throws", async () => {
		const { run } = createHandler(async () => {
			throw new Error("event bus unavailable");
		});

		const result = await run([commandBody({ url: POST_URL, userId: "user-1" })]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
	});

	it("fails a pending crawl with exhausted retries and acks the resolution", async () => {
		const { transitions, run } = createHandler(undefined, storedArticle({ crawl: PENDING, summary: PENDING }));

		const result = await run([resolutionBody(POST_URL)]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{
			transition: markCrawlExhausted,
			params: { url: POST_URL, input: { reason: { kind: "exhausted-retries", receiveCount: 1 }, receiveCount: 1, saveAttemptId: "attempt-1" } },
		}]);
	});

	it("fails a pending summary with exhausted retries when the crawl already settled", async () => {
		const { transitions, run } = createHandler(undefined, storedArticle({ crawl: { kind: "ready" }, summary: PENDING }));

		const result = await run([resolutionBody(POST_URL)]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{
			transition: markSummaryExhausted,
			params: { url: POST_URL, input: { reason: { kind: "exhausted-retries", receiveCount: 1 }, receiveCount: 1 } },
		}]);
	});

	it("marks nothing and acks a resolution whose row moved on or is gone", async () => {
		const { transitions, run } = createHandler(undefined, storedArticle({ crawl: { kind: "ready" }, summary: { kind: "skipped" } }));

		const result = await run([resolutionBody(POST_URL), resolutionBody("https://example.com/gone")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([]);
	});

	it("fails a resolution whose detail cannot be read", async () => {
		const { transitions, run } = createHandler();

		const result = await run([JSON.stringify({ "detail-type": "ResolveArticleOnViewCommand", detail: {} })]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(transitions).toEqual([]);
	});

	describe("a dead-lettered email link preview attempt", () => {
		const USER = UserIdSchema.parse("user-1");
		const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
		const ORDINAL = formatEmailLinkOrdinal(3);
		const ATTEMPT = "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11";
		const attemptBody = (detail: Record<string, unknown>) =>
			JSON.stringify({ "detail-type": "EmailLinkPreviewAttemptClaimed", detail });
		const ids = { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT };

		async function claimedStore() {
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
			return store;
		}

		function handlerOver(store: ReturnType<typeof initInMemoryInboxEmailLink>) {
			const settledEvents: Array<{ detailType: string; detail: unknown }> = [];
			const settle = initSettlePreviewAttempt({
				settleLinkPreviewAttempt: store.settleLinkPreviewAttempt,
				publishEvent: async (event, detail) => {
					settledEvents.push({ detailType: event.detailType, detail });
				},
				now: () => new Date("2026-11-29T11:00:00.000Z"),
				logger: noopLogger,
			});
			return { settledEvents, ...createHandler(async () => {}, undefined, settle) };
		}

		it("settles the attempt as retries-exhausted at the dead-letter stage", async () => {
			const store = await claimedStore();
			const { settledEvents, run } = handlerOver(store);

			const result = await run([attemptBody(ids)]);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(settledEvents).toEqual([
				{ detailType: "EmailLinkPreviewAttemptSettled", detail: { ...ids, stage: "dead-letter", outcome: "retries-exhausted" } },
			]);
			const link = await store.getLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL });
			expect(link?.previewAttempt).toEqual(expect.objectContaining({ state: "settled", outcome: "retries-exhausted" }));
		});

		it("acks without publishing when a newer attempt superseded the dead letter", async () => {
			const store = await claimedStore();
			const { settledEvents, run } = handlerOver(store);

			const result = await run([attemptBody({ ...ids, generation: 2 })]);

			expect(result).toEqual({ batchItemFailures: [] });
			expect(settledEvents).toEqual([]);
		});

		it("fails a dead letter whose ids cannot be read", async () => {
			const store = await claimedStore();
			const { settledEvents, run } = handlerOver(store);

			const result = await run([attemptBody({ ...ids, attemptId: "not-a-uuid" })]);

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
			expect(settledEvents).toEqual([]);
		});
	});
});
