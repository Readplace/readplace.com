import { MAX_IMPORT_FILE_BYTES, MAX_URLS_PER_IMPORT } from "@packages/domain/import-session";
import { MAX_PAGE_BYTES } from "@packages/extract-links-from-page";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchIntegrations);

function flooredMegabytes(bytes: number): string {
	return t("byteSize.megabytes", { megabytes: Math.floor(bytes / 100_000) / 10 });
}

export function importLimits(): { readonly maxLinks: string; readonly maxFileSize: string; readonly maxPageSize: string } {
	return {
		maxLinks: MAX_URLS_PER_IMPORT.toLocaleString(formatTagOf(currentReaderLocale())),
		maxFileSize: flooredMegabytes(MAX_IMPORT_FILE_BYTES),
		maxPageSize: flooredMegabytes(MAX_PAGE_BYTES),
	};
}
