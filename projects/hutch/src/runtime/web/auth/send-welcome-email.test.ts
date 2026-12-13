import { UserIdSchema } from "@packages/domain/user";
import { currentReaderLocale } from "@packages/translations/reader-locale";
import { initSendWelcomeEmail } from "./send-welcome-email";

describe("initSendWelcomeEmail", () => {
	it("builds the welcome email in the recipient's locale", async () => {
		const sentLocales: string[] = [];
		const sendWelcomeEmail = initSendWelcomeEmail({
			sendEmail: async () => {
				sentLocales.push(currentReaderLocale());
			},
			baseUrl: "https://readplace.test",
			staticBaseUrl: "https://static.readplace.test",
			logError: () => {},
			emitLifecycleEmailSent: () => {},
			now: () => new Date("2026-12-13T00:00:00.000Z"),
			signUnsubscribeToken: () => "unsubscribe-token",
		});

		await sendWelcomeEmail({
			email: "reader@example.com",
			userId: UserIdSchema.parse("user_1"),
			signupClient: "other",
			tier: "free",
			locale: "en-AU",
		});

		expect(sentLocales).toEqual(["en-AU"]);
	});
});
