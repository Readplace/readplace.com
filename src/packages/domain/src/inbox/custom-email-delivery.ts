import { type EmailDeliveryMode, LEGACY_DELIVERY_MODE } from "../mail-identity/email-delivery-mode";
import { DEFAULT_INBOX_ADDRESS_PURPOSE } from "./inbox-address.schema";
import type { InboxAddressEntry } from "./inbox-address.types";

export const NEW_CUSTOM_EMAIL_DELIVERY_MODE: EmailDeliveryMode = "issue";

export function customEmailDeliveryMode(
	entry: Pick<InboxAddressEntry, "purpose" | "deliveryMode">,
): EmailDeliveryMode | undefined {
	if (entry.purpose !== DEFAULT_INBOX_ADDRESS_PURPOSE) return undefined;
	return entry.deliveryMode ?? LEGACY_DELIVERY_MODE;
}
