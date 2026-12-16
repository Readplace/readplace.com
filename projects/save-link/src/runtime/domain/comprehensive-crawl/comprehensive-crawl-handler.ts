import { initCrawlFailureLogs } from "../crawl-article-state/log-crawl-failure";
import { CandidateIdSchema, type SaveAttemptId } from "@packages/domain/article";
import { z } from "zod";
import type { PaidLegPermit } from "@packages/provider-contracts/metered-leg-ledger";
import type { RunMeteredLeg } from "../metered-leg/run-metered-leg";
import { COMPREHENSIVE_CRAWL_TIMEOUTS } from "./timeouts";
import type { UserId } from "@packages/domain/user";
import assert from "node:assert";
import type { PrepareArticleIdentity, VerifyWrapperSource } from "@packages/save-article";
import { initCrawlAndFinalizeArticle } from "@packages/finalize-article";
import { initCrawlArchiveCapture } from "../save-link/crawl-archive-capture";
import type { CandidateReference } from "../select-content/list-available-tier-sources";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import type { ChargeOcrPages, CrawlArticle, PrefetchedPdf } from "@packages/crawl-article";
import type { MarkOcrPagesHeld } from "@packages/provider-contracts";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import {
	markCrawlAwaitingReader,
	markCrawlExhausted,
	markCrawlNotFound,
	markCrawlUnsupported,
} from "@packages/domain/article-aggregate";
import { crawlFailureReasonForFetchFailure } from "../save-link/crawl-failure-reason-for-fetch-failure";
import { ComprehensiveCrawlCommand, type CrawlTrigger } from "@packages/infra-components";
import type { MarkCrawlProgress, MarkCrawlStage } from "../crawl-article-state/crawl-stage.types";
import type {
	ConsumePaidCrawlBudget,
	RefundPaidCrawlBudget,
} from "./paid-crawl-budget.types";
import { initProgressThrottle } from "../crawl-article-state/init-progress-throttle";
import type { PutTierSource } from "@packages/tier-source";
import type { UpdateFetchTimestamp } from "../save-link/update-fetch-timestamp-handler";
import type { LogCrawlOutcome, LogParseError } from "@packages/infra-components";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import { type CrawlTermination, initCommitDeferredCrawl } from "../crawl-article-state/commit-deferred-crawl";
import type { FinalizeArticle } from "@packages/finalize-article";
import type { AdoptCanonicalIdentity } from "../save-link/adopt-canonical-identity";
import type { DownloadStagedPdf } from "../pdf-page-ocr/pdf-page-ocr-handler.types";
import type { SavePdfImageFor } from "../save-link/save-pdf-image";
import { settlesArticleIdentityRefusals, verifiedArticleIdentity } from "../save-link/article-identity-policy";
import { CRAWL_COMMAND_MAX_RECEIVE_COUNT } from "../save-link/max-receive-count";

export type CrawlArticleWithPermit = (
	params: Parameters<CrawlArticle>[0] & { permit: PaidLegPermit },
) => ReturnType<CrawlArticle>;

const REFUNDED_CRAWL_STATUSES: ReadonlySet<Awaited<ReturnType<CrawlArticle>>["status"]> = new Set([
	"not-modified",
	"pdf-awaiting-saver",
	"over-ocr-quota",
]);

export function refundsPaidCrawlSlot(params: {
	budget: { consumed: boolean };
	status: Awaited<ReturnType<CrawlArticle>>["status"];
}): boolean {
	return params.budget.consumed && REFUNDED_CRAWL_STATUSES.has(params.status);
}

const RecordedComprehensiveCandidate = z.object({ id: CandidateIdSchema, tier: z.literal("tier-1") });

const chargeNoAccountForAnOperatorRecrawl: ChargeOcrPages = async () => ({ allowed: true });

/* c8 ignore next -- V8 block coverage phantom on typed-parameter destructuring, see bcoe/c8#319 */
export function initComprehensiveCrawlHandler(deps: {
	resolveOriginalUrl: (url: string) => Promise<string>;
	prepareArticleIdentity: PrepareArticleIdentity;
	verifyWrapperSource: VerifyWrapperSource;
	crawlArticleWithPermit: CrawlArticleWithPermit;
	downloadStagedPdf: DownloadStagedPdf;
	savePdfImageFor: SavePdfImageFor;
	chargeOcrPagesFor: (params: { userId: UserId; claimId: string }) => ChargeOcrPages;
	markOcrPagesHeld: MarkOcrPagesHeld;
	runMeteredLeg: RunMeteredLeg;
	finalizeArticle: FinalizeArticle;
	putTierSource: PutTierSource;
	updateFetchTimestamp: UpdateFetchTimestamp;
	transitionAndPersist: TransitionAndPersist;
	markCrawlStage: MarkCrawlStage;
	markCrawlProgress: MarkCrawlProgress;
	consumePaidCrawlBudget: ConsumePaidCrawlBudget;
	refundPaidCrawlBudget: RefundPaidCrawlBudget;
	adoptCanonicalIdentity: AdoptCanonicalIdentity;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
	progressIntervalMs?: number;
}): Handler<SQSEvent, SQSBatchResponse> {
	const {
		crawlArticleWithPermit,
		chargeOcrPagesFor,
		markOcrPagesHeld,
		runMeteredLeg,
		finalizeArticle,
		putTierSource,
		updateFetchTimestamp,
		transitionAndPersist,
		markCrawlStage,
		markCrawlProgress,
		consumePaidCrawlBudget,
		refundPaidCrawlBudget,
		adoptCanonicalIdentity,
		publishEvent,
		now,
		logger,
		logParseError,
		logCrawlOutcome,
		readTierSnapshot,
		downloadStagedPdf,
		progressIntervalMs = 1500,
	} = deps;
	const { logTerminalUnsupported } = initCrawlFailureLogs(deps);

	const logPrefix = "[ComprehensiveCrawlCommand]";
	const crawlArchiveCapture = (permit: PaidLegPermit) => initCrawlArchiveCapture({
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle: (params) => crawlArticleWithPermit({ ...params, permit }), finalizeArticle }),
		putTierSource,
		readTierSnapshot,
		logCrawlOutcome,
		publishEvent,
		logger,
		now,
		verifyWrapperSource: deps.verifyWrapperSource,
	});

	const {
		commitFetchedBody,
		resolveUnreadable,
		resolveBudgetExhausted,
		resolveBlocked,
		publishArchiveComparison,
		emitTier1FailureOutcome,
	} = initCommitDeferredCrawl({
		resolveOriginalUrl: deps.resolveOriginalUrl,
		finalizeArticle,
		putTierSource,
		updateFetchTimestamp,
		transitionAndPersist,
		markCrawlStage,
		adoptCanonicalIdentity,
		publishEvent,
		now,
		logger,
		logParseError,
		logCrawlOutcome,
		readTierSnapshot,
		logPrefix,
	});

	const resolveCrawlResult = async (
		crawlResult: Awaited<ReturnType<CrawlArticle>>,
		ctx: {
			url: string;
			originalUrl: string;
			trigger: CrawlTrigger;
			userId?: UserId;
			previousBodyHash?: string;
			saveAttemptId: SaveAttemptId;
			candidates?: CandidateReference[];
			receiveCount: number;
		},
	): Promise<CrawlTermination | { via: "deferred-to-event"; candidate: CandidateReference }> => {
		const { url, previousBodyHash } = ctx;
		const compareCandidates = (candidates: CandidateReference[]) =>
			publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates });
		if (crawlResult.status === "over-ocr-quota") {
			assert(ctx.userId, `${logPrefix} an OCR page charge needs a saver`);
			const hold = { pages: crawlResult.pages, pagesLeft: crawlResult.pagesLeft, retryAt: crawlResult.retryAt };
			await markOcrPagesHeld({ userId: ctx.userId, url, hold });
			logger.info(`${logPrefix} ocr_page_quota_held`, {
				url,
				saveAttemptId: ctx.saveAttemptId,
				pages: hold.pages,
				pagesLeft: hold.pagesLeft,
				retryAt: hold.retryAt.toISOString(),
			});
			if (ctx.candidates !== undefined) return compareCandidates(ctx.candidates);
			if (ctx.trigger !== "refresh") {
				await transitionAndPersist(markCrawlAwaitingReader, {
					url,
					input: { deferredLeg: "comprehensive", saveAttemptId: ctx.saveAttemptId, withdrawal: "unless-published" },
				});
			}
			return { via: "committed-in-process" };
		}
		if (crawlResult.status === "pdf-awaiting-saver") {
			if (ctx.candidates !== undefined) return compareCandidates(ctx.candidates);
			if (ctx.trigger !== "refresh") {
				await transitionAndPersist(markCrawlAwaitingReader, {
					url,
					input: { deferredLeg: "comprehensive", saveAttemptId: ctx.saveAttemptId, withdrawal: "unless-published" },
				});
			}
			logger.info(`${logPrefix} PDF awaits a saver before OCR`, { url });
			return { via: "committed-in-process" };
		}
		if (ctx.candidates !== undefined && crawlResult.status !== "fetched") {
			return compareCandidates(ctx.candidates);
		}
		switch (crawlResult.status) {
			case "unsupported": {
				// Comprehensive saw the body and confirmed it cannot be extracted
				// (non-PDF body, PDF too large, OCR returned nothing, …). Flip the
				// row terminal here — no further dispatch.
				logTerminalUnsupported({ url, reason: crawlResult.reason, saveAttemptId: ctx.saveAttemptId }, "crawl-unsupported");
				await emitTier1FailureOutcome({ url });
				await transitionAndPersist(markCrawlUnsupported, {
					url,
					input: {
						reason: crawlResult.unsupportedReason ?? { kind: "non-html-content", contentType: crawlResult.reason },
						saveAttemptId: ctx.saveAttemptId,
					},
				});
				logger.info(`${logPrefix} crawl unsupported — terminal`, { url });
				return { via: "committed-in-process" };
			}
			case "not-modified": {
				/* Pre-parse byte gate fired — the body is byte-identical to the
				 * stored hash, so the canonical row (content + terminal crawl
				 * status) from the prior successful crawl still holds; only the
				 * freshness timestamp needs bumping. A non-terminal status here is
				 * owned by a concurrent save / recrawl that terminalises it
				 * independently. */
				await updateFetchTimestamp({
					url,
					contentFetchedAt: now().toISOString(),
					bodyHash: previousBodyHash,
				});
				logger.info(`${logPrefix} crawl not-modified — pre-parse byte gate fired`, { url });
				return { via: "already-terminal" };
			}
			case "failed": {
				logParseError({ url, reason: "crawl-failed" });
				await emitTier1FailureOutcome({ url });
				await transitionAndPersist(markCrawlExhausted, {
					url,
					input: {
						reason: crawlFailureReasonForFetchFailure(crawlResult.failure),
						receiveCount: ctx.receiveCount,
						saveAttemptId: ctx.saveAttemptId,
					},
				});
				return { via: "committed-in-process" };
			}
			case "blocked":
				return resolveBlocked({ url, httpStatus: crawlResult.httpStatus, saveAttemptId: ctx.saveAttemptId });
			case "not-found": {
				await emitTier1FailureOutcome({ url });
				await transitionAndPersist(markCrawlNotFound, {
					url,
					input: { reason: { kind: "not-found", httpStatus: crawlResult.httpStatus }, saveAttemptId: ctx.saveAttemptId },
				});
				return { via: "committed-in-process" };
			}
			case "fetched": {
				const committed = await commitFetchedBody(crawlResult, ctx);
				if (committed.via === "unreadable") {
					await resolveUnreadable({ url, detail: committed.reason, saveAttemptId: ctx.saveAttemptId });
					throw new Error(`crawl failed for ${url}: ${committed.reason}`);
				}
				return committed;
			}
		}
	};

	const downloadPrefetchedPdf = async (
		stagedPdf: NonNullable<z.infer<typeof ComprehensiveCrawlCommand.detailSchema>["stagedPdf"]>,
		url: string,
	): Promise<PrefetchedPdf> => {
		const { key, ...received } = stagedPdf;
		const buffer = await downloadStagedPdf({ key });
		logger.info(`${logPrefix} reusing the PDF the render tier fetched`, { url, key, bytes: buffer.byteLength });
		return { buffer, ...received };
	};

	return initSqsRecordHandler({
		definition: ComprehensiveCrawlCommand,
		logger,
		failure: { message: `${logPrefix} record failed` },
		malformed: { policy: "retry" },
		handle: settlesArticleIdentityRefusals({ transitionAndPersist, logger, logPrefix, maxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT }, async (detail, record) => {
			const { url, userId, trigger, previousBodyHash, saveAttemptId } = detail;
			const identity = verifiedArticleIdentity({ url, identity: await deps.prepareArticleIdentity(url) });
			const candidates = detail.candidates;

			logger.info(`${logPrefix} processing`, { url, trigger });

			const ctx = {
				url,
				originalUrl: identity.originalUrl,
				saveAttemptId,
				candidates,
				trigger,
				userId,
				previousBodyHash,
				receiveCount: record.receiveCount,
			};
			const leg = await runMeteredLeg({
				url,
				leg: "comprehensive",
				inputs: [identity.originalUrl, previousBodyHash ?? ""],
				claimId: record.messageId,
				claimTtlMs: COMPREHENSIVE_CRAWL_TIMEOUTS.sqsVisibilitySeconds * 1000,
				run: async (permit) => {
					let runCandidates = candidates;
					if (runCandidates === undefined && trigger !== "refresh" && identity.contentSourceUrl !== undefined) {
						const capture = await crawlArchiveCapture(permit)({
							url,
							captureUrl: identity.contentSourceUrl,
							sourceOriginalUrl: identity.sourceOriginalUrl,
							saveAttemptId,
						});
						runCandidates = capture === undefined ? [] : [capture];
					}
					/* Consume one spend slot, keyed on the message so the gate is safe to
					 * run on every receive: the provider claims a per-message marker in
					 * the same transaction as the counter increment, so a redelivery of an
					 * already-counted message re-checks the gate but adds nothing to the
					 * counter (one persistently-failing crawl can't drain the window
					 * through retries). A consume that errors — rather than denies —
					 * rethrows so the gate re-runs next receive (fail closed) instead of
					 * slipping past an exhausted budget. */
					const budget = await consumePaidCrawlBudget({ messageId: record.messageId });
					if (!budget.allowed) {
						logger.warn(`${logPrefix} paid-crawl budget exhausted — failing crawl gracefully`, { url });
						await resolveBudgetExhausted({ url, trigger, userId, saveAttemptId, candidates: runCandidates });
						return { kind: "unsucceeded" };
					}

					/*
					 * Server commits three coarse stages for the comprehensive path —
					 * `comprehensive-fetching` (written by the dispatcher in save-link-work
					 * before this Lambda is even invoked), `comprehensive-extracting`
					 * (Tesseract fan-out), and `comprehensive-cleaning` (LLM cleanup +
					 * diff review). The extractor signals the active stage on each
					 * onProgress call; we latch a stage write whenever the value
					 * changes. Falling back to `comprehensive-extracting` when the
					 * extractor omits a stage preserves the prior behaviour for any
					 * provider that hasn't been updated. Per-part progress
					 * (partCurrent/partTotal) is routed through a throttle so the OCR
					 * fan-out's chunk-completion firehose collapses to ~1 DDB write per
					 * `progressIntervalMs`, matching the UI's 3 s poll cadence.
					 */
					let latchedStage: "comprehensive-extracting" | "comprehensive-cleaning" | undefined;
					const progressThrottle = initProgressThrottle({
						markCrawlProgress,
						intervalMs: progressIntervalMs,
						now: () => Date.now(),
						logger,
					});
					const prefetchedPdf = detail.stagedPdf === undefined ? undefined : await downloadPrefetchedPdf(detail.stagedPdf, url);
					const crawlResult = await crawlArticleWithPermit({
						permit,
						url: identity.originalUrl,
						previousBodyHash,
						savePdfImage: deps.savePdfImageFor({ url, attemptId: saveAttemptId }),
						...(prefetchedPdf !== undefined ? { prefetchedPdf } : {}),
						chargeOcrPages: userId !== undefined
							? chargeOcrPagesFor({ userId, claimId: record.messageId })
							: trigger === "recrawl" ? chargeNoAccountForAnOperatorRecrawl : undefined,
						...(runCandidates !== undefined ? { retainResponseBody: true } : {}),
						onProgress: ({ partIndex, partCount, stage }) => {
							const effectiveStage = stage ?? "comprehensive-extracting";
							if (effectiveStage !== latchedStage) {
								latchedStage = effectiveStage;
								markCrawlStage({ url, stage: effectiveStage }).catch((error: unknown) => {
									logger.warn(`${logPrefix} ${effectiveStage} stage write failed`, {
										url,
										error: String(error),
									});
								});
							}
							progressThrottle.report({ url, partCurrent: partIndex, partTotal: partCount });
						},
					});
					await progressThrottle.flush({ url });

					/* The pre-parse byte gate fired: a not-modified crawl did no OCR/LLM
					 * work, so the slot it reserved before crawlArticle goes back to the
					 * window rather than starve a genuinely-expensive crawl. Refund only a
					 * freshly-consumed slot — never an idempotent re-consume on redelivery,
					 * whose slot was already accounted on the first receive; best-effort,
					 * since a failed refund merely leaves the window slightly over-counted,
					 * which fails safe toward under-spending. */
					if (refundsPaidCrawlSlot({ budget, status: crawlResult.status })) {
						await refundPaidCrawlBudget().catch((error: unknown) => {
							logger.warn(`${logPrefix} paid-crawl budget refund failed`, {
								url,
								error: String(error),
							});
						});
					}

					const termination = await resolveCrawlResult(crawlResult, { ...ctx, candidates: runCandidates });
					return "candidate" in termination
						? { kind: "succeeded", outcome: JSON.stringify(termination.candidate) }
						: { kind: "unsucceeded" };
				},
			});
			if (leg.kind === "in-flight") logger.info(`${logPrefix} leg in flight under another message`, { url, leg: "comprehensive" });
			if (leg.kind === "deferred") {
				if (candidates !== undefined) await publishArchiveComparison({ ...ctx, recrawl: trigger === "recrawl", candidates });
				else if (trigger !== "refresh")
					await transitionAndPersist(markCrawlAwaitingReader, {
						url,
						input: { deferredLeg: "comprehensive", saveAttemptId, withdrawal: "unless-published" },
					});
				logger.info(`${logPrefix} comprehensive leg deferred until a reader opens the article`, { url });
			}
			if (leg.kind === "settled" && trigger !== "refresh") {
				const recorded = RecordedComprehensiveCandidate.parse(JSON.parse(leg.outcome));
				await publishArchiveComparison({ ...ctx, recrawl: trigger === "recrawl", candidates: [...(candidates ?? []), recorded] });
			}
		}),
	});
}
