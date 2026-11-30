import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMAIL_COLORS } from "../email-colors";
import { render } from "@packages/web-shell";
import { emailTrackedUrl } from "@packages/web-analytics";
import { renderEmailCard } from "../email-card";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = translator(hutchEmails, DEFAULT_LOCALE);

const TEMPLATE = readFileSync(
	join(__dirname, "verification-email.template.html"),
	"utf-8",
);

function verifyCtaUrl(verifyUrl: string): string {
	return emailTrackedUrl({ url: verifyUrl, source: "verification-email", content: "verify-email" });
}

export function buildVerificationEmailHtml(verifyUrl: string): string {
	return renderEmailCard({
		titleHtml: t("verificationEmail.title"),
		body: render(TEMPLATE, {
			verifyUrl: verifyCtaUrl(verifyUrl),
			colors: EMAIL_COLORS,
		}),
	});
}
