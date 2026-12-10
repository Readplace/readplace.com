import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export const EMAIL_REPLY_INVITATION = t("emailCopy.replyInvitation");

export const EMAIL_POSTAL_ADDRESS =
	"Suite 349/585 Little Collins St, Melbourne VIC 3000";
