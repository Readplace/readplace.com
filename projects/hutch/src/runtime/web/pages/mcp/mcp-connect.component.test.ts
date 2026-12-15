import assert from "node:assert/strict";
import { withReaderLocale } from "@packages/translations/reader-locale";
import { parseHTML } from "linkedom";
import { McpConnectPage } from "./mcp-connect.component";

const AUSTRALIAN_SETUP_STEPS = [
	"Complete the OAuth sign-in to authorise ChatGPT.",
	"Complete the browser sign-in to authorise Gemini, then run “/mcp list” to confirm Readplace is connected.",
	"Complete the one-time OAuth sign-in to authorise Claude.",
	"Authorise Readplace when you are redirected to the sign-in screen.",
];

function pageText(): string {
	const { document } = parseHTML(`<main>${McpConnectPage({ origin: "elsewhere" }).content.html}</main>`);
	const main = document.querySelector("main");
	assert.ok(main);
	return main.textContent;
}

describe("McpConnectPage", () => {
	it("renders each setup step in Australian spelling for an en-AU reader", () => {
		const text = withReaderLocale("en-AU", pageText);

		for (const step of AUSTRALIAN_SETUP_STEPS) {
			assert.ok(text.includes(step), `missing: ${step}`);
		}
	});

	it("keeps the US spelling for an en-US reader", () => {
		const text = withReaderLocale("en-US", pageText);

		assert.ok(text.includes("Complete the OAuth sign-in to authorize ChatGPT."));
		assert.ok(!text.includes("authorise"));
	});
});
