import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchApi } from "@packages/translations/hutch-api";
import { type SirenEntity, sirenMessages, sirenWarning } from "./siren";

const { t } = readerTranslator(hutchApi);

type AgeAccessRefusal = "refusedUnder13" | "refusedParentalApproval" | "accountPaused";

export function ageAccessSirenError(refusal: AgeAccessRefusal): SirenEntity {
	return sirenMessages([sirenWarning(t(`ageAccess.${refusal}`))]);
}
