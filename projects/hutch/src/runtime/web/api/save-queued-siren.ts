import { hutchApi } from "@packages/translations/hutch-api";
import { readerTranslator } from "@packages/translations/reader-locale";
import { type SirenEntity, sirenMessages, sirenWarning } from "./siren";

const { t } = readerTranslator(hutchApi);

export function saveQueuedNotice(): string {
	return t("saveNotice.queued");
}

export function saveQueuedSirenNotice(): SirenEntity {
	return sirenMessages([sirenWarning(saveQueuedNotice())]);
}
