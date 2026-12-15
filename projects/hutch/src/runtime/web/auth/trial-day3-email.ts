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

const TEMPLATE = readFileSync(join(__dirname, "trial-day3-email.template.html"), "utf-8");

export type TrialDay3Install = "extension" | "iphone";

type InstallCopy = { paragraph: string; label: string; plainKey: `trialDay3Email.install.${TrialDay3Install}.plain`; path: string; content: string };

function installCopyFor(install: TrialDay3Install): InstallCopy {
	const copy: Record<TrialDay3Install, InstallCopy> = {
		extension: {
			paragraph: t("trialDay3Email.install.extension.paragraph"),
			label: t("trialDay3Email.install.extension.label"),
			plainKey: "trialDay3Email.install.extension.plain",
			path: "/install",
			content: "install-extension",
		},
		iphone: {
			paragraph: t("trialDay3Email.install.iphone.paragraph"),
			label: t("trialDay3Email.install.iphone.label"),
			plainKey: "trialDay3Email.install.iphone.plain",
			path: "/install?client=iphone",
			content: "install-iphone",
		},
	};
	return copy[install];
}

type TrialDay3EmailParams = {
	items: TrialNudgeEmailItem[];
	savedCount: number;
	registeredAt: string;
	trialEndsAt: string;
	install: TrialDay3Install | undefined;
	appOrigin: string;
	unsubscribeToken: string;
};

function composeTrialDay3Email(params: TrialDay3EmailParams & { locale: SupportedLocale }): TrialNudgeEmail {
	const { items, savedCount } = params;
	const subject = tPlural("trialDay3Email.subject", { count: savedCount });
	const heading = tPlural("trialDay3Email.heading", { count: savedCount });
	const signupDate = toAbsoluteDate({ iso: params.registeredAt, locale: params.locale }).label;
	const trialEnd = toAbsoluteDate({ iso: params.trialEndsAt, locale: params.locale }).label;
	const intro = tPlural("trialDay3Email.intro", { count: savedCount, date: signupDate });
	const pricing = `${t("trialNudgeEmail.choice", { trialEnd, prices: renewalPrices() })} ${t("trialNudgeEmail.withoutCard")}`;
	const rest = savedCount - items.length;
	const moreLine = rest > 0 ? t("trialDay3Email.moreLine", { count: rest }) : undefined;
	const footerReason = t("trialNudgeEmail.footerReason", { date: signupDate });
	const links = trialNudgeLinks({
		source: "day3-email",
		unsubscribeKind: "trial-day3",
		appOrigin: params.appOrigin,
		unsubscribeToken: params.unsubscribeToken,
	});
	const listed = items.map((item) => ({ ...item, url: links.article(item.articleId) }));
	const installCopy = params.install && installCopyFor(params.install);
	const install = installCopy && {
		paragraph: installCopy.paragraph,
		label: installCopy.label,
		plainKey: installCopy.plainKey,
		url: links.to(installCopy.path, installCopy.content),
	};
	const keepUrl = links.keep();
	const unsubscribeUrl = links.unsubscribe();

	return {
		subject,
		headers: links.headers,
		to(mediaType) {
			if (mediaType === "text/plain") {
				return [
					heading,
					intro,
					...listed.map((item) => `- ${item.title} — ${item.siteName}\n${item.url}`),
					...(moreLine ? [moreLine] : []),
					...(install ? [install.paragraph, t(install.plainKey, { url: install.url })] : []),
					pricing,
					t("queueDigestEmail.keepReadplacePlain", { url: keepUrl }),
					t("trialDay3Email.replyInvitation"),
					trialNudgeSignoff(),
					`${footerReason} ${t("queueDigestEmail.unsubscribePlain", { url: unsubscribeUrl })} · Proficient Pty Ltd, ${EMAIL_POSTAL_ADDRESS}`,
				].join("\n\n");
			}
			return renderEmailCard({
				titleHtml: Handlebars.Utils.escapeExpression(subject),
				body: render(TEMPLATE, {
					subject,
					heading,
					intro,
					items: listed,
					moreLine,
					install,
					pricing,
					keepLabel: keepReadplaceLabel(),
					keepUrl,
					replyInvitation: t("trialDay3Email.replyInvitation"),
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

export function TrialDay3Email(params: TrialDay3EmailParams & { locale: SupportedLocale }): TrialNudgeEmail {
	return trialNudgeEmailIn({ locale: params.locale, compose: () => composeTrialDay3Email(params) });
}
