import { withReaderLocale } from "@packages/translations/reader-locale";
import { consentCopyFor } from "./consent-copy";

const SELF_REGISTERED_CLIENT = { clientId: "dyn-client", clientName: "Claude", redirectHost: "claude.ai" };

describe("consentCopyFor", () => {
	it("writes the self-registered body in US English outside a reader scope", () => {
		expect(consentCopyFor(SELF_REGISTERED_CLIENT).body).toContain("organize them into readlists");
	});

	it("writes the self-registered body in Australian English for an en-AU reader", () => {
		const copy = withReaderLocale("en-AU", () => consentCopyFor(SELF_REGISTERED_CLIENT));

		expect(copy.body).toBe(
			"Allow Claude to read and change your readlists. Its tools can save and open articles, change their read status and organise them into readlists.",
		);
	});
});
