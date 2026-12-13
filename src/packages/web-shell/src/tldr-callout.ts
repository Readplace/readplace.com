import { readerTranslator } from "@packages/translations/reader-locale";
import { shell } from "@packages/translations/shell";

const { t } = readerTranslator(shell);

function summaryCalloutOpener(): string {
	return `> [!summary] ${t("tldrCallout.title")}`;
}

export function tldrCallout(markdown: string): string {
	const quotedLines = markdown.split("\n").map((line) => (line === "" ? ">" : `> ${line}`));
	return [summaryCalloutOpener(), ...quotedLines].join("\n");
}
