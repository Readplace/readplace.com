import { extensionLocale, resolveExtensionLocale } from "./extension-locale";

describe("resolveExtensionLocale", () => {
	it.each([
		{ languages: ["en-AU", "en-US"], expected: "en-AU" },
		{ languages: ["xx", "en-AU"], expected: "en-AU" },
		{ languages: ["xx"], expected: "en-US" },
		{ languages: [], expected: "en-US" },
	])("answers $expected for $languages", ({ languages, expected }) => {
		expect(resolveExtensionLocale(languages)).toBe(expected);
	});
});

describe("extensionLocale", () => {
	it("reads the languages the browser lists", () => {
		Object.defineProperty(navigator, "languages", { configurable: true, value: ["en-AU"] });
		try {
			expect(extensionLocale()).toBe("en-AU");
		} finally {
			Reflect.deleteProperty(navigator, "languages");
		}
	});
});
