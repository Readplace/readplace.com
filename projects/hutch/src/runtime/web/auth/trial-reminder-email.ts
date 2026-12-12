import { renderEmailCardMessage } from "../email-card";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { TRIAL_REMINDER_LEAD_DAYS } from "../../domain/stripe/stripe-trial-config";

const { t, tPlural } = translator(hutchEmails, DEFAULT_LOCALE);

export const TRIAL_REMINDER_EMAIL_SUBJECT = t("trialReminderEmail.subject", { days: TRIAL_REMINDER_LEAD_DAYS });

const SIGNOFF = t("emailCopy.founderSignoff");

interface TrialReminderEmailParams {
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
	const paragraphs = bodyParagraphs(freePlanSentence(params.savedArticlesCount));
	return {
		to(mediaType) {
			if (mediaType === "text/html") {
				return renderEmailCardMessage({
					titleHtml: t("trialReminderEmail.title"),
					founderAvatarUrl: params.founderAvatarUrl,
					paragraphs: paragraphs.map((html) => ({ html })),
					cta: { url: params.ctaUrl, label: t("trialReminderEmail.cta") },
					signoff: SIGNOFF,
				});
			}

			return [...paragraphs, t("trialReminderEmail.ctaPlain", { ctaUrl: params.ctaUrl }), SIGNOFF].join("\n\n");
		},
	};
}
