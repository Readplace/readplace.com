import { readFileSync } from "node:fs";
import { join } from "node:path";
import { currentReaderLocale } from "@packages/translations/reader-locale";
import { render } from "@packages/web-shell";
import { toAbsoluteDateTime } from "@packages/web-shell/local-time.format";
import type { SourceEmail } from "../article-body/article-header/provenance-label";

const TEMPLATE = readFileSync(join(__dirname, "source-email-panel.template.html"), "utf-8");

export function renderSourceEmailPanel(input: { id: string; sourceEmail: SourceEmail; openUrl: string }): string {
	const { id, sourceEmail, openUrl } = input;
	const { subject, from, arrival, receivedAt } = sourceEmail;
	return render(TEMPLATE, {
		id,
		subject,
		from,
		inbox: arrival.channel === "inbox" ? arrival : undefined,
		received: toAbsoluteDateTime({ iso: receivedAt, locale: currentReaderLocale() }),
		openUrl,
	});
}
