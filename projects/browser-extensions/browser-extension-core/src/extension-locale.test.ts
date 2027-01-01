import { extensionLocale, resolveExtensionLocale } from "./extension-locale";

describe("resolveExtensionLocale", () => {
	it.each([
		{ languages: ["en-AU", "en-US"], expected: "en-AU" },
		{ languages: ["xx", "en-AU"], expected: "en-AU" },
		{ languages: ["xx"], expected: "en-US" },
		{ languages: [], expected: "en-US" },
	])("answers $expected for a browser that lists $languages", ({ languages, expected }) => {
		expect(resolveExtensionLocale(languages)).toBe(expected);
	});
});

describe("extensionLocale", () => {
	afterEach(() => {
		Reflect.deleteProperty(navigator, "languages");
	});

	it("reads the browser's own language list", () => {
		Object.defineProperty(navigator, "languages", { configurable: true, value: ["en-AU"] });

		expect(extensionLocale()).toBe("en-AU");
	});
});
