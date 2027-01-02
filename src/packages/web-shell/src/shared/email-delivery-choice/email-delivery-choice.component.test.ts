import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { emailDeliveryRowLabel, renderEmailDeliveryChoice } from "./email-delivery-choice.component";

describe("renderEmailDeliveryChoice", () => {
	it("offers the three choices under one field, with the chosen one checked", () => {
		const { document } = new JSDOM(renderEmailDeliveryChoice({ idPrefix: "sender", chosen: "links" })).window;

		const options = Array.from(
			document.querySelectorAll<HTMLInputElement>("[data-test-email-delivery-option]"),
			(radio) => [radio.id, radio.name, radio.value, radio.checked],
		);
		assert.deepEqual(options, [
			["sender-issue", "delivery", "issue", false],
			["sender-links", "delivery", "links", true],
			["sender-both", "delivery", "both", false],
		]);
		assert.deepEqual(
			Array.from(document.querySelectorAll(".email-delivery-choice__label"), (label) => label.textContent),
			["The issue itself", "The articles it links to", "Both"],
		);
		assert.equal(document.querySelector("legend")?.textContent, "What to save");
	});
});

describe("emailDeliveryRowLabel", () => {
	it("says what each choice saves", () => {
		assert.deepEqual(
			(["issue", "links", "both"] as const).map(emailDeliveryRowLabel),
			["Saves each issue", "Saves the linked articles", "Saves each issue and its linked articles"],
		);
	});
});
