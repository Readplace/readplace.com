import { isSenderSelected, type SenderSelection } from "./article-discovery";
import type { SaveProvenance } from "./save-provenance";

interface SenderRecordedRow {
	emailSenders?: readonly string[];
	provenance?: SaveProvenance;
}

export function savedFromSenders(row: SenderRecordedRow): string[] {
	const senders = new Set(row.emailSenders);
	if (row.provenance?.kind === "email") senders.add(row.provenance.senderEmail);
	senders.delete("");
	return [...senders].sort();
}

export function isSavedFromSelectedSender(input: { senders: SenderSelection; row: SenderRecordedRow }): boolean {
	return savedFromSenders(input.row).some((sender) => isSenderSelected({ senders: input.senders, sender }));
}
