import assert from "node:assert";
import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { SaveAttemptIdSchema, calculateReadTime, prepareNewSaveUrl, stubMetadataFor } from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";
import { ArticlePurgedAfterRequest, type AllocateSavedAt, type FindIdentityRow } from "@packages/provider-contracts/article-store";
import type { IsAccountLive } from "@packages/provider-contracts/auth";
import type { PublishSubmitLink } from "@packages/provider-contracts/events";
import { initReplaySaveIdentity, initSaveBookmark } from "@packages/save-article";
import { validateSaveableInboxLink } from "./saveable-inbox-link";
import type { EmailOutputCorrelation } from "./extract-email-links-handler";

type InboxLink = Pick<Parameters<PublishSubmitLink>[0], "userId" | "url" | "provenance" | "readlist" | "saveAttemptId"> & {
	readlists?: readonly ReadlistSlug[];
};

export type ManualInboxLink = InboxLink & { saveTrigger: "manual"; personalPickAt: string };
export type AutomaticInboxLink = InboxLink & { saveTrigger: "automatic"; requestedAt: string; emailOutput: EmailOutputCorrelation };
export type SaveInboxLink = (input: ManualInboxLink | AutomaticInboxLink) => Promise<void>;

export function emailLinkAttemptId(userId: InboxLink["userId"], { receivedAtMessageId, outputKey }: EmailOutputCorrelation) {
	return SaveAttemptIdSchema.parse(createHash("sha256").update(JSON.stringify([userId, receivedAtMessageId, outputKey])).digest("hex"));
}

export function initSaveInboxLink(deps: Required<Parameters<typeof initSaveBookmark>[0]> & {
	isAccountLive: IsAccountLive;
	allocateSavedAt: AllocateSavedAt;
	findIdentityRow: FindIdentityRow;
	publishEmailOutputSaved: (params: EmailOutputCorrelation & Pick<InboxLink, "userId">) => Promise<void>;
}): SaveInboxLink {
	const replay = initReplaySaveIdentity(deps);
	const saveBookmark = initSaveBookmark(deps);
	const save: SaveInboxLink = async (input) => {
		const { userId, provenance, saveTrigger, saveAttemptId, readlist } = input;
		const validation = validateSaveableInboxLink(input.url);
		assert(validation.status === "SUCCESS", "only admitted inbox links can be saved");
		const url = prepareNewSaveUrl(validation.url);
		const identity = await replay(url);
		const personalPickAt = input.saveTrigger === "manual" ? input.personalPickAt : undefined;
		const requestedAt = input.saveTrigger === "manual" ? input.personalPickAt : input.requestedAt;
		const savedAt = await deps.allocateSavedAt({ userId });
		if (identity.status === "unresolved" || Buffer.byteLength(ArticleResourceUniqueId.parse(identity.url).value) > 1024) {
			await saveBookmark({ userId, url, provenance, saveTrigger, saveAttemptId, requestedAt, personalPickAt, savedAt, readlists: input.readlists });
		} else {
			const { saved, wroteUserArticle } = await deps.saveArticle({
				userId, url: identity.url, provenance, saveTrigger, savedAt, requestedAt: new Date(requestedAt),
				metadata: { ...stubMetadataFor(new URL(identity.url).hostname), wordCount: 0 },
				estimatedReadTime: calculateReadTime(0),
				personalPick: personalPickAt === undefined ? undefined : { requestedAt: personalPickAt, attemptId: saveAttemptId },
			});
			if (saveTrigger === "manual" && wroteUserArticle && saved.status === "read") {
				await deps.updateArticleStatus(saved.id, userId, "unread", { savedAt: saved.savedAt, readAt: saved.readAt, statusRevision: saved.statusRevision });
			}
			try {
				await deps.publishLinkQueued({ userId, url: input.url });
			} catch (error) {
				deps.logError("Failed to announce a saved inbox link", error instanceof Error ? error : undefined);
			}
			try {
				await deps.publishSubmitLink({ userId, url: identity.url, provenance, readlist, saveTrigger, saveAttemptId, requestedAt, personalPickAt });
			} catch (error) {
				deps.logError("Failed to request content for a saved inbox link", error instanceof Error ? error : undefined);
			}
		}
	};

	return async (input) => {
		if (input.saveTrigger === "manual") return save(input);
		if (!(await deps.isAccountLive(input.userId))) return;
		try {
			await save(input);
		} catch (error) {
			if (error instanceof ArticlePurgedAfterRequest) return;
			throw error;
		}
		await deps.publishEmailOutputSaved({ userId: input.userId, ...input.emailOutput });
	};
}
