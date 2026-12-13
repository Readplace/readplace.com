import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { renderEmailCardMessage } from "../../email-card";

const { t } = readerTranslator(hutchEmails);

export function ageLockEmail(params: { locale: SupportedLocale; unlockUrl: string }): { subject: string; html: string } {
	return withReaderLocale(params.locale, () => ({
		subject: t("ageLockEmail.subject"),
		html: renderEmailCardMessage({
			titleHtml: t("ageLockEmail.title"),
			paragraphs: [{ text: t("ageLockEmail.reported") }, { text: t("ageLockEmail.deletion") }],
			cta: { url: params.unlockUrl, label: t("ageLockEmail.cta") },
		}),
	}));
}
