import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import type { SortOrder } from "@packages/provider-contracts/article-store";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { SenderSelection } from "@packages/domain/article";

import { isBuiltInReadlist } from "./built-in-readlists";
import { type TabId, readlistTabs } from "./readlist.tabs";
import { buildReadlistUrl, type ManagedArticleSource, type ReadlistDiscovery, readlistPreferencesPath } from "./readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "readlist-tabs.template.html"), "utf-8");

const { t } = readerTranslator(hutchReadlist);

const TABS_SOURCE = "queue-filters";

export type ReadlistTabSelection = TabId | "preferences";

export interface ReadlistTab {
	href: string;
	label: string;
	testFilter: string;
	isActive: boolean;
	beta: boolean;
}

export interface ReadlistTabsDisplayModel {
	tabs: readonly ReadlistTab[];
}

const PREFERENCES_TAB = {
	testFilter: "preferences",
	trackingContent: "filter-preferences",
};

function preferencesTabs(input: {
	activeTab: ReadlistTabSelection;
	readlist: ReadlistSlug;
}): readonly ReadlistTab[] {
	if (isBuiltInReadlist(input.readlist)) return [];
	const isActive = input.activeTab === "preferences";
	return [
		{
			href: withInternalTracking(readlistPreferencesPath(input.readlist), {
				source: TABS_SOURCE,
				content: PREFERENCES_TAB.trackingContent,
			}),
			label: t("readlistTabs.preferences"),
			testFilter: PREFERENCES_TAB.testFilter,
			isActive,
			beta: true,
		},
	];
}

export function buildReadlistTabs(input: {
	activeTab: ReadlistTabSelection;
	readlist: ReadlistSlug;
	order?: SortOrder;
	managedSource?: ManagedArticleSource;
	senders?: SenderSelection;
	discovery?: ReadlistDiscovery;
}): ReadlistTabsDisplayModel {
	return {
		tabs: [
			...readlistTabs().map((tab) => ({
				href: withInternalTracking(
					buildReadlistUrl(
						{ ...input, tab: tab.id },
					),
					{ source: TABS_SOURCE, content: tab.trackingContent },
				),
				label: tab.label,
				testFilter: tab.testFilter,
				isActive: tab.id === input.activeTab,
				beta: false,
			})),
			...preferencesTabs(input),
		],
	};
}

export function renderReadlistTabs(displayModel: ReadlistTabsDisplayModel): string {
	return render(TEMPLATE, displayModel);
}
