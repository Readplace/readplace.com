import assert from "node:assert/strict";
import { isSavedFromSelectedSender, savedFromSenders } from "./newsletter-senders";

describe("savedFromSenders", () => {
	it("reads the recorded set alone", () => {
		assert.deepEqual(savedFromSenders({ emailSenders: ["b@example.com", "a@example.com"] }), ["a@example.com", "b@example.com"]);
	});

	it("falls back to the email provenance of a row saved before the set existed", () => {
		assert.deepEqual(savedFromSenders({ provenance: { kind: "email", senderEmail: "news@example.com" } }), ["news@example.com"]);
	});

	it("unions the set with the provenance sender, once each, sorted", () => {
		assert.deepEqual(
			savedFromSenders({
				emailSenders: ["news@example.com", "z@example.com"],
				provenance: { kind: "email", senderEmail: "a@example.com" },
			}),
			["a@example.com", "news@example.com", "z@example.com"],
		);
		assert.deepEqual(
			savedFromSenders({ emailSenders: ["news@example.com"], provenance: { kind: "email", senderEmail: "news@example.com" } }),
			["news@example.com"],
		);
	});

	it("ignores a provenance that is not an email", () => {
		assert.deepEqual(savedFromSenders({ emailSenders: ["news@example.com"], provenance: { kind: "web" } }), ["news@example.com"]);
	});

	it("drops an empty sender", () => {
		assert.deepEqual(savedFromSenders({ emailSenders: [""], provenance: { kind: "email", senderEmail: "" } }), []);
	});

	it("is empty for a row with no senders", () => {
		assert.deepEqual(savedFromSenders({}), []);
	});
});

describe("isSavedFromSelectedSender", () => {
	it("matches any recorded sender when every sender is selected", () => {
		assert.equal(isSavedFromSelectedSender({ senders: "all", row: { emailSenders: ["news@example.com"] } }), true);
	});

	it("does not match a row with no senders even when every sender is selected", () => {
		assert.equal(isSavedFromSelectedSender({ senders: "all", row: { provenance: { kind: "web" } } }), false);
	});

	it("does not match an empty sender", () => {
		assert.equal(isSavedFromSelectedSender({ senders: "all", row: { provenance: { kind: "email", senderEmail: "" } } }), false);
	});

	it("matches a named list through any sender of the set", () => {
		assert.equal(
			isSavedFromSelectedSender({
				senders: ["other@example.com"],
				row: { emailSenders: ["other@example.com"], provenance: { kind: "email", senderEmail: "first@example.com" } },
			}),
			true,
		);
	});

	it("matches a named list through the provenance sender", () => {
		assert.equal(
			isSavedFromSelectedSender({ senders: ["first@example.com"], row: { provenance: { kind: "email", senderEmail: "first@example.com" } } }),
			true,
		);
	});

	it("does not match a named list that holds none of the row's senders", () => {
		assert.equal(isSavedFromSelectedSender({ senders: ["else@example.com"], row: { emailSenders: ["news@example.com"] } }), false);
	});
});
