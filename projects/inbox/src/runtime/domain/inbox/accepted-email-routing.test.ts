import assert from "node:assert/strict";
import { InboxAddressSchema } from "@packages/domain/inbox";
import { acceptedEmailRouting } from "./accepted-email-routing";

const MAPPED = InboxAddressSchema.parse("gmail-abc123@read.place");

describe("acceptedEmailRouting", () => {
	it("keeps the choice stored with the email over the one a later delivery proposes", () => {
		assert.deepEqual(
			acceptedEmailRouting({
				accepted: { customEmailDeliveryMode: "issue" },
				proposed: { kind: "inbox", deliveryMode: "links" },
			}),
			{ kind: "inbox", deliveryMode: "issue" },
		);
	});

	it("keeps the links for an email accepted before choices were stored", () => {
		assert.deepEqual(
			acceptedEmailRouting({ accepted: {}, proposed: { kind: "inbox", deliveryMode: "issue" } }),
			{ kind: "inbox", deliveryMode: "links" },
		);
	});

	it("keeps the Gmail destinations stored with the email", () => {
		assert.deepEqual(
			acceptedEmailRouting({
				accepted: { gmailDestinationAddresses: [MAPPED], gmailDeliveryMode: "both" },
				proposed: { kind: "gmail", destinationAddresses: ["other-112233@read.place"], deliveryMode: "links" },
			}),
			{ kind: "gmail", destinationAddresses: [MAPPED], deliveryMode: "both" },
		);
	});

	it("takes a proposed Gmail routing for an email that stored none", () => {
		assert.deepEqual(
			acceptedEmailRouting({
				accepted: { customEmailDeliveryMode: "issue" },
				proposed: { kind: "gmail", destinationAddresses: [MAPPED], deliveryMode: "links" },
			}),
			{ kind: "gmail", destinationAddresses: [MAPPED], deliveryMode: "links" },
		);
	});
});
