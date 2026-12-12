import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export const READPLACE_SENDER = "Readplace <readplace@readplace.com>";
export const FOUNDER_SENDER = `${t("emailCopy.founderSenderName")} <fayner@readplace.com>`;
export const REPLY_TO = "fayner@readplace.com";
