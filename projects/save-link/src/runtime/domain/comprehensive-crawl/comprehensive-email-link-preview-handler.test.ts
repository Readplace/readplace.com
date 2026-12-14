import assert from "node:assert/strict";
import type { CrawlArticle } from "@packages/crawl-article";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptIdSchema, type StoredInboxEmailLink } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { FinalizeArticle, FinalizeArticleResult } from "@packages/finalize-article";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import { noopLogger } from "@packages/logger";
import type { ClaimMeteredLeg } from "@packages/provider-contracts/metered-leg-ledger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initLoadPreviewAttempt, type LoadPreviewAttempt } from "../email-link-preview/load-preview-attempt";
import { previewLedgerKey } from "../email-link-preview/preview-ledger-key";
import { initSettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import { initRunMeteredLeg, type RunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initComprehensiveCrawlHandler } from "./comprehensive-crawl-handler";
import { initComprehensiveEmailLinkPreviewHandler } from "./comprehensive-email-link-preview-handler";
import type { ConsumePaidCrawlBudget } from "./paid-crawl-budget.types";

const USER = UserIdSchema.parse("user-1");
const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
const ORDINAL = formatEmailLinkOrdinal(3);
const ATTEMPT = "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11";
const SWEEP = LinkSweepIdSchema.parse("3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a");
const NOW = new Date("2026-11-29T10:01:00.000Z");
const TRACKER = "https://link.mail.beehiiv.com/ss/c/tok_SECRET123/abc";
const STORY = "https://publisher.example/story";
const METADATA = { title: "A story", siteName: "Publisher", excerpt: "What happened", wordCount: 400, estimatedReadTime: 2, imageUrl: "https://publisher.example/cover.png" };

const IDS = { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT };

type CrawlAnswer = Awaited<ReturnType<CrawlArticle>>;

const fetchedPage: CrawlAnswer = { status: "fetched", html: "<html><body><p>Story</p></body></html>", bodyHash: "a".repeat(64), httpStatus: 200 };
const okFinalize: FinalizeArticle = async () => ({ ok: true, article: { html: "<p>Story</p>", metadata: METADATA } });

function deferredBody(fetchUrl: string): string {
	return JSON.stringify({ "detail-type": "EmailLinkPreviewDeferredToComprehensive", detail: { ...IDS, fetchUrl } });
}

async function setup(options: {
	fetchUrl?: string;
	claim?: boolean;
	crawl?: CrawlAnswer | Error;
	finalize?: FinalizeArticleResult;
	budget?: Awaited<ReturnType<ConsumePaidCrawlBudget>>;
	refund?: () => Promise<void>;
	runMeteredLeg?: RunMeteredLeg;
	loadPreviewAttempt?: (load: LoadPreviewAttempt) => LoadPreviewAttempt;
}) {
	const store = initInMemoryInboxEmailLink();
	await store.putLink({
		userId: USER,
		receivedAtMessageId: MESSAGE,
		ordinal: ORDINAL,
		url: TRACKER,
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
	if (options.claim !== false) {
		await store.claimLinkPreviewAttempt({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			expectedGeneration: IMPORT_PREVIEW_GENERATION,
			expectedStatus: "failed",
			sweepId: SWEEP,
			attemptId: PreviewAttemptIdSchema.parse(ATTEMPT),
			claimedAt: "2026-11-29T10:00:00.000Z",
			leaseUntil: "2026-11-29T13:00:00.000Z",
			cooldownCutoff: "2026-11-29T09:00:00.000Z",
		});
	}

	const lines: unknown[][] = [];
	const capture = (...args: unknown[]) => { lines.push(args); };
	const logger: Logger = { info: capture, warn: capture, error: capture, debug: capture };
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const publishEvent: PublishEvent = async (event, detail) => {
		published.push({ detailType: event.detailType, detail });
	};
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW });
	const ledgerKeys: string[] = [];
	const claimMeteredLeg: ClaimMeteredLeg = async (claim) => {
		ledgerKeys.push(claim.url);
		return ledger.claimMeteredLeg(claim);
	};
	const consumes: string[] = [];
	const crawls: Array<Parameters<CrawlArticle>[0]> = [];
	let refunds = 0;
	const load = initLoadPreviewAttempt({ getLink: store.getLink });

	const handler = initComprehensiveEmailLinkPreviewHandler({
		loadPreviewAttempt: options.loadPreviewAttempt === undefined ? load : options.loadPreviewAttempt(load),
		settlePreviewAttempt: initSettlePreviewAttempt({ settleLinkPreviewAttempt: store.settleLinkPreviewAttempt, publishEvent, now: () => NOW, logger }),
		runMeteredLeg: options.runMeteredLeg ?? initRunMeteredLeg({ ...ledger, claimMeteredLeg, logger, now: () => NOW }),
		consumePaidCrawlBudget: async ({ messageId }) => {
			consumes.push(messageId);
			return options.budget ?? { allowed: true, consumed: true };
		},
		refundPaidCrawlBudget: async () => {
			refunds += 1;
			if (options.refund !== undefined) await options.refund();
		},
		crawlArticleWithPermit: async ({ permit: _permit, ...params }) => {
			crawls.push(params);
			if (options.crawl instanceof Error) throw options.crawl;
			return options.crawl ?? fetchedPage;
		},
		finalizeArticle: async (input) => options.finalize ?? okFinalize(input),
		logger,
	});

	const runAs = (messageId: string) => handler(buildSqsEvent([{ messageId, body: deferredBody(options.fetchUrl ?? STORY) }]), buildLambdaContext(), () => {});
	const readLink = async (): Promise<StoredInboxEmailLink> => {
		const link = await store.getLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL });
		assert(link, "the link row exists");
		return link;
	};
	const settled = () => published.filter((event) => event.detailType === "EmailLinkPreviewAttemptSettled").map((event) => event.detail);
	return { runAs, readLink, settled, lines, published, ledgerKeys, consumes, crawls, refunds: () => refunds };
}

function settledDetail(outcome: string) {
	return { ...IDS, stage: "comprehensive", outcome };
}

describe("initComprehensiveEmailLinkPreviewHandler", () => {
	it("acks a stale attempt without consuming budget or crawling", async () => {
		const run = await setup({ claim: false });

		const result = await run.runAs("m-1");

		assert.deepEqual(result, { batchItemFailures: [] });
		assert.deepEqual(run.consumes, []);
		assert.deepEqual(run.crawls, []);
		assert.deepEqual(run.settled(), []);
		assert.equal(run.lines[0]?.[0], "[ComprehensiveEmailLinkPreview] attempt no longer current");
	});

	it.each([
		{
			name: "a fetched page settles resolved with the verified publisher destination and metadata",
			crawl: { ...fetchedPage, finalUrl: "https://publisher.example/story?ref=amp" },
			outcome: "resolved",
			resolvedUrl: "https://publisher.example/story?ref=amp",
			title: "A story",
		},
		{
			name: "a target that stays blocked settles blocked and keeps the original link",
			crawl: { status: "blocked", httpStatus: 403 },
			outcome: "blocked",
			resolvedUrl: undefined,
			title: undefined,
		},
		{
			name: "a target whose every transport leg fails settles blocked",
			crawl: { status: "failed", decision: undefined },
			outcome: "blocked",
			resolvedUrl: undefined,
			title: undefined,
		},
		{
			name: "a target refused at connect time as a blocked address settles prohibited",
			crawl: { status: "failed", decision: undefined, cause: Object.assign(new Error("Refusing to connect"), { code: "EBLOCKEDADDRESS" }) },
			outcome: "prohibited",
			resolvedUrl: undefined,
			title: undefined,
		},
		{
			name: "a gone page settles not-found",
			crawl: { status: "not-found", httpStatus: 410 },
			outcome: "not-found",
			resolvedUrl: undefined,
			title: undefined,
		},
		{
			name: "an unextractable body settles unreadable",
			crawl: { status: "unsupported", reason: "image/png" },
			outcome: "unreadable",
			resolvedUrl: undefined,
			title: undefined,
		},
	] satisfies Array<{ name: string; crawl: CrawlAnswer; outcome: string; resolvedUrl: string | undefined; title: string | undefined }>)(
		"$name",
		async ({ crawl, outcome, resolvedUrl, title }) => {
			const run = await setup({ crawl });

			const result = await run.runAs("m-1");

			assert.deepEqual(result, { batchItemFailures: [] });
			assert.deepEqual(run.settled(), [settledDetail(outcome)]);
			const link = await run.readLink();
			assert.equal(link.url, TRACKER);
			assert.equal(link.resolvedUrl, resolvedUrl);
			assert.equal(link.title, title);
			assert.equal(link.previewAttempt?.state, "settled");
			assert.equal(link.previewAttempt?.outcome, outcome);
			assert.deepEqual(run.crawls.map((crawled) => crawled.url), [STORY]);
			assert.equal(run.crawls[0]?.chargeOcrPages, undefined);
		},
	);

	it.each([
		{ name: "a failed metadata parse stores the verified destination", finalUrl: "https://publisher.example/story?ref=amp", outcome: "resolved", resolvedUrl: "https://publisher.example/story?ref=amp" },
		{ name: "a failed metadata parse without a distinct destination falls back to the fetch target", finalUrl: undefined, outcome: "resolved", resolvedUrl: STORY },
	])("$name", async ({ finalUrl, outcome, resolvedUrl }) => {
		const run = await setup({ crawl: { ...fetchedPage, finalUrl }, finalize: { ok: false, reason: "no-readable-content" } });

		await run.runAs("m-1");

		assert.deepEqual(run.settled(), [settledDetail(outcome)]);
		const link = await run.readLink();
		assert.equal(link.resolvedUrl, resolvedUrl);
		assert.equal(link.title, undefined);
	});

	it("settles unreadable when a failed metadata parse has no verifiable destination", async () => {
		const run = await setup({ crawl: { ...fetchedPage, finalUrl: TRACKER }, finalize: { ok: false, reason: "no-readable-content" } });

		await run.runAs("m-1");

		assert.deepEqual(run.settled(), [settledDetail("unreadable")]);
		assert.equal((await run.readLink()).resolvedUrl, undefined);
	});

	it("settles prohibited without a crawl when the fetch target is refused as unsafe", async () => {
		const run = await setup({ fetchUrl: "http://127.0.0.1/admin" });

		await run.runAs("m-1");

		assert.deepEqual(run.crawls, []);
		assert.deepEqual(run.settled(), [settledDetail("prohibited")]);
	});

	it("settles budget-exhausted without a paid crawl when the budget denies", async () => {
		const run = await setup({ budget: { allowed: false } });

		const result = await run.runAs("m-1");

		assert.deepEqual(result, { batchItemFailures: [] });
		assert.deepEqual(run.consumes, ["m-1"]);
		assert.deepEqual(run.crawls, []);
		assert.deepEqual(run.settled(), [settledDetail("budget-exhausted")]);
	});

	it.each([
		{ name: "refunds a freshly consumed slot for a PDF that awaits a saver and settles unreadable", crawl: { status: "pdf-awaiting-saver" }, consumed: true, refunds: 1, outcome: "unreadable" },
		{ name: "refunds a freshly consumed slot for a held OCR quota", crawl: { status: "over-ocr-quota", pages: 3, pagesLeft: 0, retryAt: NOW }, consumed: true, refunds: 1, outcome: "unreadable" },
		{ name: "never refunds an idempotent re-consume", crawl: { status: "pdf-awaiting-saver" }, consumed: false, refunds: 0, outcome: "unreadable" },
		{ name: "never refunds a fetched page", crawl: fetchedPage, consumed: true, refunds: 0, outcome: "resolved" },
	] satisfies Array<{ name: string; crawl: CrawlAnswer; consumed: boolean; refunds: number; outcome: string }>)("$name", async ({ crawl, consumed, refunds, outcome }) => {
		const run = await setup({ crawl, budget: { allowed: true, consumed } });

		await run.runAs("m-1");

		assert.equal(run.refunds(), refunds);
		assert.deepEqual(run.settled(), [settledDetail(outcome)]);
	});

	it("still settles when the refund fails, and logs the failure by ids", async () => {
		const run = await setup({ crawl: { status: "pdf-awaiting-saver" }, refund: async () => { throw new Error("ddb down"); } });

		const result = await run.runAs("m-1");

		assert.deepEqual(result, { batchItemFailures: [] });
		assert.deepEqual(run.settled(), [settledDetail("unreadable")]);
		assert.ok(run.lines.some(([message]) => message === "[ComprehensiveEmailLinkPreview] paid-crawl budget refund failed"));
	});

	it("acks a redelivery whose ledger leg is already settled, consuming the budget exactly once", async () => {
		const run = await setup({
			loadPreviewAttempt: (load) => {
				let first: ReturnType<LoadPreviewAttempt> | undefined;
				return (ids) => {
					first ??= load(ids);
					return first;
				};
			},
		});

		await run.runAs("m-1");
		const replay = await run.runAs("m-2");

		assert.deepEqual(replay, { batchItemFailures: [] });
		assert.deepEqual(run.consumes, ["m-1"]);
		assert.equal(run.crawls.length, 1);
		assert.deepEqual(run.settled(), [settledDetail("resolved")]);
		assert.ok(run.lines.some(([message, fields]) => message === "[ComprehensiveEmailLinkPreview] leg not run" && JSON.stringify(fields).includes('"leg":"settled"')));
	});

	it.each([{ leg: "in-flight" }, { leg: "deferred" }] as const)("acks a leg that is $leg without consuming budget", async ({ leg }) => {
		const run = await setup({ runMeteredLeg: async () => ({ kind: leg }) });

		const result = await run.runAs("m-1");

		assert.deepEqual(result, { batchItemFailures: [] });
		assert.deepEqual(run.consumes, []);
		assert.deepEqual(run.settled(), []);
		assert.equal((await run.readLink()).previewAttempt?.state, "in-flight");
	});

	it("fails the record on a retryable crawl error and leaves the attempt in flight", async () => {
		const run = await setup({ crawl: new Error("socket hang up") });

		const result = await run.runAs("m-1");

		assert.deepEqual(result, { batchItemFailures: [{ itemIdentifier: "m-1" }] });
		assert.deepEqual(run.settled(), []);
		assert.equal((await run.readLink()).previewAttempt?.state, "in-flight");
	});

	it("keys the ledger on the attempt and never exposes the tracking token", async () => {
		const run = await setup({});

		await run.runAs("m-1");

		assert.equal((await run.readLink()).url, TRACKER);
		assert.deepEqual(run.ledgerKeys, [previewLedgerKey(PreviewAttemptIdSchema.parse(ATTEMPT))]);
		const exposed = JSON.stringify({ lines: run.lines, published: run.published, crawls: run.crawls, ledgerKeys: run.ledgerKeys });
		assert.equal(exposed.includes("tok_SECRET123"), false);
	});
});

describe("comprehensive crawl policy parity", () => {
	type Answers = { crawl: CrawlAnswer; budget: Awaited<ReturnType<ConsumePaidCrawlBudget>> };
	type Observed = { consumes: number; crawls: Array<{ url: string; charged: boolean }>; refunds: number };

	async function articlePolicy(answers: Answers): Promise<Observed> {
		const observed: Observed = { consumes: 0, crawls: [], refunds: 0 };
		const handler = initComprehensiveCrawlHandler({
			resolveOriginalUrl: async (url) => url,
			prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
			verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
			crawlArticleWithPermit: async ({ permit: _permit, ...params }) => {
				observed.crawls.push({ url: params.url, charged: params.chargeOcrPages !== undefined });
				return answers.crawl;
			},
			downloadStagedPdf: jest.fn().mockRejectedValue(new Error("this test stages no PDF")),
			savePdfImageFor: jest.fn(),
			chargeOcrPagesFor: () => async () => ({ allowed: true }),
			markOcrPagesHeld: async () => {},
			runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW }), logger: noopLogger, now: () => NOW }),
			finalizeArticle: okFinalize,
			putTierSource: jest.fn().mockResolvedValue(undefined),
			updateFetchTimestamp: async () => {},
			transitionAndPersist: async () => {},
			markCrawlStage: async () => {},
			markCrawlProgress: async () => {},
			consumePaidCrawlBudget: async () => {
				observed.consumes += 1;
				return answers.budget;
			},
			refundPaidCrawlBudget: async () => {
				observed.refunds += 1;
			},
			adoptCanonicalIdentity: async () => {},
			publishEvent: async () => {},
			now: () => NOW,
			logger: noopLogger,
			logParseError: () => {},
			logCrawlOutcome: () => {},
			readTierSnapshot: async () => ({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
		});
		const body = JSON.stringify({ "detail-type": "ComprehensiveCrawlCommand", detail: { url: STORY, saveAttemptId: "attempt-1", trigger: "save" } });
		await handler(buildSqsEvent([{ messageId: "m-1", body }]), buildLambdaContext(), () => {});
		return observed;
	}

	async function previewPolicy(answers: Answers): Promise<Observed> {
		const run = await setup({ crawl: answers.crawl, budget: answers.budget });
		await run.runAs("m-1");
		return {
			consumes: run.consumes.length,
			crawls: run.crawls.map((crawled) => ({ url: crawled.url, charged: crawled.chargeOcrPages !== undefined })),
			refunds: run.refunds(),
		};
	}

	it.each([
		{ name: "a fetched page", crawl: fetchedPage, budget: { allowed: true, consumed: true } },
		{ name: "a PDF awaiting a saver with a fresh slot", crawl: { status: "pdf-awaiting-saver" }, budget: { allowed: true, consumed: true } },
		{ name: "a PDF awaiting a saver on a re-consume", crawl: { status: "pdf-awaiting-saver" }, budget: { allowed: true, consumed: false } },
		{ name: "a denied budget", crawl: fetchedPage, budget: { allowed: false } },
	] satisfies Array<{ name: string } & Answers>)("consumes, crawls, refunds and denies alike for $name", async (answers) => {
		const article = await articlePolicy(answers);
		const preview = await previewPolicy(answers);

		assert.deepEqual(preview, article);
	});
});
