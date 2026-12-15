import { renderEmailCardMessage } from "../email-card";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t, tPlural } = readerTranslator(hutchEmails);

export function trialFeedbackEmailSubject(input: { locale: SupportedLocale }): string {
	return withReaderLocale(input.locale, () => t("trialFeedbackEmail.subject"));
}

interface TrialFeedbackEmailParams {
	locale: SupportedLocale;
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
	const paragraphs = withReaderLocale(params.locale, () =>
		bodyParagraphs(openingSentence(params.savedArticlesCount)),
	);
	const render = (mediaType: "text/html" | "text/plain"): string => {
		if (mediaType === "text/html") {
			return renderEmailCardMessage({
				titleHtml: t("trialFeedbackEmail.title"),
				founderAvatarUrl: params.founderAvatarUrl,
				paragraphs: paragraphs.map((html) => ({ html })),
				signoff: t("emailCopy.founderSignoff"),
			});
		}

		return [...paragraphs, t("emailCopy.founderSignoff")].join("\n\n");
	};
	return {
		to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
	};
}
