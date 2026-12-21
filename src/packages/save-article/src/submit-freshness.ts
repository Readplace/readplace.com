import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { RefreshIdentifiedArticleIfStale } from "@packages/provider-contracts/article-freshness";
import type { FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type { FindArticleByUrl } from "@packages/provider-contracts/article-store";
import type { RequestStaleCheck } from "@packages/provider-contracts/events";
import type { ResolveSaveIdentity } from "./resolve-save-identity";

interface SubmitFreshnessDependencies {
	deferUntilSaved?: boolean;
	findArticleByUrl: FindArticleByUrl;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	resolveSaveIdentity: ResolveSaveIdentity;
	requestStaleCheck: RequestStaleCheck;
}

export function initSubmitFreshness(deps: SubmitFreshnessDependencies): {
	refreshArticleIfStale: RefreshIdentifiedArticleIfStale;
} {
	const {
		findArticleByUrl,
		findArticleCrawlStatus,
		resolveSaveIdentity,
		requestStaleCheck,
	} = deps;

	const refreshArticleIfStale: RefreshIdentifiedArticleIfStale = async ({ url, requester }) => {
		const identity = await resolveSaveIdentity(url);
		if (identity.status === "unresolved") return { action: "unresolved", identity };
		const { url: resolved, contentSourceUrl } = identity;
		if (Buffer.byteLength(ArticleResourceUniqueId.parse(resolved).value) > 1024) {
			return { action: "unresolved", identity: { status: "unresolved", cause: "invalid-identity" } };
		}
		const existing = await findArticleByUrl(resolved);
		if (!existing || existing.purgedAt) {
			return { action: "new", identity };
		}
		const crawl = await findArticleCrawlStatus(resolved);
		if (!crawl || crawl.status === "pending") {
			return { action: "new", identity };
		}
		if (contentSourceUrl !== undefined && crawl.status !== "ready") {
			return { action: "new", identity };
		}
		if (contentSourceUrl === undefined && deps.deferUntilSaved) {
			return { action: "skip", identity, afterSave: () => requestStaleCheck({ url: resolved, requester }) };
		}
		if (contentSourceUrl === undefined) await requestStaleCheck({ url: resolved, requester });
		return { action: "skip", identity };
	};

	return { refreshArticleIfStale };
}
