import { noopLogger } from "@packages/logger";
import { CandidateIdSchema, SaveAttemptIdSchema } from "@packages/domain/article";
import {
	initTransitionAndPersist,
	type Article,
	type ArticleStore,
	type Effect,
} from "@packages/domain/article-aggregate";
import type {
	CrawlAndFinalizeArticle,
	CrawlAndFinalizeResult,
} from "@packages/finalize-article";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initRecrawlLinkInitiatedHandler } from "./save-link/recrawl-link-initiated-handler";
import { initRecrawlLinkInitiatedDlqHandler } from "./crawl-article-state/recrawl-link-initiated-dlq-handler";
import type { EmitSimpleCrawlUnsupported } from "../dep-bundles/events";

const URL = "https://example.com/article";
const NOW = new Date("2026-12-01T00:00:00.000Z");
const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const NEWER_ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000002");

const PENDING_ATTEMPT = {
	attemptId: ATTEMPT,
	requestedAt: "2026-11-30T00:00:00.000Z",
	outcome: { kind: "pending" },
} as const;

const PUBLISHED: Article = {
	url: URL,
	metadata: {
		title: "A readable article",
		siteName: "example.com",
		excerpt: "An excerpt.",
		wordCount: 1236,
	},
	freshness: { contentFetchedAt: "2026-11-01T00:00:00.000Z", canonicalContentHash: "hash-of-1236-words" },
	estimatedReadTime: 6,
	crawl: { kind: "ready" },
	summary: { kind: "ready", summary: "The saved summary.", sourceContentHash: "hash-of-1236-words" },
	summaryAutoHeal: { attempts: 0 },
	contentSelection: {
		revision: 3,
		candidateId: CandidateIdSchema.parse("committed"),
		tier: "tier-1",
		contentLocation: "s3://content/committed.html",
	},
	operatorRecrawl: PENDING_ATTEMPT,
};

const AWAITING_FIRST_BODY: Article = {
	url: URL,
	metadata: {
		title: "",
		siteName: "example.com",
		excerpt: "",
		wordCount: 0,
	},
	freshness: { contentFetchedAt: "" },
	estimatedReadTime: 0,
	crawl: { kind: "pending", pendingSince: "2026-11-30T00:00:00.000Z" },
	summary: { kind: "pending", pendingSince: "2026-11-30T00:00:00.000Z" },
	summaryAutoHeal: { attempts: 0 },
	operatorRecrawl: PENDING_ATTEMPT,
};

function createSqsEvent(receiveCount: string): SQSEvent {
	const attributes: SQSRecordAttributes = {
		ApproximateReceiveCount: receiveCount,
		SentTimestamp: "1620000000000",
		SenderId: "TESTID",
		ApproximateFirstReceiveTimestamp: "1620000000001",
	};
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { url: URL, saveAttemptId: ATTEMPT, requester: { kind: "operator" } } }),
			attributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:RecrawlLinkInitiated",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const rejectingEmitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = async () => {
	throw new Error("emitSimpleCrawlUnsupported invoked unexpectedly");
};

function createWorld(params: { seed: Article; wrapStore?: (store: ReturnType<typeof initInMemoryArticleStore>) => ArticleStore }) {
	const memory = initInMemoryArticleStore();
	memory.seed(params.seed);
	const store = params.wrapStore === undefined ? memory : params.wrapStore(memory);
	const effects: Effect[] = [];
	const clock = { now: NOW };
	const { transitionAndPersist } = initTransitionAndPersist({
		store,
		dispatchEffect: async (effect) => {
			effects.push(effect);
		},
		logCrawlSettled: () => {},
		now: () => clock.now,
	});
	return { memory, store, effects, clock, transitionAndPersist };
}

type HandlerDeps = Parameters<typeof initRecrawlLinkInitiatedHandler>[0];

function createHandler(world: ReturnType<typeof createWorld>, overrides: Partial<HandlerDeps>) {
	return initRecrawlLinkInitiatedHandler({
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		resolveOriginalUrl: async (url) => url,
		crawlAndFinalizeArticle: async () => {
			throw new Error("crawlAndFinalizeArticle not stubbed");
		},
		emitSimpleCrawlUnsupported: rejectingEmitSimpleCrawlUnsupported,
		stagePdf: async () => { throw new Error("stagePdf invoked unexpectedly"); },
		putTierSource: jest.fn().mockResolvedValue(undefined),
		updateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		transitionAndPersist: world.transitionAndPersist,
		markCrawlStage: jest.fn().mockResolvedValue(undefined),
		adoptCanonicalIdentity: jest.fn().mockResolvedValue(undefined),
		isSiteRuleUrl: () => false,
		publishEvent: initRecordingPublishEvent().publishEvent,
		now: () => world.clock.now,
		logger: noopLogger,
		logParseError: jest.fn(),
		logCrawlOutcome: jest.fn(),
		readTierSnapshot: jest.fn().mockResolvedValue({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
		findContentSourceUrl: async () => undefined,
		...overrides,
	});
}

function originAnswering(result: CrawlAndFinalizeResult): CrawlAndFinalizeArticle {
	return async () => result;
}

function notFound(httpStatus: 404 | 410): CrawlAndFinalizeArticle {
	return originAnswering({ status: "not-found", httpStatus });
}

async function deliver(world: ReturnType<typeof createWorld>, overrides: Partial<HandlerDeps>) {
	const handler = createHandler(world, overrides);
	return handler(createSqsEvent("1"), buildLambdaContext(), () => {});
}

async function deadLetter(world: ReturnType<typeof createWorld>) {
	const handler = initRecrawlLinkInitiatedDlqHandler({ transitionAndPersist: world.transitionAndPersist, logger: noopLogger });
	return handler(createSqsEvent("4"), buildLambdaContext(), () => {});
}

async function loadRow(world: ReturnType<typeof createWorld>): Promise<Article | undefined> {
	return world.memory.load(URL);
}

describe("an operator recrawl never hides a readable article", () => {
	it.each([404, 410] as const)("keeps a published article readable when the origin answers %i, and records the failure on the attempt", async (httpStatus) => {
		const world = createWorld({ seed: PUBLISHED });

		const result = await deliver(world, { crawlAndFinalizeArticle: notFound(httpStatus) });

		const row = await loadRow(world);
		expect(result).toEqual({ batchItemFailures: [] });
		expect(row?.crawl).toEqual(PUBLISHED.crawl);
		expect(row?.summary).toEqual(PUBLISHED.summary);
		expect(row?.freshness).toEqual(PUBLISHED.freshness);
		expect(row?.contentSelection).toEqual(PUBLISHED.contentSelection);
		expect(row?.operatorRecrawl).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: { kind: "not-found", httpStatus }, settledAt: NOW.toISOString() },
		});
		expect(world.effects).toEqual([]);
	});

	it("keeps a published article readable when the origin's fetch fails outright, and publishes no crawl failure", async () => {
		const world = createWorld({ seed: PUBLISHED });

		const result = await deliver(world, {
			crawlAndFinalizeArticle: originAnswering({ status: "failed", decision: undefined, reason: "crawl-failed" }),
		});

		const row = await loadRow(world);
		expect(result).toEqual({ batchItemFailures: [] });
		expect(row?.crawl).toEqual(PUBLISHED.crawl);
		expect(row?.summary).toEqual(PUBLISHED.summary);
		expect(row?.freshness).toEqual(PUBLISHED.freshness);
		expect(row?.contentSelection).toEqual(PUBLISHED.contentSelection);
		expect(row?.operatorRecrawl).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: { kind: "fetch-failed" }, settledAt: NOW.toISOString() },
		});
		expect(world.effects).toEqual([]);
	});

	it("fails an article that has no readable body yet when the origin answers 404", async () => {
		const world = createWorld({ seed: AWAITING_FIRST_BODY });

		await deliver(world, { crawlAndFinalizeArticle: notFound(404) });

		const row = await loadRow(world);
		expect(row?.crawl).toEqual({ kind: "failed", reason: { kind: "not-found", httpStatus: 404 } });
		expect(row?.summary).toEqual({ kind: "skipped", reason: "crawl-failed" });
		expect(row?.operatorRecrawl).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: NOW.toISOString() },
		});
	});

	it("leaves the attempt in progress while a non-HTML body is handed to the comprehensive crawl", async () => {
		const world = createWorld({ seed: PUBLISHED });
		const emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = async () => {};

		await deliver(world, {
			crawlAndFinalizeArticle: originAnswering({
				status: "unsupported",
				reason: "non-html-content",
				unsupportedReason: { kind: "non-html-content", contentType: "application/pdf" },
			}),
			emitSimpleCrawlUnsupported,
		});

		expect(await loadRow(world)).toEqual(PUBLISHED);
		expect(world.effects).toEqual([]);
	});

	it("keeps a published article readable when the recrawl dead-letters, and records the exhausted attempt", async () => {
		const world = createWorld({ seed: PUBLISHED });

		await deadLetter(world);

		const row = await loadRow(world);
		expect(row?.crawl).toEqual(PUBLISHED.crawl);
		expect(row?.summary).toEqual(PUBLISHED.summary);
		expect(row?.freshness).toEqual(PUBLISHED.freshness);
		expect(row?.contentSelection).toEqual(PUBLISHED.contentSelection);
		expect(row?.operatorRecrawl).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 4 }, settledAt: NOW.toISOString() },
		});
		expect(world.effects).toEqual([]);
	});

	it("keeps the first settlement when the same failure is delivered twice", async () => {
		const world = createWorld({ seed: PUBLISHED });

		await deliver(world, { crawlAndFinalizeArticle: notFound(404) });
		world.clock.now = new Date("2026-12-01T01:00:00.000Z");
		await deliver(world, { crawlAndFinalizeArticle: notFound(404) });

		expect(await loadRow(world)).toEqual({
			...PUBLISHED,
			operatorRecrawl: {
				attemptId: ATTEMPT,
				requestedAt: "2026-11-30T00:00:00.000Z",
				outcome: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: "2026-12-01T00:00:00.000Z" },
			},
		});
		expect(world.effects).toEqual([]);
	});

	it("leaves a newer operator attempt untouched when an older attempt's failure arrives", async () => {
		const seed: Article = {
			...PUBLISHED,
			operatorRecrawl: { attemptId: NEWER_ATTEMPT, requestedAt: "2026-11-30T00:00:00.000Z", outcome: { kind: "pending" } },
		};
		const world = createWorld({ seed });

		await deliver(world, { crawlAndFinalizeArticle: notFound(404) });

		expect(await loadRow(world)).toEqual(seed);
	});

	it("keeps a commit that lands while a dead letter is being decided, and decides again on the committed row", async () => {
		const committed: Article = {
			...AWAITING_FIRST_BODY,
			crawl: { kind: "ready" },
			contentSelection: {
				revision: 1,
				candidateId: CandidateIdSchema.parse("newer"),
				tier: "tier-1",
				contentLocation: "s3://content/newer.html",
			},
			freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: "newer-hash" },
			summary: { kind: "pending", pendingSince: NOW.toISOString() },
		};
		const loads = { count: 0 };
		const world = createWorld({
			seed: AWAITING_FIRST_BODY,
			wrapStore: (memory) => ({
				...memory,
				load: async (url) => {
					loads.count += 1;
					const loaded = await memory.load(url);
					if (loads.count === 1) memory.seed(committed);
					return loaded;
				},
			}),
		});

		await deadLetter(world);

		const row = await loadRow(world);
		expect(row?.crawl).toEqual({ kind: "ready" });
		expect(row?.contentSelection).toEqual(committed.contentSelection);
		expect(row?.freshness).toEqual(committed.freshness);
		expect(row?.summary).toEqual(committed.summary);
		expect(row?.operatorRecrawl).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 4 }, settledAt: NOW.toISOString() },
		});
		expect(world.effects).toEqual([]);
		expect(loads.count).toBe(2);
	});

	it("leaves a purged article as it was when the origin answers 404", async () => {
		const seed: Article = { ...PUBLISHED, purgedAt: "2026-11-15T00:00:00.000Z" };
		const world = createWorld({ seed });

		await deliver(world, { crawlAndFinalizeArticle: notFound(404) });

		expect(await loadRow(world)).toEqual(seed);
	});
});
