import { SendEpubEmail } from "./send-epub-email";

describe("SendEpubEmail", () => {
	const params = { destination: "self" as const, title: "An article", guideUrl: "https://readplace.com/guide" };

	it("writes the email in the language it is given", () => {
		expect(SendEpubEmail({ ...params, locale: "en-US" }).to("text/html")).toContain('<html lang="en-US"');
		expect(SendEpubEmail({ ...params, locale: "en-AU" }).to("text/html")).toContain('<html lang="en-AU"');
	});
});
