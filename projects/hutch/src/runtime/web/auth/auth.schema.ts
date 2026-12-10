import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { z } from "zod";
import { DISPOSABLE_EMAIL_MESSAGE, isDisposableEmailDomain } from "./disposable-email";

const { t } = translator(hutchAuth, DEFAULT_LOCALE);
const INVALID_EMAIL_MESSAGE = t("authValidation.invalidEmail");

const signupEmail = z
	.email({ message: INVALID_EMAIL_MESSAGE })
	.refine((email) => !isDisposableEmailDomain(email), {
		message: DISPOSABLE_EMAIL_MESSAGE,
	});

export const LoginSchema = z.object({
	email: z.email({ message: INVALID_EMAIL_MESSAGE }),
	password: z.string().min(1, t("authValidation.passwordMissing")),
});

export const SignupSchema = z.object({
	email: signupEmail,
	password: z.string().min(8, t("authValidation.passwordTooShort")),
});

export const ForgotPasswordSchema = z.object({
	email: z.email({ message: INVALID_EMAIL_MESSAGE }),
});

export const CURRENT_PASSWORD_MISSING_MESSAGE = t("authValidation.currentPasswordMissing");
export const PASSWORD_TOO_SHORT_MESSAGE = t("authValidation.passwordTooShort");
export const CONFIRM_PASSWORD_MISSING_MESSAGE = t("authValidation.confirmPasswordMissing");
export const PASSWORDS_MISMATCH_MESSAGE = t("authValidation.passwordsMismatch");

const newPasswordFields = {
	password: z.string().min(8, PASSWORD_TOO_SHORT_MESSAGE),
	confirmPassword: z.string().min(1, CONFIRM_PASSWORD_MISSING_MESSAGE),
};

const passwordsMatch = (data: { password: string; confirmPassword: string }) =>
	data.password === data.confirmPassword;

const mismatchOnConfirm = { message: PASSWORDS_MISMATCH_MESSAGE, path: ["confirmPassword"] };

export const ResetPasswordSchema = z.object(newPasswordFields).refine(passwordsMatch, mismatchOnConfirm);

export const ChangePasswordSchema = z
	.object({ currentPassword: z.string().min(1, CURRENT_PASSWORD_MISSING_MESSAGE), ...newPasswordFields })
	.refine(passwordsMatch, mismatchOnConfirm);
