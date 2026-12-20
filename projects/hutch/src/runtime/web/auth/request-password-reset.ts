import { founderSender } from "../../email-senders";
import type { RateLimitRule } from "@packages/domain/rate-limit";
import { canonicalizeEmail, normalizeEmail } from "@packages/domain/user";
import type { Logger, LogError } from "@packages/logger";
import type { FindUserByEmail } from "@packages/provider-contracts/auth";
import type { SendEmail } from "@packages/provider-contracts/email";
import type { CreatePasswordResetToken } from "@packages/provider-contracts/password-reset";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import { emailLocaleOf, type SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { buildPasswordResetEmailHtml } from "./password-reset-email";

const { t } = readerTranslator(hutchEmails);


export type PasswordResetRefusedEvent = {
	event: "password_reset_refused";
	key: "ip" | "address";
	retryAfterSeconds: number;
};

function passwordResetAddressKey(email: string): string {
	const normalized = normalizeEmail(email);
	try {
		return canonicalizeEmail(normalized);
	} catch {
		return normalized;
	}
}

function toError(err: unknown): Error {
	return err instanceof Error ? err : new Error(String(err));
}

export function initRequestPasswordReset(deps: {
	consumeRateLimit: ConsumeRateLimit;
	accountRule: RateLimitRule;
	findUserByEmail: FindUserByEmail;
	createPasswordResetToken: CreatePasswordResetToken;
	sendEmail: SendEmail;
	baseUrl: string;
	logger: Logger.Typed<PasswordResetRefusedEvent>;
	logError: LogError;
}): (params: { email: string; locale: SupportedLocale }) => Promise<void> {
	return ({ email, locale }) => withReaderLocale(locale, async () => {
		const decision = await deps
			.consumeRateLimit({
				bucket: "forgot-password-account",
				key: passwordResetAddressKey(email),
				rule: deps.accountRule,
			})
			.catch((err: unknown) => {
				deps.logError("[RateLimit] Password reset address limit check failed", toError(err));
				return undefined;
			});
		if (decision === undefined) return;
		if (!decision.allowed) {
			deps.logger.info({
				event: "password_reset_refused",
				key: "address",
				retryAfterSeconds: decision.retryAfterSeconds,
			});
			return;
		}

		await deps.findUserByEmail(email)
			.then(async (account) => {
				if (!account) return;
				const token = await deps.createPasswordResetToken({ email });
				const resetUrl = `${deps.baseUrl}/reset-password?token=${token}`;
				return withReaderLocale(emailLocaleOf({ locale: account.locale, systemLocale: locale }), () =>
					deps.sendEmail({
						from: founderSender(),
						to: email,
						subject: t("passwordResetEmail.subject"),
						html: buildPasswordResetEmailHtml(resetUrl),
					}),
				);
			})
			.catch((err: unknown) => {
				deps.logError("[Email] Password reset email failed", toError(err));
			});
	});
}
