import type { ReaderArticleHashId } from "@packages/domain/article";
import { emailTrackedUrl } from "@packages/web-analytics";
import { ACCOUNT_PLANS_URL } from "../pages/account/account.url";
import { buildTrialNudgeReaderPath, type TrialNudgeMarker } from "../pages/readlist/owner-reader-link";
import { listUnsubscribeHeaders, unsubscribeUrlFor } from "../queue-digest-email";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

const TRIAL_NUDGE_CAMPAIGN = "trial-keep";

export function trialNudgeSignoff(): string {
	return t("emailCopy.founderSignoff");
}

export interface TrialNudgeEmailItem {
	articleId: ReaderArticleHashId;
	title: string;
	siteName: string;
}

export interface TrialNudgeEmail {
	subject: string;
	headers: Record<string, string>;
	to: (mediaType: "text/html" | "text/plain") => string;
}

export function trialNudgeEmailIn(input: {
	locale: SupportedLocale;
	compose: () => TrialNudgeEmail;
}): TrialNudgeEmail {
	const email = withReaderLocale(input.locale, input.compose);
	return { ...email, to: (mediaType) => withReaderLocale(input.locale, () => email.to(mediaType)) };
}

export function trialNudgeLinks(input: {
	source: TrialNudgeMarker;
	unsubscribeKind: "trial-day3" | "trial-day7";
	appOrigin: string;
	unsubscribeToken: string;
}) {
	const tracked = (url: URL, content: string): string =>
		emailTrackedUrl({ url, source: input.source, campaign: TRIAL_NUDGE_CAMPAIGN, content });
	const unsubscribeUrl = unsubscribeUrlFor({
		token: input.unsubscribeToken,
		appOrigin: input.appOrigin,
		kind: input.unsubscribeKind,
	});
	return {
		to: (path: string, content: string): string => tracked(new URL(path, input.appOrigin), content),
		article: (articleId: ReaderArticleHashId): string =>
			tracked(new URL(buildTrialNudgeReaderPath(articleId, input.source), input.appOrigin), "article"),
		keep: (): string => tracked(new URL(ACCOUNT_PLANS_URL, input.appOrigin), "keep"),
		unsubscribe: (): string => tracked(unsubscribeUrl, "unsubscribe"),
		headers: listUnsubscribeHeaders(unsubscribeUrl),
	};
}
