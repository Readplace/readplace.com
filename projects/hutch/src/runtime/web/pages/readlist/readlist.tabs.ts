import type { ArticleStatus } from "@packages/domain/article";
import type { SortField, SortOrder } from "@packages/provider-contracts/article-store";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

export const TAB_IDS = ["queue", "done"] as const;

export type TabId = (typeof TAB_IDS)[number];

interface TabQuery {
	status: ArticleStatus;
	sort: SortField;
	defaultOrder: SortOrder;
}

interface TabDefinition {
	label: string;
	testFilter: string;
	trackingContent: string;
	query: TabQuery;
}

export interface ReadlistTab extends TabDefinition {
	id: TabId;
}

const TAB_DEFINITIONS: Record<TabId, TabDefinition> = {
	queue: {
		label: t("readlistTabs.toRead"),
		testFilter: "unread",
		trackingContent: "filter-unread",
		query: { status: "unread", sort: "savedAt", defaultOrder: "desc" },
	},
	done: {
		label: t("readlistTabs.read"),
		testFilter: "read",
		trackingContent: "filter-read",
		query: { status: "read", sort: "readAt", defaultOrder: "desc" },
	},
};

export const READLIST_TABS: readonly ReadlistTab[] = TAB_IDS.map((id) => ({
	id,
	...TAB_DEFINITIONS[id],
}));

export const READLIST_TAB_STATUSES: readonly { label: string; status: ArticleStatus }[] =
	READLIST_TABS.map((tab) => ({ label: tab.label, status: tab.query.status }));

export function tabQuery(tab: TabId): TabQuery {
	return TAB_DEFINITIONS[tab].query;
}

export function tabLabel(tab: TabId): string {
	return TAB_DEFINITIONS[tab].label;
}
