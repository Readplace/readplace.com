import { withReaderLocale } from "@packages/translations/reader-locale";
import { OAuthCallbackPage } from "./oauth.component";

describe("OAuthCallbackPage", () => {
	it("titles the completion page in US English outside a reader scope", () => {
		const page = OAuthCallbackPage();

		expect(page.seo.title).toBe("Authorization Complete — Readplace");
		expect(page.seo.description).toBe("OAuth authorization is complete.");
	});

	it("titles the completion page in Australian English for an en-AU reader", () => {
		const page = withReaderLocale("en-AU", () => OAuthCallbackPage());

		expect(page.seo.title).toBe("Authorisation Complete — Readplace");
		expect(page.seo.description).toBe("OAuth authorisation is complete.");
		expect(page.content.html).toContain("Authorisation Complete");
	});
});
