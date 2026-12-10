import { newsletterSourceStore, type NewsletterSourceDependencies } from "./newsletter-source";
import type { ManagedArticleSource } from "./readlist.url";
import type { SenderSelection } from "@packages/domain/article";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type {
	CountArticlesByUser,
	CountReadlistArticles,
	DeleteArticle,
	FindArticleById,
	FindArticlesByUser,
	FindReadlistArticles,
	MarkArticleViewed,
	MarkReadlistArticleViewed,
} from "@packages/provider-contracts/article-store";
import {
	bindArticleStoreToReadlist,
	type ReadlistBoundArticleStoreDependencies,
} from "@packages/save-article";

export interface ReadlistScopedStore {
	findArticlesByUser: FindArticlesByUser;
	countArticlesByUser: CountArticlesByUser;
	findArticleById: FindArticleById;
	deleteArticle: DeleteArticle;
	markArticleViewed: MarkArticleViewed;
}

export interface ReadlistScopedStoreDependencies
	extends ReadlistBoundArticleStoreDependencies, NewsletterSourceDependencies,
		ReadlistScopedStore {
	findReadlistArticles: FindReadlistArticles;
	countReadlistArticles: CountReadlistArticles;
	markReadlistArticleViewed: MarkReadlistArticleViewed;
}

export function readlistScopedStore(
	deps: ReadlistScopedStoreDependencies,
	readlist: ReadlistSlug,
	managedSource?: ManagedArticleSource,
	senders?: SenderSelection,
): ReadlistScopedStore {
	const mainline: ReadlistScopedStore = {
		findArticlesByUser: deps.findArticlesByUser,
		countArticlesByUser: deps.countArticlesByUser,
		findArticleById: deps.findArticleById,
		deleteArticle: deps.deleteArticle,
		markArticleViewed: deps.markArticleViewed,
	};
	if (managedSource) {
		const holdings = readlistScopedStore(deps, readlist);
		if (managedSource === "sender") return { ...holdings, ...newsletterSourceStore({ ...deps, findArticleById: holdings.findArticleById }, senders) };
		if (managedSource === "picked" && readlist === DEFAULT_READLIST_SLUG) return readlistScopedStore(deps, HAND_PICKED_SCOPE);
		if (managedSource === "picked" && readlist === HAND_PICKED_SCOPE) return holdings;
		if (managedSource === "picked" || readlist === HAND_PICKED_SCOPE) {
			const matching = async (query: Parameters<FindArticlesByUser>[0]) => {
				const rows = [];
				const list = readlist === HAND_PICKED_SCOPE ? deps.findArticlesByUser : holdings.findArticlesByUser;
				const managedOrigin = managedSource === "picked" ? undefined : managedSource;
				let page = 1;
				for (;;) {
					const batch = await list({ ...query, managedOrigin, page, pageSize: 32 });
					const picks = await Promise.all(batch.articles.map(article => readlist === HAND_PICKED_SCOPE
						? article : deps.findArticleById(article.id, query.userId)));
					rows.push(...batch.articles.filter((_, index) => picks[index]?.personalPickedAt));
					if (!batch.hasMore) return rows;
					page++;
				}
			};
			return {
				...holdings,
				countArticlesByUser: async query => Math.min((await matching(query)).length, query.countLimit ?? Infinity),
				findArticlesByUser: async query => {
					const rows = await matching(query);
					const page = query.page ?? 1;
					const pageSize = query.pageSize ?? 20;
					return { articles: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, hasMore: page * pageSize < rows.length, page, pageSize };
				},
			};
		}
		const source = { managedOrigin: managedSource };
		return {
			...holdings,
			findArticlesByUser: query => holdings.findArticlesByUser({ ...query, ...source }),
			countArticlesByUser: query => holdings.countArticlesByUser({ ...query, ...source }),
		};
	}
	if (readlist === DEFAULT_READLIST_SLUG) return mainline;
	if (readlist === HAND_PICKED_SCOPE) return {
		...mainline,
		findArticlesByUser: query => deps.findArticlesByUser({ ...query, personalScope: "picked" }),
		countArticlesByUser: async query => {
			if (query.status) return deps.countArticlesByUser({ ...query, personalScope: "picked" });
			const unread = await deps.countArticlesByUser({ ...query, personalScope: "picked", status: "unread" });
			if (query.countLimit !== undefined && unread >= query.countLimit) return query.countLimit;
			return unread + await deps.countArticlesByUser({ ...query, countLimit: query.countLimit === undefined ? undefined : query.countLimit - unread, personalScope: "picked", status: "read" });
		},
		findArticleById: async (id, userId) => {
			const article = await deps.findArticleById(id, userId);
			return article?.personalPickedAt ? article : null;
		},
	};
	return {
		...mainline,
		...bindArticleStoreToReadlist(deps, readlist),
		findArticlesByUser: (query) => deps.findReadlistArticles({ ...query, readlist }),
		countArticlesByUser: (query) => deps.countReadlistArticles({ ...query, readlist }),
		markArticleViewed: ({ userId, url, at }) =>
			deps.markReadlistArticleViewed({ userId, readlist, url, at }),
	};
}
