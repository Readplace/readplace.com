import { z } from "zod";
import { HAND_PICKED_SCOPE } from "../pages/readlist/built-in-readlists";
import type { ArticleStatus } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type { SortOrder } from "@packages/provider-contracts/article-store";
import { type ReadlistDiscovery, discoveryParams, parseReadlistUrl } from "../pages/readlist/readlist.url";

export type ReadlistQueryKey = "queue" | "readlist";

export const FIND_ARTICLES_PARAM = { name: "find", value: "articles" } as const;

export interface CollectionQueryParams {
	readlistKey: ReadlistQueryKey;
	readlist?: ReadlistSlug;
	status?: ArticleStatus;
	order?: SortOrder;
	findArticles?: { discovery: ReadlistDiscovery | undefined };
	at?: Date;
	page?: number;
	url?: string;
	lookup?: boolean;
}

export function buildQueryString(params: CollectionQueryParams): string {
	const search = new URLSearchParams();
	if (params.readlist === HAND_PICKED_SCOPE) search.set("scope", "hand-picked");
	else if (params.readlist && params.readlist !== DEFAULT_READLIST_SLUG) search.set(params.readlistKey, params.readlist);
	if (params.status) search.set("status", params.status);
	if (params.order) search.set("order", params.order);
	const criteria = discoveryParams(params.findArticles?.discovery);
	if (criteria.length > 0) {
		search.set(FIND_ARTICLES_PARAM.name, FIND_ARTICLES_PARAM.value);
		for (const [key, value] of criteria) search.append(key, value);
	}
	if (params.at) search.set("at", params.at.toISOString());
	if (params.page) search.set("page", String(params.page));
	if (params.lookup) search.set("lookup", "1");
	if (params.url) search.set("url", params.url);
	const qs = search.toString();
	return qs ? `?${qs}` : "";
}

export function findArticlesOf(query: Record<string, unknown>): CollectionQueryParams["findArticles"] {
	return query[FIND_ARTICLES_PARAM.name] === FIND_ARTICLES_PARAM.value
		? { discovery: parseReadlistUrl(query).discovery }
		: undefined;
}

const MINUTE_MS = 60_000;

export function measuredAtOf(input: { requested: unknown; now: Date }): Date {
	const requested = z.iso.datetime().safeParse(input.requested);
	const at = requested.success ? new Date(requested.data) : undefined;
	return at !== undefined && at <= input.now
		? at
		: new Date(Math.floor(input.now.getTime() / MINUTE_MS) * MINUTE_MS);
}
