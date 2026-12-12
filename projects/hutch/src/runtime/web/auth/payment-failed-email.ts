import { renderEmailCardMessage } from "../email-card";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export const PAYMENT_FAILED_EMAIL_SUBJECT = t("paymentFailedEmail.subject");

const SIGNOFF = t("emailCopy.founderSignoff");

interface PaymentFailedEmailParams {
	founderAvatarUrl: string;
	ctaUrl: string;
}

interface PaymentFailedEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

const PARAGRAPHS = [
	t("paymentFailedEmail.cardExpired"),
	t("paymentFailedEmail.newCard"),
	t("paymentFailedEmail.retriesFail"),
];

export function PaymentFailedEmail(
	params: PaymentFailedEmailParams,
): PaymentFailedEmailComponent {
	return {
		to(mediaType) {
			if (mediaType === "text/html") {
				return renderEmailCardMessage({
					titleHtml: t("paymentFailedEmail.title"),
					founderAvatarUrl: params.founderAvatarUrl,
					paragraphs: PARAGRAPHS.map((html) => ({ html })),
					cta: { url: params.ctaUrl, label: t("paymentFailedEmail.cta") },
					signoff: SIGNOFF,
				});
			}

			return [...PARAGRAPHS, t("paymentFailedEmail.ctaPlain", { ctaUrl: params.ctaUrl }), SIGNOFF].join("\n\n");
		},
	};
}
