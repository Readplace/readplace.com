import { UnreadCheckRunIdSchema } from "@packages/domain/readlist";
import { CheckUnreadSavesCommand, UnreadSavesCheckProgressedEvent } from "@packages/infra-components";
import { initHandleByDetailType, initSqsRecordHandler } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type { z } from "zod";
import type { CheckUnreadSavesMessage, initCheckUnreadSavesStep } from "./check-unread-saves-step";
import { CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT } from "./timeouts";

function messageOf(detail: z.infer<typeof CheckUnreadSavesCommand.detailSchema>): CheckUnreadSavesMessage {
	return { ...detail, runId: UnreadCheckRunIdSchema.parse(detail.runId) };
}

export function initCheckUnreadSavesHandler(
	deps: ReturnType<typeof initCheckUnreadSavesStep> & { logger: Logger },
): ReturnType<typeof initHandleByDetailType> {
	const { runStep, stopRun, logger } = deps;

	const stepHandlerFor = (definition: typeof CheckUnreadSavesCommand | typeof UnreadSavesCheckProgressedEvent) =>
		initSqsRecordHandler({
			definition,
			logger,
			failure: {
				report: async ({ record: { messageId, receiveCount }, error, detail }) => {
					logger.error("[check-unread-saves] record failed", { messageId, error });
					if (detail === undefined || receiveCount < CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT) return;
					try {
						await stopRun(messageOf(detail));
					} catch (stopError) {
						logger.error("[check-unread-saves] check not stopped", { messageId, error: stopError });
					}
				},
			},
			malformed: { policy: "retry" },
			handle: (detail, { messageId, receiveCount }) => runStep(messageOf(detail), { messageId, receiveCount }),
		});

	return initHandleByDetailType({
		routes: {
			[CheckUnreadSavesCommand.detailType]: [stepHandlerFor(CheckUnreadSavesCommand)],
			[UnreadSavesCheckProgressedEvent.detailType]: [stepHandlerFor(UnreadSavesCheckProgressedEvent)],
		},
		logger,
	});
}
