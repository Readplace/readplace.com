import { type InboxEmailEntry, LEGACY_DELIVERY_MODE } from "@packages/domain/inbox";
import type { EmailReceivedDetail } from "@packages/infra-components";
import { acceptedGmailRouting } from "./accepted-gmail-routing";

export function acceptedEmailRouting(input: {
	accepted: Pick<InboxEmailEntry, "gmailDestinationAddresses" | "gmailDeliveryMode" | "customEmailDeliveryMode">;
	proposed: EmailReceivedDetail["routing"];
}): EmailReceivedDetail["routing"] {
	const gmailRouting = acceptedGmailRouting(input.accepted);
	if (gmailRouting !== undefined) return gmailRouting;
	if (input.proposed.kind === "gmail") return input.proposed;
	return { kind: "inbox", deliveryMode: input.accepted.customEmailDeliveryMode ?? LEGACY_DELIVERY_MODE };
}
