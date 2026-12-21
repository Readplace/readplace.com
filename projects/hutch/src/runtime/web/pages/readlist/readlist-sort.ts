import type { SortOrder } from "@packages/provider-contracts/article-store";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = readerTranslator(hutchReadlist);

function sortLabels(): Record<SortOrder, string> {
	return {
		desc: t("readlistSort.desc"),
		asc: t("readlistSort.asc"),
	};
}

const SORT_ORDERS: readonly SortOrder[] = ["desc", "asc"];

export function sortLabel(order: SortOrder): string {
	return sortLabels()[order];
}

export function readlistSortOptions(): readonly { label: string; order: SortOrder }[] {
	return SORT_ORDERS.map((order) => ({ label: sortLabel(order), order }));
}
