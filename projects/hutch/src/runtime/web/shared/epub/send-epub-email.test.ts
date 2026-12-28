import { EMAIL_POSTAL_ADDRESS } from "../../email-copy";
import { SendEpubEmail } from "./send-epub-email";

describe("SendEpubEmail", () => {
	const params = { destination: "self" as const, title: "An article", guideUrl: "https://readplace.com/guide" };

	it("writes the email in the language it is given", () => {
		expect(SendEpubEmail({ ...params, locale: "en-US" }).to("text/html")).toContain('<html lang="en-US"');
		expect(SendEpubEmail({ ...params, locale: "en-AU" }).to("text/html")).toContain('<html lang="en-AU"');
	});

	it("gives the weekly book's reason and no Kobo steps", () => {
		const email = SendEpubEmail({ ...params, destination: "weekly-book", title: "Readplace weekly book", locale: "en-US" });

		expect(email.subject).toBe("Your EPUB of “Readplace weekly book”");
		expect(email.to("text/plain")).toBe(
			[
				"The EPUB of “Readplace weekly book” is attached to this email.",
				"Readplace sent it to your Send to Kindle address because you turned on the weekly book.",
				"— Readplace",
				EMAIL_POSTAL_ADDRESS,
			].join("\n\n"),
		);
	});
});
