import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { readerTranslator } from "@packages/translations/reader-locale";
import { importLimits } from "./import.limits";

const { t } = readerTranslator(hutchIntegrations);

function importErrorMessages() {
	return {
		import_too_large: t("importErrors.tooLarge", { limit: importLimits().maxFileSize }),
		import_no_urls: t("importErrors.noUrls"),
		import_is_book: t("importErrors.isBook"),
		import_session_not_found: t("importErrors.sessionNotFound"),
		import_url_invalid: t("importErrors.urlInvalid"),
		import_url_fetch_failed: t("importErrors.urlFetchFailed"),
		import_url_unsupported: t("importErrors.urlUnsupported"),
		import_url_too_large: t("importErrors.urlTooLarge", { limit: importLimits().maxPageSize }),
		import_url_no_links: t("importErrors.urlNoLinks"),
	} as const;
}

export type ImportRefusalCode = keyof Pick<ReturnType<typeof importErrorMessages>, "import_too_large" | "import_no_urls" | "import_is_book">;

export function importRefusalMessage(code: ImportRefusalCode): string {
	return importErrorMessages()[code];
}

function importErrorMessageByCode(): Readonly<Record<string, string>> {
	return importErrorMessages();
}

export type ImportErrorMessageMapping = (query: Record<string, unknown>) => string | undefined;

export const importErrorMessageMapping: ImportErrorMessageMapping = (query) => {
	const errorCode = typeof query.error_code === "string" ? query.error_code : undefined;
	return errorCode ? importErrorMessageByCode()[errorCode] : undefined;
};
