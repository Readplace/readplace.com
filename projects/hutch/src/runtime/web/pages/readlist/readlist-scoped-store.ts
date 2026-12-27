import type { ManagedArticleSource } from "./readlist.url";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import { discoveryNeedsArticle, isWrapperUrl, ReaderArticleHashId, type SavedArticle, type SearchMatch, type SenderSelection } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type {
	CountArticlesByUser,
	CountReadlistArticles,
	DeleteArticle,
	FindArticleById,
	FindArticlesByUser,
	FindArticlesQuery,
	FindReadlistArticles,
	ListUserSavesForUrls,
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
	extends ReadlistBoundArticleStoreDependencies, ReadlistScopedStore {
	findReadlistArticles: FindReadlistArticles;
	countReadlistArticles: CountReadlistArticles;
	markReadlistArticleViewed: MarkReadlistArticleViewed;
	listUserSavesForUrls: ListUserSavesForUrls;
}

const PICK_CANDIDATE_BATCH = 32;
const NO_SAVES: Awaited<ReturnType<ListUserSavesForUrls>> = new Map();

function routedByUrl(article: SavedArticle): boolean {
	return article.bookmark === undefined && !isWrapperUrl(article.url) && article.id.value === ReaderArticleHashId.from(article.url).value;
}

async function pickedAmong(deps: ReadlistScopedStoreDependencies, userId: UserId, articles: readonly SavedArticle[]): Promise<boolean[]> {
	const byUrl = articles.map(routedByUrl);
	const ordinaryUrls = articles.filter((_, index) => byUrl[index]).map(article => article.url);
	const [saves, routed] = await Promise.all([
		ordinaryUrls.length > 0
			? deps.listUserSavesForUrls({ userId, urls: ordinaryUrls, readlists: [DEFAULT_READLIST_SLUG] })
			: NO_SAVES,
		Promise.all(articles.map((article, index) => byUrl[index] ? null : deps.findArticleById(article.id, userId))),
	]);
	return articles.map((article, index) => byUrl[index]
		? saves.get(article.url)?.some(save => save.readlist === undefined && save.picked === true) === true
		: routed[index]?.personalPickedAt !== undefined);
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
		if (managedSource === "sender" && senders === undefined) return {
			...holdings,
			findArticlesByUser: async query => ({ articles: [], total: 0, hasMore: false, page: query.page ?? 1, pageSize: query.pageSize ?? 20 }),
			countArticlesByUser: async () => 0,
		};
		if (managedSource === "picked" && readlist === DEFAULT_READLIST_SLUG) return readlistScopedStore(deps, HAND_PICKED_SCOPE);
		if (managedSource === "picked" && readlist === HAND_PICKED_SCOPE) return holdings;
		if (managedSource === "picked") {
			const walk = async (candidates: Omit<FindArticlesQuery, "page" | "pageSize" | "includeTotal">, bounds: { skip: number; keep: number; stopAt: number }) => {
				const rows: SavedArticle[] = [];
				const searchMatches = new Map<string, SearchMatch>();
				const readsWholeReadlist = candidates.discovery !== undefined && discoveryNeedsArticle(candidates.discovery);
				const pageSize = readsWholeReadlist ? Number.MAX_SAFE_INTEGER : PICK_CANDIDATE_BATCH;
				let matched = 0;
				for (let page = 1; ; page++) {
					const found = await holdings.findArticlesByUser({ ...candidates, page, pageSize, includeTotal: false });
					for (let start = 0; start < found.articles.length; start += PICK_CANDIDATE_BATCH) {
						const batch = found.articles.slice(start, start + PICK_CANDIDATE_BATCH);
						const picks = await pickedAmong(deps, candidates.userId, batch);
						for (const [index, article] of batch.entries()) {
							if (!picks[index]) continue;
							matched++;
							if (matched > bounds.skip && rows.length < bounds.keep) {
								rows.push(article);
								const match = found.searchMatches?.get(article.id.value);
								if (match) searchMatches.set(article.id.value, match);
							}
							if (matched >= bounds.stopAt) return { rows, searchMatches, matched, exhausted: false };
						}
					}
					if (!found.hasMore) return { rows, searchMatches, matched, exhausted: true };
				}
			};
			return {
				...holdings,
				countArticlesByUser: async ({ countLimit, ...query }) => {
					if (countLimit === 0) return 0;
					return (await walk({ ...query, excludeContent: true }, { skip: 0, keep: 0, stopAt: countLimit ?? Infinity })).matched;
				},
				findArticlesByUser: async ({ page = 1, pageSize = 20, includeTotal, ...query }) => {
					const skip = (page - 1) * pageSize;
					const { rows, searchMatches, matched, exhausted } = await walk(query, { skip, keep: pageSize, stopAt: includeTotal === false ? skip + pageSize + 1 : Infinity });
					return { articles: rows, searchMatches, ...(exhausted && { total: matched }), hasMore: matched > skip + pageSize, page, pageSize };
				},
			};
		}
		const source = managedSource === "sender" ? { senders } : { managedOrigin: managedSource };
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
