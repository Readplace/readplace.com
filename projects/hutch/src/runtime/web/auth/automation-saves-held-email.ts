import Handlebars from "handlebars";
import { EMAIL_COLORS } from "../email-colors";
import { renderEmailCardMessage } from "../email-card";
import { emailReplyInvitation } from "../email-copy";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

interface AutomationSavesHeldEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	inboxAddress: string | undefined;
	inboxUrl: string;
	reactivateUrl: string;
	manageAddressesUrl: string;
}

interface AutomationSavesHeldEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

const { t } = readerTranslator(hutchEmails);

export function automationSavesHeldEmailSubject(input: { locale: SupportedLocale }): string {
	return withReaderLocale(input.locale, () => t("automationSavesHeldEmail.subject"));
}

function openingFragments(inboxAddress: string | undefined): {
	before: string;
	address: string;
	after: string;
} {
	return {
		before:
			inboxAddress === undefined
				? t("automationSavesHeldEmail.openingBefore.noAddress")
				: t("automationSavesHeldEmail.openingBefore.withAddress"),
		address: inboxAddress ?? "",
		after: t("automationSavesHeldEmail.openingAfter"),
	};
}

function bodyParagraphs(input: {
	reactivateUrl: string;
}): { html: string; text: string }[] {
	const reactivateUrl = input.reactivateUrl;
	return [
		{
			html: `${t("automationSavesHeldEmail.reassurancePrefix")}<a href="${reactivateUrl}" style="color:${EMAIL_COLORS.primaryText};">${t("automationSavesHeldEmail.reassuranceLink")}</a>${t("automationSavesHeldEmail.reassuranceAfter")}`,
			text: t("automationSavesHeldEmail.reassurancePlain", { url: reactivateUrl }),
		},
	];
}

export function AutomationSavesHeldEmail(
	params: AutomationSavesHeldEmailParams,
): AutomationSavesHeldEmailComponent {
	const render = (mediaType: "text/html" | "text/plain"): string => {
		const paragraphs = bodyParagraphs({ reactivateUrl: params.reactivateUrl });
		const opening = openingFragments(params.inboxAddress);
		if (mediaType === "text/html") {
			return renderEmailCardMessage({
				titleHtml: t("automationSavesHeldEmail.title"),
				founderAvatarUrl: params.founderAvatarUrl,
				paragraphs: [{ address: opening }, ...paragraphs.map((paragraph) => ({ html: paragraph.html }))],
				cta: { url: params.inboxUrl, label: t("automationSavesHeldEmail.ctaLabel") },
				notes: [
					{ text: emailReplyInvitation() },
					{
						html: `${t("automationSavesHeldEmail.optOut.before")}<a href="${Handlebars.Utils.escapeExpression(params.manageAddressesUrl)}" style="color:${EMAIL_COLORS.primaryText};">${t("automationSavesHeldEmail.optOut.link")}</a>${t("automationSavesHeldEmail.optOut.after")}`,
					},
				],
				signoff: t("emailCopy.founderSignoff"),
			});
		}

		return [
			`${opening.before}${opening.address}${opening.after}`,
			...paragraphs.map((paragraph) => paragraph.text),
			t("automationSavesHeldEmail.ctaPlain", { ctaUrl: params.inboxUrl }),
			emailReplyInvitation(),
			t("automationSavesHeldEmail.optOut.plain", { url: params.manageAddressesUrl }),
			t("emailCopy.founderSignoff"),
		].join("\n\n");
	};
	return {
		to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
	};
}
