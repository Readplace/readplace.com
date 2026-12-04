import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import {
	type Article,
	type LoadArticle,
	type TransitionAndPersist,
	markCrawlExhausted,
	markSummaryPending,
	ownedResolutionOnViewClaim,
	settleIgnoredPrivateClaim,
} from "@packages/domain/article-aggregate";
import { validateSaveableUrl } from "@packages/domain/article";
import { ResolveArticleOnViewCommand, TierContentExtractedEvent } from "@packages/infra-components";
import { ClassifiedCrawlError, logRecordFailure } from "../save-link/save-link-work";
import type { RunCrawlFromTier1 } from "../save-link/run-crawl-from-tier1";

const logPrefix = "[ResolveOnView]";

export class PrivateClaimUnresolvedError extends Error {
	constructor(params: { url: string; reason: "ownership-uncertain" | "still-pending" }) {
		super(`${logPrefix} private crawl claim left unresolved (${params.reason}) for ${params.url}`);
		this.name = "PrivateClaimUnresolvedError";
	}
}

function isPrivateDestination(url: string): boolean {
	const verdict = validateSaveableUrl(url);
	return verdict.status === "ERROR" && verdict.error.code === "private_network";
}

export function initResolveArticleOnViewHandler(deps: {
	loadArticle: LoadArticle;
	transitionAndPersist: TransitionAndPersist;
	runCrawlFromTier1: RunCrawlFromTier1;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	const ignorePrivateCrawl = async (params: { url: string; article: Article | undefined }): Promise<"absent" | "settled" | "claim-settled"> => {
		const { url, article } = params;
		if (article === undefined) return "absent";
		if (article.crawl.kind !== "pending") return "settled";
		const claimedAt = ownedResolutionOnViewClaim(article);
		if (claimedAt === undefined) throw new PrivateClaimUnresolvedError({ url, reason: "ownership-uncertain" });
		await deps.transitionAndPersist(settleIgnoredPrivateClaim, { url, input: { claimedAt } });
		const after = await deps.loadArticle(url);
		if (after?.crawl.kind === "pending") throw new PrivateClaimUnresolvedError({ url, reason: "still-pending" });
		return "claim-settled";
	};

	return initSqsRecordHandler({
		definition: ResolveArticleOnViewCommand,
		logger,
		failure: { report: ({ record, error }) => logRecordFailure({ logger, logPrefix, record, error }) },
		malformed: { policy: "retry" },
		handle: async ({ url, saveAttemptId, axes, surface, userId }, record) => {
			logger.info(`${logPrefix} dispatched`, { url, surface, axes });

			const article = await deps.loadArticle(url);
			if (axes === "crawl-and-summary" && isPrivateDestination(url)) {
				const row = await ignorePrivateCrawl({ url, article });
				logger.warn(JSON.stringify({
					level: "WARN",
					message: `${logPrefix} private crawl ignored`,
					event: "private-crawl-ignored",
					reason: "private_network",
					stage: "queued-command",
					surface,
					messageId: record.messageId,
					row,
				}));
				return;
			}
			const pendingAxis = axes === "summary" ? article?.summary.kind : article?.crawl.kind;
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
		},
	});
}
