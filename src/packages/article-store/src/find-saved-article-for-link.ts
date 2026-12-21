import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { bookmarkId, isWrapperUrl, isSubstackVersionedRedirect, prepareNewSaveUrl, ReaderArticleHashId, validateSaveableUrl } from "@packages/domain/article";
import type {
	FindArticleById,
	FindSavedArticleForLink,
	ResolveCanonicalIdentity,
} from "@packages/provider-contracts/article-store";
import type { SaveIdentityResult } from "@packages/provider-contracts/article-freshness";

export function initFindSavedArticleForLink(deps: {
	resolveCanonicalIdentity: ResolveCanonicalIdentity;
	replaySaveIdentity?: (url: string) => Promise<SaveIdentityResult>;
	findArticleById: FindArticleById;
}): FindSavedArticleForLink {
	return async (input) => {
		const validation = validateSaveableUrl(input.url);
		assert(validation.status === "SUCCESS", "a link handed to the readlist lookup is saveable");
		const prepared = prepareNewSaveUrl(validation.url);
		if (isWrapperUrl(prepared) || Buffer.byteLength(ArticleResourceUniqueId.parse(prepared).value) > 1024) {
			const saved = await deps.findArticleById(bookmarkId(input.userId, prepared), input.userId);
			if (saved) return { kind: "saved", resolvedUrl: saved.url, article: saved };
		}
		const replayed = isSubstackVersionedRedirect(prepared) ? await deps.replaySaveIdentity?.(prepared) : undefined;
		if (replayed?.status === "resolved") {
			const article = await deps.findArticleById(ReaderArticleHashId.from(replayed.url), input.userId);
			if (article !== null) return { kind: "saved", resolvedUrl: replayed.url, article };
		}
		const resolvedUrl = await deps.resolveCanonicalIdentity(prepared);
		const article = await deps.findArticleById(ReaderArticleHashId.from(resolvedUrl), input.userId);
		return article === null
			? { kind: "not-saved", resolvedUrl: replayed?.status === "resolved" ? replayed.url : resolvedUrl }
			: { kind: "saved", resolvedUrl, article };
	};
}
