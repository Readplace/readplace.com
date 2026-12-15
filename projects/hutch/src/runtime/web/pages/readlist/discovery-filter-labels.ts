import type { ReadTimeBucketId, SavedWindowId } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = readerTranslator(hutchReadlist);

export function readTimeLabels(): Record<ReadTimeBucketId, string> {
	return {
		"under-5": t("readlistSearch.time.under5"),
		"5-10": t("readlistSearch.time.from5To10"),
		"10-20": t("readlistSearch.time.from10To20"),
		"20-plus": t("readlistSearch.time.over20"),
	};
}

export function savedWindowLabels(): Record<SavedWindowId, string> {
	return {
		today: t("readlistSearch.saved.today"),
		week: t("readlistSearch.saved.week"),
		month: t("readlistSearch.saved.month"),
		older: t("readlistSearch.saved.older"),
	};
}
