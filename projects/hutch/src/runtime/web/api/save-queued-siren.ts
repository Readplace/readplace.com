import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchApi } from "@packages/translations/hutch-api";
import { type SirenEntity, sirenMessages, sirenWarning } from "./siren";

const { t } = translator(hutchApi, DEFAULT_LOCALE);

export const SAVE_QUEUED_NOTICE = t("saveNotice.queued");

export function saveQueuedSirenNotice(): SirenEntity {
	return sirenMessages([sirenWarning(SAVE_QUEUED_NOTICE)]);
}
