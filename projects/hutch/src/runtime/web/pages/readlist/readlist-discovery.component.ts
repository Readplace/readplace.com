import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READ_TIME_BUCKETS, SAVED_WINDOWS } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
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

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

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
		idPrefix: FILTERS_POPOVER_ID,
		closeControls: [{ popoverId: FILTERS_POPOVER_ID }],
		opensFocused: (at: FilterChipPosition) => at.group === 0 && at.option === 0,
	},
	fallback: { idPrefix: `${FILTERS_POPOVER_ID}-fallback`, closeControls: [], opensFocused: () => false },
} as const;

type FiltersScope = keyof typeof FILTERS_SCOPES;

interface HiddenField {
	name: string;
	value: string;
}

interface DiscoveryOption {
	value: string;
	label: string;
	checked: boolean;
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
	summary: string;
	sourceOptions?: DiscoveryOption[];
	loadedSenders: boolean;
	cancelHref: string;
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

export function managedSourceLabel(filters: Pick<ReadlistUrlState, "managedSource" | "sender">): string | undefined {
	if (filters.managedSource === undefined) return undefined;
	if (filters.managedSource === "sender") return filters.sender ?? t("manage.sender");
	return t(`manage.${filters.managedSource}`);
}

function hiddenFieldsOf(href: string): HiddenField[] {
	return Array.from(new URL(href, PARSE_ORIGIN).searchParams, ([name, value]) => ({ name, value }));
}

export function buildReadlistDiscovery(input: {
	filters: ReadlistUrlState;
	tabHoldsRows: boolean;
	sourcesEligible?: boolean;
	openDrawer?: boolean;
	senders?: string[];
	pending?: ReadlistDiscovery;
}): ReadlistDiscoveryDisplayModel {
	const discovery = input.filters.discovery ?? NO_DISCOVERY;
	const place = { readlist: input.filters.readlist, tab: input.filters.tab, order: input.filters.order };
	const searchUrl = buildReadlistUrl({ ...place, managedSource: input.filters.managedSource, sender: input.filters.sender, discovery: { ...discovery, q: undefined } });
	const filtersUrl = buildReadlistFiltersUrl({ ...place, discovery: { ...NO_DISCOVERY, q: discovery.q } });
	const ticked = tickedFacetCount(discovery) + Number(Boolean(input.filters.managedSource));
	const pending = input.pending ?? discovery;
	const managedSource = managedSourceLabel(input.filters);
	return {
		stateClass: input.tabHoldsRows || ticked > 0 || input.sourcesEligible ? ROW_STATE_CLASSES.visible : ROW_STATE_CLASSES.hidden,
		action: READLIST_PATH,
		drawerFields: hiddenFieldsOf(withInternalTracking(buildReadlistUrl(input.filters, [["openFilters", "1"]]), { source: "queue-filter-drawer", content: "open" })),
		openDrawer: Boolean(input.openDrawer),
		searchFields: hiddenFieldsOf(withInternalTracking(searchUrl, { source: "queue-search", content: "search" })),
		summary: [
			...READ_TIME_BUCKETS.filter(bucket => discovery.time.includes(bucket.id)).map(bucket => bucket.label),
			...SAVED_WINDOWS.filter(window => discovery.saved.includes(window.id)).map(window => window.label),
			input.filters.sender ? t("manage.newsletterFrom", { sender: input.filters.sender }) : managedSource,
		].filter(Boolean).join(" · "),
		sourceOptions: input.sourcesEligible ? [
			...(["all", "picked", "bulk", "unknown"] as const).map(value => ({
				value, label: t(`manage.${value}`), checked: value === (input.filters.managedSource ?? "all"),
			})),
			...[...new Set([...(input.senders ?? []), ...(input.filters.sender ? [input.filters.sender] : [])])].map(sender => ({
				value: `sender/${sender}`, label: sender, checked: sender === input.filters.sender,
			})),
		] : undefined,
		loadedSenders: input.senders !== undefined,
		cancelHref: withInternalTracking(`${buildReadlistUrl(input.filters)}#readlist-filter-button`, { source: "queue-filter-drawer", content: "close" }),
		query: discovery.q,
		filterLabel: ticked === 0 ? "Filters" : `Filters (${ticked})`,
		filterStateClass: ticked === 0 ? FILTER_STATE_CLASSES.idle : FILTER_STATE_CLASSES.active,
		groups: [
			{
				legend: "Reading time",
				name: "time",
				options: READ_TIME_BUCKETS.map((bucket) => ({
					value: bucket.id,
					label: bucket.label,
					checked: pending.time.includes(bucket.id),
				})),
			},
			{
				legend: "Saved date",
				name: "saved",
				options: SAVED_WINDOWS.map((window) => ({
					value: window.id,
					label: window.label,
					checked: pending.saved.includes(window.id),
				})),
			},
		],
		applyAction: withInternalTracking(buildReadlistFiltersUrl({ ...input.filters, page: 1 }), { source: "queue-filter-drawer", content: "apply" }),
		clearAllAction: withInternalTracking(filtersUrl, { source: "queue-filter-drawer", content: "clear-all" }),
	};
}

function renderReadlistFilters(model: ReadlistDiscoveryDisplayModel, scope: FiltersScope): string {
	const { opensFocused, ...controls } = FILTERS_SCOPES[scope];
	return render(FILTERS_TEMPLATE, {
		...model,
		...controls,
		scope,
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
