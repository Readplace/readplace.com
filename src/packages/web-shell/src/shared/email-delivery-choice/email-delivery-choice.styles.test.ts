import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderEmailDeliveryChoice } from "./email-delivery-choice.component";
import { EMAIL_DELIVERY_CHOICE_STYLES } from "./email-delivery-choice.styles";

describe("EMAIL_DELIVERY_CHOICE_STYLES", () => {
	it("styles every part the choice renders, so a page needs no rule of its own", () => {
		const { document } = new JSDOM(renderEmailDeliveryChoice({ idPrefix: "sender", chosen: "issue" })).window;
		const rendered = new Set(
			Array.from(document.querySelectorAll("[class*='email-delivery-choice']"), (element) => [...element.classList])
				.flat()
				.filter((name) => name.startsWith("email-delivery-choice")),
		);
		const styled = new Set(
			Array.from(EMAIL_DELIVERY_CHOICE_STYLES.matchAll(/\.(email-delivery-choice[\w-]*)/g), ([, name]) => name),
		);

		assert.deepEqual([...styled].sort(), [...rendered].sort());
	});
});
