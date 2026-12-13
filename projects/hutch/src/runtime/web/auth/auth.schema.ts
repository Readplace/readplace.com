import { hutchAuth } from "@packages/translations/hutch-auth";
import { readerTranslator } from "@packages/translations/reader-locale";
import { z } from "zod";
import { disposableEmailMessage, isDisposableEmailDomain } from "./disposable-email";

const { t } = readerTranslator(hutchAuth);
const invalidEmailMessage = () => t("authValidation.invalidEmail");

const signupEmail = z
	.email({ error: invalidEmailMessage })
	.refine((email) => !isDisposableEmailDomain(email), {
		error: disposableEmailMessage,
	});

export const LoginSchema = z.object({
	email: z.email({ error: invalidEmailMessage }),
	password: z.string().min(1, { error: () => t("authValidation.passwordMissing") }),
});

export function currentPasswordMissingMessage(): string {
	return t("authValidation.currentPasswordMissing");
}

export function passwordTooShortMessage(): string {
	return t("authValidation.passwordTooShort");
}

export function confirmPasswordMissingMessage(): string {
	return t("authValidation.confirmPasswordMissing");
}

export function passwordsMismatchMessage(): string {
	return t("authValidation.passwordsMismatch");
}

export const SignupSchema = z.object({
	email: signupEmail,
	password: z.string().min(8, { error: passwordTooShortMessage }),
});

export const ForgotPasswordSchema = z.object({
	email: z.email({ error: invalidEmailMessage }),
});

const newPasswordFields = {
	password: z.string().min(8, { error: passwordTooShortMessage }),
	confirmPassword: z.string().min(1, { error: confirmPasswordMissingMessage }),
};

const passwordsMatch = (data: { password: string; confirmPassword: string }) =>
	data.password === data.confirmPassword;

const mismatchOnConfirm = { error: passwordsMismatchMessage, path: ["confirmPassword"] };

export const ResetPasswordSchema = z.object(newPasswordFields).refine(passwordsMatch, mismatchOnConfirm);

export const ChangePasswordSchema = z
	.object({ currentPassword: z.string().min(1, { error: currentPasswordMissingMessage }), ...newPasswordFields })
	.refine(passwordsMatch, mismatchOnConfirm);
