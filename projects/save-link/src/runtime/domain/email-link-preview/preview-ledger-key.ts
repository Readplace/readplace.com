import type { PreviewAttemptId } from "@packages/domain/inbox";

const PREVIEW_LEDGER_HOST = "email-link-preview.invalid";

export function previewLedgerKey(attemptId: PreviewAttemptId): string {
	return `https://${PREVIEW_LEDGER_HOST}/${attemptId}`;
}
