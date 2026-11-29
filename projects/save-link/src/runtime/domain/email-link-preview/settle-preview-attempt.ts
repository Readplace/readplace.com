import type { z } from "zod";
import type { Logger } from "@packages/logger";
import type { InboxEmailLinkStore, PreviewAttemptKey, PreviewAttemptOutcome, PreviewAttemptResult } from "@packages/domain/inbox";
import { EmailLinkPreviewAttemptSettledEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";

type PreviewStage = z.infer<typeof EmailLinkPreviewAttemptSettledEvent.detailSchema>["stage"];

export type SettlePreviewAttempt = (params: {
	attempt: PreviewAttemptKey;
	stage: PreviewStage;
	result: PreviewAttemptResult;
}) => Promise<"settled" | "superseded">;

const logPrefix = "[EmailLinkPreview]";

function outcomeOf(result: PreviewAttemptResult): PreviewAttemptOutcome {
	return result.kind === "resolved" ? "resolved" : result.outcome;
}

export function initSettlePreviewAttempt(deps: {
	settleLinkPreviewAttempt: InboxEmailLinkStore["settleLinkPreviewAttempt"];
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
}): SettlePreviewAttempt {
	return async ({ attempt, stage, result }) => {
		const outcome = outcomeOf(result);
		const fields = {
			receivedAtMessageId: attempt.receivedAtMessageId,
			ordinal: attempt.ordinal,
			generation: attempt.generation,
			attemptId: attempt.attemptId,
			stage,
			outcome,
		};
		const written = await deps.settleLinkPreviewAttempt({ attempt, settledAt: deps.now().toISOString(), result });
		if (written === "superseded") {
			deps.logger.info(`${logPrefix} settle superseded`, fields);
			return written;
		}
		await deps.publishEvent(EmailLinkPreviewAttemptSettledEvent, {
			userId: attempt.userId,
			receivedAtMessageId: attempt.receivedAtMessageId,
			ordinal: attempt.ordinal,
			generation: attempt.generation,
			attemptId: attempt.attemptId,
			stage,
			outcome,
		});
		deps.logger.info(`${logPrefix} attempt settled`, fields);
		return written;
	};
}
