import type { Logger } from "@packages/logger";
import { EmailOutputSavedToAllEvent, LinkQueuedEvent, SubmitLinkCommand } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { initSaveInboxLink } from "../domain/inbox/save-inbox-link";

type SaveDependencies = Parameters<typeof initSaveInboxLink>[0];

export function initSaveInboxLinkWithEvents(deps: {
	store: Pick<SaveDependencies, "saveArticle" | "allocateSavedAt" | "updateArticleStatus">;
	isAccountLive: SaveDependencies["isAccountLive"];
	findIdentityRow: SaveDependencies["findIdentityRow"];
	logger: Logger;
	publishEvent: PublishEvent;
}) {
	const { store, findIdentityRow } = deps;
	return initSaveInboxLink({
		isAccountLive: deps.isAccountLive,
		saveArticle: store.saveArticle,
		allocateSavedAt: store.allocateSavedAt,
		findIdentityRow,
		updateArticleStatus: store.updateArticleStatus,
		logError: (message, error) => deps.logger.error(message, { error }),
		publishSubmitLink: (input) => deps.publishEvent(SubmitLinkCommand, input),
		publishLinkQueued: (input) => deps.publishEvent(LinkQueuedEvent, input),
		publishEmailOutputSaved: (input) => deps.publishEvent(EmailOutputSavedToAllEvent, input),
	});
}
