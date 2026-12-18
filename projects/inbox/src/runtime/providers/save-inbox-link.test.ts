import assert from "node:assert/strict";
import { newSaveAttemptId } from "@packages/domain/article";
import { formatEmailLinkOrdinal, linkOutputKey } from "@packages/domain/inbox";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { EmailOutputSavedToAllEvent, LinkQueuedEvent, SubmitLinkCommand } from "@packages/infra-components";
import { Logger, noopLogger } from "@packages/logger";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initSaveInboxLinkWithEvents } from "./save-inbox-link";

it("confirms an accepted newsletter link even when its content request cannot be published", async () => {
	const store = initInMemoryArticleStore();
	const userId = UserIdSchema.parse("reader");
	const notifications: string[] = [];
	const errors: unknown[] = [];
	const save = initSaveInboxLinkWithEvents({
		store,
		isAccountLive: async () => true,
		findIdentityRow: store.findIdentityRow,
		logger: Logger.from({ ...noopLogger, error: (message) => { errors.push(message); } }),
		publishEvent: async (event) => {
			if (event.detailType === SubmitLinkCommand.detailType) throw new Error("unavailable");
			notifications.push(event.detailType);
		},
	});

	await save({
		userId, url: "https://example.com/article",
		requestedAt: "2026-12-17T01:00:00.000Z", saveTrigger: "automatic", saveAttemptId: newSaveAttemptId(),
		provenance: { kind: "email", senderEmail: "news@example.com" }, readlist: DEFAULT_READLIST_SLUG,
		emailOutput: { receivedAtMessageId: "2026-12-17T01:00:00.000Z#<issue@example.com>", outputKey: linkOutputKey(formatEmailLinkOrdinal(0)) },
	});

	assert.deepEqual(notifications, [LinkQueuedEvent.detailType, EmailOutputSavedToAllEvent.detailType]);
	assert.deepEqual(errors, ["Failed to request content for a saved inbox link"]);
	assert.equal((await store.findArticlesByUser({ userId })).articles.length, 1);
});
