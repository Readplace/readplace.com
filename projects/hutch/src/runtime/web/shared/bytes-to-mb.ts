import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const { t } = readerTranslator(hutchIntegrations);

function bytesToMb(bytes: number): number {
	return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

export function megabytesLabel(bytes: number): string {
	return t("byteSize.megabytes", { megabytes: bytesToMb(bytes) });
}
