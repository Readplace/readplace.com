import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { emailTrackedUrl } from "@packages/web-analytics";
import { pricingPlans, render } from "@packages/web-shell";
import Handlebars from "handlebars";
import { STRIPE_TRIAL_PERIOD_DAYS } from "../../domain/stripe/stripe-trial-config";
import { renderEmailCard } from "../email-card";
import { EMAIL_COLORS } from "../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../email-copy";
import { ACCOUNT_PLANS_URL } from "../pages/account/account.url";
import { listUnsubscribeHeaders, unsubscribeLabel, unsubscribeUrlFor } from "../queue-digest-email";

const { t, tPlural } = readerTranslator(hutchEmails);

const TEMPLATE = readFileSync(join(__dirname, "trial-feedback-email.template.html"), "utf-8");

export const TRIAL_FEEDBACK_UTM_SOURCE = "trial-feedback-email";

interface TrialFeedbackEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	savedArticlesCount: number;
	appOrigin: string;
	unsubscribeToken: string;
}

interface TrialFeedbackEmailComponent {
	subject: string;
	headers: Record<string, string>;
	to: (mediaType: "text/html" | "text/plain") => string;
}

function keptSentence(count: number): string {
	if (count === 0) return t("trialFeedbackEmail.kept.noSaves");
	return tPlural("trialFeedbackEmail.kept.withSaves", { count });
}

function switchedOffFeatures(): { name: string; loss: string }[] {
	return [
		{
			name: t("trialFeedbackEmail.switchedOff.newsletters.name"),
			loss: t("trialFeedbackEmail.switchedOff.newsletters.loss"),
		},
		{
			name: t("trialFeedbackEmail.switchedOff.smartReadlists.name"),
			loss: t("trialFeedbackEmail.switchedOff.smartReadlists.loss"),
		},
		{
			name: t("trialFeedbackEmail.switchedOff.suggestions.name"),
			loss: t("trialFeedbackEmail.switchedOff.suggestions.loss"),
		},
		{
			name: t("trialFeedbackEmail.switchedOff.dailyLimits.name"),
			loss: t("trialFeedbackEmail.switchedOff.dailyLimits.loss"),
		},
	];
}

export function TrialFeedbackEmail(params: TrialFeedbackEmailParams): TrialFeedbackEmailComponent {
	const tracked = (url: URL, content: string): string =>
		emailTrackedUrl({ url, source: TRIAL_FEEDBACK_UTM_SOURCE, campaign: "trial-ended", content });
	const oneClickUnsubscribeUrl = unsubscribeUrlFor({
		token: params.unsubscribeToken,
		appOrigin: params.appOrigin,
		kind: "trial-feedback",
	});
	const upgradeUrl = tracked(new URL(ACCOUNT_PLANS_URL, params.appOrigin), "upgrade");
	const unsubscribeUrl = tracked(oneClickUnsubscribeUrl, "unsubscribe");

	const renderPart = (mediaType: "text/html" | "text/plain"): string => {
		const opening = `${t("trialFeedbackEmail.trialEnded", { days: STRIPE_TRIAL_PERIOD_DAYS })} ${keptSentence(params.savedArticlesCount)}`;
		const switchedOffHeading = t("trialFeedbackEmail.switchedOffHeading");
		const switchedOff = switchedOffFeatures();
		const upgrade = t("trialFeedbackEmail.upgrade", {
			yearlyMonthly: pricingPlans().yearly.monthlyDisplay,
			monthlyPeriod: pricingPlans().monthly.periodDisplay,
		});
		const askWhy = t("trialFeedbackEmail.askWhy");
		const signoff = t("emailCopy.founderSignoff");
		const footerReason = t("trialFeedbackEmail.footerReason");
		if (mediaType === "text/plain") {
			return [
				opening,
				switchedOffHeading,
				switchedOff.map(({ name, loss }) => `- ${name} ${loss}`).join("\n"),
				upgrade,
				t("trialFeedbackEmail.ctaPlain", { url: upgradeUrl }),
				askWhy,
				signoff,
				`${footerReason} ${t("queueDigestEmail.unsubscribePlain", { url: unsubscribeUrl })} · Proficient Pty Ltd, ${EMAIL_POSTAL_ADDRESS}`,
			].join("\n\n");
		}
		return renderEmailCard({
			titleHtml: Handlebars.Utils.escapeExpression(t("trialFeedbackEmail.subject")),
			body: render(TEMPLATE, {
				founderAvatarUrl: params.founderAvatarUrl,
				opening,
				switchedOffHeading,
				switchedOff,
				upgrade,
				upgradeUrl,
				ctaLabel: t("trialFeedbackEmail.cta"),
				askWhy,
				signoff,
				footerReason,
				unsubscribeUrl,
				unsubscribeLabel: unsubscribeLabel(),
				postalAddress: EMAIL_POSTAL_ADDRESS,
				colors: EMAIL_COLORS,
			}),
		});
	};

	return {
		subject: withReaderLocale(params.locale, () => t("trialFeedbackEmail.subject")),
		headers: listUnsubscribeHeaders(oneClickUnsubscribeUrl),
		to: (mediaType) => withReaderLocale(params.locale, () => renderPart(mediaType)),
	};
}
