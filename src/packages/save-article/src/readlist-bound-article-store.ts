import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type {
	DeleteArticle,
	DeleteReadlistArticle,
	FindArticleById,
	FindReadlistArticleById,
	ListUserSavesForUrl,
} from "@packages/provider-contracts/article-store";
import type { PublishLinkDequeued } from "@packages/provider-contracts/events";
import type { DeleteArticleHighlights } from "@packages/provider-contracts/highlights";
import type { DeleteReadingPlace } from "@packages/provider-contracts/reading-places";
import type { UserId } from "@packages/domain/user";

export interface ReadlistBoundArticleStoreDependencies {
	deleteReadlistArticle: DeleteReadlistArticle;
	findReadlistArticleById: FindReadlistArticleById;
}

export function bindArticleStoreToReadlist(
	deps: ReadlistBoundArticleStoreDependencies,
	readlist: ReadlistSlug,
): {
	deleteArticle: DeleteArticle;
	findArticleById: FindArticleById;
} {
	assert(readlist !== DEFAULT_READLIST_SLUG, "the default readlist is served by the unbound article store");
	return {
		deleteArticle: (id, userId) => deps.deleteReadlistArticle({ id, userId, readlist }),
		findArticleById: (id, userId) => deps.findReadlistArticleById({ id, userId, readlist }),
	};
}

async function isSavedElsewhere(
	deps: { listUserSavesForUrl: ListUserSavesForUrl },
	article: { userId: UserId; url: string },
): Promise<boolean> {
	const found = await deps.listUserSavesForUrl(article);
	if (found.length > 0) return true;
	const foundAfterAnyMoveInFlight = await deps.listUserSavesForUrl(article);
	return foundAfterAnyMoveInFlight.length > 0;
}

export function initPublishLinkDequeuedUnlessSavedElsewhere(deps: {
	listUserSavesForUrl: ListUserSavesForUrl;
	publishLinkDequeued: PublishLinkDequeued;
}): PublishLinkDequeued {
	return async ({ url, userId }) => {
		if (await isSavedElsewhere(deps, { userId, url })) return;
		await deps.publishLinkDequeued({ url, userId });
	};
}

export function initDeleteArticleHighlightsUnlessSavedElsewhere(deps: {
	listUserSavesForUrl: ListUserSavesForUrl;
	deleteArticleHighlights: DeleteArticleHighlights;
}): (params: { url: string; userId: UserId }) => Promise<void> {
	return async ({ url, userId }) => {
		if (await isSavedElsewhere(deps, { userId, url })) return;
		await deps.deleteArticleHighlights({ userId, url: ArticleResourceUniqueId.parse(url).value });
	};
}

export function initDeleteReadingPlaceUnlessSavedElsewhere(deps: {
	listUserSavesForUrl: ListUserSavesForUrl;
	deleteReadingPlace: DeleteReadingPlace;
}): DeleteReadingPlace {
	return async ({ url, userId }) => {
		if (await isSavedElsewhere(deps, { userId, url })) return;
		await deps.deleteReadingPlace({ userId, url });
	};
}
