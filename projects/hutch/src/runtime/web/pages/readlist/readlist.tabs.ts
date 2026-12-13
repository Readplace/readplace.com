import type { ArticleStatus } from "@packages/domain/article";
import type { SortField, SortOrder } from "@packages/provider-contracts/article-store";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = readerTranslator(hutchReadlist);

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

function tabDefinitions(): Record<TabId, TabDefinition> {
	return {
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
}

export function readlistTabs(): readonly ReadlistTab[] {
	const definitions = tabDefinitions();
	return TAB_IDS.map((id) => ({
		id,
		...definitions[id],
	}));
}

export function readlistTabStatuses(): readonly { label: string; status: ArticleStatus }[] {
	return readlistTabs().map((tab) => ({ label: tab.label, status: tab.query.status }));
}

export function tabQuery(tab: TabId): TabQuery {
	return tabDefinitions()[tab].query;
}

export function tabLabel(tab: TabId): string {
	return tabDefinitions()[tab].label;
}
