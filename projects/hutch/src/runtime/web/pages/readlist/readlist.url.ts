import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import { z } from "zod";
import {
	readlistFilterOf,
	SenderSelectionSchema,
	type ReadlistFilter,
	type SenderSelection,
} from "@packages/domain/article";
import {
	DEFAULT_READLIST_SLUG,
	type ReadlistFitOverrideId,
	ReadlistSlugSchema,
	type ReadlistSlug,
} from "@packages/domain/readlist";
import type { SortOrder } from "@packages/provider-contracts/article-store";
import { TAB_IDS, type TabId, tabQuery } from "./readlist.tabs";

/** Single source of truth for where the readlist router is mounted. Its redirects,
 * links and analytics paths — plus the skipped-import cookie scope and the
 * query strings built here — all derive from this constant so they can't drift
 * from the mount point. */
export const READLIST_PATH = "/queue";
export const ALL_READLIST_PATH = `${READLIST_PATH}?queue=${DEFAULT_READLIST_SLUG}`;

export type LinkParams = readonly (readonly [string, string])[];

export interface ReadlistDiscovery extends ReadlistFilter {
	q?: string;
}

export type ManagedArticleSource = "picked" | "bulk" | "unknown" | "sender";

export interface ReadlistUrlState {
	managedSource?: ManagedArticleSource;
	senders?: SenderSelection;
	readlist: ReadlistSlug;
	tab: TabId;
	order?: SortOrder;
	discovery?: ReadlistDiscovery;
	page: number;
}

const MAX_SEARCH_LENGTH = 200;

const RepeatableParam = z.union([z.string(), z.array(z.string())]).optional().catch(undefined);

const ReadlistQuerySchema = z.looseObject({
	readlist: ReadlistSlugSchema.optional().catch(undefined),
	queue: ReadlistSlugSchema.optional().catch(undefined),
	tab: z.enum(TAB_IDS).optional().catch(undefined),
	status: z.enum(["unread", "read"]).optional().catch(undefined),
	order: z.enum(["asc", "desc"]).optional().catch(undefined),
	q: z.string().optional().catch(undefined),
	time: RepeatableParam,
	saved: RepeatableParam,
	page: z.coerce.number().int().min(1).optional().catch(undefined),
});

function listOf(value: string | string[] | undefined): string[] {
	if (value === undefined) return [];
	return Array.isArray(value) ? value : [value];
}

function searchQueryOf(raw: string | undefined): string | undefined {
	if (raw === undefined) return undefined;
	const q = raw.replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_LENGTH).trimEnd();
	return q === "" ? undefined : q;
}

export function hasDiscoveryFilters(discovery: ReadlistFilter): boolean {
	return discovery.time.length > 0 || discovery.saved.length > 0;
}

function discoveryOf(parsed: z.infer<typeof ReadlistQuerySchema>): ReadlistDiscovery | undefined {
	const discovery: ReadlistDiscovery = {
		q: searchQueryOf(parsed.q),
		...readlistFilterOf({ time: listOf(parsed.time), saved: listOf(parsed.saved) }),
	};
	const active = discovery.q !== undefined || hasDiscoveryFilters(discovery);
	return active ? discovery : undefined;
}

function senderSelectionOf(query: Record<string, unknown>): SenderSelection | undefined {
	if (query.senders === "all") return "all";
	const addresses = listOf(RepeatableParam.parse(query.sender)).filter(address => address !== "" && address.length <= 320);
	const selection = SenderSelectionSchema.safeParse([...new Set(addresses)]);
	return selection.success ? selection.data : undefined;
}

export function senderParams(senders: SenderSelection | undefined): LinkParams {
	if (senders === undefined) return [];
	if (senders === "all") return [["senders", "all"]];
	return senders.map(address => ["sender", address] as const);
}

export function parseReadlistUrl(query: Record<string, unknown>): ReadlistUrlState {
	const parsed = ReadlistQuerySchema.parse(query);
	const source = z.enum(["picked", "bulk", "unknown", "sender"]).safeParse(query.source);
	const tab = parsed.tab ?? (parsed.status === "read" ? "done" : "queue");
	const senders = source.success && source.data === "sender" ? senderSelectionOf(query) : undefined;
	return {
		readlist: parsed.readlist ?? parsed.queue ?? (query.scope === "hand-picked" ? HAND_PICKED_SCOPE : DEFAULT_READLIST_SLUG),
		tab,
		...(source.success ? { managedSource: source.data, ...(senders ? { senders } : {}) } : {}),
		order: parsed.order,
		discovery: discoveryOf(parsed),
		page: parsed.page ?? 1,
	};
}

export function discoveryParams(discovery: ReadlistDiscovery | undefined): LinkParams {
	if (discovery === undefined) return [];
	return [
		...(discovery.q === undefined ? [] : [["q", discovery.q] as const]),
		...discovery.time.map((value) => ["time", value] as const),
		...discovery.saved.map((value) => ["saved", value] as const),
	];
}

function readlistQueryString(state: Partial<ReadlistUrlState>, extraParams: LinkParams = []): string {
	const params = new URLSearchParams();
	const tab = state.tab ?? "queue";
	const { defaultOrder } = tabQuery(tab);

	if (state.managedSource) params.set("source", state.managedSource);
	if (state.managedSource === "sender") {
		for (const [key, value] of senderParams(state.senders)) params.append(key, value);
	}
	if (state.readlist === HAND_PICKED_SCOPE) {
		params.set("scope", "hand-picked");
	} else if (state.readlist && state.readlist !== DEFAULT_READLIST_SLUG) {
		params.set("queue", state.readlist);
	}
	if (tab !== "queue") {
		params.set("tab", tab);
	}
	if (state.order && state.order !== defaultOrder) {
		params.set("order", state.order);
	}
	for (const [key, value] of discoveryParams(state.discovery)) {
		params.append(key, value);
	}
	if (state.page && state.page > 1) {
		params.set("page", String(state.page));
	}
	for (const [key, value] of extraParams) {
		params.append(key, value);
	}

	return params.toString();
}

export function buildReadlistUrl(state: Partial<ReadlistUrlState>, extraParams: LinkParams = []): string {
	const qs = readlistQueryString(state, extraParams);
	if (qs) return `${READLIST_PATH}?${qs}`;
	return state.readlist === DEFAULT_READLIST_SLUG ? ALL_READLIST_PATH : READLIST_PATH;
}

export function readlistReturnQuery(state: Partial<ReadlistUrlState>): string {
	const qs = readlistQueryString(state);
	return qs ? `?${qs}` : "";
}

export const READLIST_COUNTS_PATH = `${READLIST_PATH}/counts`;

export const READLIST_SAVE_PATH = `${READLIST_PATH}/save`;

const READLIST_FILTERS_PATH = `${READLIST_PATH}/filters`;

export const READLIST_CREATE_PATH = `${READLIST_PATH}/queues`;

export const READLIST_DISMISS_ONBOARDING_PATH = `${READLIST_PATH}/dismiss-onboarding`;

export const READLIST_EMAIL_STEP_DONE_PATH = `${READLIST_PATH}/onboarding/email/done`;

export const READLIST_GMAIL_STEP_DISMISS_PATH = `${READLIST_PATH}/onboarding/gmail/dismiss`;

export const READLIST_SMART_SECTION_ID = "readlist-smart";

export function readlistRenamePath(readlist: ReadlistSlug): string {
	return `${READLIST_CREATE_PATH}/${readlist}/rename`;
}

export function readlistPinPath(readlist: ReadlistSlug): string {
	return `${READLIST_CREATE_PATH}/${readlist}/pin`;
}

export function readlistUnpinPath(readlist: ReadlistSlug): string {
	return `${READLIST_CREATE_PATH}/${readlist}/unpin`;
}

export function readlistPreferencesPath(readlist: ReadlistSlug): string {
	return `${READLIST_CREATE_PATH}/${readlist}/preferences`;
}

export const PURPOSE_ORIGINS = [...TAB_IDS, "preferences"] as const;

export type PurposeOrigin = (typeof PURPOSE_ORIGINS)[number];

export function readlistPurposeActionPath(input: { readlist: ReadlistSlug; from: PurposeOrigin }): string {
	const path = readlistPreferencesPath(input.readlist);
	return input.from === "preferences" ? path : `${path}?from=${input.from}`;
}

export function readlistPurposeLandingPath(input: { readlist: ReadlistSlug; from: PurposeOrigin }): string {
	return input.from === "preferences"
		? readlistPreferencesPath(input.readlist)
		: buildReadlistUrl({ readlist: input.readlist, tab: input.from });
}

export function readlistPreferencesInboxesPath(readlist: ReadlistSlug): string {
	return `${readlistPreferencesPath(readlist)}/inboxes`;
}

export function readlistPreferencesInboxesCreatePath(readlist: ReadlistSlug): string {
	return `${readlistPreferencesInboxesPath(readlist)}/create`;
}

export function readlistFitOverrideDeletePath(readlist: ReadlistSlug, id: ReadlistFitOverrideId): string {
	return `${readlistPreferencesPath(readlist)}/overrides/${encodeURIComponent(id)}/delete`;
}

export function readlistDeletePath(readlist: ReadlistSlug): string {
	return `${READLIST_CREATE_PATH}/${readlist}/delete`;
}

export function buildReadlistCountsUrl(state: Partial<ReadlistUrlState>): string {
	const qs = readlistQueryString(state);
	return qs ? `${READLIST_COUNTS_PATH}?${qs}` : READLIST_COUNTS_PATH;
}

export function buildReadlistFiltersUrl(state: Partial<ReadlistUrlState>, extraParams: LinkParams = []): string {
	const qs = readlistQueryString(state, extraParams);
	return qs ? `${READLIST_FILTERS_PATH}?${qs}` : READLIST_FILTERS_PATH;
}

export function canonicalReadlistPageRedirect(input: {
	state: ReadlistUrlState;
	total: number;
	pageSize: number;
	extraParams?: LinkParams;
}): string | undefined {
	const totalPages = Math.max(1, Math.ceil(input.total / input.pageSize));
	if (input.state.page <= totalPages) return undefined;
	return buildReadlistUrl({ ...input.state, page: totalPages }, input.extraParams);
}
