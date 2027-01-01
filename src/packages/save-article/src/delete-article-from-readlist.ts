import type {
	DeleteArticle,
	DeleteReadlistArticle,
	ListUserSavesForUrl,
} from "@packages/provider-contracts/article-store";
import type { PublishLinkDequeued } from "@packages/provider-contracts/events";
import type { DeleteReadingPlace } from "@packages/provider-contracts/reading-places";
import type { ReaderArticleHashId } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";

export interface DeleteArticleFromReadlistDependencies {
	deleteArticle: DeleteArticle;
	findArticleUrlById: (id: ReaderArticleHashId, userId: UserId) => Promise<string | null>;
	publishLinkDequeued: PublishLinkDequeued;
	deleteArticleHighlights: (params: { url: string; userId: UserId }) => Promise<void>;
	deleteReadingPlace: DeleteReadingPlace;
}

export function initDeleteArticleFromReadlist(deps: DeleteArticleFromReadlistDependencies) {
	return initDeleteSaves(deps, ({ articleId, userId }) => deps.deleteArticle(articleId, userId));
}

export function initDeleteArticleFromAllReadlists(deps: DeleteArticleFromReadlistDependencies & {
	listUserSavesForUrl: ListUserSavesForUrl;
	deleteReadlistArticle: DeleteReadlistArticle;
}) {
	return initDeleteSaves(deps, async ({ articleId, userId, url }) => {
		const saves = await deps.listUserSavesForUrl({ userId, url });
		const removals: boolean[] = [];
		for (const { readlist } of saves) {
			if (readlist !== undefined) {
				removals.push(await deps.deleteReadlistArticle({ id: articleId, userId, readlist }));
			}
		}
		if (saves.some(({ readlist }) => readlist === undefined)) {
			removals.push(await deps.deleteArticle(articleId, userId));
		}
		return removals.includes(true);
	});
}

/** Drops a reader's readlist row and announces that it is gone, so every surface
 * that answers "is this in your readlist?" hears about a delete the same way it
 * hears about a save.
 *
 * The fact is published even when the row was already gone: the row may have
 * been deleted by an earlier attempt whose publish failed after the delete
 * committed, and the retry of that request is the only chance to re-announce
 * it. The consumer retracts idempotently, so a duplicate fact is harmless
 * while a suppressed one leaves the link reading as saved for good. */
function initDeleteSaves(
	deps: DeleteArticleFromReadlistDependencies,
	remove: (article: { articleId: ReaderArticleHashId; userId: UserId; url: string }) => Promise<boolean>,
): (params: { articleId: ReaderArticleHashId; userId: UserId }) => Promise<boolean> {
	return async ({ articleId, userId }) => {
		const url = await deps.findArticleUrlById(articleId, userId);
		if (url === null) return false;
		const deleted = await remove({ articleId, userId, url });
		await deps.publishLinkDequeued({ url, userId });
		await deps.deleteArticleHighlights({ url, userId });
		await deps.deleteReadingPlace({ url, userId });
		return deleted;
	};
}
