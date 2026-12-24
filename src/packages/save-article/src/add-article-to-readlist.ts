import type { ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type {
	AllocateSavedAt,
	AssignSavedArticleToReadlist,
	AssignToReadlistOutcome,
} from "@packages/provider-contracts/article-store";

export function landedInReadlist(outcome: AssignToReadlistOutcome): boolean {
	return outcome === "assigned" || outcome === "already-there";
}

interface AddArticleToReadlistDependencies {
	allocateSavedAt: AllocateSavedAt;
	assignSavedArticleToReadlist: AssignSavedArticleToReadlist;
}

export type AddArticleToReadlist = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	from: ReadlistSlug;
	url: string;
}) => ReturnType<AssignSavedArticleToReadlist>;

export function initAddArticleToReadlist(
	deps: AddArticleToReadlistDependencies,
): AddArticleToReadlist {
	return async ({ userId, readlist, from, url }) =>
		deps.assignSavedArticleToReadlist({
			userId,
			readlist,
			from,
			url,
			savedAt: await deps.allocateSavedAt({ userId }),
		});
}
