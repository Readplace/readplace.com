import {
	type DisplayableReadTime,
	type GeneratedContentAccess,
	ownedEnclosure,
	type ReaderArticleHashId,
	type SavedArticle,
	viewerFor,
} from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { FindArticlesByUser } from "@packages/provider-contracts/article-store";
import { displayableTime } from "../../../shared/displayable-time";
import { tabQuery } from "../readlist.tabs";
import { hasDiscoveryFilters, type ReadlistUrlState } from "../readlist.url";
import { longestWithin, type MinutesToSpare } from "./longest-within";

const CRAWLS_READ = 20;
const ARTICLES_OFFERED = 2;

export interface MinutesToSpareArticle {
	id: ReaderArticleHashId;
	savedAt: Date;
	minutes: number;
	time: DisplayableReadTime;
	article: SavedArticle;
}

export function minutesToSpareOffered(page: { state: ReadlistUrlState; rowCount: number }): boolean {
	const { state, rowCount } = page;
	return (
		state.tab === "queue" &&
		state.page === 1 &&
		rowCount > ARTICLES_OFFERED &&
		!state.discovery?.q &&
		!(state.discovery && hasDiscoveryFilters(state.discovery)) &&
		state.managedSource === undefined
	);
}

export function initFindMinutesToSpare(deps: {
	findArticlesByUser: FindArticlesByUser;
	loadCrawls: (articles: readonly SavedArticle[]) => Promise<ReadonlyMap<string, ArticleCrawl | undefined>>;
}) {
	return async (request: {
		userId: UserId;
		limit: MinutesToSpare;
		generatedContent: GeneratedContentAccess;
	}): Promise<MinutesToSpareArticle[]> => {
		const { userId, limit, generatedContent } = request;
		const { status, sort } = tabQuery("queue");
		const viewer = viewerFor(userId);
		const { articles } = await deps.findArticlesByUser({
			userId,
			status,
			sort,
			page: 1,
			pageSize: Number.MAX_SAFE_INTEGER,
			excludeContent: true,
			discovery: { terms: [], readTimeRanges: [{ belowMinutes: limit + 1 }], savedAtRanges: [], generatedContent },
		});
		const candidates = articles.flatMap((article): MinutesToSpareArticle[] => {
			if (article.servedBody.kind === "withheld") return [];
			const time = displayableTime({ article, enclosure: ownedEnclosure({ viewer, article }) });
			if (time === undefined) return [];
			return [{ id: article.id, savedAt: article.savedAt, minutes: Number(time.value), time, article }];
		});
		const longest = longestWithin({ limit, candidates }).slice(0, CRAWLS_READ);
		const crawls = await deps.loadCrawls(longest.map(({ article }) => article));
		return longest
			.filter(({ article }) => {
				const crawlStatus = crawls.get(article.url)?.status;
				return crawlStatus === undefined || crawlStatus === "ready";
			})
			.slice(0, ARTICLES_OFFERED);
	};
}
