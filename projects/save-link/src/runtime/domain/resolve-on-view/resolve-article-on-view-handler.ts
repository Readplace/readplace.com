import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import {
	type LoadArticle,
	type TransitionAndPersist,
	markCrawlExhausted,
	markSummaryPending,
} from "@packages/domain/article-aggregate";
import { ResolveArticleOnViewCommand, TierContentExtractedEvent } from "@packages/infra-components";
import { isPrivateNetworkDestination } from "@packages/domain/article";
import { ClassifiedCrawlError, logRecordFailure } from "../save-link/save-link-work";
import type { RunCrawlFromTier1 } from "../save-link/run-crawl-from-tier1";
import { ArticleIdentityRetryableError, settlesArticleIdentityRefusals } from "../save-link/article-identity-policy";
import { SUBMIT_LINK_MAX_RECEIVE_COUNT } from "../submit-link/max-receive-count";

const logPrefix = "[ResolveOnView]";

export function initResolveArticleOnViewHandler(deps: {
	loadArticle: LoadArticle;
	transitionAndPersist: TransitionAndPersist;
	runCrawlFromTier1: RunCrawlFromTier1;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	return initSqsRecordHandler({
		definition: ResolveArticleOnViewCommand,
		logger,
		failure: {
			report: ({ record, error }) => {
				if (error instanceof ArticleIdentityRetryableError) {
					logger.warn(`${logPrefix} article identity not yet verifiable — retrying`, { url: error.url, cause: error.identityCause, messageId: record.messageId, receiveCount: record.receiveCount });
					return;
				}
				logRecordFailure({ logger, logPrefix, record, error });
			},
		},
		malformed: { policy: "retry" },
		handle: settlesArticleIdentityRefusals({ transitionAndPersist: deps.transitionAndPersist, logger, logPrefix, maxReceiveCount: SUBMIT_LINK_MAX_RECEIVE_COUNT }, async ({ url, saveAttemptId, axes, surface, userId }, record) => {
			logger.info(`${logPrefix} dispatched`, { url, surface, axes, saveAttemptId });

			const article = await deps.loadArticle(url);
			const pendingAxis = axes === "summary" ? article?.summary.kind : article?.crawl.kind;
			if (axes === "crawl-and-summary" && isPrivateNetworkDestination(url)) {
				assert(pendingAxis !== "pending", `${logPrefix} private destination still has a pending crawl — left for the dead-letter handler to settle`);
				logger.warn(JSON.stringify({
					level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "queued-command", surface, messageId: record.messageId,
				}));
				return;
			}
			if (pendingAxis !== "pending") {
				logger.info(`${logPrefix} row moved on — nothing to resolve`, { url, axes });
				return;
			}

			if (axes === "summary") {
				await deps.transitionAndPersist(markSummaryPending, { url, input: { now: deps.now().toISOString() } });
				return;
			}

			try {
				const extracted = await deps.runCrawlFromTier1({ url, saveAttemptId, recrawl: false, sourceOriginalUrl: undefined, userId });
				if (extracted === undefined) return;
				await deps.publishEvent(TierContentExtractedEvent, {
					url,
					saveAttemptId,
					...extracted,
					extractedAt: deps.now().toISOString(),
				});
				logger.info(`${logPrefix} emitted TierContentExtractedEvent`, { url });
			} catch (error) {
				if (!(error instanceof ClassifiedCrawlError)) throw error;
				logger.warn(`${logPrefix} crawl failed — terminalising in-process`, { url, error: String(error) });
				const receiveCount = record.receiveCount;
				await deps.transitionAndPersist(markCrawlExhausted, {
					url,
					input: { reason: error.crawlFailureReason, receiveCount, saveAttemptId },
				});
			}
		}),
	});
}
