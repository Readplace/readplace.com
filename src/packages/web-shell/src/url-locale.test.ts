import { currentUrlLocale, withUrlLocale } from "./url-locale";

describe("currentUrlLocale", () => {
	it("answers the default locale outside any scope", () => {
		expect(currentUrlLocale()).toBe("en-US");
	});

	it("answers the default locale inside a scope the URL named no locale for", () => {
		expect(withUrlLocale(undefined, currentUrlLocale)).toBe("en-US");
	});

	it("answers the URL's locale inside its scope", () => {
		expect(withUrlLocale("en-AU", currentUrlLocale)).toBe("en-AU");
	});
});
