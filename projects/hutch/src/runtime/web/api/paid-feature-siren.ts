import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchApi } from "@packages/translations/hutch-api";
import { type SirenEntity, sirenMessages, sirenWarning } from "./siren";

const { t } = readerTranslator(hutchApi);

export function paidFeatureSirenError(): SirenEntity {
	return sirenMessages([sirenWarning(t("paidFeature.refused"))]);
}
