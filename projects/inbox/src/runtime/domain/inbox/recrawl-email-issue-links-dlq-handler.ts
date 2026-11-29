import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { z } from "zod";
import { initSqsRecordHandler } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import { type InboxEmailStore, LinkSweepIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";

const DeadLetteredSweep = z.object({
	userId: UserIdSchema,
	receivedAtMessageId: z.string(),
	sweepId: LinkSweepIdSchema,
});

export function initRecrawlEmailIssueLinksDlqHandler(deps: {
	releaseLinkSweep: InboxEmailStore["releaseLinkSweep"];
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { releaseLinkSweep, logger } = deps;

	return initSqsRecordHandler({
		definition: { detailSchema: DeadLetteredSweep },
		logger,
		failure: { message: "[recrawl-email-issue-links-dlq] record failed" },
		malformed: {
			policy: "acknowledge",
			report: ({ record }) =>
				logger.error("[recrawl-email-issue-links-dlq] unidentifiable command", {
					messageId: record.messageId,
					receiveCount: record.receiveCount,
				}),
		},
		handle: async ({ userId, receivedAtMessageId, sweepId }, { receiveCount }) => {
			const released = await releaseLinkSweep({ userId, receivedAtMessageId, sweepId });
			logger.error("[recrawl-email-issue-links-dlq] sweep dead-lettered", {
				receivedAtMessageId,
				sweepId,
				released,
				receiveCount,
			});
		},
	});
}
