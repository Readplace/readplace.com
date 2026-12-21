import assert from "node:assert/strict";
import { DEFAULT_LOCALE, emailLocaleOf, isSupportedLocale, SUPPORTED_LOCALES, supportedLocaleOrDefault } from "./locale";

describe("locale", () => {
	it("serves en-US by default", () => {
		assert.equal(DEFAULT_LOCALE, "en-US");
		assert.equal(SUPPORTED_LOCALES[0], DEFAULT_LOCALE);
	});

	it("recognises only the supported locales", () => {
		assert.equal(isSupportedLocale("en-US"), true);
		assert.equal(isSupportedLocale("en-AU"), true);
		assert.equal(isSupportedLocale("en-GB"), false);
		assert.equal(isSupportedLocale(undefined), false);
	});

	it("keeps a supported tag and answers the default for anything else", () => {
		assert.equal(supportedLocaleOrDefault("en-AU"), "en-AU");
		assert.equal(supportedLocaleOrDefault("en-US"), "en-US");
		assert.equal(supportedLocaleOrDefault("fr"), DEFAULT_LOCALE);
		assert.equal(supportedLocaleOrDefault(undefined), DEFAULT_LOCALE);
	});

	it("emails in the account's choice over the language the reader's browser last asked for", () => {
		assert.equal(emailLocaleOf({ locale: "en-US", systemLocale: "en-AU" }), "en-US");
	});

	it("emails in the language the reader's browser last asked for when the account follows System Settings", () => {
		assert.equal(emailLocaleOf({ systemLocale: "en-AU" }), "en-AU");
	});

	it("emails in the default language when neither is known", () => {
		assert.equal(emailLocaleOf({}), DEFAULT_LOCALE);
	});
});
