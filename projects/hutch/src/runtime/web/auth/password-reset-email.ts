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
	join(__dirname, "password-reset-email.template.html"),
	"utf-8",
);

function resetCtaUrl(resetUrl: string): string {
	return emailTrackedUrl({ url: resetUrl, source: "password-reset-email", content: "reset-password" });
}

export function buildPasswordResetEmailHtml(resetUrl: string): string {
	return renderEmailCard({
		titleHtml: t("passwordResetEmail.title"),
		body: render(TEMPLATE, {
			resetUrl: resetCtaUrl(resetUrl),
			colors: EMAIL_COLORS,
		}),
	});
}
