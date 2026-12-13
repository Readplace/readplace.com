import type { ReadTimeBucketId, SavedWindowId } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

export const READ_TIME_LABELS = {
	"under-5": t("readlistSearch.time.under5"),
	"5-10": t("readlistSearch.time.from5To10"),
	"10-20": t("readlistSearch.time.from10To20"),
	"20-plus": t("readlistSearch.time.over20"),
} satisfies Record<ReadTimeBucketId, string>;

export const SAVED_WINDOW_LABELS = {
	today: t("readlistSearch.saved.today"),
	week: t("readlistSearch.saved.week"),
	month: t("readlistSearch.saved.month"),
	older: t("readlistSearch.saved.older"),
} satisfies Record<SavedWindowId, string>;
