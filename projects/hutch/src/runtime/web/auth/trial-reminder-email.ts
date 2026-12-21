import { renderEmailCardMessage } from "../email-card";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { TRIAL_REMINDER_LEAD_DAYS } from "../../domain/stripe/stripe-trial-config";

const { t, tPlural } = readerTranslator(hutchEmails);

export function trialReminderEmailSubject(input: { locale: SupportedLocale }): string {
	return withReaderLocale(input.locale, () => t("trialReminderEmail.subject", { days: TRIAL_REMINDER_LEAD_DAYS }));
}

interface TrialReminderEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	savedArticlesCount: number;
	ctaUrl: string;
}

interface TrialReminderEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

function freePlanSentence(count: number): string {
	if (count === 0) return t("trialReminderEmail.freePlan.noSaves");
	return tPlural("trialReminderEmail.freePlan.withSaves", { count });
}

function bodyParagraphs(freePlan: string): string[] {
	return [
		`${t("trialReminderEmail.trialEnds", { days: TRIAL_REMINDER_LEAD_DAYS })} ${freePlan}`,
		t("trialReminderEmail.noAds"),
		t("trialReminderEmail.upgrade"),
		t("trialReminderEmail.ifNot"),
	];
}

export function TrialReminderEmail(
	params: TrialReminderEmailParams,
): TrialReminderEmailComponent {
	const paragraphs = withReaderLocale(params.locale, () =>
		bodyParagraphs(freePlanSentence(params.savedArticlesCount)),
	);
	const render = (mediaType: "text/html" | "text/plain"): string => {
		if (mediaType === "text/html") {
			return renderEmailCardMessage({
				titleHtml: t("trialReminderEmail.title"),
				founderAvatarUrl: params.founderAvatarUrl,
				paragraphs: paragraphs.map((html) => ({ html })),
				cta: { url: params.ctaUrl, label: t("trialReminderEmail.cta") },
				signoff: t("emailCopy.founderSignoff"),
			});
		}

		return [...paragraphs, t("trialReminderEmail.ctaPlain", { ctaUrl: params.ctaUrl }), t("emailCopy.founderSignoff")].join("\n\n");
	};
	return {
		to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
	};
}
