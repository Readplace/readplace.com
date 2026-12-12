import { renderEmailCardMessage } from "../email-card";
import { EMAIL_REPLY_INVITATION } from "../email-copy";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export const INBOX_FIRST_ARRIVAL_EMAIL_SUBJECT = t("inboxFirstArrivalEmail.subject");

const SIGNOFF = t("emailCopy.founderSignoff");

const CTA_LABEL = t("inboxFirstArrivalEmail.cta");

const OPENING_BEFORE = t("inboxFirstArrivalEmail.opening.before");
const OPENING_AFTER = t("inboxFirstArrivalEmail.opening.after");

const PARAGRAPH = t("inboxFirstArrivalEmail.paragraph");

interface InboxFirstArrivalEmailParams {
	founderAvatarUrl: string;
	inboxAddress: string;
	inboxUrl: string;
}

interface InboxFirstArrivalEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

export function InboxFirstArrivalEmail(
	params: InboxFirstArrivalEmailParams,
): InboxFirstArrivalEmailComponent {
	const opening = {
		before: OPENING_BEFORE,
		address: params.inboxAddress,
		after: OPENING_AFTER,
	};
	return {
		to(mediaType) {
			if (mediaType === "text/html") {
				return renderEmailCardMessage({
					titleHtml: t("inboxFirstArrivalEmail.title"),
					founderAvatarUrl: params.founderAvatarUrl,
					paragraphs: [{ address: opening }, { html: PARAGRAPH }],
					cta: { url: params.inboxUrl, label: CTA_LABEL },
					notes: [{ text: EMAIL_REPLY_INVITATION }],
					signoff: SIGNOFF,
				});
			}

			return [
				`${opening.before}${opening.address}${opening.after}`,
				PARAGRAPH,
				t("inboxFirstArrivalEmail.ctaPlain", { ctaUrl: params.inboxUrl }),
				EMAIL_REPLY_INVITATION,
				SIGNOFF,
			].join("\n\n");
		},
	};
}
