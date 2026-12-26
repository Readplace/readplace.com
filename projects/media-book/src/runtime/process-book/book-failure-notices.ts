import type { MediaFailureReason } from "@packages/media-contracts";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchStored } from "@packages/translations/hutch-stored";

const { t } = translator(hutchStored, DEFAULT_LOCALE);

export type BookFailure = "staged-bytes-gone" | "drm-protected" | "not-an-epub" | "too-large-for-reader";

export const BOOK_FAILURES: Record<BookFailure, { reason: MediaFailureReason; notice: string }> = {
	"staged-bytes-gone": {
		reason: "staged-bytes-gone",
		notice: t("bookFailure.stagedBytesGone"),
	},
	"drm-protected": {
		reason: "unreadable",
		notice: t("bookFailure.drmProtected"),
	},
	"not-an-epub": {
		reason: "unreadable",
		notice: t("bookFailure.notAnEpub"),
	},
	"too-large-for-reader": {
		reason: "too-large-for-reader",
		notice: t("bookFailure.tooLargeForReader"),
	},
};

export const PROCESSING_EXHAUSTED_NOTICE = t("bookFailure.processingExhausted");
