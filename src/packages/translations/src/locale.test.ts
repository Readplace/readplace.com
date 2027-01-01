import assert from "node:assert/strict";
import {
	DEFAULT_LOCALE,
	emailLocaleOf,
	formatTagOf,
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

	it("tells a spelling variant of English from a language of its own", () => {
		assert.equal(isSpellingVariant("en-AU"), true);
		assert.equal(isSpellingVariant("en-US"), false);
		assert.equal(isSpellingVariant("mr"), false);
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

describe("matchLocale", () => {
	const supported = ["en-US", "en-AU", "mr"] as const;
	const cases: ReadonlyArray<{ requested: readonly string[]; expected: (typeof supported)[number] | undefined }> = [
		{ requested: ["mr"], expected: "mr" },
		{ requested: ["fr", "mr"], expected: "mr" },
		{ requested: ["mr-001", "en-US"], expected: "mr" },
		{ requested: ["en-US", "mr"], expected: "en-US" },
		{ requested: ["en-GB", "en"], expected: "en-US" },
		{ requested: ["en-AU", "en"], expected: "en-AU" },
		{ requested: ["en-GB"], expected: undefined },
		{ requested: ["fr"], expected: undefined },
		{ requested: ["*"], expected: undefined },
		{ requested: [], expected: undefined },
	];

	for (const { requested, expected } of cases) {
		it(`answers ${expected} for [${requested.join(", ")}]`, () => {
			assert.equal(matchLocale({ requested, supported }), expected);
		});
	}
});

describe("readsEnglish", () => {
	it("is true for every English locale and for no other", () => {
		assert.deepEqual(["en-US", "en-AU", "mr"].map(readsEnglish), [true, true, false]);
	});
});

describe("formatTagOf", () => {
	it("asks Intl for the locale's formats in Latin digits", () => {
		assert.equal(formatTagOf("en-US"), "en-US-u-nu-latn");
	});
});

describe("matchSupportedLocale", () => {
	it("looks among the supported locales", () => {
		assert.equal(matchSupportedLocale(["en-AU"]), "en-AU");
		assert.equal(matchSupportedLocale(["fr"]), undefined);
	});
});
