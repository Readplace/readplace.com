import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	type ArticleBody,
	GENERATED_CONTENT_OUTSIDE_A_REQUEST,
	isPrivateItemUrl,
	type SavedArticle,
	viewerFor,
} from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { ArticleCrawl, FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type {
	DigestCandidate,
	DigestPageCursor,
	FindUnreadSavesForDigest,
	ReadArticleContent,
} from "@packages/provider-contracts/article-store";
import { WEEKLY_BOOK_ARTICLE_LIMIT } from "../domain/email/weekly-book";
import type { RequestResolutionOnView } from "../domain/resolve-on-view/request-resolution-on-view";
import { CONSENT_SEED_ARTICLE_URL } from "../web/oauth/consent-seed-save";
import { isEpubArticle } from "../web/shared/epub/epub-article";
import { isAwaitingReader } from "../web/shared/ocr-pages-hold";

const PAGE_SIZE = 50;
const MAX_ROWS_RETURNED = 200;
const MAX_RESOLUTIONS = 10;
const CONSENT_SEED_ARTICLE_KEY = ArticleResourceUniqueId.parse(CONSENT_SEED_ARTICLE_URL).value;

export interface WeeklyBookArticle {
	article: SavedArticle;
	contentHtml: ArticleBody;
}

export type PickWeeklyBookArticles = (input: { userId: UserId; now: Date }) => Promise<WeeklyBookArticle[]>;

function belongsInABook({ article, purgedAt }: DigestCandidate): boolean {
	return (
		isEpubArticle({ ...article, purgedAt }) &&
		!isPrivateItemUrl(article.url) &&
		ArticleResourceUniqueId.parse(article.url).value !== CONSENT_SEED_ARTICLE_KEY
	);
}

export function initPickWeeklyBookArticles(deps: {
	findUnreadSavesForDigest: FindUnreadSavesForDigest;
	readArticleContent: ReadArticleContent;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	requestResolutionOnView: RequestResolutionOnView;
}): PickWeeklyBookArticles {
	return async ({ userId, now }) => {
		const viewer = viewerFor(userId);
		const picked: WeeklyBookArticle[] = [];
		const waiting: { url: string; crawl: ArticleCrawl; summary: undefined }[] = [];

		const consider = async (candidate: DigestCandidate): Promise<void> => {
			const { article } = candidate;
			if (!belongsInABook(candidate)) return;
			if (candidate.readerAvailableAt === undefined) {
				if (waiting.length === MAX_RESOLUTIONS) return;
				const crawl = await deps.findArticleCrawlStatus(article.url);
				if (crawl?.status === "unsupported" && isAwaitingReader(crawl.reason)) {
					waiting.push({ url: article.url, crawl, summary: undefined });
				}
				return;
			}
			const stored = await deps.readArticleContent({ url: article.url, viewer });
			if (stored.kind === "article") picked.push({ article, contentHtml: stored.body });
		};

		let returned = 0;
		let cursor: DigestPageCursor | undefined;
		do {
			const page = await deps.findUnreadSavesForDigest({
				userId,
				savedAtOrBefore: now,
				emailFilter: { kind: "not-in-weekly-book" },
				limit: Math.min(PAGE_SIZE, MAX_ROWS_RETURNED - returned),
				cursor,
			});
			returned += page.candidates.length;
			for (const candidate of page.candidates) {
				if (picked.length === WEEKLY_BOOK_ARTICLE_LIMIT) break;
				await consider(candidate);
			}
			cursor = page.nextCursor;
		} while (cursor !== undefined && picked.length < WEEKLY_BOOK_ARTICLE_LIMIT && returned < MAX_ROWS_RETURNED);

		if (waiting.length > 0) {
			await deps.requestResolutionOnView({
				surface: "weekly-book",
				viewer,
				generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
				viewerCanCapture: false,
				articles: waiting,
			});
		}
		return picked;
	};
}
