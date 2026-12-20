import type { VerificationStatus } from "@packages/domain/user";
import type { SupportedLocale } from "@packages/translations/locale";

declare global {
	namespace Express {
		interface Request {
			emailVerified?: boolean;
			ageLocked?: boolean;
			oauthClientId?: string;
			sessionExpiresAt?: number;
			chosenLocale?: SupportedLocale;
			systemLocale?: SupportedLocale;
			/** Set by resolveVerificationStatus for unverified sessions only.
			 * Drives the countdown/lockout banner and the lock middleware. */
			verificationStatus?: VerificationStatus;
		}
	}
}
