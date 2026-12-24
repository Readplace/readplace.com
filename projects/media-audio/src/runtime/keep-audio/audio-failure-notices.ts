import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchStored } from "@packages/translations/hutch-stored";

const { t } = translator(hutchStored, DEFAULT_LOCALE);

export type AudioFailure = "staged-bytes-gone" | "unreadable" | "processing-exhausted";

export const AUDIO_FAILURE_NOTICES: Record<AudioFailure, string> = {
	"staged-bytes-gone": "We couldn't find the file you uploaded. Please upload it again.",
	unreadable: t("audioFailure.unreadable"),
	"processing-exhausted": "We couldn't prepare this audio file. Please upload it again.",
};
