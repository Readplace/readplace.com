import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { render } from "@packages/web-shell";
import { EMAIL_COLORS, EMAIL_FONT_STACK } from "../../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../../email-copy";

const TEMPLATE = readFileSync(join(__dirname, "send-epub-email.template.html"), "utf-8");

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

export type SendEpubDestination = "kindle" | "self";

interface SendEpubEmailParams {
	destination: SendEpubDestination;
	title: string;
	guideUrl: string;
}

interface SendEpubEmailComponent {
	subject: string;
	to: (mediaType: "text/html" | "text/plain") => string;
}

const REASON: Record<SendEpubDestination, string> = {
	kindle: t("sendEpubEmail.kindleReason"),
	self: t("sendEpubEmail.selfReason"),
};

const KOBO_STEPS = [
	t("sendEpubEmail.koboSteps.connect"),
	t("sendEpubEmail.koboSteps.copy"),
	t("sendEpubEmail.koboSteps.eject"),
];

export function SendEpubEmail(params: SendEpubEmailParams): SendEpubEmailComponent {
	const paragraphs = [t("sendEpubEmail.attached", { title: params.title }), REASON[params.destination]];
	const kobo =
		params.destination === "self"
			? {
					heading: t("sendEpubEmail.koboHeading"),
					steps: KOBO_STEPS,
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
					lang: DEFAULT_LOCALE,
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
							KOBO_STEPS.map((step, index) => `${index + 1}. ${step}`).join("\n"),
							t("sendEpubEmail.guidePlain", { guideUrl: params.guideUrl }),
						];
			return [...paragraphs, ...koboLines, t("sendEpubEmail.signoff"), EMAIL_POSTAL_ADDRESS].join("\n\n");
		},
	};
}
