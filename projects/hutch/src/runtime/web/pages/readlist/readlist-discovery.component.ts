import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type GeneratedContentAccess, READ_TIME_BUCKETS, SAVED_WINDOWS, type SenderSelection } from "@packages/domain/article";
import { readTimeLabels, savedWindowLabels } from "./discovery-filter-labels";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, renderInFlightDots, withInternalTracking } from "@packages/web-shell";

import {
	READLIST_PATH,
	buildReadlistFiltersUrl,
	buildReadlistUrl,
	type ReadlistDiscovery,
	type ReadlistUrlState,
} from "./readlist.url";

const ROW_TEMPLATE = readFileSync(join(__dirname, "readlist-discovery.template.html"), "utf-8");
const FILTERS_TEMPLATE = readFileSync(join(__dirname, "readlist-filters.template.html"), "utf-8");
const DRAWER_TEMPLATE = readFileSync(join(__dirname, "readlist-filters-drawer.template.html"), "utf-8");

const FILTERS_POPOVER_ID = "readlist-filters";

const { t } = readerTranslator(hutchReadlist);

const PARSE_ORIGIN = "https://internal.invalid";

const APPLY_LOADER_HTML = renderInFlightDots("readlist-filters__apply-loader in-flight-dots");

const NO_DISCOVERY: ReadlistDiscovery = { time: [], saved: [] };

const ROW_STATE_CLASSES = {
	visible: "readlist-discovery--visible",
	hidden: "readlist-discovery--hidden",
} as const;

const FILTER_STATE_CLASSES = {
	active: "readlist-discovery__filter--active",
	idle: "readlist-discovery__filter--idle",
} as const;

interface FilterChipPosition {
	group: number;
	option: number;
}

const FILTERS_SCOPES = {
	popover: {
		surface: "popover",
		idPrefix: FILTERS_POPOVER_ID,
		closeControls: [{ popoverId: FILTERS_POPOVER_ID }],
		opensFocused: (at: FilterChipPosition) => at.group === 0 && at.option === 0,
		sendersFocused: false,
		loadsSendersInPlace: true,
	},
	popoverSenders: {
		surface: "popover",
		idPrefix: FILTERS_POPOVER_ID,
		closeControls: [{ popoverId: FILTERS_POPOVER_ID }],
		opensFocused: () => false,
		sendersFocused: true,
		loadsSendersInPlace: true,
	},
	fallback: {
		surface: "fallback",
		idPrefix: `${FILTERS_POPOVER_ID}-fallback`,
		closeControls: [],
		opensFocused: () => false,
		sendersFocused: false,
		loadsSendersInPlace: false,
	},
} as const;

export type FiltersScope = keyof typeof FILTERS_SCOPES;

interface HiddenField {
	name: string;
	value: string;
}

interface AppliedFilter {
	label: string;
}

interface DiscoveryOption {
	value: string;
	label: string;
	checked: boolean;
}

interface SourceOption extends DiscoveryOption {
	newsletters: boolean;
}

interface SenderChoices {
	all: boolean;
	options: { value: string; checked: boolean }[];
	loaded: boolean;
	total: number;
}

interface DiscoveryGroup {
	legend: string;
	name: string;
	options: DiscoveryOption[];
}

export interface ReadlistDiscoveryDisplayModel {
	stateClass: string;
	action: string;
	searchFields: HiddenField[];
	drawerFields: HiddenField[];
	openDrawer: boolean;
	applied: AppliedFilter[];
	sourceOptions?: SourceOption[];
	senderChoices?: SenderChoices;
	loadedSenders: boolean;
	cancelHref: string;
	searchLabel: string;
	query: string | undefined;
	filterLabel: string;
	filterStateClass: string;
	groups: DiscoveryGroup[];
	applyAction: string;
	clearAllAction: string;
}

export function tickedFacetCount(discovery: ReadlistDiscovery): number {
	return discovery.time.length + discovery.saved.length;
}

function senderSelectionLabel(input: { senders: SenderSelection; single: (sender: string) => string }): string {
	if (input.senders === "all") return t("manage.allSenders");
	return input.senders.length === 1 ? input.single(input.senders[0]) : t("manage.newslettersFrom", { count: input.senders.length });
}

export function senderSourceLabel(senders: SenderSelection | undefined): string | undefined {
	return senders === undefined ? undefined : senderSelectionLabel({ senders, single: sender => sender });
}

export function managedSourceLabel(filters: Pick<ReadlistUrlState, "managedSource" | "senders">): string | undefined {
	if (filters.managedSource === undefined) return undefined;
	if (filters.managedSource === "sender") return senderSourceLabel(filters.senders) ?? t("manage.sender");
	return t(`manage.${filters.managedSource}`);
}

function senderChoicesOf(input: { applied: SenderSelection | undefined; loaded: string[] | undefined }): SenderChoices {
	const { applied } = input;
	const addresses = [...new Set([...(input.loaded ?? []), ...(applied === undefined || applied === "all" ? [] : applied)])];
	return {
		all: applied === "all",
		options: addresses.map(value => ({ value, checked: applied === "all" || Boolean(applied?.includes(value)) })),
		loaded: input.loaded !== undefined,
		total: addresses.length,
	};
}

function hiddenFieldsOf(href: string): HiddenField[] {
	return Array.from(new URL(href, PARSE_ORIGIN).searchParams, ([name, value]) => ({ name, value }));
}

export function buildReadlistDiscovery(input: {
	filters: ReadlistUrlState;
	tabHoldsRows: boolean;
	generatedContent: GeneratedContentAccess;
	sourcesEligible?: boolean;
	openDrawer?: boolean;
	senders?: string[];
	pending?: ReadlistDiscovery;
}): ReadlistDiscoveryDisplayModel {
	const discovery = input.filters.discovery ?? NO_DISCOVERY;
	const place = { readlist: input.filters.readlist, tab: input.filters.tab, order: input.filters.order };
	const searchUrl = buildReadlistUrl({ ...place, managedSource: input.filters.managedSource, senders: input.filters.senders, discovery: { ...discovery, q: undefined } });
	const filtersUrl = buildReadlistFiltersUrl({ ...place, discovery: { ...NO_DISCOVERY, q: discovery.q } });
	const ticked = tickedFacetCount(discovery) + Number(Boolean(input.filters.managedSource));
	const pending = input.pending ?? discovery;
	const managedSource = managedSourceLabel(input.filters);
	const newsletters = input.senders !== undefined || input.filters.managedSource === "sender";
	const chosenSource = input.senders !== undefined ? "sender" : input.filters.managedSource ?? "all";
	return {
		stateClass: input.tabHoldsRows || ticked > 0 || input.sourcesEligible ? ROW_STATE_CLASSES.visible : ROW_STATE_CLASSES.hidden,
		action: READLIST_PATH,
		drawerFields: hiddenFieldsOf(withInternalTracking(buildReadlistUrl(input.filters, [["openFilters", "1"]]), { source: "queue-filter-drawer", content: "open" })),
		openDrawer: Boolean(input.openDrawer),
		searchFields: hiddenFieldsOf(withInternalTracking(searchUrl, { source: "queue-search", content: "search" })),
		applied: [
			...READ_TIME_BUCKETS.filter(bucket => discovery.time.includes(bucket.id)).map(bucket => readTimeLabels()[bucket.id]),
			...SAVED_WINDOWS.filter(window => discovery.saved.includes(window.id)).map(window => savedWindowLabels()[window.id]),
			input.filters.senders ? senderSelectionLabel({ senders: input.filters.senders, single: sender => t("manage.newsletterFrom", { sender }) }) : managedSource,
		].flatMap(label => (label === undefined ? [] : [{ label }])),
		sourceOptions: input.sourcesEligible ? [
			...(["all", "picked", "bulk", "unknown"] as const).map(value => ({
				value, label: t(`manage.${value}`), checked: value === chosenSource, newsletters: false,
			})),
			...(newsletters ? [{ value: "sender", label: t("manage.newsletters"), checked: chosenSource === "sender", newsletters: true }] : []),
		] : undefined,
		senderChoices: input.sourcesEligible && newsletters ? senderChoicesOf({ applied: input.filters.senders, loaded: input.senders }) : undefined,
		loadedSenders: input.senders !== undefined,
		cancelHref: withInternalTracking(`${buildReadlistUrl(input.filters)}#readlist-filter-button`, { source: "queue-filter-drawer", content: "close" }),
		searchLabel: input.generatedContent === "withheld" ? t("readlistSearch.labelWithoutSummary") : t("readlistSearch.label"),
		query: discovery.q,
		filterLabel: ticked === 0 ? t("readlistSearch.filters") : t("readlistSearch.filtersTicked", { count: ticked }),
		filterStateClass: ticked === 0 ? FILTER_STATE_CLASSES.idle : FILTER_STATE_CLASSES.active,
		groups: [
			{
				legend: t("readlistSearch.readingTime"),
				name: "time",
				options: READ_TIME_BUCKETS.map((bucket) => ({
					value: bucket.id,
					label: readTimeLabels()[bucket.id],
					checked: pending.time.includes(bucket.id),
				})),
			},
			{
				legend: t("readlistSearch.savedDate"),
				name: "saved",
				options: SAVED_WINDOWS.map((window) => ({
					value: window.id,
					label: savedWindowLabels()[window.id],
					checked: pending.saved.includes(window.id),
				})),
			},
		],
		applyAction: withInternalTracking(buildReadlistFiltersUrl({ ...input.filters, page: 1 }), { source: "queue-filter-drawer", content: "apply" }),
		clearAllAction: withInternalTracking(filtersUrl, { source: "queue-filter-drawer", content: "clear-all" }),
	};
}

export function renderReadlistFilters(model: ReadlistDiscoveryDisplayModel, scope: FiltersScope): string {
	const { opensFocused, sendersFocused, surface, ...controls } = FILTERS_SCOPES[scope];
	return render(FILTERS_TEMPLATE, {
		...model,
		...controls,
		scope: surface,
		senderChoices: model.senderChoices && { ...model.senderChoices, autofocus: sendersFocused },
		footerClose: model.loadedSenders && controls.closeControls.length === 0,
		groups: model.groups.map((group, groupIndex) => ({
			...group,
			options: group.options.map((option, optionIndex) => ({
				...option,
				autofocus: opensFocused({ group: groupIndex, option: optionIndex }),
			})),
		})),
		applyLoaderHtml: APPLY_LOADER_HTML,
	});
}

export function renderReadlistDiscovery(model: ReadlistDiscoveryDisplayModel): string {
	return render(ROW_TEMPLATE, {
		...model,
		popoverId: FILTERS_POPOVER_ID,
		fallbackFormHtml: renderReadlistFilters(model, "fallback"),
	});
}

export function renderReadlistFiltersDrawer(model: ReadlistDiscoveryDisplayModel): string {
	return render(DRAWER_TEMPLATE, {
		popoverId: FILTERS_POPOVER_ID,
		openDrawer: model.openDrawer,
		cancelHref: model.cancelHref,
		formHtml: renderReadlistFilters(model, "popover"),
	});
}
