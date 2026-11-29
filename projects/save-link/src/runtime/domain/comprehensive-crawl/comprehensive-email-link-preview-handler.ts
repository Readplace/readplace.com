import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import {
	type PreviewAttemptKey,
	type PreviewAttemptOutcome,
	type PreviewAttemptResult,
	verifiedPublisherDestination,
} from "@packages/domain/inbox";
import { type CrawlAndFinalizeResult, type FinalizeArticle, initCrawlAndFinalizeArticle } from "@packages/finalize-article";
import { EmailLinkPreviewDeferredToComprehensiveEvent } from "@packages/infra-components";
import { initSqsRecordHandler } from "@packages/infra-components/runtime";
import type { RunMeteredLeg } from "../metered-leg/run-metered-leg";
import { fetchedPreviewResult } from "../email-link-preview/fetched-preview-result";
import type { LoadPreviewAttempt } from "../email-link-preview/load-preview-attempt";
import { previewLedgerKey } from "../email-link-preview/preview-ledger-key";
import { refusedAsUnsafe } from "../email-link-preview/refused-as-unsafe";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import { CRAWL_FAILED_REASON } from "../save-link/tier-1-transport-failure";
import { type CrawlArticleWithPermit, refundsPaidCrawlSlot } from "./comprehensive-crawl-handler";
import type { ConsumePaidCrawlBudget, RefundPaidCrawlBudget } from "./paid-crawl-budget.types";
import { COMPREHENSIVE_CRAWL_TIMEOUTS } from "./timeouts";

const logPrefix = "[ComprehensiveEmailLinkPreview]";

function unavailable(outcome: Exclude<PreviewAttemptOutcome, "resolved">): PreviewAttemptResult {
	return { kind: "unavailable", outcome };
}

function failedPreviewResult(params: { linkUrl: string; fetchUrl: string; reason: string; cause: unknown; finalUrl: string | undefined }): PreviewAttemptResult {
	const { linkUrl, fetchUrl, reason, cause, finalUrl } = params;
	if (refusedAsUnsafe({ reason, cause })) return unavailable("prohibited");
	if (reason === CRAWL_FAILED_REASON) return unavailable("blocked");
	const destination = verifiedPublisherDestination({ url: linkUrl, finalUrl: finalUrl ?? fetchUrl });
	return destination === undefined ? unavailable("unreadable") : { kind: "resolved", destination, metadata: undefined };
}

function previewResultOf(params: { linkUrl: string; fetchUrl: string; crawled: CrawlAndFinalizeResult }): PreviewAttemptResult {
	const { linkUrl, fetchUrl, crawled } = params;
	assert(crawled.status !== "not-modified", "a preview crawl sends no previous body hash");
	if (crawled.status === "fetched") return fetchedPreviewResult({ linkUrl, fetchUrl, fetched: crawled });
	if (crawled.status === "failed") return failedPreviewResult({ linkUrl, fetchUrl, reason: crawled.reason, cause: crawled.cause, finalUrl: crawled.finalUrl });
	const outcomes = { blocked: "blocked", "not-found": "not-found", unsupported: "unreadable" } as const;
	return unavailable(outcomes[crawled.status]);
}

function outcomeOf(result: PreviewAttemptResult): PreviewAttemptOutcome {
	return result.kind === "resolved" ? "resolved" : result.outcome;
}

function attemptFields(attempt: PreviewAttemptKey) {
	return {
		receivedAtMessageId: attempt.receivedAtMessageId,
		ordinal: attempt.ordinal,
		generation: attempt.generation,
		attemptId: attempt.attemptId,
	};
}

export function initComprehensiveEmailLinkPreviewHandler(deps: {
	loadPreviewAttempt: LoadPreviewAttempt;
	settlePreviewAttempt: SettlePreviewAttempt;
	runMeteredLeg: RunMeteredLeg;
	consumePaidCrawlBudget: ConsumePaidCrawlBudget;
	refundPaidCrawlBudget: RefundPaidCrawlBudget;
	crawlArticleWithPermit: CrawlArticleWithPermit;
	finalizeArticle: FinalizeArticle;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	return initSqsRecordHandler({
		definition: EmailLinkPreviewDeferredToComprehensiveEvent,
		logger,
		failure: { message: `${logPrefix} record failed` },
		malformed: { policy: "retry" },
		handle: async (detail, record) => {
			const loaded = await deps.loadPreviewAttempt(detail);
			if (loaded.kind === "stale") {
				logger.info(`${logPrefix} attempt no longer current`, attemptFields(loaded.attempt));
				return;
			}
			const { link, attempt } = loaded;
			const fields = attemptFields(attempt);
			const settle = async (result: PreviewAttemptResult) => {
				const outcome = outcomeOf(result);
				await deps.settlePreviewAttempt({ attempt, stage: "comprehensive", result });
				logger.info(`${logPrefix} settled`, { ...fields, stage: "comprehensive", outcome });
				return outcome;
			};

			const leg = await deps.runMeteredLeg({
				url: previewLedgerKey(attempt.attemptId),
				leg: "comprehensive",
				inputs: [detail.fetchUrl, ""],
				claimId: record.messageId,
				claimTtlMs: COMPREHENSIVE_CRAWL_TIMEOUTS.sqsVisibilitySeconds * 1000,
				run: async (permit) => {
					const budget = await deps.consumePaidCrawlBudget({ messageId: record.messageId });
					if (!budget.allowed) {
						await settle(unavailable("budget-exhausted"));
						return { kind: "unsucceeded" };
					}
					const crawlAndFinalizeArticle = initCrawlAndFinalizeArticle({
						crawlArticle: async (params) => {
							const crawled = await deps.crawlArticleWithPermit({ ...params, permit });
							if (refundsPaidCrawlSlot({ budget, status: crawled.status })) {
								await deps.refundPaidCrawlBudget().catch((error: unknown) => {
									logger.warn(`${logPrefix} paid-crawl budget refund failed`, { ...fields, error: String(error) });
								});
							}
							return crawled;
						},
						finalizeArticle: deps.finalizeArticle,
					});
					const crawled = await crawlAndFinalizeArticle({ url: detail.fetchUrl });
					const outcome = await settle(previewResultOf({ linkUrl: link.url, fetchUrl: detail.fetchUrl, crawled }));
					return { kind: "succeeded", outcome };
				},
			});
			if (leg.kind === "ran" || leg.kind === "ran-unsucceeded") return;
			logger.info(`${logPrefix} leg not run`, { ...fields, stage: "comprehensive", leg: leg.kind });
		},
	});
}
