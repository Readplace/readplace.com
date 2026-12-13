import { MAX_IMPORT_FILE_BYTES, MAX_URLS_PER_IMPORT } from "@packages/domain/import-session";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

export const IMPORT_LIMITS = {
	maxLinks: MAX_URLS_PER_IMPORT.toLocaleString(DEFAULT_LOCALE),
	maxFileSize: t("byteSize.megabytes", { megabytes: Math.floor(MAX_IMPORT_FILE_BYTES / 100_000) / 10 }),
} as const;
