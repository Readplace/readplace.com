import type { MediaKindManifest } from "@packages/media-contracts";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { unsupportedTypeMessageOf } from "./upload-copy";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

const FIXED_UPLOAD_ERROR_MESSAGES = {
	upload_too_large: t("upload.errors.tooLarge"),
	upload_not_received: t("upload.errors.notReceived"),
	upload_session_not_found: t("upload.errors.sessionNotFound"),
} as const;

export type UploadErrorCode =
	| keyof typeof FIXED_UPLOAD_ERROR_MESSAGES
	| "upload_unsupported_type";

export function uploadErrorMessageOf(input: {
	code: UploadErrorCode;
	kinds: readonly MediaKindManifest[];
}): string {
	return input.code === "upload_unsupported_type"
		? unsupportedTypeMessageOf(input.kinds)
		: FIXED_UPLOAD_ERROR_MESSAGES[input.code];
}

export const UPLOAD_FAILED_MESSAGE = t("upload.errors.failed");

export const UPLOAD_ERROR_STATUS: Record<UploadErrorCode, number> = {
	upload_unsupported_type: 422,
	upload_too_large: 413,
	upload_not_received: 409,
	upload_session_not_found: 404,
};
