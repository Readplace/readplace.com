import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { render, toAbsoluteDate } from "@packages/web-shell";
import { EMAIL_COLORS } from "../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../email-copy";
import { renewalPrices } from "../price-statement";
import { keepReadplaceLabel, unsubscribeLabel } from "../queue-digest-email";
import {
	trialNudgeSignoff,
	trialNudgeLinks,
	trialNudgeEmailIn,
	type TrialNudgeEmail,
	type TrialNudgeEmailItem,
} from "./trial-nudge-email";
import Handlebars from "handlebars";
import { renderEmailCard } from "../email-card";

const { t, tPlural } = readerTranslator(hutchEmails);

const TEMPLATE = readFileSync(join(__dirname, "trial-day7-email.template.html"), "utf-8");

type TrialDay7EmailParams = {
	items: TrialNudgeEmailItem[];
	savedCount: number;
	readCount: number;
	registeredAt: string;
	trialEndsAt: string;
	appOrigin: string;
	unsubscribeToken: string;
};

function composeTrialDay7Email(params: TrialDay7EmailParams & { locale: SupportedLocale }): TrialNudgeEmail {
	const { savedCount, readCount } = params;
	const savedPhrase = tPlural("trialDay7Email.savedArticles", { count: savedCount });
	const intro =
		readCount > 0
			? t("trialDay7Email.introSavedAndRead", { saved: savedPhrase, read: readCount })
			: t("trialDay7Email.introSaved", { saved: savedPhrase });
	const signupDate = toAbsoluteDate({ iso: params.registeredAt, locale: params.locale }).label;
	const trialEnd = toAbsoluteDate({ iso: params.trialEndsAt, locale: params.locale }).label;
	const pricing = `${t("trialNudgeEmail.choice", { trialEnd, prices: renewalPrices() })} ${t("trialNudgeEmail.withoutCard")}`;
	const footerReason = t("trialNudgeEmail.footerReason", { date: signupDate });
	const links = trialNudgeLinks({
		source: "day7-email",
		unsubscribeKind: "trial-day7",
		appOrigin: params.appOrigin,
		unsubscribeToken: params.unsubscribeToken,
	});
	const listed = params.items.map((item) => ({ ...item, url: links.article(item.articleId) }));
	const continueUrl = links.to("/queue", "readlist");
	const keepUrl = links.keep();
	const unsubscribeUrl = links.unsubscribe();

	return {
		subject: t("trialDay7Email.subject"),
		headers: links.headers,
		to(mediaType) {
			if (mediaType === "text/plain") {
				return [
					t("trialDay7Email.subject"),
					intro,
					t("trialDay7Email.waitingLine"),
					...listed.map((item) => `- ${item.title} — ${item.siteName}\n${item.url}`),
					t("trialDay7Email.continueReadingPlain", { url: continueUrl }),
					pricing,
					t("queueDigestEmail.keepReadplacePlain", { url: keepUrl }),
					trialNudgeSignoff(),
					`${footerReason} ${t("queueDigestEmail.unsubscribePlain", { url: unsubscribeUrl })} · Proficient Pty Ltd, ${EMAIL_POSTAL_ADDRESS}`,
				].join("\n\n");
			}
			return renderEmailCard({
				titleHtml: Handlebars.Utils.escapeExpression(t("trialDay7Email.subject")),
				body: render(TEMPLATE, {
					subject: t("trialDay7Email.subject"),
					intro,
					waitingLine: t("trialDay7Email.waitingLine"),
					items: listed,
					continueLabel: t("trialDay7Email.continueReading"),
					continueUrl,
					pricing,
					keepLabel: keepReadplaceLabel(),
					keepUrl,
					signoff: trialNudgeSignoff(),
					footerReason,
					unsubscribeUrl,
					unsubscribeLabel: unsubscribeLabel(),
					postalAddress: EMAIL_POSTAL_ADDRESS,
					colors: EMAIL_COLORS,
				}),
			});
		},
	};
}

export function TrialDay7Email(params: TrialDay7EmailParams & { locale: SupportedLocale }): TrialNudgeEmail {
	return trialNudgeEmailIn({ locale: params.locale, compose: () => composeTrialDay7Email(params) });
}
