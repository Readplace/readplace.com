import assert from "node:assert/strict";
import { extensionLocale, resolveExtensionLocale } from "./extension-locale";

describe("resolveExtensionLocale", () => {
	it("answers the first language Readplace has", () => {
		assert.equal(resolveExtensionLocale(["en-AU", "en-US"]), "en-AU");
		assert.equal(resolveExtensionLocale(["xx", "en-AU"]), "en-AU");
	});

	it("answers en-US when Readplace has none of them", () => {
		assert.equal(resolveExtensionLocale(["xx"]), "en-US");
		assert.equal(resolveExtensionLocale([]), "en-US");
	});
});

describe("extensionLocale", () => {
	afterEach(() => {
		Reflect.deleteProperty(navigator, "languages");
	});

	it("reads the browser's own language list", () => {
		Object.defineProperty(navigator, "languages", { configurable: true, value: ["en-AU"] });
		assert.equal(extensionLocale(), "en-AU");
	});
});
