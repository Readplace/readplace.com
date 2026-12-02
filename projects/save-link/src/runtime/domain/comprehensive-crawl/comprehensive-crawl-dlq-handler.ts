import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { initHandleByDetailType, initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import { ComprehensiveCrawlCommand, EmailLinkPreviewDeferredToComprehensiveEvent } from "@packages/infra-components";
import type { Logger } from "@packages/logger";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import { initPublishArchiveComparison } from "../crawl-leg/publish-archive-comparison";
import { DeadLetteredDeferredCrawl } from "../crawl-leg/dead-lettered-deferred-crawl";
import { parsePreviewAttemptKey } from "../email-link-preview/load-preview-attempt";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";

interface ComprehensiveCrawlDlqHandlerDeps {
	transitionAndPersist: TransitionAndPersist;
	settlePreviewAttempt: SettlePreviewAttempt;
	publishEvent: PublishEvent;
	logger: Logger;
	now: () => Date;
}

const PreviewAttemptIds = {
	detailSchema: EmailLinkPreviewDeferredToComprehensiveEvent.detailSchema.pick({
		userId: true,
		receivedAtMessageId: true,
		ordinal: true,
		generation: true,
		attemptId: true,
	}),
};

function initPreviewAttemptDlqHandler(deps: {
	settlePreviewAttempt: SettlePreviewAttempt;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { settlePreviewAttempt, logger } = deps;

	return initSqsRecordHandler({
		definition: PreviewAttemptIds,
		logger,
		failure: { message: "[ComprehensiveCrawlDlq] email-link-preview record failed" },
		malformed: { policy: "retry" },
		handle: async (ids, { messageId, receiveCount }) => {
			const attempt = parsePreviewAttemptKey(ids);
			await settlePreviewAttempt({ attempt, stage: "dead-letter", result: { kind: "unavailable", outcome: "retries-exhausted" } });
			logger.error(`[ComprehensiveCrawlDlq] email-link-preview dead-lettered after ${receiveCount} receives`, {
				messageId,
				attemptId: attempt.attemptId,
			});
		},
	});
}

/* c8 ignore next -- V8 block coverage phantom on typed-parameter destructuring, see bcoe/c8#319 */
function initDeferredCrawlDlqHandler(
	deps: ComprehensiveCrawlDlqHandlerDeps,
): Handler<SQSEvent, SQSBatchResponse> {
	const { transitionAndPersist, logger, now } = deps;
	const publishArchiveComparison = initPublishArchiveComparison({ publishEvent: deps.publishEvent, now });

	return initSqsRecordHandler({
		definition: DeadLetteredDeferredCrawl,
		logger,
		failure: { message: "[ComprehensiveCrawlDlq] record failed" },
		malformed: { policy: "retry" },
		handle: async (command, { messageId, receiveCount }) => {
			if (command.candidates !== undefined && command.candidates.length > 0) {
				await publishArchiveComparison({
					url: command.url,
					userId: command.userId,
					recrawl: command.trigger === "recrawl",
					saveAttemptId: command.saveAttemptId,
					candidates: command.candidates,
					failureReason: { kind: "exhausted-retries", receiveCount },
				});
				logger.error(`[ComprehensiveCrawlDlq] dead-lettered after ${receiveCount} receives (messageId ${messageId}); selecting over stored candidates`, { url: command.url });
				return;
			}

			await transitionAndPersist(markCrawlExhausted, {
				url: command.url,
				input: {
					reason: { kind: "exhausted-retries", receiveCount } as const,
					receiveCount,
					saveAttemptId: command.saveAttemptId,
				},
			});
			logger.error(`[ComprehensiveCrawlDlq] dead-lettered after ${receiveCount} receives (messageId ${messageId}); marking crawl exhausted`, { url: command.url });
		},
	});
}

export function initComprehensiveCrawlDlqHandler(
	deps: ComprehensiveCrawlDlqHandlerDeps,
): Handler<SQSEvent, SQSBatchResponse> {
	return initHandleByDetailType({
		routes: {
			[ComprehensiveCrawlCommand.detailType]: [initDeferredCrawlDlqHandler(deps)],
			[EmailLinkPreviewDeferredToComprehensiveEvent.detailType]: [initPreviewAttemptDlqHandler(deps)],
		},
		logger: deps.logger,
	});
}
