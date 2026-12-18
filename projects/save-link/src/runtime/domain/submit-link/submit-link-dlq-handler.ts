import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { z } from "zod";
import type { Logger } from "@packages/logger";
import { initHandleByDetailType, initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import {
	EmailLinkPreviewAttemptClaimedEvent,
	LinkQueueFailedEvent,
	ResolveArticleOnViewCommand,
	SubmitLinkCommand,
} from "@packages/infra-components";
import {
	type LoadArticle,
	type TransitionAndPersist,
	markCrawlExhausted,
	markSummaryExhausted,
} from "@packages/domain/article-aggregate";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import type { initExhaustSavedBookmark } from "@packages/article-store";
import { UserIdSchema } from "@packages/domain/user";
import { parsePreviewAttemptKey } from "../email-link-preview/load-preview-attempt";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";

const REASON = "accept-retries-exhausted";

const DeadLetteredSubmission = z.object({
	saveAttemptId: SaveAttemptIdSchema.optional(),
	bookmarkCommitted: z.literal(true).optional(),
	url: z.string(),
	userId: UserIdSchema.optional(),
});

function initSubmissionDlqHandler(deps: {
	exhaustBookmark: ReturnType<typeof initExhaustSavedBookmark>;
	publishEvent: PublishEvent;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { publishEvent, logger } = deps;

	return initSqsRecordHandler({
		definition: { detailSchema: DeadLetteredSubmission },
		logger,
		failure: { message: "[SubmitLinkDlq] record failed" },
		malformed: { policy: "retry" },
		handle: async (command, { receiveCount }) => {
			if (command.userId === undefined) {
				logger.error("[SubmitLinkDlq] dead letter with no userId", {
					url: command.url,
					receiveCount,
				});
				return;
			}

			if (command.saveAttemptId) {
				const retained = await deps.exhaustBookmark({ userId: command.userId, url: command.url, attemptId: command.saveAttemptId });
				if (retained || command.bookmarkCommitted) return;
			}
			logger.info("[SubmitLinkDlq] publishing save failure", {
				url: command.url,
				receiveCount,
			});
			await publishEvent(LinkQueueFailedEvent, {
				url: command.url,
				userId: command.userId,
				reason: REASON,
				receiveCount,
			});
		},
	});
}

const DeadLetteredResolution = ResolveArticleOnViewCommand.detailSchema.pick({ url: true, saveAttemptId: true }).partial({ saveAttemptId: true });

function initResolutionDlqHandler(deps: {
	loadArticle: LoadArticle;
	transitionAndPersist: TransitionAndPersist;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { loadArticle, transitionAndPersist, logger } = deps;

	return initSqsRecordHandler({
		definition: { detailSchema: DeadLetteredResolution },
		logger,
		failure: { message: "[SubmitLinkDlq] resolve-on-view record failed" },
		malformed: { policy: "retry" },
		handle: async ({ url, saveAttemptId }, { messageId, receiveCount }) => {
			const reason = { kind: "exhausted-retries", receiveCount } as const;
			const article = await loadArticle(url);
			if (article?.crawl.kind === "pending") {
				await transitionAndPersist(markCrawlExhausted, { url, input: { reason, receiveCount, saveAttemptId } });
			} else if (article?.summary.kind === "pending") {
				await transitionAndPersist(markSummaryExhausted, { url, input: { reason, receiveCount } });
			}
			logger.error(`[SubmitLinkDlq] resolve-on-view dead-lettered after ${receiveCount} receives`, {
				url,
				messageId,
			});
		},
	});
}

function initPreviewAttemptDlqHandler(deps: {
	settlePreviewAttempt: SettlePreviewAttempt;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { settlePreviewAttempt, logger } = deps;

	return initSqsRecordHandler({
		definition: { detailSchema: EmailLinkPreviewAttemptClaimedEvent.detailSchema },
		logger,
		failure: { message: "[SubmitLinkDlq] email-link-preview record failed" },
		malformed: { policy: "retry" },
		handle: async (ids, { messageId, receiveCount }) => {
			const attempt = parsePreviewAttemptKey(ids);
			await settlePreviewAttempt({ attempt, stage: "dead-letter", result: { kind: "unavailable", outcome: "retries-exhausted" } });
			logger.error(`[SubmitLinkDlq] email-link-preview dead-lettered after ${receiveCount} receives`, {
				messageId,
				attemptId: attempt.attemptId,
			});
		},
	});
}

export function initSubmitLinkDlqHandler(deps: {
	exhaustBookmark: ReturnType<typeof initExhaustSavedBookmark>;
	publishEvent: PublishEvent;
	loadArticle: LoadArticle;
	transitionAndPersist: TransitionAndPersist;
	settlePreviewAttempt: SettlePreviewAttempt;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	return initHandleByDetailType({
		routes: {
			[SubmitLinkCommand.detailType]: [initSubmissionDlqHandler(deps)],
			[ResolveArticleOnViewCommand.detailType]: [initResolutionDlqHandler(deps)],
			[EmailLinkPreviewAttemptClaimedEvent.detailType]: [initPreviewAttemptDlqHandler(deps)],
		},
		logger: deps.logger,
	});
}
