import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

export function emailReplyInvitation(): string {
	return t("emailCopy.replyInvitation");
}

export const EMAIL_POSTAL_ADDRESS =
	"Suite 349/585 Little Collins St, Melbourne VIC 3000";
