import { renderEmailCardMessage } from "../email-card";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export const TRIAL_FEEDBACK_EMAIL_SUBJECT =
	"you tried Readplace — what was missing?";

const SIGNOFF = t("emailCopy.founderSignoff");

interface TrialFeedbackEmailParams {
	founderAvatarUrl: string;
	savedArticlesCount: number;
}

interface TrialFeedbackEmailComponent {
	to: (mediaType: "text/html" | "text/plain") => string;
}

/** Returns the saved-articles clause that follows "You started a trial of
 * Readplace" in both the plain-text and HTML bodies. Returns an empty string
 * when the user saved zero articles so the sentence reads naturally without
 * any fabricated usage. */
function usageClause(count: number): string {
	if (count === 0) return "";
	const noun = count === 1 ? "article" : "articles";
	return `, saved ${count} ${noun},`;
}

function bodyParagraphs(clause: string): string[] {
	return [
		`You started a trial of Readplace${clause} and decided not to continue. That's completely fine! Your decision is the most useful thing I can learn from you right now, so I'm asking directly: what was missing?`,
		t("trialFeedbackEmail.notSelling"),
		t("trialFeedbackEmail.beHonest"),
	];
}

export function TrialFeedbackEmail(
	params: TrialFeedbackEmailParams,
): TrialFeedbackEmailComponent {
	const paragraphs = bodyParagraphs(usageClause(params.savedArticlesCount));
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
