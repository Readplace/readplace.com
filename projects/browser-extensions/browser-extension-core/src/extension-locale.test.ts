import { extensionLocale, resolveExtensionLocale } from "./extension-locale";

describe("resolveExtensionLocale", () => {
	it.each<{ languages: string[]; expected: string }>([
		{ languages: ["en-AU", "en-US"], expected: "en-AU" },
		{ languages: ["xx", "en-AU"], expected: "en-AU" },
		{ languages: ["xx"], expected: "en-US" },
		{ languages: [], expected: "en-US" },
	])("reads $languages as $expected", ({ languages, expected }) => {
		expect(resolveExtensionLocale(languages)).toBe(expected);
	});
});

describe("extensionLocale", () => {
	afterEach(() => {
		Reflect.deleteProperty(navigator, "languages");
	});

	it("follows the browser's own language list", () => {
		Object.defineProperty(navigator, "languages", { configurable: true, value: ["en-AU"] });

		expect(extensionLocale()).toBe("en-AU");
	});
});
