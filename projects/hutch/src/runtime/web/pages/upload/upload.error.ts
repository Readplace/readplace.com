import type { MediaKindManifest } from "@packages/media-contracts";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { readerTranslator } from "@packages/translations/reader-locale";
import { unsupportedTypeMessageOf } from "./upload-copy";

const { t } = readerTranslator(hutchIntegrations);

function fixedUploadErrorMessages() {
	return {
		upload_too_large: t("upload.errors.tooLarge"),
		upload_not_received: t("upload.errors.notReceived"),
		upload_session_not_found: t("upload.errors.sessionNotFound"),
	} as const;
}

export type UploadErrorCode =
	| keyof ReturnType<typeof fixedUploadErrorMessages>
	| "upload_unsupported_type";

export function uploadErrorMessageOf(input: {
	code: UploadErrorCode;
	kinds: readonly MediaKindManifest[];
}): string {
	return input.code === "upload_unsupported_type"
		? unsupportedTypeMessageOf(input.kinds)
		: fixedUploadErrorMessages()[input.code];
}

export function uploadFailedMessage(): string {
	return t("upload.errors.failed");
}

export const UPLOAD_ERROR_STATUS: Record<UploadErrorCode, number> = {
	upload_unsupported_type: 422,
	upload_too_large: 413,
	upload_not_received: 409,
	upload_session_not_found: 404,
};
