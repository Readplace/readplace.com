import { withReaderLocale } from "@packages/translations/reader-locale";
import { renderEmailCard } from "./email-card";

describe("renderEmailCard", () => {
	it("declares the default locale as the card's language outside a reader's scope", () => {
		const html = renderEmailCard({ titleHtml: "Title", body: "<p>Body</p>" });

		expect(html).toContain('<html lang="en-US">');
	});

	it("declares the reader's locale as the card's language", () => {
		const html = withReaderLocale("en-AU", () => renderEmailCard({ titleHtml: "Title", body: "<p>Body</p>" }));

		expect(html).toContain('<html lang="en-AU">');
	});
});
