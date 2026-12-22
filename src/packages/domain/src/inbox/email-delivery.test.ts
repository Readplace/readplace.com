import { emailDeliveryOf } from "./email-delivery";
import { InboxAddressSchema } from "./inbox-address.schema";

const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
const recipientAddress = InboxAddressSchema.parse("inbox-abc123@read.place");

describe("emailDeliveryOf", () => {
	it("names the custom email address a message was sent to", () => {
		expect(emailDeliveryOf({ receivedAtMessageId, recipientAddress })).toEqual({
			channel: "inbox",
			receivedAtMessageId,
			inboxAddress: "inbox-abc123@read.place",
		});
	});

	it("names Gmail for a message the connected mailbox delivered, not the gateway address it passed through", () => {
		expect(emailDeliveryOf({ receivedAtMessageId, recipientAddress, gmailDestinationAddresses: [recipientAddress] })).toEqual({
			channel: "gmail",
			receivedAtMessageId,
		});
	});
});
