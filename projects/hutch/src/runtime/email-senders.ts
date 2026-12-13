import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

export const READPLACE_SENDER = "Readplace <readplace@readplace.com>";
export function founderSender(): string {
	return `${t("emailCopy.founderSenderName")} <fayner@readplace.com>`;
}
export const REPLY_TO = "fayner@readplace.com";
