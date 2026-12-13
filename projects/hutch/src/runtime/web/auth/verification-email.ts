import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMAIL_COLORS } from "../email-colors";
import { render } from "@packages/web-shell";
import { emailTrackedUrl } from "@packages/web-analytics";
import { renderEmailCard } from "../email-card";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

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
