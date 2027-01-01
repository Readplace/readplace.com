import { renderEmailCardMessage } from "../email-card";
import { emailReplyInvitation } from "../email-copy";
import type { EmailDeliveryMode } from "@packages/domain/inbox";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

export function inboxFirstArrivalEmailSubject(input: { locale: SupportedLocale }): string {
	return withReaderLocale(input.locale, () => t("inboxFirstArrivalEmail.subject"));
}

interface InboxFirstArrivalEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	inboxAddress: string;
	inboxUrl: string;
	deliveryMode: EmailDeliveryMode;
}

interface InboxFirstArrivalEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

export function InboxFirstArrivalEmail(
	params: InboxFirstArrivalEmailParams,
): InboxFirstArrivalEmailComponent {
	const render = (mediaType: "text/html" | "text/plain"): string => {
		const opening = {
			before: t("inboxFirstArrivalEmail.opening.before"),
			address: params.inboxAddress,
			after: t("inboxFirstArrivalEmail.opening.after"),
		};
		const paragraph = t(`inboxFirstArrivalEmail.paragraph.${params.deliveryMode}`);
		if (mediaType === "text/html") {
			return renderEmailCardMessage({
				titleHtml: t("inboxFirstArrivalEmail.title"),
				founderAvatarUrl: params.founderAvatarUrl,
				paragraphs: [{ address: opening }, { html: paragraph }],
				cta: { url: params.inboxUrl, label: t("inboxFirstArrivalEmail.cta") },
				notes: [{ text: emailReplyInvitation() }],
				signoff: t("emailCopy.founderSignoff"),
			});
		}

		return [
			`${opening.before}${opening.address}${opening.after}`,
			paragraph,
			t("inboxFirstArrivalEmail.ctaPlain", { ctaUrl: params.inboxUrl }),
			emailReplyInvitation(),
			t("emailCopy.founderSignoff"),
		].join("\n\n");
	};
	return {
		to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
	};
}
