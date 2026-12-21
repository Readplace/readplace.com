import type { RateLimitRule } from "@packages/domain/rate-limit";
import { UserIdSchema } from "@packages/domain/user";
import type { EmailMessage } from "@packages/provider-contracts/email";
import { PasswordResetTokenSchema } from "@packages/provider-contracts/password-reset";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { DEFAULT_LOCALE, type SupportedLocale } from "@packages/translations/locale";
import { currentReaderLocale } from "@packages/translations/reader-locale";
import { initRequestPasswordReset, type PasswordResetRefusedEvent } from "./request-password-reset";

const DAILY: RateLimitRule = { limit: 5, windowSeconds: 86400 };

function recordingDeps(setup: {
	accountRule: RateLimitRule;
	existingEmails: string[];
	accountLocale?: SupportedLocale;
	consumeRateLimit?: ConsumeRateLimit;
	sendEmail?: (message: EmailMessage) => Promise<void>;
}) {
	const sentEmails: EmailMessage[] = [];
	const lookups: string[] = [];
	const refusals: PasswordResetRefusedEvent[] = [];
	const loggedErrors: string[] = [];
	const captureRefusal = (event: PasswordResetRefusedEvent) => { refusals.push(event); };
	const requestPasswordReset = initRequestPasswordReset({
		consumeRateLimit:
			setup.consumeRateLimit ?? initInMemoryRateLimit({ now: () => new Date(1_700_000_000_000) }).consumeRateLimit,
		accountRule: setup.accountRule,
		findUserByEmail: async (email) => {
			lookups.push(email);
			return setup.existingEmails.includes(email)
				? { userId: UserIdSchema.parse("reader-1"), emailVerified: true, locale: setup.accountLocale }
				: null;
		},
		createPasswordResetToken: async () => PasswordResetTokenSchema.parse("reset-token-1"),
		sendEmail:
			setup.sendEmail ??
			(async (message) => {
				sentEmails.push(message);
			}),
		baseUrl: "https://readplace.test",
		logger: { info: captureRefusal, warn: captureRefusal, error: captureRefusal, debug: captureRefusal },
		logError: (message) => { loggedErrors.push(message); },
	});
	return { requestPasswordReset, sentEmails, lookups, refusals, loggedErrors };
}

describe("initRequestPasswordReset", () => {
	it("sends the reset link to the address exactly as the reader typed it", async () => {
		const { requestPasswordReset, sentEmails } = recordingDeps({
			accountRule: DAILY,
			existingEmails: ["Reader@Example.com"],
		});

		await requestPasswordReset({ email: "Reader@Example.com", locale: DEFAULT_LOCALE });

		expect(sentEmails.map((message) => message.to)).toEqual(["Reader@Example.com"]);
		expect(sentEmails[0]?.html).toContain("reset-token-1");
	});

	it("counts an unknown address against its limit without sending anything", async () => {
		const { requestPasswordReset, sentEmails, refusals } = recordingDeps({
			accountRule: { limit: 1, windowSeconds: 86400 },
			existingEmails: [],
		});

		await requestPasswordReset({ email: "nobody@example.com", locale: DEFAULT_LOCALE });
		await requestPasswordReset({ email: "nobody@example.com", locale: DEFAULT_LOCALE });

		expect(sentEmails).toEqual([]);
		expect(refusals).toEqual([{ event: "password_reset_refused", key: "address", retryAfterSeconds: expect.any(Number) }]);
	});

	it("shares one counter across the case spellings of an address", async () => {
		const { requestPasswordReset, sentEmails } = recordingDeps({
			accountRule: { limit: 1, windowSeconds: 86400 },
			existingEmails: ["Reader@example.com", "reader@example.com"],
		});

		await requestPasswordReset({ email: "Reader@example.com", locale: DEFAULT_LOCALE });
		await requestPasswordReset({ email: "reader@example.com", locale: DEFAULT_LOCALE });

		expect(sentEmails.map((message) => message.to)).toEqual(["Reader@example.com"]);
	});

	it("shares one counter across the Gmail spellings of a mailbox", async () => {
		const { requestPasswordReset, sentEmails } = recordingDeps({
			accountRule: { limit: 1, windowSeconds: 86400 },
			existingEmails: ["j.doe+x@gmail.com", "jdoe@googlemail.com"],
		});

		await requestPasswordReset({ email: "j.doe+x@gmail.com", locale: DEFAULT_LOCALE });
		await requestPasswordReset({ email: "jdoe@googlemail.com", locale: DEFAULT_LOCALE });

		expect(sentEmails.map((message) => message.to)).toEqual(["j.doe+x@gmail.com"]);
	});

	it("refuses a spent address before looking the account up, logging only the key kind", async () => {
		const { requestPasswordReset, sentEmails, lookups, refusals } = recordingDeps({
			accountRule: DAILY,
			existingEmails: [],
			consumeRateLimit: async () => ({ allowed: false, retryAfterSeconds: 7200 }),
		});

		await requestPasswordReset({ email: "reader@example.com", locale: DEFAULT_LOCALE });

		expect(lookups).toEqual([]);
		expect(sentEmails).toEqual([]);
		expect(refusals).toEqual([{ event: "password_reset_refused", key: "address", retryAfterSeconds: 7200 }]);
	});

	it("sends nothing when the address limit cannot be checked", async () => {
		const { requestPasswordReset, sentEmails, lookups, loggedErrors } = recordingDeps({
			accountRule: DAILY,
			existingEmails: ["reader@example.com"],
			consumeRateLimit: async () => {
				throw new Error("store unavailable");
			},
		});

		await requestPasswordReset({ email: "reader@example.com", locale: DEFAULT_LOCALE });

		expect(lookups).toEqual([]);
		expect(sentEmails).toEqual([]);
		expect(loggedErrors).toEqual(["[RateLimit] Password reset address limit check failed"]);
	});

	it("logs a failed send and still resolves", async () => {
		const { requestPasswordReset, loggedErrors } = recordingDeps({
			accountRule: DAILY,
			existingEmails: ["reader@example.com"],
			sendEmail: () => Promise.reject("provider down"),
		});

		await requestPasswordReset({ email: "reader@example.com", locale: DEFAULT_LOCALE });

		expect(loggedErrors).toEqual(["[Email] Password reset email failed"]);
	});

	it("counts a Gmail address that is only a +tag under its own spelling and sends nothing", async () => {
		const { requestPasswordReset, sentEmails, lookups, refusals } = recordingDeps({
			accountRule: { limit: 1, windowSeconds: 86400 },
			existingEmails: [],
		});

		await requestPasswordReset({ email: "+x@gmail.com", locale: DEFAULT_LOCALE });
		await requestPasswordReset({ email: "+x@gmail.com", locale: DEFAULT_LOCALE });

		expect(lookups).toEqual(["+x@gmail.com"]);
		expect(sentEmails).toEqual([]);
		expect(refusals).toEqual([{ event: "password_reset_refused", key: "address", retryAfterSeconds: expect.any(Number) }]);
	});

	it("builds the reset email in the locale the request passes", async () => {
		const sentLocales: string[] = [];
		const { requestPasswordReset } = recordingDeps({
			accountRule: DAILY,
			existingEmails: ["reader@example.com"],
			sendEmail: async () => {
				sentLocales.push(currentReaderLocale());
			},
		});

		await requestPasswordReset({ email: "reader@example.com", locale: "en-AU" });

		expect(sentLocales).toEqual(["en-AU"]);
	});

	it("builds the reset email in the language the account chose over the one the request asks for", async () => {
		const sentLocales: string[] = [];
		const { requestPasswordReset } = recordingDeps({
			accountRule: DAILY,
			existingEmails: ["reader@example.com"],
			accountLocale: "en-AU",
			sendEmail: async () => {
				sentLocales.push(currentReaderLocale());
			},
		});

		await requestPasswordReset({ email: "reader@example.com", locale: "en-US" });

		expect(sentLocales).toEqual(["en-AU"]);
	});
});
