import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import assert from "node:assert";
import { isNonArticleHost } from "@packages/domain/article";
import type { ArticleStatus, SavedArticle } from "@packages/domain/article";
import { viewerFor } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import type { AuthenticatedUserId } from "@packages/domain/user";
import type { FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type {
	FindArticlesAcrossReadlists,
	FindArticlesByUser,
	FindReadlistArticles,
	ReadArticleContent,
	UpdateArticleStatusAcrossReadlists,
} from "@packages/provider-contracts/article-store";
import type {
	FindGeneratedSummary,
	GeneratedSummary,
} from "@packages/provider-contracts/article-summary";
import type {
	FindRelatedArticles,
	RelatedArticles,
} from "@packages/provider-contracts/related-articles";
import type { ArticleRelatedResult, ArticleStatusResult, ArticleSummaryResult, McpArticle, McpReadlist, McpServerDeps } from "./mcp-ports.types";

import { displayableReadTime } from "../shared/displayable-read-time";
import type { ResolveOwnedArticle } from "./article-lookup";
import { initFindMissingTextStatus } from "./missing-text-status";
import type { ResolveReadlistMembership } from "./readlist-membership";

interface McpArticleOperationDeps {
	recordEngagementActivity: RecordEngagementActivity;
	now: () => Date;
	resolveOwnedArticle: ResolveOwnedArticle;
	resolveReadlistMembership: ResolveReadlistMembership;
	findReadlistArticles: FindReadlistArticles;
	findArticlesByUser: FindArticlesByUser;
	findArticlesAcrossReadlists: FindArticlesAcrossReadlists;
	readArticleContent: ReadArticleContent;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	findGeneratedSummary: FindGeneratedSummary;
	findRelatedArticles: FindRelatedArticles;
	updateArticleStatusAcrossReadlists: UpdateArticleStatusAcrossReadlists;
}

export function toMcpArticle(
	article: SavedArticle,
	readlists: readonly McpReadlist[],
): McpArticle {
	const readTime = displayableReadTime(article);
	return {
		id: article.id.value,
		readlists,
		url: article.destinationUrl,
		title: article.metadata.title,
		siteName: article.metadata.siteName,
		excerpt: article.metadata.excerpt,
		wordCount: article.metadata.wordCount,
		...(article.metadata.imageUrl !== undefined
			? { imageUrl: article.metadata.imageUrl }
			: {}),
		...(readTime !== undefined
			? { readTime }
			: {}),
		status: article.status,
		savedAt: article.savedAt.toISOString(),
		...(article.metadata.publishedOn !== undefined
			? { publishedOn: article.metadata.publishedOn }
			: {}),
		...(article.readAt !== undefined
			? { readAt: article.readAt.toISOString() }
			: {}),
	};
}

export function toSummaryResult(
	summary: GeneratedSummary | undefined,
): ArticleSummaryResult {
	// An absent summary row maps to `pending`, the same state the reader UI shows
	// for `undefined`. Every save primes a pending row, so `undefined` is the
	// pre-priming window — the MCP tool reports what the user's own reader would,
	// not a separate verdict.
	if (!summary) return { status: "pending" };
	switch (summary.status) {
		case "pending":
			return { status: "pending" };
		case "ready":
			return {
				status: "ready",
				summary: summary.summary,
				...(summary.excerpt !== undefined ? { excerpt: summary.excerpt } : {}),
			};
		case "failed":
			return { status: "failed", reason: summary.reason };
		case "skipped":
			return {
				status: "skipped",
				...(summary.reason !== undefined ? { reason: summary.reason } : {}),
			};
	}
}

function toRelatedResult(related: RelatedArticles): ArticleRelatedResult {
	switch (related.status) {
		case "pending":
			return { status: "pending" };
		case "skipped":
			return { status: "skipped" };
		case "ready":
			return {
				status: "ready",
				articles: related.items.map((item) => ({
					id: item.id.value,
					title: item.title,
					siteName: item.siteName,
					reason: item.reason,
					status: item.status,
					savedAt: item.savedAt.toISOString(),
					...(item.readAt !== undefined
						? { readAt: item.readAt.toISOString() }
						: {}),
				})),
			};
	}
}

export function initMcpArticleOperations(
	deps: McpArticleOperationDeps,
): Pick<
	McpServerDeps,
	| "listReadlist"
	| "getArticle"
	| "getArticleContent"
	| "getArticleSummary"
	| "getRelatedArticles"
	| "markAsRead"
	| "markAsUnread"
> {
	const findMissingTextStatus = initFindMissingTextStatus(deps);

	async function projectArticle(userId: AuthenticatedUserId, article: SavedArticle) {
		const membership = await deps.resolveReadlistMembership({ userId, urls: [article.url] });
		const readlists = membership.get(article.url);
		assert(readlists, "membership must include each requested URL");
		return toMcpArticle(article, readlists);
	}

	async function changeStatus({
		userId,
		id,
		status,
	}: {
		userId: AuthenticatedUserId;
		id: string;
		status: ArticleStatus;
	}): Promise<ArticleStatusResult> {
		const owned = await deps.resolveOwnedArticle({ userId, id });
		if (!owned) return { status: "not_found" };
		const { article, readlist } = owned;
		const updated = await deps.updateArticleStatusAcrossReadlists({
			id: article.id,
			userId,
			addressed: readlist,
			status,
		});
		if (!updated) return { status: "not_found" };
		await deps.recordEngagementActivity({
			userId,
			kind: "read-status",
			markedRead: status === "read",
			at: deps.now(),
			articleId: updated.id,
			campaignId: updated.suggestionAttribution?.campaignId,
		});
		return { status: "ok", article: await projectArticle(userId, updated) };
	}

	return {
		listReadlist: async ({ userId, readlist, status, sort, order, page, pageSize }) => {
			const query = {
				userId,
				status,
				sort,
				order,
				page,
				pageSize,
				excludeContent: true,
				includeTotal: true,
			};
			const result = await (readlist === undefined
				? deps.findArticlesAcrossReadlists(query)
				: readlist === DEFAULT_READLIST_SLUG
					? deps.findArticlesByUser(query)
					: deps.findReadlistArticles({ ...query, readlist }));
			assert(result.total !== undefined, "includeTotal query must return a total");
			const membership = await deps.resolveReadlistMembership({
				userId,
				urls: result.articles.map((article) => article.url),
			});
			return {
				total: result.total,
				page: result.page,
				pageSize: result.pageSize,
				articles: result.articles.map((article) => {
					const readlists = membership.get(article.url);
					assert(readlists, "membership must include each requested URL");
					return toMcpArticle(article, readlists);
				}),
			};
		},

		getArticle: async ({ userId, id }) => {
			const owned = await deps.resolveOwnedArticle({ userId, id });
			return owned ? projectArticle(userId, owned.article) : null;
		},

		getArticleContent: async ({ userId, id }) => {
			const owned = await deps.resolveOwnedArticle({ userId, id });
			if (!owned) return { status: "not_found" };
			const { article } = owned;
			const stored = await deps.readArticleContent({ url: article.url, viewer: viewerFor(userId) });
			if (stored.kind === "not-an-article") return { status: "not_an_article" };
			if (stored.kind === "missing") return { status: await findMissingTextStatus(article) };
			await deps.recordEngagementActivity({
				userId,
				kind: "mcp-content",
				at: deps.now(),
				articleId: article.id,
				campaignId: article.suggestionAttribution?.campaignId,
			});
			return { status: "ready", content: stored.body };
		},

		getArticleSummary: async ({ userId, id, generatedContent }) => {
			const owned = await deps.resolveOwnedArticle({ userId, id });
			if (!owned) return { status: "not_found" };
			const { article } = owned;
			if (isNonArticleHost(article.url)) return { status: "not_an_article" };
			const summary = await deps.findGeneratedSummary({ url: article.url, viewer: viewerFor(userId), generatedContent });
			if (summary?.status === "ready") {
				await deps.recordEngagementActivity({
					userId,
					kind: "mcp-summary",
					at: deps.now(),
					articleId: article.id,
					campaignId: article.suggestionAttribution?.campaignId,
				});
			}
			return toSummaryResult(summary);
		},

		getRelatedArticles: async ({ userId, id, generatedContent }) => {
			const owned = await deps.resolveOwnedArticle({ userId, id });
			if (!owned) return { status: "not_found" };
			if (owned.readlist !== DEFAULT_READLIST_SLUG) return { status: "skipped" };
			const { article } = owned;
			const related = await deps.findRelatedArticles({
				userId,
				url: article.url,
				generatedContent,
			});
			return toRelatedResult(related);
		},

		markAsRead: ({ userId, id }) => changeStatus({ userId, id, status: "read" }),

		markAsUnread: ({ userId, id }) =>
			changeStatus({ userId, id, status: "unread" }),
	};
}
