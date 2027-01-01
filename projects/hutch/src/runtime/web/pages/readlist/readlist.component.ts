import { HAND_PICKED_SCOPE, isBuiltInReadlist, builtInCaption, bulkPickOffered, shownReadlistName } from "./built-in-readlists";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READ_TIME_BUCKETS, SAVED_WINDOWS } from "@packages/domain/article";
import { readTimeLabels, savedWindowLabels } from "./discovery-filter-labels";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import type { IconName } from "@packages/ui-icons";
import {
	CONFIRM_POPOVER_STYLES,
	render,
	renderAlert,
	renderIllustration,
	withInternalTracking,
} from "@packages/web-shell";
import type { CspNonce, PageBody } from "@packages/web-shell";
import type { DeviceClass } from "@packages/web-analytics";

import { NAV_HIDE_SCRIPT } from "../../shared/reader-nav-script";
import { OFFLINE_DOWNLOAD_SCRIPT } from "../../shared/offline-reader/offline-download-script";
import type { OfflineDownloadCopy } from "../../shared/offline-reader/offline-download.client";
import { offlineCardOpenScript } from "../../shared/offline-reader/offline-card-open-script";
import { offlineCopyRowScript } from "../../shared/article-body/article-history/offline-copy-row-script";
import { offlineContentBannerScript } from "../../shared/offline-reader/offline-content-banner-script";
import { saveSurfacesShortPhrase } from "../../shared/client-surface-phrases";
import {
	ONBOARDING_STYLES,
	OnboardingChecklist,
} from "../../onboarding/onboarding.component";
import type { OnboardingContext } from "../../onboarding/onboarding.types";
import { buildExtensionInstallUrl, type PitchablePlatform } from "../../onboarding/extension-install";
import { SAVE_TIP_SCRIPT, type SaveTip } from "../../shared/save-tip/save-tip.component";
import { UPLOAD_DROPZONE_SCRIPT, UPLOAD_DROPZONE_STYLES } from "../../shared/upload-dropzone/upload-dropzone.component";
import { renderMarkStatusConfirm } from "./mark-status-confirm.component";
import { renderDeletionDecisions } from "./readlist-card/delete-confirm.component";
import { renderMoveDialogs } from "./readlist-card/move-dialog.component";
import { renderReadlistDeleteConfirm } from "./readlist-delete-confirm.component";
import { sortLabel } from "./readlist-sort";
import {
	renderHomeToast,
	renderMoveToast,
	renderReadlistCountsTrigger,
	renderStatusToast,
} from "./readlist-mutation-fragments";
import {
	buildReadlistDiscovery,
	managedSourceLabel,
	renderReadlistDiscovery,
	renderReadlistFiltersDrawer,
	tickedFacetCount,
} from "./readlist-discovery.component";
import { READLIST_DISCOVERY_STYLES } from "./readlist-discovery.styles";
import {
	renderReadlistSaveSkeleton,
	toReadlistSaveSkeletonDisplayModel,
} from "./readlist-save-skeleton.component";
import { NO_ADD_LINK, renderReadlistAddLink, renderReadlistSaveFeedback } from "./readlist-add-link.component";
import { READER_PAGE_SCRIPTS, renderReaderSkeleton } from "./reader-skeleton/reader-skeleton.component";
import type { ReadlistRailViewModel } from "./readlist-rail";
import { UNREAD_CHECK_RULE, type UnreadCheckView } from "@packages/domain/readlist";
import type { TextSize } from "@packages/domain/user";
import { READLIST_SMART_UNREAD_SECTION_ID, readlistSmartUnreadPath } from "./readlist-smart-unread.component";
import { type TabId, tabLabel, tabQuery } from "./readlist.tabs";
import {
	type ReadlistDiscovery,
	type ReadlistUrlState,
	buildReadlistFiltersUrl,
	parseReadlistUrl,
	buildReadlistUrl,
	readlistDeletePath,
	READLIST_SMART_SECTION_ID,
	readlistPreferencesPath,
	readlistReturnQuery,
} from "./readlist.url";
import type { ReadlistViewModel, SubscriptionBannerState } from "./readlist.viewmodel";
import { readlistAlertFor } from "./readlist-alerts";
import { renderReadlistCard, toReadlistCardDisplayModel } from "./readlist-card/readlist-card.component";
import { showingLabel } from "./readlist-counts.component";
import { renderReadlistTabTotal } from "./readlist-tab-total.component";
import { buildReadlistNav, renderReadlistNav } from "./readlist-nav.component";
import {
	buildReadlistTabs,
	renderReadlistTabs,
} from "./readlist-tabs.component";
import { renderReadlistRename } from "./readlist-rename.component";
import { READLIST_CLIENT_SCRIPT } from "./readlist-name-form.component";
import {
	READLIST_CREATE_POPOVER_ID,
	readlistCreateAction,
	renderReadlistCreate,
} from "./readlist-create.component";
import type { KeepOfferEligibility } from "../../../domain/engagement/keep-offer";
import { renderReadlistKeepOffer, toReadlistKeepOfferDisplayModel } from "./readlist-keep-offer.component";
import {
	renderReadlistSubscription,
	toReadlistSubscriptionDisplayModel,
} from "./readlist-subscription.component";
import { READLIST_STYLES } from "./readlist.styles";
import { READLIST_PURPOSE_CARD_STYLES, renderReadlistPurpose } from "./readlist-purpose-card.component";
import { standingOf } from "../../shared/upgrade-offer/upgrade-offer";
import { WIZARD_STYLES } from "../../shared/wizard/wizard.component";
import { autoSubmitScript } from "../../shared/auto-submit-script";
import { isOfflinePrefetchPage } from "../../shared/offline-prefetch";

const TEMPLATE = readFileSync(join(__dirname, "readlist.template.html"), "utf-8");

export const READLIST_BODY_CLASS = "page-readlist";

export function readlistPageScripts(cspNonce: CspNonce): string {
	return [
		NAV_HIDE_SCRIPT,
		SAVE_TIP_SCRIPT,
		UPLOAD_DROPZONE_SCRIPT,
		READLIST_CLIENT_SCRIPT,
		READER_PAGE_SCRIPTS,
		OFFLINE_DOWNLOAD_SCRIPT,
		offlineCopyRowScript(cspNonce),
		offlineContentBannerScript(cspNonce),
		offlineCardOpenScript(cspNonce),
	].join("\n");
}

export interface ReadlistOnboarding {
	context: OnboardingContext;
	dismissed: boolean;
	completedBefore: boolean;
	completionUnearned: boolean;
}

export interface ReadlistPageOptions {
	dailySaveNoticeHtml?: string;
	senders?: string[];
	originCreatedAt?: string;
	bulkEnabled?: boolean;
	cspNonce: CspNonce;
	deviceClass: DeviceClass;
	readlistHoldsArticles: boolean;
	libraryHoldsArticles: boolean;
	tabHoldsRows: boolean;
	rail: ReadlistRailViewModel;
	saveTip: SaveTip;
	saveUrl?: string;
	onboarding: ReadlistOnboarding;
	keepOffer: KeepOfferEligibility;
	purpose: string | undefined;
	unreadCheck: UnreadCheckView | undefined;
	query: Record<string, unknown>;
	minutesHtml: string;
	textSize: TextSize | undefined;
}

interface EmptyActionField {
	name: string;
	value: string;
}

interface EmptyAction {
	key: string;
	method: "GET" | "POST";
	action: string;
	fields: EmptyActionField[];
	label: string;
	beta: boolean;
}

interface EmptyFilterName {
	label: string;
	separator: string;
}

interface EmptyState {
	title: string;
	text: string;
	filterNames: EmptyFilterName[];
	tail: string;
	actions: EmptyAction[];
}

type EmptyCopy = Omit<EmptyState, "actions" | "filterNames" | "tail">;

const PLAIN_COPY: Pick<EmptyState, "filterNames" | "tail"> = { filterNames: [], tail: "" };

const LINK_PARSE_ORIGIN = "https://internal.invalid";

function navigateAction(input: { key: string; href: string; label: string; beta?: boolean }): EmptyAction {
	const url = new URL(input.href, LINK_PARSE_ORIGIN);
	return {
		key: input.key,
		method: "GET",
		action: `${url.pathname}${url.hash}`,
		fields: Array.from(url.searchParams, ([name, value]) => ({ name, value })),
		label: input.label,
		beta: input.beta === true,
	};
}

interface DeviceClient {
	platform: PitchablePlatform;
	installed: boolean;
}

const { t } = readerTranslator(hutchReadlist);

function addButton(): string {
	return t("readlistAddArticle.trigger");
}

function nothingSavedInvites(): Record<PitchablePlatform, { text: string; label: string }> {
	const button = addButton();
	const extensionInviteText = t("readlistEmpty.nothingSaved.invite.extension", { button });
	return {
		chrome: { text: extensionInviteText, label: t("readlistEmpty.nothingSaved.install.chrome") },
		firefox: { text: extensionInviteText, label: t("readlistEmpty.nothingSaved.install.firefox") },
		iphone: {
			text: t("readlistEmpty.nothingSaved.invite.iphone", { button }),
			label: t("readlistEmpty.nothingSaved.install.iphone"),
		},
		android: {
			text: t("readlistEmpty.nothingSaved.invite.android", { button }),
			label: t("readlistEmpty.nothingSaved.install.android"),
		},
		other: {
			text: t("readlistEmpty.nothingSaved.invite.other", { button, surfaces: saveSurfacesShortPhrase() }),
			label: t("readlistEmpty.nothingSaved.install.other"),
		},
	};
}

function caughtUp(): EmptyCopy {
	return {
		title: t("readlistEmpty.caughtUp.title"),
		text: t("readlistEmpty.caughtUp.text"),
	};
}

function nothingRead(): EmptyCopy {
	return {
		title: t("readlistEmpty.nothingRead.title"),
		text: t("readlistEmpty.nothingRead.text"),
	};
}

function customReadlistEmpty(): EmptyCopy {
	return {
		title: t("readlistEmpty.customReadlist.title"),
		text: t("readlistEmpty.customReadlist.text", { all: t("defaultReadlist.name") }),
	};
}

function smartReadlistEmpty(input: {
	unreadCheck: UnreadCheckView;
	checkUnreadUrl: string;
	unreadProgressUrl: string;
	preferences: EmptyAction;
}): EmptyState {
	const { unreadCheck: view } = input;
	const title = t("readlistEmpty.customReadlist.title");
	if (view.kind === "running") {
		return {
			title,
			text: t("readlistEmpty.smartReadlist.running"),
			...PLAIN_COPY,
			actions: [
				navigateAction({
					key: "see-progress",
					href: input.unreadProgressUrl,
					label: t("readlistEmpty.smartReadlist.seeProgress"),
				}),
			],
		};
	}
	if (view.kind === "done" || view.kind === "busy" || view.limitResetsAt !== undefined) {
		return { title, text: t("readlistEmpty.smartReadlist.fills"), ...PLAIN_COPY, actions: [input.preferences] };
	}
	const checkUnread: EmptyAction = {
		key: "check-unread",
		method: "POST",
		action: input.checkUnreadUrl,
		fields: [],
		label: t("readlistSmart.unread.button"),
		beta: false,
	};
	return {
		title,
		text: t("readlistEmpty.smartReadlist.offer", {
			limit: new Intl.NumberFormat(formatTagOf(currentReaderLocale())).format(UNREAD_CHECK_RULE.limit),
		}),
		...PLAIN_COPY,
		actions: [checkUnread],
	};
}

function noMatchesTitle(): string {
	return t("readlistEmpty.noMatches.title");
}

type NoMatchesScope = "search" | "filters" | "search-and-filters";

function noMatchesScopes(): Record<NoMatchesScope, { text: (tab: string) => string; label: string }> {
	return {
		search: {
			text: (tab) => t("readlistEmpty.noMatches.search", { tab }),
			label: t("readlistEmpty.noMatches.clear.search"),
		},
		filters: {
			text: (tab) => t("readlistEmpty.noMatches.filters", { tab }),
			label: t("readlistEmpty.noMatches.clear.filters"),
		},
		"search-and-filters": {
			text: (tab) => t("readlistEmpty.noMatches.searchAndFilters", { tab }),
			label: t("readlistEmpty.noMatches.clear.searchAndFilters"),
		},
	};
}

function tickedFilterLabels(discovery: ReadlistDiscovery): string[] {
	return [
		...READ_TIME_BUCKETS.filter((bucket) => discovery.time.includes(bucket.id)).map((bucket) => readTimeLabels()[bucket.id]),
		...SAVED_WINDOWS.filter((window) => discovery.saved.includes(window.id)).map((window) => savedWindowLabels()[window.id]),
	];
}

function noMatchesScopeOf(discovery: ReadlistDiscovery): NoMatchesScope {
	if (tickedFacetCount(discovery) === 0) return "search";
	return discovery.q === undefined ? "filters" : "search-and-filters";
}

function noMatches(input: { tab: TabId; discovery: ReadlistDiscovery; clearDiscoveryUrl: string }): EmptyState {
	const scopeKey = noMatchesScopeOf(input.discovery);
	const scope = noMatchesScopes()[scopeKey];

	if (scopeKey === "search") {
		const clear: EmptyAction = {
			key: "clear-discovery",
			method: "POST",
			action: input.clearDiscoveryUrl,
			fields: [],
			label: scope.label,
			beta: false,
		};
		return {
			title: noMatchesTitle(),
			text: scope.text(tabLabel(input.tab)),
			...PLAIN_COPY,
			actions: [clear],
		};
	}
	const labels = tickedFilterLabels(input.discovery);
	return {
		title: noMatchesTitle(),
		text: scope.text(tabLabel(input.tab)),
		filterNames: labels.map((label, index) => ({ label, separator: index < labels.length - 1 ? ", " : "" })),
		tail: t("readlistEmpty.noMatches.tail"),
		actions: [],
	};
}

function nothingSaved(client: DeviceClient): EmptyState {
	const invite = nothingSavedInvites()[client.platform];
	const install = navigateAction({
		key: "install",
		href: withInternalTracking(buildExtensionInstallUrl(client.platform), {
			source: "queue-empty",
			content: "install",
		}),
		label: invite.label,
	});
	return {
		title: t("readlistEmpty.nothingSaved.title"),
		text: invite.text,
		...PLAIN_COPY,
		actions: client.installed ? [] : [install],
	};
}

interface ManagedScope {
	source: string;
	senderUnset: boolean;
}

function managedScopeEmpty(input: {
	tab: TabId;
	discovery: ReadlistDiscovery | undefined;
	scope: ManagedScope;
}): EmptyState {
	const tab = tabLabel(input.tab);
	const { source } = input.scope;
	if (input.discovery && (input.discovery.q || tickedFacetCount(input.discovery))) {
		const scopeKey = noMatchesScopeOf(input.discovery);
		if (scopeKey === "search") {
			return {
				title: noMatchesTitle(),
				text: t("readlistSearch.sourceNoMatches.search", { source, tab }),
				...PLAIN_COPY,
				actions: [],
			};
		}
		const labels = tickedFilterLabels(input.discovery);
		return {
			title: noMatchesTitle(),
			text: t(scopeKey === "filters" ? "readlistSearch.sourceNoMatches.filters" : "readlistSearch.sourceNoMatches.searchAndFilters", { source, tab }),
			filterNames: labels.map((filterName, index) => ({ label: filterName, separator: index < labels.length - 1 ? ", " : "" })),
			tail: t("readlistSearch.sourceNoMatches.tail"),
			actions: [],
		};
	}
	return input.scope.senderUnset
		? { title: t("readlistSearch.sourceEmpty.noSender"), text: t("readlistSearch.sourceEmpty.noSenderText", { tab }), ...PLAIN_COPY, actions: [] }
		: { title: t("readlistSearch.sourceEmpty.title", { source, tab }), text: t("readlistSearch.sourceEmpty.text"), ...PLAIN_COPY, actions: [] };
}

function emptyState(input: {
	tab: TabId;
	readlistHoldsArticles: boolean;
	tabHoldsRows: boolean;
	discovery: ReadlistDiscovery | undefined;
	isDefaultReadlist: boolean;
	clearDiscoveryUrl: string;
	preferencesUrl: string;
	unreadCheck: UnreadCheckView | undefined;
	checkUnreadUrl: string;
	unreadProgressUrl: string;
	client: DeviceClient;
	managedScope: ManagedScope | undefined;
}): EmptyState {
	if (input.managedScope !== undefined) {
		return managedScopeEmpty({ tab: input.tab, discovery: input.discovery, scope: input.managedScope });
	}
	if (!input.readlistHoldsArticles) {
		if (input.isDefaultReadlist) return nothingSaved(input.client);
		const preferences = navigateAction({
			key: "preferences",
			href: input.preferencesUrl,
			label: t("readlistEmpty.setPreferences"),
			beta: true,
		});
		return input.unreadCheck === undefined
			? { ...customReadlistEmpty(), ...PLAIN_COPY, actions: [preferences] }
			: smartReadlistEmpty({
					unreadCheck: input.unreadCheck,
					checkUnreadUrl: input.checkUnreadUrl,
					unreadProgressUrl: input.unreadProgressUrl,
					preferences,
				});
	}
	if (input.tabHoldsRows && input.discovery !== undefined) {
		return noMatches({ tab: input.tab, discovery: input.discovery, clearDiscoveryUrl: input.clearDiscoveryUrl });
	}
	return input.tab === "queue"
		? { ...caughtUp(), ...PLAIN_COPY, actions: [] }
		: { ...nothingRead(), ...PLAIN_COPY, actions: [] };
}

export function readlistPanels(rail: ReadlistRailViewModel): {
	deleteConfirms: string;
	renames: string;
	create: string;
} {
	const owned = rail.readlists.filter((readlist) => !isBuiltInReadlist(readlist.slug));
	const returnQuery = readlistReturnQuery({ readlist: rail.activeReadlist.slug });
	return {
		deleteConfirms: owned
			.map((readlist) =>
				renderReadlistDeleteConfirm({
					slug: readlist.slug,
					url: `${readlistDeletePath(readlist.slug)}${returnQuery}`,
					label: readlist.label,
					destinations: owned.filter((other) => other.slug !== readlist.slug),
					holdsArticles: rail.nonEmptyReadlists.includes(readlist.slug),
					illustrationHtml: renderIllustration("trash-can"),
				}),
			)
			.join("\n"),
		renames: owned
			.map((readlist) => renderReadlistRename({ slug: readlist.slug, label: readlist.label }))
			.join("\n"),
		create: rail.canCreate
			? renderReadlistCreate({
					popoverId: READLIST_CREATE_POPOVER_ID,
					key: "readlist-create",
					action: readlistCreateAction(rail.newReadlistAction),
					hiddenFields: [],
					smart: { checked: false, purpose: "" },
				})
			: "",
	};
}

export function readlistSideColumn(input: {
	banner: SubscriptionBannerState;
	onboarding: ReadlistOnboarding;
	returnQuery: string;
}): { subscriptionHtml: string; onboardingHtml: string } {
	const { banner, onboarding } = input;
	return {
		subscriptionHtml: renderReadlistSubscription(toReadlistSubscriptionDisplayModel(banner)),
		onboardingHtml: OnboardingChecklist(onboarding.context, {
			dismissed: onboarding.dismissed,
			completedBefore: onboarding.completedBefore,
			completionUnearned: onboarding.completionUnearned,
			returnQuery: input.returnQuery,
		}),
	};
}

function installClientOf(context: OnboardingContext): DeviceClient {
	return context.hasInstallableClient
		? { platform: context.platform, installed: context.installed }
		: { platform: "other", installed: false };
}

interface OfflineDownloadControl {
	href: string;
	stateClass: string;
	copy: string;
}

function offlineDownloadCopy(): string {
	const done = "{done}";
	const total = "{total}";
	const available = "{available}";
	const copy: OfflineDownloadCopy = {
		listingUnavailable: t("readlistOffline.listingUnavailable"),
		preparing: t("readlistOffline.preparing"),
		downloading: t("readlistOffline.downloading", { done, total }),
		resume: t("readlistOffline.resume", { done, total }),
		available: t("readlistOffline.available", { available }),
		availableSomeNotReady: t("readlistOffline.availableSomeNotReady", { available, notReady: "{notReady}" }),
		signedOut: t("readlistOffline.signedOut"),
		signedOutFrom: t("readlistOffline.signedOutFrom", { done }),
		saved: t("readlistOffline.saved"),
	};
	return JSON.stringify(copy);
}

function offlineDownloadControl(input: { filters: ReadlistUrlState; isEmpty: boolean; homeSlug?: ReadlistUrlState["readlist"] }): OfflineDownloadControl {
	const { filters, homeSlug } = input;
	const offered = filters.tab === "queue" && !input.isEmpty;
	const defaultOrder = tabQuery("queue").defaultOrder;
	const order = filters.order ?? defaultOrder;
	// Keep the offline copy at the Home entry URL when downloading Home's default view.
	const readlist = filters.readlist === homeSlug && order === defaultOrder ? undefined : filters.readlist;
	return {
		href: withInternalTracking(
			buildReadlistUrl({ readlist, tab: "queue", order }),
			{ source: "queue-listing", content: "download-offline" },
		),
		stateClass: offered ? "readlist-listing__offline--offered" : "readlist-listing__offline--withheld",
		copy: offlineDownloadCopy(),
	};
}

function flashToastHtml(vm: ReadlistViewModel, rail: ReadlistRailViewModel): string {
	if (rail.home?.status) return renderHomeToast(rail.home.status);
	if (vm.statusFlash) return renderStatusToast(vm.statusFlash);
	if (vm.moveFlash) return renderMoveToast(vm.moveFlash);
	return "";
}

function firstByteTotal(vm: ReadlistViewModel): number | undefined {
	const totalIsKnown = vm.currentPage === 1 && !vm.paginationUrls.next;
	return totalIsKnown ? vm.articles.length : undefined;
}

export function ReadlistPage(vm: ReadlistViewModel, options: ReadlistPageOptions): PageBody {
	const { articles, filters } = vm;
	const isDefaultReadlist = isBuiltInReadlist(filters.readlist);
	const effectiveOrder = filters.order ?? tabQuery(filters.tab).defaultOrder;
	const nextOrder = effectiveOrder === "desc" ? "asc" : "desc";
	const sort: { label: string; iconName: IconName } = {
		label: sortLabel(effectiveOrder),
		iconName: effectiveOrder === "desc" ? "arrow-down" : "arrow-up",
	};
	const alert = readlistAlertFor(options.query);
	const discovery = buildReadlistDiscovery({
		filters,
		tabHoldsRows: options.tabHoldsRows,
		sourcesEligible: options.bulkEnabled,
		openDrawer: options.query?.openFilters === "1",
		senders: options.senders,
		pending: options.senders !== undefined ? parseReadlistUrl({ time: options.query?.pendingTime, saved: options.query?.pendingSaved }).discovery ?? { time: [], saved: [] } : undefined,
	});
	const panels = readlistPanels(options.rail);
	const side = readlistSideColumn({
		banner: vm.subscriptionBanner,
		onboarding: options.onboarding,
		returnQuery: readlistReturnQuery(filters),
	});
	const client = installClientOf(options.onboarding.context);
	const managedSource = managedSourceLabel(filters);
	const handPickedEmpty = filters.readlist === HAND_PICKED_SCOPE && !managedSource && !filters.discovery && !options.readlistHoldsArticles;
	const empty = handPickedEmpty && !options.libraryHoldsArticles ? nothingSaved(client) : handPickedEmpty ? {
		title: t("handPicked.empty"), text: t("handPicked.emptyText"), ...PLAIN_COPY,
		actions: [navigateAction({ key: "browse-all", href: withInternalTracking("/queue", { source: "queue-empty", content: "browse-all" }), label: t("handPicked.browse") })],
	} : emptyState({
		tab: filters.tab,
		readlistHoldsArticles: options.readlistHoldsArticles,
		tabHoldsRows: options.tabHoldsRows,
		discovery: filters.discovery,
		isDefaultReadlist,
		clearDiscoveryUrl: withInternalTracking(
			buildReadlistFiltersUrl(
				{ readlist: filters.readlist, tab: filters.tab, order: filters.order },
			),
			{ source: "queue-empty", content: "clear-discovery" },
		),
		preferencesUrl: withInternalTracking(
			options.purpose === undefined
				? `${readlistPreferencesPath(filters.readlist)}#${READLIST_SMART_SECTION_ID}`
				: readlistPreferencesPath(filters.readlist),
			{ source: "queue-empty", content: "preferences" },
		),
		unreadCheck: options.unreadCheck,
		checkUnreadUrl: withInternalTracking(readlistSmartUnreadPath(filters.readlist), {
			source: "queue-empty",
			content: "smart-check-unread",
		}),
		unreadProgressUrl: withInternalTracking(
			`${readlistPreferencesPath(filters.readlist)}#${READLIST_SMART_UNREAD_SECTION_ID}`,
			{ source: "queue-empty", content: "smart-check-progress" },
		),
		client,
		managedScope: managedSource === undefined ? undefined : {
			source: managedSource,
			senderUnset: filters.managedSource === "sender" && filters.senders === undefined,
		},
	});

	const purpose = renderReadlistPurpose({
		readlist: { slug: filters.readlist, purpose: options.purpose },
		standing: standingOf({ gated: vm.paidFeaturesLocked, offer: options.rail.offer }),
		offer: options.rail.offer,
		from: filters.tab,
	});

	const addLink = isDefaultReadlist
		? renderReadlistAddLink({
				filters,
				saveTip: options.saveTip,
				saveUrl: options.saveUrl,
			})
		: NO_ADD_LINK;

	const content = render(TEMPLATE, {
		addOlderSavesHref: filters.readlist === HAND_PICKED_SCOPE && vm.articles.length > 0 ? withInternalTracking("/queue", { source: "queue-heading", content: "add-older-saves" }) : undefined,
		appliedFilters: discovery.applied,
		clearAllAction: discovery.clearAllAction,
		bulkForm: options.bulkEnabled && discovery.applied.length > 0 && vm.articles.length > 0 ? {
			href: withInternalTracking(`/queue/manage/preview${readlistReturnQuery(filters)}`, { source: "manage-articles", content: "preview" }),
			originCreatedAt: options.originCreatedAt,
			label: shownReadlistName(options.rail.activeReadlist),
			visible: vm.articles.map(article => article.id),
			pick: bulkPickOffered(filters),
			unread: filters.tab === "queue" && filters.readlist !== HAND_PICKED_SCOPE,
			readEverywhere: filters.tab === "queue",
			destinations: options.rail.readlists.filter(list => !isBuiltInReadlist(list.slug) && list.slug !== filters.readlist),
		} : undefined,
		builtInTitle: shownReadlistName(options.rail.activeReadlist),
		builtInCaption: builtInCaption(filters.readlist),
		readlistNavHtml: renderReadlistNav(
			buildReadlistNav({
				readlists: options.rail.readlists,
				pinnedReadlists: options.rail.pinnedReadlists,
				home: options.rail.home,
				activeSlug: options.rail.activeReadlist.slug,
				newReadlistAction: options.rail.newReadlistAction,
				limitAlertHref: options.rail.limitAlertHref,
				canCreate: options.rail.canCreate,
			}),
		),
		alertHtml: renderAlert({ key: "readlist", content: alert }),
		dailySaveNoticeHtml: vm.errors ? "" : options.dailySaveNoticeHtml,
		starterExplanationHtml: renderAlert({
			key: "starter-picks",
			content:
				options.rail.activeReadlist.starterCampaignId === undefined
					? undefined
					: {
							variant: "info",
							title: { text: t("readlistEmpty.starterPicks.title"), element: "p" },
							message: {
								text: t("readlistEmpty.starterPicks.text"),
							},
						},
		}),
		statusToastHtml: flashToastHtml(vm, options.rail),
		saveFeedbackHtml: renderReadlistSaveFeedback({
			dailySaveNoticeHtml: options.dailySaveNoticeHtml,
			errors: vm.errors,
			saveErrorCode: vm.saveErrorCode,
			importFlash: vm.importFlash,
			importSkipped: vm.importSkipped,
		}),
		addLinkPendingHtml: addLink.pendingHtml,
		addLinkControlHtml: addLink.controlHtml,
		addLinkDialogHtml: addLink.dialogHtml,
		purposeCardHtml: purpose.cardHtml,
		purposeWizardHtml: purpose.wizardPopoverHtml,
		tabsHtml: renderReadlistTabs(
			buildReadlistTabs({
				...filters,
				activeTab: filters.tab,
			}),
		),
		discoveryHtml: renderReadlistDiscovery(discovery),
		minutesHtml: options.minutesHtml,
		countsSpanHtml: renderReadlistCountsTrigger({ countsUrl: vm.countsUrl }),
		countHtml: renderReadlistTabTotal({ total: firstByteTotal(vm) }),
		sortUrl: withInternalTracking(
			buildReadlistUrl({ ...filters, page: 1, order: nextOrder }),
			{ source: "queue-sort", content: "sort", term: nextOrder },
		),
		sortLabel: sort.label,
		sortIconName: sort.iconName,
		offlineDownload: offlineDownloadControl({ filters, isEmpty: vm.isEmpty, homeSlug: options.rail.home?.entry }),
		saveSkeletonHtml: renderReadlistSaveSkeleton(
			toReadlistSaveSkeletonDisplayModel({ filters }),
		),
		isEmpty: vm.isEmpty,
		emptyIllustrationHtml: renderIllustration("book-lightbulb"),
		emptyTitle: empty.title,
		emptyText: empty.text,
		emptyFilterNames: empty.filterNames,
		emptyTail: empty.tail,
		emptyActions: empty.actions,
		hasArticles: !vm.isEmpty,
		articleHtmls: articles.map((article, index) =>
			renderReadlistCard(
				toReadlistCardDisplayModel(article, { isFirst: index === 0, deviceClass: options.deviceClass }),
			),
		),
		listingHeaderStateClass: vm.isEmpty
			? "readlist-listing__header--hidden"
			: "readlist-listing__header--visible",
		paginationStateClass: vm.isEmpty
			? "pagination--hidden"
			: "pagination--visible",
		showingLabel: showingLabel({ rowsOnPage: vm.articles.length }),
		prevUrl: vm.paginationUrls.prev
			? withInternalTracking(vm.paginationUrls.prev, {
					source: "queue-pagination",
					content: "prev",
				})
			: undefined,
		nextUrl: vm.paginationUrls.next
			? withInternalTracking(vm.paginationUrls.next, {
					source: "queue-pagination",
					content: "next",
				})
			: undefined,
		nextOfflinePrefetch: isOfflinePrefetchPage(vm.currentPage + 1),
		currentPage: vm.currentPage,
		keepOfferHtml: renderReadlistKeepOffer(toReadlistKeepOfferDisplayModel(options.keepOffer), readlistReturnQuery(filters)),
		subscriptionHtml: side.subscriptionHtml,
		onboardingHtml: side.onboardingHtml,
		readlistRenamesHtml: panels.renames,
		readlistCreateHtml: panels.create,
		readlistDeleteConfirmHtml: panels.deleteConfirms,
		deleteConfirmsHtml: articles
			.map((article) =>
				renderDeletionDecisions({
					deletion: article.deletion,
					title: article.title,
					illustrationHtml: renderIllustration("trash-can"),
				}),
			)
			.join("\n"),
		moveDialogsHtml: articles
			.flatMap((article) =>
				article.move === undefined ? [] : renderMoveDialogs({ move: article.move, title: article.title }),
			)
			.join("\n"),
		markStatusConfirmsHtml: articles
			.flatMap((article) =>
				article.markStatusConfirm === undefined
					? []
					: [
							renderMarkStatusConfirm({
								confirm: article.markStatusConfirm,
								source: "queue-card",
								lead: article.title,
							}),
						],
			)
			.join("\n"),
		filtersDrawerHtml: renderReadlistFiltersDrawer(discovery),
		readerSkeletonHtml: renderReaderSkeleton({ cspNonce: options.cspNonce, textSize: options.textSize }),
	});

	const scripts = [readlistPageScripts(options.cspNonce)];
	if (options.saveUrl) scripts.push(autoSubmitScript(options.cspNonce));

	return {
		seo: {
			title: t("readlistPage.seoTitle", { readlist: shownReadlistName(options.rail.activeReadlist) }),
			description: t("readlistPage.seoDescription"),
			canonicalUrl: "/queue",
			robots: "noindex, nofollow",
		},
		styles: [
			CONFIRM_POPOVER_STYLES,
			ONBOARDING_STYLES,
			READLIST_STYLES,
			READLIST_DISCOVERY_STYLES,
			WIZARD_STYLES,
			READLIST_PURPOSE_CARD_STYLES,
			UPLOAD_DROPZONE_STYLES,
		].join("\n"),
		bodyClass: READLIST_BODY_CLASS,
		content: { html: content },
		scripts: scripts.join("\n"),
	};
}

