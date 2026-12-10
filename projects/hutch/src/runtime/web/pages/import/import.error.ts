import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { IMPORT_LIMITS } from "./import.limits";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

const IMPORT_ERROR_MESSAGES = {
	import_too_large: t("importErrors.tooLarge", { limit: IMPORT_LIMITS.maxFileSize }),
	import_no_urls: t("importErrors.noUrls"),
	import_is_book: t("importErrors.isBook"),
	import_session_not_found: t("importErrors.sessionNotFound"),
	import_url_invalid: t("importErrors.urlInvalid"),
	import_url_fetch_failed: t("importErrors.urlFetchFailed"),
	import_url_unsupported: t("importErrors.urlUnsupported"),
	import_url_too_large: t("importErrors.urlTooLarge"),
	import_url_no_links: t("importErrors.urlNoLinks"),
} as const;

export type ImportRefusalCode = keyof Pick<typeof IMPORT_ERROR_MESSAGES, "import_too_large" | "import_no_urls" | "import_is_book">;

export function importRefusalMessage(code: ImportRefusalCode): string {
	return IMPORT_ERROR_MESSAGES[code];
}

const IMPORT_ERROR_MESSAGE_BY_CODE: Readonly<Record<string, string>> = IMPORT_ERROR_MESSAGES;

export type ImportErrorMessageMapping = (query: Record<string, unknown>) => string | undefined;

export const importErrorMessageMapping: ImportErrorMessageMapping = (query) => {
	const errorCode = typeof query.error_code === "string" ? query.error_code : undefined;
	return errorCode ? IMPORT_ERROR_MESSAGE_BY_CODE[errorCode] : undefined;
};
