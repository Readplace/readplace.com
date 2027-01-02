import { PLATFORM_QUERY } from "@packages/web-shell";
import type { NativeClientPlatform } from "@packages/web-shell";
import { handPicked, HAND_PICKED_SCOPE, builtInCaption, HAND_PICKED_HREF } from "../pages/readlist/built-in-readlists";
import assert from "node:assert";
import type { FindArticlesResult, SortOrder } from "@packages/provider-contracts/article-store";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import { type EnclosureRead, type Highlight, MAX_PAGES_PER_BULK_SAVE, MAX_UPLOAD_CONTENT_BYTES, MAX_BULK_PAGE_CONTENT_BYTES, MAX_UPLOAD_REQUEST_BYTES } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, READLIST_MAX_PER_USER, type ReadlistSlug } from "@packages/domain/readlist";
import type { HomeReadlistPreference } from "@packages/provider-contracts/auth";
import { setHomeReadlistPath } from "../pages/readlist/readlist-home";
import type { AppearancePreference } from "@packages/domain/user";
import type { SirenEntity, SirenLink, SirenMessage } from "./siren";
import { buildPageList, type PageListEntry } from "./page-list";
import { buildTabList, type StatusTab, type TabListEntry } from "./tab-list";
import { buildSortList, type SortListEntry, type SortOption } from "./sort-list";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchApi } from "@packages/translations/hutch-api";
import { buildReadlistList, type CurrentReadlistDestination, type ReadlistDestination, type ReadlistListEntry, type ReadlistOption } from "./readlist-list";
import { readlistHref } from "./readlist-href";
import { READLIST_CREATE_PATH, READLIST_PATH, readlistDeletePath, readlistPinPath, readlistPreferencesPath, readlistRenamePath, readlistUnpinPath } from "../pages/readlist/readlist.url";
import { INTEGRATIONS_PATH } from "../pages/integrations/gmail-connect.url";
import { AGE_RANGE_PATH } from "../pages/age-lock/age-range.page";
import type { AddToReadlistOffer } from "../pages/readlist/add-to-readlist-offer";
import { type CollectionQueryParams, buildQueryString } from "./collection-query";
import { type ReadlistDiscovery, hasDiscoveryFilters } from "../pages/readlist/readlist.url";
import { toArticleSubEntity } from "./article-siren";
import type { ReaderProvenance } from "../shared/article-body/article-header/provenance-label";
import { type FindArticlesProperty, findArticlesAction, findArticlesProperty } from "./find-articles-siren";
import { saveInProgressNotice } from "./save-notice-siren";
import { isOfflinePrefetchPage } from "../shared/offline-prefetch";

interface CollectionWarning {
	readonly code: string;
	readonly message: string;
}

export type CollectionProperties = {
	browseReadlists: {
		rel: string;
		label: string;
		href: string;
		plainHref?: string;
		description?: string;
		preferences?: ReadlistDestination;
		integrations?: ReadlistDestination;
		createReadlist?: ReadlistDestination;
	}[];
	pageSize: number;
	pages: PageListEntry[];
	tabs: TabListEntry[];
	readlists: (ReadlistListEntry & { plainHref?: string })[];
	total?: { label: string };
	sort?: SortListEntry[];
	appearance?: AppearancePreference;
	warning?: CollectionWarning;
	messages?: SirenMessage[];
	hint?: { text: string; link: { label: string; href: string } };
	findArticles?: FindArticlesProperty;
};

const { t } = readerTranslator(hutchApi);

interface ReadlistDestinations {
	readonly current: CurrentReadlistDestination;
	readonly createReadlist?: ReadlistDestination;
}

function readlistDestination(input: { readlist: ReadlistSlug; platform: NativeClientPlatform; offersCreate: boolean }): ReadlistDestinations {
	const platformQuery = `?${PLATFORM_QUERY}=${input.platform}`;
	if (input.readlist !== HAND_PICKED_SCOPE && input.readlist !== DEFAULT_READLIST_SLUG) {
		return { current: { preferences: { label: t("readlistDestination.preferences"), href: `${readlistPreferencesPath(input.readlist)}${platformQuery}` } } };
	}
	const current = { integrations: { label: t("readlistDestination.integrations"), href: `${INTEGRATIONS_PATH}${platformQuery}` } };
	if (!input.offersCreate) return { current };
	return {
		current,
		createReadlist: { label: t("readlistDestination.createReadlist"), href: `${INTEGRATIONS_PATH}${platformQuery}#create-readlist` },
	};
}

function browseDestinations(destinations: ReadlistDestinations) {
	return destinations.createReadlist === undefined
		? destinations.current
		: { ...destinations.current, createReadlist: destinations.createReadlist };
}

export const SEARCH_FIELDS = [
	{ name: "status", type: "text" },
	{ name: "order", type: "text" },
	{ name: "page", type: "number" },
	{ name: "url", type: "url" },
] as const;

export type SearchFieldName = (typeof SEARCH_FIELDS)[number]["name"];

function setHomeAction(input: { target: HomeReadlistPreference; label: string; returnTo: string }) {
	const homePath = new URL(setHomeReadlistPath(input.target), "https://readlist.invalid");
	homePath.searchParams.set("returnTo", input.returnTo);
	return {
		name: "set-home-readlist",
		title: t("homeReadlist.setAction", { label: input.label }),
		href: homePath.pathname + homePath.search,
		method: "POST",
	};
}

function filtersOnly(discovery: ReadlistDiscovery | undefined): ReadlistDiscovery | undefined {
	if (discovery === undefined || !hasDiscoveryFilters(discovery)) return undefined;
	return { time: discovery.time, saved: discovery.saved };
}

export function toArticleCollectionEntity(
	result: FindArticlesResult,
	queryParams: CollectionQueryParams,
	options: {
		pickGesture?: string;
		tabs: readonly StatusTab[];
		readlists: readonly ReadlistOption[];
		pinnedReadlists: readonly ReadlistSlug[];
		addToReadlist: AddToReadlistOffer;
		now: Date;
		warning?: CollectionWarning;
		surfacePlatform?: NativeClientPlatform;
		hasPaidFeatures: boolean;
		showSaveInProgressNotice?: boolean;
		appearance?: AppearancePreference;
		homeHref?: string;
		setHome?: { target: HomeReadlistPreference; label: string };
		crawlByUrl?: ReadonlyMap<string, ArticleCrawl | undefined>;
		enclosureByUrl?: ReadonlyMap<string, EnclosureRead>;
		summaryByUrl?: ReadonlyMap<string, GeneratedSummary | undefined>;
		highlightsByUrl?: ReadonlyMap<string, readonly Highlight[]>;
		readerProvenanceByUrl?: ReadonlyMap<string, ReaderProvenance | undefined>;
		totalLabel?: (input: { total: number }) => string;
		sort?: { options: readonly SortOption[]; current: SortOrder };
		findArticlesMatchedNothing?: boolean;
	},
): SirenEntity {
	const { articles, total, page, pageSize } = result;
	assert(total !== undefined, "Siren collection requires a total");
	const totalPages = Math.ceil(total / pageSize);

	// A native app opens this account href in its own web view. `?platform=` tells
	// the account page which in-app surface to render — no subscribe/reactivate CTA
	// or card management, which both stores' rules forbid (App Store review
	// Guideline 3.1.1). Advertised on the href so already-shipped builds inherit it:
	// they follow the contract's link rather than holding the URL themselves.
	const { surfacePlatform } = options;
	const accountHref = surfacePlatform
		? `/account?${PLATFORM_QUERY}=${surfacePlatform}`
		: "/account";
	const homeHref = options.homeHref ?? HAND_PICKED_HREF;
	const links: SirenLink[] = [
		{ rel: ["self"], href: `/queue${buildQueryString(queryParams)}` },
		{ rel: homeHref === "/queue" ? ["root", "home"] : ["root"], href: "/queue" },
		...(homeHref === "/queue" ? [] : [{ rel: ["home"], href: homeHref }]),
		{ rel: ["account"], title: t("collection.account"), href: accountHref },
	];

	// Older iOS builds resolve the Share-help URL from this rel; the current client
	// holds the path itself and ignores this link, but it stays advertised so those
	// installed builds keep their server-rendered help instead of a bundled fallback.
	// The href is server-internal, so the help page can move without a client release.
	links.push({
		rel: ["add-links-help"],
		title: t("collection.howToAddLinks"),
		href: "/help/add-links",
	});
	links.push({ rel: ["upload"], href: "/upload" });

	if (page > 1) {
		links.push({
			rel: ["prev"],
			href: `/queue${buildQueryString({ ...queryParams, page: page - 1 })}`,
		});
	}

	if (page < totalPages) {
		links.push({
			rel: ["next"],
			...(isOfflinePrefetchPage(page + 1) ? { class: ["offline-prefetch"] } : {}),
			href: `/queue${buildQueryString({ ...queryParams, page: page + 1 })}`,
		});
	}

	const activeDiscovery = queryParams.findArticles?.discovery;
	const keptFilters = filtersOnly(activeDiscovery);
	const placeHref = (readlist: ReadlistSlug) =>
		`/queue${buildQueryString({ readlistKey: queryParams.readlistKey, readlist, findArticles: { discovery: keptFilters } })}`;
	const withPlainHref = <Entry extends { href: string }>(entry: Entry, readlist: ReadlistSlug): Entry & { plainHref?: string } =>
		activeDiscovery === undefined ? entry : { ...entry, plainHref: readlistHref({ readlist, readlistKey: queryParams.readlistKey }) };
	const offersCreate = options.hasPaidFeatures && options.readlists.every((readlist) => readlist.slug === DEFAULT_READLIST_SLUG);
	const destinationsFor = surfacePlatform === undefined
		? undefined
		: (readlist: ReadlistSlug) => readlistDestination({ readlist, platform: surfacePlatform, offersCreate });
	const browseExtras = (input: { readlist: ReadlistSlug; current: boolean }) =>
		input.current && destinationsFor ? browseDestinations(destinationsFor(input.readlist)) : {};
	const handPickedCurrent = queryParams.readlist === HAND_PICKED_SCOPE;
	const filingReadlists = buildReadlistList({
		readlists: options.readlists,
		pinnedReadlists: options.pinnedReadlists,
		currentReadlist: queryParams.readlist === HAND_PICKED_SCOPE ? DEFAULT_READLIST_SLUG : queryParams.readlist ?? DEFAULT_READLIST_SLUG,
		hrefForReadlist: placeHref,
		destinationForCurrent: destinationsFor && ((readlist) => destinationsFor(readlist).current),
	}).map((entry, index) => withPlainHref(entry, options.readlists[index].slug));
	const properties: CollectionProperties = {
		browseReadlists: [
			withPlainHref({
				label: handPicked().label, href: placeHref(HAND_PICKED_SCOPE), description: builtInCaption(HAND_PICKED_SCOPE),
				rel: handPickedCurrent ? "current" : "readlist",
				...browseExtras({ readlist: HAND_PICKED_SCOPE, current: handPickedCurrent }),
			}, HAND_PICKED_SCOPE),
			...filingReadlists.map((entry, index) => ({
				...entry,
				rel: handPickedCurrent ? "readlist" : entry.rel,
				description: builtInCaption(options.readlists[index].slug),
				...browseExtras({ readlist: options.readlists[index].slug, current: !handPickedCurrent && entry.rel === "current" }),
			})),
		],
		pageSize,
		pages: buildPageList({
			currentPage: page,
			totalPages,
			hrefForPage: (pageNumber) => `/queue${buildQueryString({ ...queryParams, page: pageNumber })}`,
		}),
		tabs: buildTabList({
			tabs: options.tabs,
			currentStatus: queryParams.status,
			hrefForStatus: (status) => `/queue${buildQueryString({ readlistKey: queryParams.readlistKey, readlist: queryParams.readlist, status, order: queryParams.order, findArticles: queryParams.findArticles })}`,
		}),
		readlists: filingReadlists,
	};
	if (options.totalLabel) properties.total = { label: options.totalLabel({ total }) };
	if (options.sort) {
		properties.sort = buildSortList({
			options: options.sort.options,
			currentOrder: options.sort.current,
			hrefForOrder: (order) => `/queue${buildQueryString({ readlistKey: queryParams.readlistKey, readlist: queryParams.readlist, status: queryParams.status, order, findArticles: queryParams.findArticles })}`,
		});
	}
	if (options.appearance) properties.appearance = options.appearance;
	if (options.warning) properties.warning = options.warning;
	if (surfacePlatform !== undefined && queryParams.readlist === HAND_PICKED_SCOPE) {
		properties.hint = { text: t("handPickedHint.text"), link: { label: t("handPickedHint.link"), href: "/queue" } };
	}
	// Offered only to a native app's own requests (header-gated, never `?platform=`),
	// so its share sheet can render "don't close this" beneath its spinner. Every
	// other client — including those apps' in-app web surfaces — simply never
	// receives it.
	if (options.showSaveInProgressNotice) properties.messages = saveInProgressNotice();
	if (activeDiscovery !== undefined) {
		properties.findArticles = findArticlesProperty({
			queryParams,
			discovery: activeDiscovery,
			noMatches: options.findArticlesMatchedNothing === true,
		});
	}

	const setHomeActions = options.setHome ? [setHomeAction({ ...options.setHome, returnTo: `/queue${buildQueryString({ ...queryParams, at: undefined })}` })] : [];
	const namedReadlist = (queryParams.readlist === DEFAULT_READLIST_SLUG || queryParams.readlist === HAND_PICKED_SCOPE) ? undefined : queryParams.readlist;
	return {
		class: ["collection", "articles"],
		properties,
		entities: articles.map((article) =>
			toArticleSubEntity(article, {
				addToReadlist: options.addToReadlist,
				now: options.now,
				crawl: options.crawlByUrl?.get(article.url),
				summary: options.summaryByUrl?.get(article.url),
				highlights: options.highlightsByUrl?.get(article.url),
				enclosure: options.enclosureByUrl?.get(article.url),
				readerProvenance: options.readerProvenanceByUrl?.get(article.url),
				searchMatch: result.searchMatches?.get(article.id.value),
				collectionQuery: { readlistKey: queryParams.readlistKey, readlist: queryParams.readlist, status: queryParams.status, order: queryParams.order, findArticles: queryParams.findArticles },
			}),
		),
		links,
		actions: [
			...setHomeActions,
			{
				name: "save-article",
				title: t("collection.saveLink"),
				href: `/queue${buildQueryString({ readlistKey: queryParams.readlistKey, readlist: queryParams.readlist })}`,
				method: "POST",
				type: "application/json",
				fields: [
					{ name: "url", type: "url" },
					{ name: "readlists", type: "text", maxItems: READLIST_MAX_PER_USER },
					{ name: "pickGesture", type: "hidden", value: options.pickGesture },
				],
			},
			{
				name: "save-articles",
				href: "/queue/save-articles",
				method: "POST",
				type: "multipart/form-data",
				/** Bulk "Save All Tabs": one captured page per open tab. Siren has
				 * no array field type, so `manifest` carries a JSON-encoded array
				 * of `{ url, title?, mediaType? }` (one per page), and each page
				 * whose entry declares a `mediaType` has its captured bytes in a
				 * sibling `content-<index>` file part. */
				fields: [
					{ name: "manifest", type: "text", maxItems: MAX_PAGES_PER_BULK_SAVE },
					{ name: "content", type: "file", maxBytes: MAX_BULK_PAGE_CONTENT_BYTES, maxRequestBytes: MAX_UPLOAD_REQUEST_BYTES },
				],
			},
			{
				name: "save-content",
				title: t("collection.saveFile"),
				href: "/queue/save-content",
				method: "POST",
				type: "multipart/form-data",
				fields: [
					{ name: "url", type: "url" },
					{ name: "content", type: "file", maxBytes: MAX_UPLOAD_CONTENT_BYTES },
					{ name: "mediaType", type: "text" },
					{ name: "title", type: "text" },
					{ name: "size", type: "number" },
					{ name: "captureTrigger", type: "text" },
					{ name: "pickGesture", type: "hidden", value: options.pickGesture },
				],
			},
			{
				name: "stage-upload",
				href: "/upload",
				method: "POST",
				type: "application/x-www-form-urlencoded",
				fields: [
					{ name: "fileName", type: "text" },
					{ name: "byteLength", type: "number" },
					{ name: "readlists", type: "hidden", value: "" },
				],
			},
			{
				name: "search",
				title: t("collection.search"),
				href: "/queue",
				method: "GET",
				fields: [...SEARCH_FIELDS],
			},
			{
				name: "lookup-article",
				href: "/queue?lookup=1",
				method: "GET",
				fields: [{ name: "url", type: "url" }, { name: "preparePick", type: "text" }],
			},
			findArticlesAction(queryParams),
			// Mints a browser session cookie from the bearer token so a client's
			// in-app reader can load the cookie-authenticated reader page. Advertised
			// (rather than the client hard-coding the route + method) so it can move
			// without a client release; a client that doesn't open an in-app reader
			// simply skips it. No fields: the route reads the bearer from the
			// Authorization header.
			{
				name: "create-session",
				href: "/auth/session",
				method: "POST",
			},
			{
				name: "create-browser-handoff",
				href: "/auth/handoff",
				method: "POST",
			},
			{
				name: "report-age-range",
				href: `${READLIST_PATH}${AGE_RANGE_PATH}`,
				method: "POST",
				type: "application/x-www-form-urlencoded",
				fields: [
					{ name: "ageRange", type: "text" },
					{ name: "parentalApproval", type: "text" },
				],
			},
			{
				name: "create-readlist",
				href: READLIST_CREATE_PATH,
				method: "POST",
				type: "application/x-www-form-urlencoded",
				fields: [{ name: "label", type: "text" }],
			},
			...(namedReadlist === undefined
				? []
				: [
						{
							name: "rename-readlist",
							href: readlistRenamePath(namedReadlist),
							method: "POST",
							type: "application/x-www-form-urlencoded",
							fields: [{ name: "label", type: "text" }],
						},
						{
							name: "delete-readlist",
							href: readlistDeletePath(namedReadlist),
							method: "POST",
							type: "application/x-www-form-urlencoded",
						},
						options.pinnedReadlists.includes(namedReadlist)
							? {
									name: "unpin-readlist",
									href: readlistUnpinPath(namedReadlist),
									method: "POST",
									type: "application/x-www-form-urlencoded",
								}
							: {
									name: "pin-readlist",
									href: readlistPinPath(namedReadlist),
									method: "POST",
									type: "application/x-www-form-urlencoded",
								},
					]),
		],
	};
}
