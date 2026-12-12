import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { render, toAbsoluteDate } from "@packages/web-shell";
import { EMAIL_COLORS } from "../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../email-copy";
import { RENEWAL_PRICES } from "../price-statement";
import { KEEP_READPLACE_LABEL, UNSUBSCRIBE_LABEL } from "../queue-digest-email";
import {
	TRIAL_NUDGE_SIGNOFF,
	trialNudgeLinks,
	type TrialNudgeEmail,
	type TrialNudgeEmailItem,
} from "./trial-nudge-email";
import Handlebars from "handlebars";
import { renderEmailCard } from "../email-card";

const { t, tPlural } = translator(hutchEmails, DEFAULT_LOCALE);

const TEMPLATE = readFileSync(join(__dirname, "trial-day7-email.template.html"), "utf-8");

const SUBJECT = t("trialDay7Email.subject");
const WAITING_LINE = t("trialDay7Email.waitingLine");
const CONTINUE_LABEL = t("trialDay7Email.continueReading");

export function TrialDay7Email(params: {
	items: TrialNudgeEmailItem[];
	savedCount: number;
	readCount: number;
	registeredAt: string;
	trialEndsAt: string;
	appOrigin: string;
	unsubscribeToken: string;
}): TrialNudgeEmail {
	const { savedCount, readCount } = params;
	const savedPhrase = tPlural("trialDay7Email.savedArticles", { count: savedCount });
	const intro =
		readCount > 0
			? t("trialDay7Email.introSavedAndRead", { saved: savedPhrase, read: readCount })
			: t("trialDay7Email.introSaved", { saved: savedPhrase });
	const signupDate = toAbsoluteDate({ iso: params.registeredAt }).label;
	const trialEnd = toAbsoluteDate({ iso: params.trialEndsAt }).label;
	const pricing = `${t("trialNudgeEmail.choice", { trialEnd, prices: RENEWAL_PRICES })} ${t("trialNudgeEmail.withoutCard")}`;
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
		subject: SUBJECT,
		headers: links.headers,
		to(mediaType) {
			if (mediaType === "text/plain") {
				return [
					SUBJECT,
					intro,
					WAITING_LINE,
					...listed.map((item) => `- ${item.title} — ${item.siteName}\n${item.url}`),
					t("trialDay7Email.continueReadingPlain", { url: continueUrl }),
					pricing,
					t("queueDigestEmail.keepReadplacePlain", { url: keepUrl }),
					TRIAL_NUDGE_SIGNOFF,
					`${footerReason} ${t("queueDigestEmail.unsubscribePlain", { url: unsubscribeUrl })} · Proficient Pty Ltd, ${EMAIL_POSTAL_ADDRESS}`,
				].join("\n\n");
			}
			return renderEmailCard({
				titleHtml: Handlebars.Utils.escapeExpression(SUBJECT),
				body: render(TEMPLATE, {
					subject: SUBJECT,
					intro,
					waitingLine: WAITING_LINE,
					items: listed,
					continueLabel: CONTINUE_LABEL,
					continueUrl,
					pricing,
					keepLabel: KEEP_READPLACE_LABEL,
					keepUrl,
					signoff: TRIAL_NUDGE_SIGNOFF,
					footerReason,
					unsubscribeUrl,
					unsubscribeLabel: UNSUBSCRIBE_LABEL,
					postalAddress: EMAIL_POSTAL_ADDRESS,
					colors: EMAIL_COLORS,
				}),
			});
		},
	};
}
