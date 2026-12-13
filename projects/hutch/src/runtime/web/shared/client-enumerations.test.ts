import assert from "node:assert/strict";
import { withReaderLocale } from "@packages/translations/reader-locale";
import {
	AI_ASSISTANT_SAVE_KEYWORDS,
	AI_ASSISTANTS_LISTED,
	aiAssistantsOr,
	BROWSER_EXTENSION_KEYWORDS,
	browserExtensionsAnd,
	browserExtensionsOr,
	nativeAppDevicesOr,
} from "./client-enumerations";

describe("client enumerations", () => {
	it("joins browser-extension names for prose", () => {
		assert.equal(browserExtensionsAnd(), "Firefox and Chrome");
		assert.equal(browserExtensionsOr(), "Firefox or Chrome");
	});

	it("builds SEO keywords per extension", () => {
		assert.equal(BROWSER_EXTENSION_KEYWORDS, "Firefox extension, Chrome extension");
	});

	it("joins advertised assistant names for prose", () => {
		assert.equal(AI_ASSISTANTS_LISTED, "ChatGPT, Gemini, Claude");
		assert.equal(aiAssistantsOr(), "ChatGPT, Gemini, or Claude");
		assert.equal(AI_ASSISTANT_SAVE_KEYWORDS, "save from ChatGPT, save from Gemini, save from Claude");
	});

	it("lists the advertised assistants the way the reader's locale writes a list", () => {
		assert.equal(withReaderLocale("en-AU", () => aiAssistantsOr()), "ChatGPT, Gemini or Claude");
	});

	it("names each advertised phone app as a device the visitor might own", () => {
		assert.equal(nativeAppDevicesOr(), "an iPhone or an Android phone");
	});
});
