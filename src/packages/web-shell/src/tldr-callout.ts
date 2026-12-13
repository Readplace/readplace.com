import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { shell } from "@packages/translations/shell";

const { t } = translator(shell, DEFAULT_LOCALE);

const SUMMARY_CALLOUT_OPENER = `> [!summary] ${t("tldrCallout.title")}`;

export function tldrCallout(markdown: string): string {
	const quotedLines = markdown.split("\n").map((line) => (line === "" ? ">" : `> ${line}`));
	return [SUMMARY_CALLOUT_OPENER, ...quotedLines].join("\n");
}
