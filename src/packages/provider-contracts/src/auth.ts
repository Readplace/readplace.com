import type { ReadlistSlug } from "@packages/domain/readlist";
import type { ReadlistFilter } from "@packages/domain/article";
import type { OAuthClientId, OAuthGrantId } from "@packages/domain/oauth";
import type { AccountEmail, AppearancePreference, AuthenticatedUserId, DisplayName, KindleAddress, TextSize, UserId } from "@packages/domain/user";
import type { SupportedLocale } from "@packages/translations/locale";

export type CreateUserResult =
	| { ok: true; userId: UserId }
	| { ok: false; reason: "email-already-exists" };

/** Raw acquisition attribution captured from the `hutch_click` cookie at signup
 * and persisted on the durable user row, so a cohort can be sliced by where the
 * account came from without joining 30-day-retention CloudWatch logs. The raw
 * UTM/referrer fields are stored (not a derived channel) so bucketing stays
 * flexible. Structurally identical to the runtime `ClickAttribution` — declared
 * here because provider-contracts must not import runtime code (the
 * `ConversionEvent` fields below inline the same shape for the same reason). */
export interface UserAcquisitionAttribution {
	utm_source?: string;
	utm_medium?: string;
	utm_campaign?: string;
	utm_content?: string;
	referrer_host?: string;
	first_seen_at: string;
	landing_path: string;
}

export type VerifyCredentialsResult =
	| { ok: true; userId: UserId; emailVerified: boolean }
	| { ok: false; reason: "invalid-credentials" };

export type CreateUser = (credentials: {
	email: string;
	password: string;
	attribution?: UserAcquisitionAttribution;
	locale?: SupportedLocale;
}) => Promise<CreateUserResult>;

export type CreateUserWithPasswordHash = (credentials: {
	email: string;
	passwordHash: string;
	attribution: UserAcquisitionAttribution | undefined;
	signupOAuthClientId: OAuthClientId | null;
	locale?: SupportedLocale;
}) => Promise<CreateUserResult>;

export type VerifyCredentials = (credentials: {
	email: string;
	password: string;
}) => Promise<VerifyCredentialsResult>;

export type CreateSession = (session: {
	userId: UserId;
	emailVerified: boolean;
	oauthGrantId?: OAuthGrantId;
}) => Promise<string>;

export type GetSessionUserId = (
	sessionId: string,
) => Promise<{ userId: AuthenticatedUserId; emailVerified: boolean; ageLocked: boolean; expiresAt: number; locale?: SupportedLocale; systemLocale?: SupportedLocale } | null>;

export type RenewSession = (session: { sessionId: string; oauthGrantId?: OAuthGrantId }) => Promise<"renewed" | "session-gone">;

export type DestroySession = (sessionId: string) => Promise<void>;

export type DestroyUserSessions = (userId: UserId) => Promise<void>;

export type DestroyOAuthGrantSessions = (grant: { userId: UserId; oauthGrantId: OAuthGrantId }) => Promise<void>;

export type SessionObservation = {
	event: "session_created" | "session_renewed" | "session_deleted" | "session_unavailable";
	sessionId: string;
	userId?: UserId;
	expiresAt?: number;
	previousExpiresAt?: number;
	reason?: "row_missing" | "expired" | "lookup_error";
};

export type ObserveSession = (event: SessionObservation) => void;

export type CloseUserAccount = (userId: UserId) => Promise<void>;

export type MarkAccountDeleted = (input: { userId: UserId; at: string }) => Promise<void>;

export type MarkAgeLocked = (input: { userId: UserId; at: string }) => Promise<void>;

export type ClearAgeLock = (userId: UserId) => Promise<"unlocked" | "not-locked">;

export type MarkEmailVerified = (email: string) => Promise<void>;

export type MarkSessionEmailVerified = (sessionId: string) => Promise<void>;

export type SetSessionReadlistFilter = (input: { sessionId: string; filter: ReadlistFilter }) => Promise<void>;

export type FindSessionReadlistFilter = (sessionId: string) => Promise<ReadlistFilter | undefined>;

export type FindSessionOAuthGrant = (sessionId: string) => Promise<OAuthGrantId | undefined>;

export type AdminMfaMark = { kind: "verified" } | { kind: "code-already-used" };

export type MarkSessionAdminMfaVerified = (input: {
	sessionId: string;
	at: number;
	email: string;
	totpStep: number;
}) => Promise<AdminMfaMark>;

export type FindSessionAdminMfaVerifiedAt = (sessionId: string) => Promise<number | undefined>;

export type UserExistsByEmail = (email: string) => Promise<boolean>;

export type UpdatePassword = (args: { email: string; password: string; updatedAt: string }) => Promise<void>;

export type PasswordStatus = { kind: "set"; updatedAt: string | undefined } | { kind: "not-set" };

export type FindUserPasswordStatus = (userId: UserId) => Promise<PasswordStatus | null>;

export type FindUserByEmailResult =
	| { userId: UserId; emailVerified: boolean; registeredAt?: string; locale?: SupportedLocale }
	| null;

export type FindUserByEmail = (email: string) => Promise<FindUserByEmailResult>;

export type FindUserByIdResult =
	| {
			userId: UserId;
			email: string;
			emailVerified: boolean;
			registeredAt?: string;
			appearance?: AppearancePreference;
			textSize?: TextSize;
			locale?: SupportedLocale;
			displayName: DisplayName | undefined;
			signupOAuthClientId: OAuthClientId | null;
			deletedAt?: string;
			activationThresholdReachedAt: string | undefined;
			keepOfferDismissedAt: string | undefined;
			earlyIntentionalSaves: number;
			ageLockedAt: string | undefined;
			kindleAddress: KindleAddress | undefined;
		}
	| null;

export type FindUserById = (userId: UserId) => Promise<FindUserByIdResult>;

export type IsAccountLive = (userId: UserId) => Promise<boolean>;

export type CountEarlyIntentionalSave = (params: { userId: UserId; at: Date }) => Promise<
	| { inWindow: false }
	| { inWindow: true; count: number; registeredAt: string; signupOAuthClientId: OAuthClientId | null }
>;

export interface HomeReadlistPreference {
	readonly slug: ReadlistSlug;
	readonly createdAt?: string;
}

export type FindHomeReadlist = (userId: UserId) => Promise<HomeReadlistPreference | undefined>;

export type SetHomeReadlist = (input: {
	userId: UserId;
	preference: HomeReadlistPreference;
}) => Promise<boolean>;

export type SetUserAppearance = (input: {
	userId: UserId;
	appearance: AppearancePreference;
}) => Promise<void>;

export type SetUserTextSize = (input: {
	userId: UserId;
	textSize: TextSize;
}) => Promise<void>;

export type SetUserLocale = (input: { userId: UserId; locale: SupportedLocale | undefined }) => Promise<boolean>;

export type RecordSystemLocale = (input: { userId: UserId; locale: SupportedLocale }) => Promise<void>;

export type RecordMainlandChinaSeen = (input: { userId: UserId; at: Date }) => Promise<void>;

export type SetQueueDigestOptOut = (input: {
	userId: UserId;
	optedOutAt: string | undefined;
}) => Promise<void>;

export type SetKindleAddress = (input: {
	userId: UserId;
	kindleAddress: KindleAddress | undefined;
}) => Promise<void>;

export type MarkActivationThresholdReached = (input: { userId: UserId; at: Date }) => Promise<void>;

export type SetKeepOfferDismissed = (input: { userId: UserId; dismissedAt: Date }) => Promise<void>;

export type SetUserDisplayName = (input: {
	userId: UserId;
	displayName: DisplayName | undefined;
}) => Promise<void>;

export type FindEmailByUserId = (userId: UserId) => Promise<string | null>;

export type UserContact = {
	email: string;
	emailVerified: boolean;
	queueDigestOptOutAt: string | undefined;
	registeredAt: string | undefined;
	earlyIntentionalSaves: number;
	deletedAt?: string;
	locale?: SupportedLocale;
	systemLocale?: SupportedLocale;
	mainlandChinaSeenAt?: string;
};

/** Resolve a user's email + verification status by id (via the userId-index).
 * The reader-ready notifier needs both: it only emails verified addresses. */
export type FindUserContactByUserId = (
	userId: UserId,
) => Promise<UserContact | null>;

export type ExportRecipient = {
	email: string;
	deletedAt?: string;
	exportDeliveredRequestedAt?: string;
	exportFailedRequestedAt?: string;
	kindleAddress: KindleAddress | undefined;
	weeklyBook: "on" | undefined;
	weeklyBookSentAt: string | undefined;
	locale?: SupportedLocale;
	systemLocale?: SupportedLocale;
};

export type FindExportRecipient = (userId: UserId) => Promise<ExportRecipient | null>;

export type MarkExportDelivered = (input: {
	userId: UserId;
	email: string;
	requestedAt: string;
}) => Promise<void>;

export type MarkExportFailed = (input: { userId: UserId; requestedAt: string }) => Promise<void>;

export type WeeklyBookIssue = { dueAt: string; claimedAt: string; urls: string[] };

export type WeeklyBookReader = {
	email: AccountEmail;
	emailVerified: boolean;
	on: boolean;
	kindleAddress: KindleAddress | undefined;
	dueAt: string | undefined;
	sentAt: string | undefined;
	issue: WeeklyBookIssue | undefined;
	deletedAt: string | undefined;
	ageLockedAt: string | undefined;
	locale: SupportedLocale | undefined;
	systemLocale: SupportedLocale | undefined;
};

export type SetWeeklyBook = (input: {
	userId: UserId;
	on: boolean;
	at: Date;
}) => Promise<"saved" | "refused">;

export type ListDueWeeklyBooks = (input: { dueBy: Date }) => Promise<{ userId: UserId; dueAt: string }[]>;

export type FindWeeklyBookReader = (userId: UserId) => Promise<WeeklyBookReader | null>;

export type ClaimWeeklyBook = (input: {
	userId: UserId;
	email: AccountEmail;
	kindleAddress: KindleAddress;
	dueAt: string;
	nextDueAt: Date;
	claimedAt: Date;
	urls: readonly string[];
}) => Promise<"claimed" | "lost">;

export type PostponeWeeklyBook = (input: {
	userId: UserId;
	email: AccountEmail;
	dueAt: string;
	nextDueAt: Date;
}) => Promise<void>;

export type FinishWeeklyBook = (input: {
	userId: UserId;
	email: AccountEmail;
	sentAt: Date;
}) => Promise<void>;

export type CreateGoogleUser = (user: {
	email: string;
	userId: UserId;
	attribution?: UserAcquisitionAttribution;
	signupOAuthClientId: OAuthClientId | null;
	locale?: SupportedLocale;
}) => Promise<CreateUserResult>;

export type CreateAppleUser = (user: {
	email: string;
	userId: UserId;
	appleRefreshToken: string;
	attribution?: UserAcquisitionAttribution;
	signupOAuthClientId: OAuthClientId | null;
	locale?: SupportedLocale;
}) => Promise<CreateUserResult>;

/** Upserts the Apple refresh_token onto an existing user's row. Apple mints a
 * fresh refresh_token on every code exchange, and a returning user may predate
 * token persistence — so every Apple login stores the newest grant, keeping
 * account-deletion revocation possible for all Sign in with Apple users. */
export type SaveAppleRefreshToken = (params: {
	email: string;
	appleRefreshToken: string;
}) => Promise<void>;

export type FindAppleRefreshTokenByUserId = (userId: UserId) => Promise<string | null>;

export type BotDefenseRejectReason =
	| "honeypot"
	| "submit_too_fast"
	| "missing_timestamp"
	| "invalid_timestamp";

export interface BotDefenseEvent {
	stream: "bot-defense";
	event: "signup_rejected";
	reason: BotDefenseRejectReason;
	timestamp: string;
	ip?: string;
	user_agent?: string;
	email_domain?: string;
	time_to_submit_ms?: number;
}

export interface ConversionEvent {
	stream: "conversions";
	event: "user_created";
	timestamp: string;
	user_id: UserId;
	email_hash: string;
	method: "email" | "google" | "apple";
	tier: "trial";
	utm_source?: string;
	utm_medium?: string;
	utm_campaign?: string;
	utm_content?: string;
	referrer_host?: string;
	first_seen_at?: string;
	landing_path?: string;
	visitor_id?: string;
	homepage_variant?: string;
	/** The id minted when an anonymous save was held behind the sign-in wall
	 * (carried on the matching `view_save_intent`), so a signup-blocked save can
	 * be traced to the account it eventually created. Absent when the signup did
	 * not follow a pending save. */
	pending_save_id?: string;
	oauth_client_id?: string;
}
