import { SUPPORTED_LOCALES } from "@packages/translations/locale";
import { localeAlternates, localeVersionUrl } from "./locale-alternates";

describe("localeVersionUrl", () => {
	it("returns the canonical unchanged for the default locale", () => {
		expect(
			localeVersionUrl({
				canonicalUrl: "https://readplace.com/install",
				locale: "en-US",
			}),
		).toBe("https://readplace.com/install");
	});

	it("adds the locale parameter for a non-default locale", () => {
		expect(
			localeVersionUrl({
				canonicalUrl: "https://readplace.com/install",
				locale: "en-AU",
			}),
		).toBe("https://readplace.com/install?locale=en-AU");
	});

	it("keeps a query the canonical already carries", () => {
		expect(
			localeVersionUrl({
				canonicalUrl: "https://readplace.com/blog?page=2",
				locale: "en-AU",
			}),
		).toBe("https://readplace.com/blog?page=2&locale=en-AU");
	});
});

describe("localeAlternates", () => {
	it("lists every supported locale and x-default, which names the en-US version", () => {
		const alternates = localeAlternates("https://readplace.com/");
		expect(alternates.map((alternate) => alternate.hreflang)).toEqual([
			...SUPPORTED_LOCALES,
			"x-default",
		]);
		expect(alternates).toEqual([
			{ hreflang: "en-US", href: "https://readplace.com/" },
			{ hreflang: "en-AU", href: "https://readplace.com/?locale=en-AU" },
			{ hreflang: "x-default", href: "https://readplace.com/" },
		]);
	});
});
