import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMAIL_COLORS } from "../../email-colors";
import { render } from "@packages/web-shell";
import { EXPORT_DOWNLOAD_TTL_DAYS } from "./export-ttl";
import { renderEmailCard } from "../../email-card";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t, tPlural } = readerTranslator(hutchEmails);

const TEMPLATE = readFileSync(
	join(__dirname, "user-data-export-email.template.html"),
	"utf-8",
);

export function buildUserDataExportEmailHtml(params: {
	locale: SupportedLocale;
	downloadUrl: string;
	articleCount: number;
}): string {
	const { downloadUrl, articleCount } = params;
	return withReaderLocale(params.locale, () => renderEmailCard({
		titleHtml: t("userDataExportEmail.title"),
		body: render(TEMPLATE, {
			downloadUrl,
			articleCountLabel: tPlural("userDataExportEmail.articleCount", { count: articleCount }),
			ttlDays: EXPORT_DOWNLOAD_TTL_DAYS,
			colors: EMAIL_COLORS,
		}),
	}));
}
