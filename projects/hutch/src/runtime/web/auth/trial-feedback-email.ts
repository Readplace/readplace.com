import { renderEmailCardMessage } from "../email-card";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t, tPlural } = translator(hutchEmails, DEFAULT_LOCALE);

export const TRIAL_FEEDBACK_EMAIL_SUBJECT = t("trialFeedbackEmail.subject");

const SIGNOFF = t("emailCopy.founderSignoff");

interface TrialFeedbackEmailParams {
	founderAvatarUrl: string;
	savedArticlesCount: number;
}

interface TrialFeedbackEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

function openingSentence(count: number): string {
	if (count === 0) return t("trialFeedbackEmail.opening.noSaves");
	return tPlural("trialFeedbackEmail.opening.withSaves", { count });
}

function bodyParagraphs(opening: string): string[] {
	return [
		opening,
		t("trialFeedbackEmail.notSelling"),
		t("trialFeedbackEmail.beHonest"),
	];
}

export function TrialFeedbackEmail(
	params: TrialFeedbackEmailParams,
): TrialFeedbackEmailComponent {
	const paragraphs = bodyParagraphs(openingSentence(params.savedArticlesCount));
	return {
		to(mediaType) {
			if (mediaType === "text/html") {
				return renderEmailCardMessage({
					titleHtml: t("trialFeedbackEmail.title"),
					founderAvatarUrl: params.founderAvatarUrl,
					paragraphs: paragraphs.map((html) => ({ html })),
					signoff: SIGNOFF,
				});
			}

			return [...paragraphs, SIGNOFF].join("\n\n");
		},
	};
}
