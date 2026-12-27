import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hutchEmails } from "@packages/translations/hutch-emails";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { render } from "@packages/web-shell";
import { EMAIL_COLORS, EMAIL_FONT_STACK } from "../../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../../email-copy";

const TEMPLATE = readFileSync(join(__dirname, "send-epub-email.template.html"), "utf-8");

const { t } = readerTranslator(hutchEmails);

export type SendEpubDestination = "kindle" | "self";

type EpubEmailDestination = SendEpubDestination | "weekly-book";

interface SendEpubEmailParams {
	locale: SupportedLocale;
	destination: EpubEmailDestination;
	title: string;
	guideUrl: string;
}

interface SendEpubEmailComponent {
	subject: string;
	to: (mediaType: "text/html" | "text/plain") => string;
}

function reasonOf(destination: EpubEmailDestination): string {
	const reasons: Record<EpubEmailDestination, string> = {
		kindle: t("sendEpubEmail.kindleReason"),
		self: t("sendEpubEmail.selfReason"),
		"weekly-book": t("sendEpubEmail.weeklyBookReason"),
	};
	return reasons[destination];
}

function koboSteps(): string[] {
	return [
		t("sendEpubEmail.koboSteps.connect"),
		t("sendEpubEmail.koboSteps.copy"),
		t("sendEpubEmail.koboSteps.eject"),
	];
}

export function SendEpubEmail(params: SendEpubEmailParams): SendEpubEmailComponent {
	const email = withReaderLocale(params.locale, () => composeSendEpubEmail(params));
	return { ...email, to: (mediaType) => withReaderLocale(params.locale, () => email.to(mediaType)) };
}

function composeSendEpubEmail(params: SendEpubEmailParams): SendEpubEmailComponent {
	const paragraphs = [t("sendEpubEmail.attached", { title: params.title }), reasonOf(params.destination)];
	const kobo =
		params.destination === "self"
			? {
					heading: t("sendEpubEmail.koboHeading"),
					steps: koboSteps(),
					guideBefore: t("sendEpubEmail.guideBefore"),
					guideLink: t("sendEpubEmail.guideLink"),
					guideAfter: t("sendEpubEmail.guideAfter"),
					guideUrl: params.guideUrl,
				}
			: undefined;
	return {
		subject: t("sendEpubEmail.subject", { title: params.title }),
		to(mediaType) {
			if (mediaType === "text/html") {
				return render(TEMPLATE, {
					lang: params.locale,
					title: t("sendEpubEmail.title"),
					paragraphs,
					kobo,
					signoff: t("sendEpubEmail.signoff"),
					postalAddress: EMAIL_POSTAL_ADDRESS,
					colors: EMAIL_COLORS,
					fontStack: EMAIL_FONT_STACK,
				});
			}
			const koboLines =
				kobo === undefined
					? []
					: [
							kobo.heading,
							kobo.steps.map((step, index) => `${index + 1}. ${step}`).join("\n"),
							t("sendEpubEmail.guidePlain", { guideUrl: params.guideUrl }),
						];
			return [...paragraphs, ...koboLines, t("sendEpubEmail.signoff"), EMAIL_POSTAL_ADDRESS].join("\n\n");
		},
	};
}
