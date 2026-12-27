import assert from "node:assert";
import { isNewsletterIssueKey, isNonArticleHost } from "@packages/domain/article";
import type { ReadlistSlug, UnreadSavesCursor } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { FindArticleCrawlStatuses } from "@packages/provider-contracts/article-crawl";
import type {
	AcceptedSmartFiling,
	FindReadlistStandings,
	FindUnreadSaves,
	ReadlistStanding,
	UnreadSave,
} from "@packages/provider-contracts/article-store";
import { acceptedFilingFor } from "../match-smart-readlists/settle-smart-match";

const PAGE_ROWS = 200;
const RESERVED_KEY_PREFIX = "readplace:";
const BOOKMARK_KEY_PREFIX = "readplace:bookmark/";

interface CheckScope {
	userId: UserId;
	readlist: ReadlistSlug;
	revision: number;
	savedAtOrBefore: Date;
}

type LeftAlone = { kind: "newsletter-link" } | { kind: "passed-over" };

type ArticleSort = LeftAlone | { kind: "half-filed"; filing: AcceptedSmartFiling } | { kind: "settled" | "unchecked" | "ask" };

export type ArticleToCheck = Pick<UnreadSave, "storedKey" | "savedAt" | "cursor"> & ArticleSort;

export type CountArticlesToCheck = (params: CheckScope) => Promise<{ total: number; leftOut: number }>;

export type FindArticlesToCheck = (
	params: CheckScope & { cursor: UnreadSavesCursor | undefined },
) => Promise<{ articles: ArticleToCheck[]; nextCursor: UnreadSavesCursor | undefined }>;

function urlOf(storedKey: string): string {
	return `https://${storedKey}`;
}

function isBookmark({ storedKey }: UnreadSave): boolean {
	return storedKey.startsWith(BOOKMARK_KEY_PREFIX);
}

function leftAloneOf(params: { save: UnreadSave; scope: CheckScope }): LeftAlone | undefined {
	const { save, scope } = params;
	const { storedKey } = save;
	if (save.provenance?.kind === "email" && !isNewsletterIssueKey({ storedKey, userId: scope.userId })) {
		return { kind: "newsletter-link" };
	}
	const judgedAt = save.revisions.get(scope.readlist);
	if (judgedAt !== undefined && judgedAt >= scope.revision) return { kind: "passed-over" };
	if (storedKey.startsWith(RESERVED_KEY_PREFIX) && !isBookmark(save)) return { kind: "passed-over" };
	return undefined;
}

function sortBeforeStandings(params: { save: UnreadSave; scope: CheckScope }): ArticleSort | undefined {
	const { save, scope } = params;
	const leftAlone = leftAloneOf(params);
	if (leftAlone) return leftAlone;
	const filing = acceptedFilingFor({
		filings: save.filings,
		readlist: scope.readlist,
		revision: scope.revision,
		requestedAt: save.savedAt,
	});
	if (filing) return { kind: "half-filed", filing };
	return isNonArticleHost(urlOf(save.storedKey)) ? { kind: "settled" } : undefined;
}

function isSettled(params: { save: UnreadSave; standing: ReadlistStanding }): boolean {
	const { save, standing } = params;
	if (standing.held) return true;
	return [save.removedAt, standing.removedAt].some((removedAt) => removedAt !== undefined && removedAt > save.savedAt);
}

export function initFindArticlesToCheck(deps: {
	findUnreadSaves: FindUnreadSaves;
	findReadlistStandings: FindReadlistStandings;
	findArticleCrawlStatuses: FindArticleCrawlStatuses;
}): { countArticlesToCheck: CountArticlesToCheck; findArticlesToCheck: FindArticlesToCheck } {
	const readPage = (params: { scope: CheckScope; cursor: UnreadSavesCursor | undefined }) =>
		deps.findUnreadSaves({
			userId: params.scope.userId,
			readlist: params.scope.readlist,
			savedAtOrBefore: params.scope.savedAtOrBefore,
			limit: PAGE_ROWS,
			cursor: params.cursor,
		});

	const countArticlesToCheck: CountArticlesToCheck = async (scope) => {
		let total = 0;
		let leftOut = 0;
		let cursor: UnreadSavesCursor | undefined;
		do {
			const page = await readPage({ scope, cursor });
			const kinds = page.saves.map((save) => leftAloneOf({ save, scope })?.kind);
			total += kinds.filter((kind) => kind === undefined).length;
			leftOut += kinds.filter((kind) => kind === "newsletter-link").length;
			cursor = page.nextCursor;
		} while (cursor);
		return { total, leftOut };
	};

	const findArticlesToCheck: FindArticlesToCheck = async ({ cursor, ...scope }) => {
		const { saves, nextCursor } = await readPage({ scope, cursor });
		const sorted = new Map<UnreadSave, ArticleSort>();
		const undecided: UnreadSave[] = [];
		for (const save of saves) {
			const sort = sortBeforeStandings({ save, scope });
			if (sort) sorted.set(save, sort);
			else undecided.push(save);
		}
		const standings = await deps.findReadlistStandings({
			userId: scope.userId,
			readlist: scope.readlist,
			storedKeys: undecided.map(({ storedKey }) => storedKey),
		});
		const open: UnreadSave[] = [];
		for (const save of undecided) {
			const standing = standings.get(save.storedKey);
			assert(standing, "every stored key asked for has a standing");
			if (isSettled({ save, standing })) sorted.set(save, { kind: "settled" });
			else if (isBookmark(save)) sorted.set(save, { kind: "unchecked" });
			else open.push(save);
		}
		const crawls = await deps.findArticleCrawlStatuses(open.map(({ storedKey }) => urlOf(storedKey)));
		for (const save of open) {
			sorted.set(save, { kind: crawls.get(urlOf(save.storedKey))?.status === "pending" ? "unchecked" : "ask" });
		}
		return {
			articles: saves.map((save) => {
				const sort = sorted.get(save);
				assert(sort, "every save on the page is sorted");
				return { storedKey: save.storedKey, savedAt: save.savedAt, cursor: save.cursor, ...sort };
			}),
			nextCursor,
		};
	};

	return { countArticlesToCheck, findArticlesToCheck };
}
