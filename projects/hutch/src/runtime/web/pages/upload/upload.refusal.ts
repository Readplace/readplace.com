import { displayMinutes } from "@packages/media-contracts";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { type LocalTime, toAbsoluteDateTime } from "@packages/web-shell";
import { z } from "zod";

const { t } = readerTranslator(hutchIntegrations);

const TranscriptRefusalReasonSchema = z.enum([
	"transcript-quota",
	"transcript-too-long",
	"unreadable-audio",
	"no-audio-track",
]);
export type TranscriptRefusalReason = z.infer<typeof TranscriptRefusalReasonSchema>;
export type UploadRefusalReason = TranscriptRefusalReason | "book-quota";

export type UploadRefusal =
	| { reason: TranscriptRefusalReason; message: string }
	| { reason: "book-quota"; retryAt: LocalTime };

const TranscriptRefusalQuery = z.object({ refused: TranscriptRefusalReasonSchema });
const BookQuotaQuery = z.object({ refused: z.literal("book-quota"), retry_at: z.string().datetime() });

export function uploadRefusalCopyOf(allowanceSeconds: number): Record<TranscriptRefusalReason, string> {
	const minutes = displayMinutes(allowanceSeconds);
	return {
		"transcript-quota": t("upload.refusal.transcriptQuota", { minutes: String(minutes) }),
		"transcript-too-long": t("upload.refusal.transcriptTooLong", { minutes: String(minutes) }),
		"unreadable-audio": t("upload.refusal.unreadableAudio"),
		"no-audio-track": t("upload.refusal.noAudioTrack"),
	};
}

export function bookQuotaMessageOf(retryAt: Date): string {
	const label = toAbsoluteDateTime({ iso: retryAt.toISOString(), locale: currentReaderLocale() }).label;
	return `${t("upload.refusal.bookQuota.before")} ${label}${t("upload.refusal.bookQuota.after")}`;
}

export function bookQuotaRedirectQueryOf(retryAt: Date): string {
	return `refused=book-quota&retry_at=${encodeURIComponent(retryAt.toISOString())}`;
}

export function uploadRefusalOf(params: {
	query: Readonly<Record<string, unknown>>;
	allowanceSeconds: number;
}): UploadRefusal | undefined {
	const bookQuota = BookQuotaQuery.safeParse(params.query);
	if (bookQuota.success) return { reason: "book-quota", retryAt: toAbsoluteDateTime({ iso: bookQuota.data.retry_at, locale: currentReaderLocale() }) };
	const transcript = TranscriptRefusalQuery.safeParse(params.query);
	if (!transcript.success) return undefined;
	return {
		reason: transcript.data.refused,
		message: uploadRefusalCopyOf(params.allowanceSeconds)[transcript.data.refused],
	};
}
