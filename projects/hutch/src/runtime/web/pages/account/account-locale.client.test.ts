import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initAccountLocale } from "./account-locale.client";

function init() {
	const dom = new JSDOM(`<!DOCTYPE html><html lang="en-US"><body><main></main></body></html>`);
	const document = dom.window.document;
	initAccountLocale({ document });

	function swapAnswering(contentLanguage: string | null): void {
		const xhr = { getResponseHeader: (name: string) => (name === "Content-Language" ? contentLanguage : null) };
		document.dispatchEvent(new dom.window.CustomEvent("htmx:beforeSwap", { detail: { xhr } }));
	}

	function swapWithoutRequest(): void {
		document.dispatchEvent(new dom.window.CustomEvent("htmx:beforeSwap", { detail: {} }));
	}

	return { document, swapAnswering, swapWithoutRequest };
}

describe("initAccountLocale", () => {
	it("moves the page's language to the one the swapped answer was rendered in, so dates in it localise in that language", () => {
		const { document, swapAnswering } = init();

		swapAnswering("en-AU");

		assert.equal(document.documentElement.lang, "en-AU");
	});

	it.each([
		{ answer: "an unsupported language", contentLanguage: "fr-FR" },
		{ answer: "no language", contentLanguage: null },
	])("keeps the page's language when the swapped answer names $answer", ({ contentLanguage }) => {
		const { document, swapAnswering } = init();

		swapAnswering(contentLanguage);

		assert.equal(document.documentElement.lang, "en-US");
	});

	it("keeps the page's language when the swap carries no request to read", () => {
		const { document, swapWithoutRequest } = init();

		swapWithoutRequest();

		assert.equal(document.documentElement.lang, "en-US");
	});
});
