import assert from "node:assert/strict";
import { customEmailDeliveryMode } from "./custom-email-delivery";

describe("customEmailDeliveryMode", () => {
	it("keeps the links for a custom email that stored no choice", () => {
		assert.equal(customEmailDeliveryMode({ purpose: "user-alias", deliveryMode: undefined }), "links");
	});

	it("reads the choice stored on a custom email", () => {
		assert.equal(customEmailDeliveryMode({ purpose: "user-alias", deliveryMode: "both" }), "both");
	});

	it("gives an address Readplace made for Gmail no choice", () => {
		assert.deepEqual(
			(["gmail-forwarding", "gmail-mapped"] as const).map((purpose) =>
				customEmailDeliveryMode({ purpose, deliveryMode: undefined }),
			),
			[undefined, undefined],
		);
	});
});
