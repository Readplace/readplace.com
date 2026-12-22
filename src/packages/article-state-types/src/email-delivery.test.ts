import { EmailDeliverySchema } from "./email-delivery";

describe("EmailDeliverySchema", () => {
	it("keeps the custom email address only for mail sent to one", () => {
		const receivedAtMessageId = "2026-12-11T22:26:31.530Z#<issue@example.com>";
		const inboxAddress = "inbox-abc123@read.place";
		expect(EmailDeliverySchema.parse({ channel: "inbox", receivedAtMessageId, inboxAddress })).toEqual({
			channel: "inbox",
			receivedAtMessageId,
			inboxAddress,
		});
		expect(EmailDeliverySchema.parse({ channel: "gmail", receivedAtMessageId, inboxAddress })).toEqual({
			channel: "gmail",
			receivedAtMessageId,
		});
	});
});
