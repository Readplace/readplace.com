import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMAIL_COLORS } from "../email-colors";
import { EMAIL_POSTAL_ADDRESS } from "../email-copy";
import { priceStatement, savesStayStatement } from "../price-statement";
import { unsubscribeLabel } from "../queue-digest-email";
import { saveSurfacesPhrase } from "../shared/client-surface-phrases";
import { render } from "@packages/web-shell";
import { renderEmailCard } from "../email-card";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t } = readerTranslator(hutchEmails);

const WELCOME_EMAIL_TEMPLATE = readFileSync(join(__dirname, "welcome-email.template.html"), "utf-8");
const WELCOME_CONNECTOR_EMAIL_TEMPLATE = readFileSync(join(__dirname, "welcome-connector-email.template.html"), "utf-8");

export function buildWelcomeEmailHtml({
	installUrl,
	avatarUrl,
}: {
	installUrl: string;
	avatarUrl: string;
}): string {
	return renderEmailCard({
		titleHtml: t("welcomeEmail.title"),
		body: render(WELCOME_EMAIL_TEMPLATE, {
			installUrl,
			avatarUrl,
			saveSurfaces: saveSurfacesPhrase(),
			colors: EMAIL_COLORS,
		}),
	});
}

export function buildWelcomeConnectorEmailHtml({
	assistantName,
	installUrl,
	avatarUrl,
	unsubscribeUrl,
}: {
	assistantName: "ChatGPT" | "Claude";
	installUrl: string;
	avatarUrl: string;
	unsubscribeUrl: string;
}): string {
	return renderEmailCard({
		titleHtml: t("welcomeEmail.title"),
		body: render(WELCOME_CONNECTOR_EMAIL_TEMPLATE, {
			assistantName,
			installUrl,
			avatarUrl,
			unsubscribeUrl,
			unsubscribeLabel: unsubscribeLabel(),
			priceStatement: priceStatement(),
			savesStayStatement: savesStayStatement(),
			postalAddress: EMAIL_POSTAL_ADDRESS,
			colors: EMAIL_COLORS,
		}),
	});
}
