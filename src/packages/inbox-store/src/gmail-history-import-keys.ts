import type { GmailHistoryImportJobId, GmailMessageId } from "@packages/domain/gmail";
import type { UserId } from "@packages/domain/user";

type JobRef = { userId: UserId; jobId: GmailHistoryImportJobId };
type RecordKey = { userId: UserId; recordKey: string };

export function jobKey(input: JobRef): RecordKey {
	return { userId: input.userId, recordKey: `JOB#${input.jobId}` };
}

export function rawCaptureKey(input: JobRef & { gmailMessageId: GmailMessageId }): RecordKey {
	return { userId: input.userId, recordKey: `RAW#${input.jobId}#${input.gmailMessageId}` };
}
