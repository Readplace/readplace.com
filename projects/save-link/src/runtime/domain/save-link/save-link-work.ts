import { initCrawlFailureLogs } from "../crawl-article-state/log-crawl-failure";
import assert from "node:assert";
import type { CandidateId, SaveAttemptId } from "@packages/domain/article";
import type { CrawlFailureReason, CrawlUnsupportedReason, UserId } from "@packages/article-state-types";
import type { Logger } from "@packages/logger";
import {
	markCrawlFailed,
	markCrawlNotFound,
	markCrawlUnsupported,
	type TransitionAndPersist,
} from "@packages/domain/article-aggregate";
import type { MarkCrawlStage } from "../../domain/crawl-article-state/crawl-stage.types";
import type { UpdateFetchTimestamp } from "./update-fetch-timestamp-handler";
import type { CrawlTrigger, LogCrawlOutcome, LogParseError, StagedPdfReference } from "@packages/infra-components";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import { initEmitTier1FailureOutcome } from "../crawl-article-state/emit-tier-1-failure-outcome";
import type { PutTierSource } from "@packages/tier-source";
import type { DeferredUnsupportedKind, EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import type { CrawlAndFinalizeArticle } from "@packages/finalize-article";
import { CRAWL_FAILED_REASON, isDeferrableTransportFailure } from "./tier-1-transport-failure";
import { type AdoptCanonicalIdentity, isGatedTerminal } from "./adopt-canonical-identity";
import { crawlFailureReasonForFetchFailure } from "./crawl-failure-reason-for-fetch-failure";
import { terminalUnsupportedReason } from "./terminal-unsupported-reason";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { initCommitTierCandidate } from "../crawl-leg/commit-tier-candidate";
import { changedFetchTarget } from "./changed-fetch-target";
import { type DeferredPdf, http2StreamResetOf, type TransportLegFailure } from "@packages/crawl-article";
import type { StagePdfToS3 } from "../article-parser/pdf-page-ocr-invoker.types";

export type SaveLinkWorkResult =
	| { candidate: { id: CandidateId; tier: "tier-1" } }
	| { deferred: DeferredUnsupportedKind; finalUrl?: string; legs?: readonly TransportLegFailure[]; stagedPdf?: StagedPdfReference }
	| "tier-1-terminal";

export function deferredUnsupportedKind(reason: CrawlUnsupportedReason | undefined): DeferredUnsupportedKind {
	if (reason === undefined) return undefined;
	assert(reason.kind !== "content-too-large", "a terminal unsupported reason is never deferred");
	assert(reason.kind !== "awaiting-reader", "a terminal unsupported reason is never deferred");
	return reason.kind;
}

export type SaveLinkWorkOptions = {
	userId?: UserId;
	recrawl?: boolean;
	saveAttemptId: SaveAttemptId;
	deferUnsupported?: boolean;
};

export function saveCrawlTrigger(recrawl: boolean | undefined): CrawlTrigger {
	return recrawl ? "recrawl" : "save";
}

export class ClassifiedCrawlError extends Error {
	readonly url: string;
	readonly crawlFailureReason: CrawlFailureReason;
	constructor(params: { url: string; message: string; crawlFailureReason: CrawlFailureReason }) {
		super(params.message);
		this.url = params.url;
		this.crawlFailureReason = params.crawlFailureReason;
	}
}

class CrawlFailedError extends ClassifiedCrawlError {
	constructor(params: { url: string; crawlFailureReason: CrawlFailureReason }) {
		super({
			url: params.url,
			message: `crawl failed for ${params.url}: ${CRAWL_FAILED_REASON}`,
			crawlFailureReason: params.crawlFailureReason,
		});
		this.name = "CrawlFailedError";
	}
}

class CrawlParseFailedError extends ClassifiedCrawlError {
	constructor(params: { url: string; detail: string }) {
		super({
			url: params.url,
			message: `crawl failed for ${params.url}: ${params.detail}`,
			crawlFailureReason: { kind: "parse-error", detail: params.detail },
		});
		this.name = "CrawlParseFailedError";
	}
}

export function logHttp2StreamResetHandoff(params: {
	logger: Logger;
	logPrefix: string;
	url: string;
	saveAttemptId: SaveAttemptId;
	trigger: CrawlTrigger;
	legs: readonly TransportLegFailure[];
}): void {
	const { logger, logPrefix, ...fields } = params;
	logger.info(`${logPrefix} tier-1 handed off to browser render`, { ...fields, unsupportedReason: "http2-stream-reset" });
}

export function logRecordFailure(deps: {
	logger: Logger;
	logPrefix: string;
	record: { messageId: string };
	error: unknown;
}): void {
	const { logger, logPrefix, record, error } = deps;
	if (error instanceof CrawlFailedError) {
		logger.warn(`${logPrefix} tier-1 crawl failed`, {
			url: error.url,
			messageId: record.messageId,
		});
	} else {
		logger.error(`${logPrefix} record failed`, {
			messageId: record.messageId,
			error,
		});
	}
}

/* c8 ignore next -- V8 block coverage phantom on typed-parameter destructuring, see bcoe/c8#319 */
export function initSaveLinkWork(deps: {
	crawlAndFinalizeArticle: CrawlAndFinalizeArticle;
	emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported;
	putTierSource: PutTierSource;
	publishEvent: PublishEvent;
	updateFetchTimestamp: UpdateFetchTimestamp;
	transitionAndPersist: TransitionAndPersist;
	markCrawlStage: MarkCrawlStage;
	adoptCanonicalIdentity: AdoptCanonicalIdentity;
	isSiteRuleUrl: (url: string) => boolean;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
	logPrefix: string;
	resolveOriginalUrl: (url: string) => Promise<string>;
	stagePdf: StagePdfToS3;
}): { saveLinkWork: (url: string, options: SaveLinkWorkOptions) => Promise<SaveLinkWorkResult> } {
	const {
		crawlAndFinalizeArticle,
		emitSimpleCrawlUnsupported,
		updateFetchTimestamp,
		transitionAndPersist,
		markCrawlStage,
		adoptCanonicalIdentity,
		now,
		logger,
		logCrawlOutcome,
		readTierSnapshot,
		logPrefix,
	} = deps;
	const { logArticleParseFailure } = initCrawlFailureLogs(deps);

	const commitTierCandidate = initCommitTierCandidate({ putTierSource: deps.putTierSource, publishEvent: deps.publishEvent });

	const { emitTier1FailureOutcome } = initEmitTier1FailureOutcome({
		readTierSnapshot,
		logCrawlOutcome,
		logger,
		logPrefix,
	});

	const observedFetchTarget = (params: { requestedUrl: string; finalUrl: string | undefined; options: SaveLinkWorkOptions }): string | undefined => {
		if (params.options.recrawl) return undefined;
		const target = changedFetchTarget(params);
		if (target === undefined) return undefined;
		return isGatedTerminal({ finalUrl: target, isSiteRuleUrl: deps.isSiteRuleUrl }) ? undefined : target;
	};

	const stageDeferredPdf = async (deferred: { pdf: DeferredPdf; finalUrl: string | undefined }): Promise<StagedPdfReference> => {
		const { key } = await deps.stagePdf(deferred.pdf.buffer);
		return { key, httpStatus: deferred.pdf.httpStatus, finalUrl: deferred.finalUrl, etag: deferred.pdf.etag, lastModified: deferred.pdf.lastModified };
	};

	const deferStreamReset = async (params: { url: string; finalUrl: string | undefined; options: SaveLinkWorkOptions; legs: readonly TransportLegFailure[] }): Promise<SaveLinkWorkResult> => {
		const { url, finalUrl, options, legs } = params;
		await markCrawlStage({ url, stage: "comprehensive-fetching" });
		if (!options.deferUnsupported) {
			await emitSimpleCrawlUnsupported({ url, unsupportedReason: "http2-stream-reset", userId: options.userId, trigger: saveCrawlTrigger(options.recrawl), saveAttemptId: options.saveAttemptId, finalUrl });
			logHttp2StreamResetHandoff({ logger, logPrefix, url, saveAttemptId: options.saveAttemptId, trigger: saveCrawlTrigger(options.recrawl), legs });
		}
		return { deferred: "http2-stream-reset", finalUrl, legs };
	};

	const deferBlocked = async (params: { url: string; finalUrl: string | undefined; options: SaveLinkWorkOptions; reason: string }): Promise<SaveLinkWorkResult> => {
		const { url, finalUrl, options, reason } = params;
		await markCrawlStage({ url, stage: "comprehensive-fetching" });
		if (!options.deferUnsupported) await emitSimpleCrawlUnsupported({ url, unsupportedReason: "blocked", userId: options.userId, trigger: saveCrawlTrigger(options.recrawl), saveAttemptId: options.saveAttemptId, finalUrl });
		logger.info(`${logPrefix} tier-1 deferred to render crawl`, { url, reason });
		return { deferred: "blocked", finalUrl };
	};

	const saveLinkWork = async (url: string, options: SaveLinkWorkOptions): Promise<SaveLinkWorkResult> => {
		const originalUrl = await deps.resolveOriginalUrl(url);
		const attemptId = options.saveAttemptId;
		const fetchedAt = now().toISOString();
		await markCrawlStage({ url, stage: "crawl-fetching" });
		const result = await crawlAndFinalizeArticle({ url: originalUrl, writeContext: { url, attemptId }, ...(options.deferUnsupported ? { retainResponseBody: true } : {}) });

		if (result.status === "unsupported") {
			const terminalReason = terminalUnsupportedReason(result.unsupportedReason);
			if (terminalReason !== undefined) {
				// Terminalise in-process rather than defer: the comprehensive Lambda
				// would re-fetch the same oversized body and OOM again.
				await emitTier1FailureOutcome({ url });
				if (!options.deferUnsupported) await transitionAndPersist(markCrawlUnsupported, { url, input: { reason: terminalReason, saveAttemptId: options.saveAttemptId } });
				logger.info(`${logPrefix} tier-1 unsupported terminal`, { url, reason: result.reason });
				return "tier-1-terminal";
			}
			/* The simple crawl bailed because the origin returned a non-html body.
			 * Defer to the comprehensive Lambda — it extracts and decides whether
			 * the content is a PDF (handle) or something else (mark unsupported).
			 * `comprehensive-fetching` is written before the emit so the reader's
			 * progress bar moves forward immediately. */
			const unsupportedReason = deferredUnsupportedKind(result.unsupportedReason);
			const finalUrl = observedFetchTarget({ requestedUrl: originalUrl, finalUrl: result.finalUrl, options });
			const staged = result.deferredPdf === undefined ? {} : { stagedPdf: await stageDeferredPdf({ pdf: result.deferredPdf, finalUrl: result.finalUrl }) };
			await markCrawlStage({ url, stage: "comprehensive-fetching" });
			if (!options.deferUnsupported) await emitSimpleCrawlUnsupported({ url, unsupportedReason, userId: options.userId, trigger: saveCrawlTrigger(options.recrawl), saveAttemptId: options.saveAttemptId, finalUrl, ...staged });
			logger.info(`${logPrefix} tier-1 deferred to comprehensive crawl`, {
				url,
				reason: result.reason,
				unsupportedReason,
			});
			return { deferred: unsupportedReason, finalUrl, ...staged };
		}

		if (result.status === "not-found") {
			await emitTier1FailureOutcome({ url });
			await transitionAndPersist(markCrawlNotFound, {
				url,
				input: { reason: { kind: "not-found", httpStatus: result.httpStatus }, saveAttemptId: options.saveAttemptId },
			});
			await adoptCanonicalIdentity({
				url,
				finalUrl: result.finalUrl,
				outcome: { kind: "crawl-failed" },
				recrawl: options.recrawl,
			});
			return "tier-1-terminal";
		}

		if (result.status === "blocked") {
			await adoptCanonicalIdentity({
				url,
				finalUrl: result.finalUrl,
				outcome: { kind: "crawl-failed" },
				recrawl: options.recrawl,
			});
			return deferBlocked({ url, finalUrl: observedFetchTarget({ requestedUrl: originalUrl, finalUrl: result.finalUrl, options }), options, reason: `HTTP ${result.httpStatus}` });
		}

		if (result.status === "failed") {
			if (isDeferrableTransportFailure(result)) {
				await adoptCanonicalIdentity({
					url,
					finalUrl: result.finalUrl,
					outcome: { kind: "crawl-failed" },
					recrawl: options.recrawl,
				});
				return deferBlocked({ url, finalUrl: observedFetchTarget({ requestedUrl: originalUrl, finalUrl: result.finalUrl, options }), options, reason: "transport failure" });
			}
			const streamReset = result.reason === CRAWL_FAILED_REASON ? http2StreamResetOf(result.cause) : undefined;
			if (streamReset !== undefined) {
				await adoptCanonicalIdentity({
					url,
					finalUrl: result.finalUrl,
					outcome: { kind: "crawl-failed" },
					recrawl: options.recrawl,
				});
				return deferStreamReset({ url, finalUrl: observedFetchTarget({ requestedUrl: originalUrl, finalUrl: result.finalUrl, options }), options, legs: streamReset.legs });
			}
			if (result.reason !== CRAWL_FAILED_REASON) {
				logArticleParseFailure({ url, reason: result.reason, saveAttemptId: options.saveAttemptId });
			}
			await emitTier1FailureOutcome({ url });
			await adoptCanonicalIdentity({
				url,
				finalUrl: result.finalUrl,
				outcome: { kind: "crawl-failed" },
				recrawl: options.recrawl,
			});
			if (result.reason === CRAWL_FAILED_REASON) {
				const crawlFailureReason = crawlFailureReasonForFetchFailure(result.failure);
				if (!options.deferUnsupported) await transitionAndPersist(markCrawlFailed, {
					url,
					input: { reason: crawlFailureReason, saveAttemptId: options.saveAttemptId },
				});
				throw new CrawlFailedError({ url, crawlFailureReason });
			}
			if (!options.deferUnsupported) await transitionAndPersist(markCrawlFailed, {
				url,
				input: { reason: { kind: "parse-error", detail: result.reason }, saveAttemptId: options.saveAttemptId },
			});
			throw new CrawlParseFailedError({ url, detail: result.reason });
		}

		if (result.status === "not-modified") {
			/* `not-modified` is only possible when the caller passed etag/lastModified
			 * — save-link-work always does a fresh fetch (no conditional headers),
			 * so the crawler can never short-circuit here. Stale-check is the path
			 * that handles `not-modified`. */
			throw new Error(`save-link-work received unexpected not-modified for ${url}`);
		}

		const liveFailed =
			result.parseFailure !== undefined ||
			(result.httpStatus !== undefined && (result.httpStatus < 200 || result.httpStatus >= 300));
		await adoptCanonicalIdentity({
			url,
			finalUrl: result.finalUrl,
			outcome: liveFailed ? { kind: "crawl-failed" } : { kind: "finalized", wordCount: result.article.metadata.wordCount },
			recrawl: options.recrawl,
		});
		const candidate = await commitTierCandidate({
			url,
			attemptId,
			originalUrl: await deps.resolveOriginalUrl(url),
			sourceUrl: result.finalUrl ?? originalUrl,
			fetchedAt,
			leg: { tier: "tier-1", kind: "live", httpStatus: result.httpStatus },
			metadata: result.article.metadata,
			html: result.article.html,
			evaluation: { hashed: result.evaluationHtml ?? result.article.html, stored: result.evaluationHtml },
			afterStore: async () => {
				await markCrawlStage({ url, stage: "crawl-content-uploaded" });
				if (!liveFailed) {
					await updateFetchTimestamp({
						url,
						contentFetchedAt: now().toISOString(),
						etag: result.etag,
						lastModified: result.lastModified,
						bodyHash: result.bodyHash,
					});
				}
			},
			crawlOutcome: { report: liveFailed ? "failed" : "success", readSnapshot: () => readTierSnapshot({ url }), logCrawlOutcome },
			announce: { event: "none" },
		});

		logger.info(`${logPrefix} tier-1 source written`, {
			url,
			imageUrl: result.article.metadata.imageUrl ?? null,
		});
		return { candidate };
	};

	return { saveLinkWork };
}
