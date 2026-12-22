import type { EmailDelivery } from "@packages/article-state-types";
import type { InboxEmailEntry } from "./inbox-email.types";

export function emailDeliveryOf(
	email: Pick<InboxEmailEntry, "receivedAtMessageId" | "recipientAddress" | "gmailDestinationAddresses">,
): EmailDelivery {
	const { receivedAtMessageId } = email;
	return email.gmailDestinationAddresses === undefined
		? { channel: "inbox", receivedAtMessageId, inboxAddress: email.recipientAddress }
		: { channel: "gmail", receivedAtMessageId };
}
