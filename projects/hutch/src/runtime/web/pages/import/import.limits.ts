import { MAX_IMPORT_FILE_BYTES, MAX_URLS_PER_IMPORT } from "@packages/domain/import-session";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchIntegrations);

export function importLimits(): { readonly maxLinks: string; readonly maxFileSize: string } {
	return {
		maxLinks: MAX_URLS_PER_IMPORT.toLocaleString(currentReaderLocale()),
		maxFileSize: t("byteSize.megabytes", { megabytes: Math.floor(MAX_IMPORT_FILE_BYTES / 100_000) / 10 }),
	};
}
