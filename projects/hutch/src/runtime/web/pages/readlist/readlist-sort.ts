import type { SortOrder } from "@packages/provider-contracts/article-store";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

const SORT_LABELS: Record<SortOrder, string> = {
	desc: t("readlistSort.desc"),
	asc: t("readlistSort.asc"),
};

const SORT_ORDERS: readonly SortOrder[] = ["desc", "asc"];

export function sortLabel(order: SortOrder): string {
	return SORT_LABELS[order];
}

export const READLIST_SORT_OPTIONS: readonly { label: string; order: SortOrder }[] =
	SORT_ORDERS.map((order) => ({ label: sortLabel(order), order }));
