import type { MediaKindManifest } from "@packages/media-contracts";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchIntegrations);
function either(): Intl.ListFormat {
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "disjunction" });
}

export function uploadHeadingOf(kinds: readonly MediaKindManifest[]): string {
	return t("upload.heading", {
		kinds: either().format(
			kinds.map((kind) => t(`upload.kinds.${kind.name}.noun`)),
		),
	});
}

export function uploadDescriptionOf(kind: MediaKindManifest): string {
	return t(`upload.kinds.${kind.name}.description`, { ceiling: kind.ceilingLabel });
}

export function uploadDescriptionsOf(
	kinds: readonly MediaKindManifest[],
): string[] {
	return kinds.map(uploadDescriptionOf);
}

export function uploadFormatsOf(kinds: readonly MediaKindManifest[]): string {
	return either().format(kinds.map((kind) => t(`upload.kinds.${kind.name}.format`)));
}

export function unsupportedTypeMessageOf(
	kinds: readonly MediaKindManifest[],
): string {
	return t("upload.unsupportedType", { formats: uploadFormatsOf(kinds) });
}

export function transcriptAllowanceCopyOf(input: { withVideo: boolean; minutes: number }): string {
	return t(input.withVideo ? "upload.transcriptAllowance.audioAndVideo" : "upload.transcriptAllowance.audio", {
		minutes: input.minutes,
	});
}
