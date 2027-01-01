import assert from "node:assert/strict";
import {
	DEFAULT_LOCALE,
	emailLocaleOf,
	isSpellingVariant,
	isSupportedLocale,
	matchLocale,
	matchSupportedLocale,
	readsEnglish,
	SUPPORTED_LOCALES,
	supportedLocaleOrDefault,
} from "./locale";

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

	it("calls only another spelling of English a spelling variant", () => {
		assert.equal(isSpellingVariant("en-AU"), true);
		assert.equal(isSpellingVariant("en-US"), false);
		assert.equal(isSpellingVariant("te"), false);
	});

	it("knows which locales a reader of English reads", () => {
		assert.equal(readsEnglish("en-US"), true);
		assert.equal(readsEnglish("en-AU"), true);
		assert.equal(readsEnglish("te"), false);
	});
});

describe("matchLocale", () => {
	const supported = ["en-US", "en-AU", "te"] as const;

	it.each([
		{ requested: ["te"], expected: "te" },
		{ requested: ["fr", "te"], expected: "te" },
		{ requested: ["te-001", "en-US"], expected: "te" },
		{ requested: ["en-US", "te"], expected: "en-US" },
		{ requested: ["en-GB", "en"], expected: "en-US" },
		{ requested: ["en-AU", "en"], expected: "en-AU" },
		{ requested: ["en-GB"], expected: undefined },
		{ requested: ["fr"], expected: undefined },
		{ requested: ["*"], expected: undefined },
		{ requested: [], expected: undefined },
	])("answers $expected for $requested", ({ requested, expected }) => {
		assert.equal(matchLocale({ requested, supported }), expected);
	});

	it("matches against the locales Readplace supports", () => {
		assert.equal(matchSupportedLocale(["en-AU"]), "en-AU");
		assert.equal(matchSupportedLocale(["fr"]), undefined);
	});
});
