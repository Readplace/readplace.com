import type { UserId } from "@packages/domain/user";
import {
	EmailLinkOrdinalSchema,
	type InboxEmailLinkStore,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	type PreviewAttemptKey,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";

type PreviewAttemptIds = {
	userId: UserId;
	receivedAtMessageId: string;
	ordinal: string;
	generation: number;
	attemptId: string;
};

type LoadedPreviewAttempt =
	| { kind: "current"; link: StoredInboxEmailLink; attempt: PreviewAttemptKey }
	| { kind: "stale"; attempt: PreviewAttemptKey };

export type LoadPreviewAttempt = (ids: PreviewAttemptIds) => Promise<LoadedPreviewAttempt>;

export function parsePreviewAttemptKey(ids: PreviewAttemptIds): PreviewAttemptKey {
	return {
		userId: ids.userId,
		receivedAtMessageId: ids.receivedAtMessageId,
		ordinal: EmailLinkOrdinalSchema.parse(ids.ordinal),
		generation: PreviewAttemptGenerationSchema.parse(ids.generation),
		attemptId: PreviewAttemptIdSchema.parse(ids.attemptId),
	};
}

function holdsAttempt(link: StoredInboxEmailLink | undefined, attempt: PreviewAttemptKey): link is StoredInboxEmailLink {
	const current = link?.previewAttempt;
	return current?.state === "in-flight" && current.generation === attempt.generation && current.attemptId === attempt.attemptId;
}

export function initLoadPreviewAttempt(deps: { getLink: InboxEmailLinkStore["getLink"] }): LoadPreviewAttempt {
	return async (ids) => {
		const attempt = parsePreviewAttemptKey(ids);
		const link = await deps.getLink({ userId: attempt.userId, receivedAtMessageId: attempt.receivedAtMessageId, ordinal: attempt.ordinal });
		return holdsAttempt(link, attempt) ? { kind: "current", link, attempt } : { kind: "stale", attempt };
	};
}
