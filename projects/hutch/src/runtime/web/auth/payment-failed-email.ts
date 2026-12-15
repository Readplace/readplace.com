import { renderEmailCardMessage } from "../email-card";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

export function paymentFailedEmailSubject(input: { locale: SupportedLocale }): string {
	return withReaderLocale(input.locale, () => t("paymentFailedEmail.subject"));
}

interface PaymentFailedEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	ctaUrl: string;
}

interface PaymentFailedEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

function paragraphs(): string[] {
	return [
		t("paymentFailedEmail.cardExpired"),
		t("paymentFailedEmail.newCard"),
		t("paymentFailedEmail.retriesFail"),
	];
}

export function PaymentFailedEmail(
	params: PaymentFailedEmailParams,
): PaymentFailedEmailComponent {
	const render = (mediaType: "text/html" | "text/plain"): string => {
		if (mediaType === "text/html") {
			return renderEmailCardMessage({
				titleHtml: t("paymentFailedEmail.title"),
				founderAvatarUrl: params.founderAvatarUrl,
				paragraphs: paragraphs().map((html) => ({ html })),
				cta: { url: params.ctaUrl, label: t("paymentFailedEmail.cta") },
				signoff: t("emailCopy.founderSignoff"),
			});
		}

		return [...paragraphs(), t("paymentFailedEmail.ctaPlain", { ctaUrl: params.ctaUrl }), t("emailCopy.founderSignoff")].join("\n\n");
	};
	return {
		to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
	};
}
