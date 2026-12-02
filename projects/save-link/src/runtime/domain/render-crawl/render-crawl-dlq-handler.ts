import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { initHandleByDetailType, initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import { EmailLinkPreviewDeferredToRenderEvent, RenderCrawlCommand } from "@packages/infra-components";
import type { Logger } from "@packages/logger";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import { initPublishArchiveComparison } from "../crawl-leg/publish-archive-comparison";
import { DeadLetteredDeferredCrawl } from "../crawl-leg/dead-lettered-deferred-crawl";
import { parsePreviewAttemptKey } from "../email-link-preview/load-preview-attempt";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";

interface RenderCrawlDlqHandlerDeps {
	transitionAndPersist: TransitionAndPersist;
	publishEvent: PublishEvent;
	logger: Logger;
	now: () => Date;
}

function initDeferredCrawlDlqHandler(
	deps: RenderCrawlDlqHandlerDeps,
): Handler<SQSEvent, SQSBatchResponse> {
	const { transitionAndPersist, logger, now } = deps;
	const publishArchiveComparison = initPublishArchiveComparison({ publishEvent: deps.publishEvent, now });

	return initSqsRecordHandler({
		definition: DeadLetteredDeferredCrawl,
		logger,
		failure: { message: "[RenderCrawlDlq] record failed" },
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
				logger.error(`[RenderCrawlDlq] dead-lettered after ${receiveCount} receives (messageId ${messageId}); selecting over stored candidates`, { url: command.url });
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
			logger.error(`[RenderCrawlDlq] dead-lettered after ${receiveCount} receives (messageId ${messageId}); marking crawl exhausted`, { url: command.url });
		},
	});
}

const DeadLetteredPreviewAttempt = EmailLinkPreviewDeferredToRenderEvent.detailSchema.pick({
	userId: true,
	receivedAtMessageId: true,
	ordinal: true,
	generation: true,
	attemptId: true,
});

function initPreviewAttemptDlqHandler(deps: {
	settlePreviewAttempt: SettlePreviewAttempt;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { settlePreviewAttempt, logger } = deps;

	return initSqsRecordHandler({
		definition: { detailSchema: DeadLetteredPreviewAttempt },
		logger,
		failure: { message: "[RenderCrawlDlq] email-link-preview record failed" },
		malformed: { policy: "retry" },
		handle: async (ids, { messageId, receiveCount }) => {
			const attempt = parsePreviewAttemptKey(ids);
			await settlePreviewAttempt({ attempt, stage: "dead-letter", result: { kind: "unavailable", outcome: "retries-exhausted" } });
			logger.error(`[RenderCrawlDlq] email-link-preview dead-lettered after ${receiveCount} receives`, {
				messageId,
				attemptId: attempt.attemptId,
			});
		},
	});
}

export function initRenderCrawlDlqHandler(
	deps: RenderCrawlDlqHandlerDeps & { settlePreviewAttempt: SettlePreviewAttempt },
): Handler<SQSEvent, SQSBatchResponse> {
	return initHandleByDetailType({
		routes: {
			[RenderCrawlCommand.detailType]: [initDeferredCrawlDlqHandler(deps)],
			[EmailLinkPreviewDeferredToRenderEvent.detailType]: [initPreviewAttemptDlqHandler(deps)],
		},
		logger: deps.logger,
	});
}
