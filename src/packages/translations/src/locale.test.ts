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

	it("tells a spelling variant of English from the default and a translation", () => {
		assert.equal(isSpellingVariant("en-AU"), true);
		assert.equal(isSpellingVariant("en-US"), false);
		assert.equal(isSpellingVariant("sw"), false);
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

describe("matchLocale", () => {
	const supported = ["en-US", "en-AU", "sw"] as const;

	it.each([
		{ requested: ["sw"], expected: "sw" },
		{ requested: ["fr", "sw"], expected: "sw" },
		{ requested: ["sw-001", "en-US"], expected: "sw" },
		{ requested: ["SW"], expected: "sw" },
		{ requested: ["en-US", "sw"], expected: "en-US" },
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

describe("readsEnglish", () => {
	it.each([
		["en-US", true],
		["en-AU", true],
		["sw", false],
	])("answers %s with %s", (tag, expected) => {
		expect(readsEnglish(tag)).toBe(expected);
	});
});
