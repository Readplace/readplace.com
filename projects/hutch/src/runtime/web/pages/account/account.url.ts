import { APP_SHELL_QUERY, APP_SHELL_VALUE, PLATFORM_QUERY, withSurface } from "@packages/web-shell";
import type { AppSurface, NativeClientPlatform } from "@packages/web-shell";
import type { OAuthClientId } from "@packages/domain/oauth";

export function buildAccountUrl(params?: {
	summary?: boolean;
	cancelling?: boolean;
	deleteConfirmationError?: boolean;
	passwordChanged?: boolean;
	manage?: "payment";
	surfacePlatform?: NativeClientPlatform;
	appShell?: boolean;
}): string {
	const search = new URLSearchParams();
	if (params?.cancelling) search.set("cancelling", "1");
	if (params?.deleteConfirmationError) search.set("error", "delete_confirmation");
	if (params?.passwordChanged) search.set("password", "changed");
	if (params?.manage) search.set("manage", params.manage);
	// Both markers are preserved across a POST-Redirect-GET so the re-rendered
	// account page keeps the app's in-app surface and its chromeless shell — the
	// web view's form post carries no client header, only whatever query the
	// redirect target names.
	if (params?.surfacePlatform) search.set(PLATFORM_QUERY, params.surfacePlatform);
	if (params?.appShell) search.set(APP_SHELL_QUERY, APP_SHELL_VALUE);
	if (params?.summary) search.set("summary", "1");
	const qs = search.toString();
	return qs ? `/account?${qs}` : "/account";
}

export const ACCOUNT_PASSWORD_URL = "/account/password";

export const CHANGE_PASSWORD_REFUSALS = [
	"current-missing",
	"current-incorrect",
	"too-many-attempts",
	"password-short",
	"confirm-missing",
	"mismatch",
] as const;

export type ChangePasswordRefusal = (typeof CHANGE_PASSWORD_REFUSALS)[number];

export function buildAccountPasswordUrl(params: {
	surfacePlatform?: NativeClientPlatform;
	appShell?: boolean;
	error?: ChangePasswordRefusal;
}): string {
	const search = new URLSearchParams();
	if (params.error) search.set("error", params.error);
	if (params.surfacePlatform) search.set(PLATFORM_QUERY, params.surfacePlatform);
	if (params.appShell) search.set(APP_SHELL_QUERY, APP_SHELL_VALUE);
	const qs = search.toString();
	return qs ? `${ACCOUNT_PASSWORD_URL}?${qs}` : ACCOUNT_PASSWORD_URL;
}

export const ACCOUNT_CONNECTED_APPS_ANCHOR = "connected-apps";

export function buildConnectedAppDisconnectUrl(params: {
	clientId: OAuthClientId;
	surfacePlatform?: NativeClientPlatform;
	appShell?: boolean;
}): string {
	const path = `/account/connected-apps/${encodeURIComponent(params.clientId)}/disconnect`;
	const search = new URLSearchParams();
	if (params.surfacePlatform) search.set(PLATFORM_QUERY, params.surfacePlatform);
	if (params.appShell) search.set(APP_SHELL_QUERY, APP_SHELL_VALUE);
	const qs = search.toString();
	return qs ? `${path}?${qs}` : path;
}

export const ACCOUNT_APPEARANCE_URL = "/account/appearance";
export const ACCOUNT_PROFILE_URL = "/account/profile";
export const ACCOUNT_KINDLE_URL = "/account/kindle";
export const ACCOUNT_KINDLE_REMOVE_URL = "/account/kindle/remove";
export const ACCOUNT_KINDLE_SECTION_ID = "account-section-kindle";
export const ACCOUNT_KINDLE_SECTION_HREF = `/account#${ACCOUNT_KINDLE_SECTION_ID}`;
export const ACCOUNT_CANCEL_URL = "/account/cancel";
export const ACCOUNT_DELETE_URL = "/account/delete";
export const ACCOUNT_REACTIVATE_URL = "/account/reactivate";
export const ACCOUNT_STATUS_URL = "/account/status";
export const ACCOUNT_EXPORT_URL = "/export";
export const ACCOUNT_IMPORT_URL = "/import";
export const ACCOUNT_SUBSCRIBE_URL = "/account/subscribe";
export const ACCOUNT_PLANS_URL = "/account/plans";

export const ACCOUNT_NOT_INCLUDED_URL = "/account/not-included";

export const NOT_INCLUDED_REASONS = ["plan", "locked"] as const;

export type NotIncludedReason = (typeof NOT_INCLUDED_REASONS)[number];

export function buildAccountNotIncludedUrl(input: { reason: NotIncludedReason; surface: AppSurface }): string {
	const path = input.reason === "plan" ? ACCOUNT_NOT_INCLUDED_URL : `${ACCOUNT_NOT_INCLUDED_URL}?reason=${input.reason}`;
	return withSurface(path, input.surface);
}
export const ACCOUNT_INVOICES_URL = "/account/invoices";
export const ACCOUNT_ERROR_PAID_NOT_APPLIED_URL = "/account?error=paid_not_applied";

export const ACCOUNT_ERROR_REACTIVATE_FAILED_URL = "/account?error=reactivate_failed";

export const ACCOUNT_ERROR_SUBSCRIBE_FAILED_URL = "/account?error=subscribe_failed";

export function buildAccountStatusPollUrl(pollCount: number): string {
	return `${ACCOUNT_STATUS_URL}?cancelling=1&poll=${pollCount}`;
}

export const ACCOUNT_CARDS_NEW_URL = "/account/cards/new";
export const ACCOUNT_CARDS_CONFIRM_URL = "/account/cards/confirm";
export const ACCOUNT_ERROR_CARD_LIMIT_URL = "/account?error=card_limit";
export const ACCOUNT_ERROR_CANNOT_REMOVE_PRIMARY_URL = "/account?error=cannot_remove_primary";
export const ACCOUNT_ERROR_ADD_CARD_FAILED_URL = "/account?error=add_card_failed";
export const ACCOUNT_ERROR_CARD_SETUP_FAILED_URL = "/account?error=card_setup_failed";
export const ACCOUNT_ERROR_CARD_SETUP_UNVERIFIED_URL = "/account?error=card_setup_unverified";

export function buildCardPrimaryUrl(cardId: string): string {
	return `/account/cards/${encodeURIComponent(cardId)}/primary`;
}

export function buildCardRemoveUrl(cardId: string): string {
	return `/account/cards/${encodeURIComponent(cardId)}/remove`;
}
