import assert from "node:assert";
import { randomBytes } from "node:crypto";
import type { ReadlistFilter } from "@packages/domain/article";
import type { OAuthClientId, OAuthGrantId } from "@packages/domain/oauth";
import type { AppearancePreference, DisplayName, KindleAddress, TextSize, UserId } from "@packages/domain/user";
import {
	AccountEmailSchema,
	UserIdSchema,
	authenticatedUserIdFrom,
	normalizeEmail,
	gmailIdentityKey,
} from "@packages/domain/user";
import type {
	RecordSystemLocale,
	RecordMainlandChinaSeen,
	ClaimWeeklyBook,
	ClearAgeLock,
	CloseUserAccount,
	FindExportRecipient,
	MarkExportDelivered,
	MarkExportFailed,
	CountEarlyIntentionalSave,
	CreateAppleUser,
	CreateGoogleUser,
	CreateSession,
	CreateUser,
	CreateUserWithPasswordHash,
	DestroyOAuthGrantSessions,
	DestroySession,
	DestroyUserSessions,
	FindAppleRefreshTokenByUserId,
	FindEmailByUserId,
	FindSessionAdminMfaVerifiedAt,
	FindSessionOAuthGrant,
	FindSessionReadlistFilter,
	FindUserById,
	FindUserByEmail,
	FindUserContactByUserId,
	FindUserPasswordStatus,
	FindWeeklyBookReader,
	FinishWeeklyBook,
	GetSessionUserId,
	ListDueWeeklyBooks,
	MarkAccountDeleted,
	MarkAgeLocked,
	PostponeWeeklyBook,
	RenewSession,
	MarkEmailVerified,
	MarkSessionEmailVerified,
	SaveAppleRefreshToken,
	SetQueueDigestOptOut,
	SetKindleAddress,
	SetWeeklyBook,
	MarkSessionAdminMfaVerified,
	SetSessionReadlistFilter,
	SetUserAppearance,
	SetUserTextSize,
	SetUserLocale,
	FindHomeReadlist,
	SetHomeReadlist,
	HomeReadlistPreference,
	SetUserDisplayName,
	UpdatePassword,
	UserAcquisitionAttribution,
	UserExistsByEmail,
	MarkActivationThresholdReached,
	SetKeepOfferDismissed,
	VerifyCredentials,
	WeeklyBookIssue,
} from "@packages/provider-contracts/auth";
import { SESSION_TTL_SECONDS } from "@packages/web-session";

type ReaderLocale = Parameters<SetUserLocale>[0]["locale"];

interface StoredUser {
	id: UserId;
	email: string;
	passwordHash: string | undefined;
	passwordUpdatedAt: string | undefined;
	appleRefreshToken: string | undefined;
	emailVerified: boolean;
	registeredAt: string;
	deletedAt?: string;
	attribution?: UserAcquisitionAttribution;
	appearance?: AppearancePreference;
	textSize?: TextSize;
	locale?: ReaderLocale;
	systemLocale?: ReaderLocale;
	homeReadlist?: HomeReadlistPreference;
	displayName?: DisplayName;
	signupOAuthClientId: OAuthClientId | null;
	queueDigestOptOutAt?: string;
	kindleAddress?: KindleAddress;
	weeklyBook?: "on";
	weeklyBookDueAt?: string;
	weeklyBookSentAt?: string;
	weeklyBookIssue?: WeeklyBookIssue;
	activationThresholdReachedAt?: string;
	keepOfferDismissedAt?: string;
	exportDeliveredRequestedAt?: string;
	exportFailedRequestedAt?: string;
	ageLockedAt?: string;
	mainlandChinaSeenAt?: string;
}

interface StoredSession {
	userId: UserId;
	emailVerified: boolean;
	ageLocked: boolean;
	locale?: ReaderLocale;
	systemLocale?: ReaderLocale;
	expiresAt: number;
	readlistFilter?: ReadlistFilter;
	oauthGrantId: OAuthGrantId | undefined;
	adminMfaVerifiedAt?: number;
}

const EARLY_INTENTIONAL_SAVE_WINDOW_MS = 72 * 3_600_000;

function liveUserRow<T extends { deletedAt?: string }>(row: T | undefined): T | undefined {
	return row && !row.deletedAt ? row : undefined;
}

export function initInMemoryAuth(opts: {
	hashPassword: (password: string) => Promise<string>;
	verifyPassword: (password: string, stored: string | undefined) => Promise<boolean>;
	now: () => Date;
}): {
	createUser: CreateUser;
	createUserWithPasswordHash: CreateUserWithPasswordHash;
	createGoogleUser: CreateGoogleUser;
	createAppleUser: CreateAppleUser;
	saveAppleRefreshToken: SaveAppleRefreshToken;
	findAppleRefreshTokenByUserId: FindAppleRefreshTokenByUserId;
	findUserByEmail: FindUserByEmail;
	verifyCredentials: VerifyCredentials;
	createSession: CreateSession;
	getSessionUserId: GetSessionUserId;
	renewSession: RenewSession;
	destroySession: DestroySession;
	destroyUserSessions: DestroyUserSessions;
	destroyOAuthGrantSessions: DestroyOAuthGrantSessions;
	closeUserAccount: CloseUserAccount;
	markAccountDeleted: MarkAccountDeleted;
	findExportRecipient: FindExportRecipient;
	markExportDelivered: MarkExportDelivered;
	markExportFailed: MarkExportFailed;
	countEarlyIntentionalSave: CountEarlyIntentionalSave;
	markEmailVerified: MarkEmailVerified;
	markAgeLocked: MarkAgeLocked;
	clearAgeLock: ClearAgeLock;
	markSessionEmailVerified: MarkSessionEmailVerified;
	setSessionReadlistFilter: SetSessionReadlistFilter;
	findSessionReadlistFilter: FindSessionReadlistFilter;
	findSessionOAuthGrant: FindSessionOAuthGrant;
	markSessionAdminMfaVerified: MarkSessionAdminMfaVerified;
	findSessionAdminMfaVerifiedAt: FindSessionAdminMfaVerifiedAt;
	userExistsByEmail: UserExistsByEmail;
	updatePassword: UpdatePassword;
	findEmailByUserId: FindEmailByUserId;
	findUserContactByUserId: FindUserContactByUserId;
	findUserById: FindUserById;
	findUserPasswordStatus: FindUserPasswordStatus;
	setUserAppearance: SetUserAppearance;
	setUserTextSize: SetUserTextSize;
	setUserLocale: SetUserLocale;
	recordSystemLocale: RecordSystemLocale;
	recordMainlandChinaSeen: RecordMainlandChinaSeen;
	findHomeReadlist: FindHomeReadlist;
	setHomeReadlist: SetHomeReadlist;
	setUserDisplayName: SetUserDisplayName;
	setQueueDigestOptOut: SetQueueDigestOptOut;
	setKindleAddress: SetKindleAddress;
	setWeeklyBook: SetWeeklyBook;
	listDueWeeklyBooks: ListDueWeeklyBooks;
	findWeeklyBookReader: FindWeeklyBookReader;
	claimWeeklyBook: ClaimWeeklyBook;
	postponeWeeklyBook: PostponeWeeklyBook;
	finishWeeklyBook: FinishWeeklyBook;
	markActivationThresholdReached: MarkActivationThresholdReached;
	setKeepOfferDismissed: SetKeepOfferDismissed;
	deleteUser: (email: string) => Promise<void>;
	backdateRegistration: (params: { userId: UserId; registeredAt: string }) => Promise<void>;
	/** Test-only accessor for the attribution persisted at signup, so signup
	 * tests can assert the raw utm/referrer/landing fields reached the row. */
	getAcquisitionAttribution: (email: string) => Promise<UserAcquisitionAttribution | undefined>;
} {
	const _hashPassword = opts.hashPassword;
	const _verifyPassword = opts.verifyPassword;
	const users = new Map<string, StoredUser>();
	const sessions = new Map<string, StoredSession>();
	const gmailClaims = new Map<string, UserId>();
	const earlyIntentionalSaves = new Map<UserId, number>();

	/** Reserves the identity atomically: rejects when either the delivery key or
	 * the Gmail identity claim is already taken, and reserves the claim on success.
	 * Returns the normalized (delivery) email, or null if taken. */
	const reserveIdentity = (email: string, userId: UserId): string | null => {
		const normalizedEmail = normalizeEmail(email);
		const claimKey = gmailIdentityKey(email);
		if (users.has(normalizedEmail) || (claimKey !== null && gmailClaims.has(claimKey))) {
			return null;
		}
		if (claimKey !== null) {
			gmailClaims.set(claimKey, userId);
		}
		return normalizedEmail;
	};

	const createUser: CreateUser = async ({ email, password, attribution, locale }) => {
		const userId = UserIdSchema.parse(randomBytes(16).toString("hex"));
		const normalizedEmail = reserveIdentity(email, userId);
		if (normalizedEmail === null) {
			return { ok: false, reason: "email-already-exists" };
		}
		const passwordHash = await _hashPassword(password);
		const at = new Date().toISOString();

		users.set(normalizedEmail, {
			id: userId,
			email: normalizedEmail,
			passwordHash,
			passwordUpdatedAt: at,
			appleRefreshToken: undefined,
			emailVerified: false,
			registeredAt: at,
			attribution,
			signupOAuthClientId: null,
			locale,
		});

		return { ok: true, userId };
	};

	const createUserWithPasswordHash: CreateUserWithPasswordHash = async ({ email, passwordHash, attribution, signupOAuthClientId, locale }) => {
		const userId = UserIdSchema.parse(randomBytes(16).toString("hex"));
		const normalizedEmail = reserveIdentity(email, userId);
		if (normalizedEmail === null) {
			return { ok: false, reason: "email-already-exists" };
		}
		const at = new Date().toISOString();

		users.set(normalizedEmail, {
			id: userId,
			email: normalizedEmail,
			passwordHash,
			passwordUpdatedAt: at,
			appleRefreshToken: undefined,
			emailVerified: false,
			registeredAt: at,
			attribution,
			signupOAuthClientId,
			locale,
		});

		return { ok: true, userId };
	};

	/** A user created from a federated identity provider (Google/Apple): verified
	 * email, no password. Apple rows additionally carry the refresh token that
	 * account deletion revokes; Google persists no token. */
	const createFederatedUser = async ({
		email,
		userId,
		attribution,
		appleRefreshToken,
		signupOAuthClientId,
		locale,
	}: {
		email: string;
		userId: UserId;
		attribution?: UserAcquisitionAttribution;
		appleRefreshToken?: string;
		signupOAuthClientId: OAuthClientId | null;
		locale?: ReaderLocale;
	}) => {
		const normalizedEmail = reserveIdentity(email, userId);
		if (normalizedEmail === null) {
			return { ok: false as const, reason: "email-already-exists" as const };
		}

		users.set(normalizedEmail, {
			id: userId,
			email: normalizedEmail,
			passwordHash: undefined,
			passwordUpdatedAt: undefined,
			appleRefreshToken,
			emailVerified: true,
			registeredAt: new Date().toISOString(),
			attribution,
			signupOAuthClientId,
			locale,
		});

		return { ok: true as const, userId };
	};
	const createGoogleUser: CreateGoogleUser = createFederatedUser;
	const createAppleUser: CreateAppleUser = createFederatedUser;

	const saveAppleRefreshToken: SaveAppleRefreshToken = async ({ email, appleRefreshToken }) => {
		const normalizedEmail = normalizeEmail(email);
		const user = users.get(normalizedEmail);
		assert(user, `Cannot save Apple refresh token: no user found for ${normalizedEmail}`);
		user.appleRefreshToken = appleRefreshToken;
	};

	const findAppleRefreshTokenByUserId: FindAppleRefreshTokenByUserId = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) return user.appleRefreshToken ?? null;
		}
		return null;
	};

	const findUserByEmail: FindUserByEmail = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		const user = liveUserRow(users.get(normalizedEmail));
		if (!user) return null;
		return {
			userId: user.id,
			emailVerified: user.emailVerified,
			registeredAt: user.registeredAt,
			locale: user.locale,
		};
	};

	const verifyCredentials: VerifyCredentials = async ({ email, password }) => {
		const normalizedEmail = normalizeEmail(email);
		const user = liveUserRow(users.get(normalizedEmail));

		if (!user) {
			await _verifyPassword(password, undefined);
			return { ok: false, reason: "invalid-credentials" };
		}

		const valid = await _verifyPassword(password, user.passwordHash);
		if (!valid) {
			return { ok: false, reason: "invalid-credentials" };
		}

		return { ok: true, userId: user.id, emailVerified: user.emailVerified };
	};

	const nowSeconds = () => Math.floor(opts.now().getTime() / 1000);

	const liveSession = (sessionId: string): StoredSession | undefined => {
		const session = sessions.get(sessionId);
		if (!session) return undefined;
		return session.expiresAt >= nowSeconds() ? session : undefined;
	};

	const createSession: CreateSession = async ({ userId, emailVerified, oauthGrantId }) => {
		const sessionId = randomBytes(32).toString("hex");
		const ageLocked = [...users.values()].some((user) => user.id === userId && user.ageLockedAt !== undefined);
		const owner = [...users.values()].find((user) => user.id === userId);
		sessions.set(sessionId, {
			userId,
			emailVerified,
			ageLocked,
			locale: owner?.locale,
			systemLocale: owner?.systemLocale,
			expiresAt: nowSeconds() + SESSION_TTL_SECONDS,
			oauthGrantId,
		});
		return sessionId;
	};

	const getSessionUserId: GetSessionUserId = async (sessionId) => {
		const session = liveSession(sessionId);
		if (!session) return null;
		return {
			userId: authenticatedUserIdFrom(session.userId),
			emailVerified: session.emailVerified,
			ageLocked: session.ageLocked,
			expiresAt: session.expiresAt,
			...(session.locale === undefined ? {} : { locale: session.locale }),
			...(session.systemLocale === undefined ? {} : { systemLocale: session.systemLocale }),
		};
	};

	const renewSession: RenewSession = async ({ sessionId, oauthGrantId }) => {
		const session = liveSession(sessionId);
		if (!session) return "session-gone";
		session.expiresAt = nowSeconds() + SESSION_TTL_SECONDS;
		if (oauthGrantId !== undefined) session.oauthGrantId = oauthGrantId;
		return "renewed";
	};

	const destroySession: DestroySession = async (sessionId) => {
		sessions.delete(sessionId);
	};

	const destroyUserSessions: DestroyUserSessions = async (userId) => {
		for (const [sessionId, session] of sessions) {
			if (session.userId === userId) sessions.delete(sessionId);
		}
	};

	const destroyOAuthGrantSessions: DestroyOAuthGrantSessions = async ({ userId, oauthGrantId }) => {
		for (const [sessionId, session] of sessions) {
			if (session.userId === userId && session.oauthGrantId === oauthGrantId) sessions.delete(sessionId);
		}
	};

	const closeUserAccount: CloseUserAccount = async (userId) => {
		for (const [email, user] of users) {
			if (user.id === userId) {
				users.delete(email);
				const claimKey = gmailIdentityKey(user.email);
				if (claimKey !== null) gmailClaims.delete(claimKey);
				return;
			}
		}
	};

	const markAccountDeleted: MarkAccountDeleted = async ({ userId, at }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.deletedAt ??= at;
				return;
			}
		}
	};

	const markAgeLocked: MarkAgeLocked = async ({ userId, at }) => {
		const user = [...users.values()].find((candidate) => candidate.id === userId);
		assert(user, `markAgeLocked: no user ${userId}`);
		user.ageLockedAt ??= at;
	};

	const clearAgeLock: ClearAgeLock = async (userId) => {
		const user = [...users.values()].find(
			(candidate) => candidate.id === userId && candidate.ageLockedAt !== undefined && candidate.deletedAt === undefined,
		);
		if (!user) return "not-locked";
		user.ageLockedAt = undefined;
		return "unlocked";
	};

	const findExportRecipient: FindExportRecipient = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				return {
					email: user.email,
					deletedAt: user.deletedAt,
					exportDeliveredRequestedAt: user.exportDeliveredRequestedAt,
					exportFailedRequestedAt: user.exportFailedRequestedAt,
					kindleAddress: user.kindleAddress,
					weeklyBook: user.weeklyBook,
					weeklyBookSentAt: user.weeklyBookSentAt,
					locale: user.locale,
					systemLocale: user.systemLocale,
				};
			}
		}
		return null;
	};

	const markExportDelivered: MarkExportDelivered = async ({ userId, email, requestedAt }) => {
		const user = users.get(email);
		if (user === undefined || user.id !== userId) return;
		if (user.exportDeliveredRequestedAt !== undefined && user.exportDeliveredRequestedAt >= requestedAt) return;
		user.exportDeliveredRequestedAt = requestedAt;
	};

	const markExportFailed: MarkExportFailed = async ({ userId, requestedAt }) => {
		for (const user of users.values()) {
			if (user.id !== userId || user.deletedAt !== undefined) continue;
			if (user.exportFailedRequestedAt !== undefined && user.exportFailedRequestedAt >= requestedAt) return;
			if (user.exportDeliveredRequestedAt !== undefined && user.exportDeliveredRequestedAt >= requestedAt) return;
			user.exportFailedRequestedAt = requestedAt;
			return;
		}
	};

	const markEmailVerified: MarkEmailVerified = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		const user = users.get(normalizedEmail);
		assert(user, `Cannot mark email verified: no user found for ${normalizedEmail}`);
		user.emailVerified = true;
	};

	const markSessionEmailVerified: MarkSessionEmailVerified = async (sessionId) => {
		const session = liveSession(sessionId);
		if (session) {
			session.emailVerified = true;
		}
	};

	const setSessionReadlistFilter: SetSessionReadlistFilter = async ({ sessionId, filter }) => {
		const session = liveSession(sessionId);
		if (session) {
			session.readlistFilter =
				filter.time.length === 0 && filter.saved.length === 0 && !filter.managedSource ? undefined : filter;
		}
	};

	const findSessionReadlistFilter: FindSessionReadlistFilter = async (sessionId) =>
		liveSession(sessionId)?.readlistFilter;

	const findSessionOAuthGrant: FindSessionOAuthGrant = async (sessionId) =>
		liveSession(sessionId)?.oauthGrantId;

	const adminTotpLastSteps = new Map<string, number>();

	const markSessionAdminMfaVerified: MarkSessionAdminMfaVerified = async ({ sessionId, at, email, totpStep }) => {
		const normalizedEmail = normalizeEmail(email);
		const lastStep = adminTotpLastSteps.get(normalizedEmail);
		if (!users.has(normalizedEmail) || (lastStep !== undefined && lastStep >= totpStep)) {
			return { kind: "code-already-used" };
		}
		adminTotpLastSteps.set(normalizedEmail, totpStep);
		const session = liveSession(sessionId);
		if (session) {
			session.adminMfaVerifiedAt = at;
		}
		return { kind: "verified" };
	};

	const findSessionAdminMfaVerifiedAt: FindSessionAdminMfaVerifiedAt = async (sessionId) =>
		liveSession(sessionId)?.adminMfaVerifiedAt;

	const userExistsByEmail: UserExistsByEmail = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		return users.has(normalizedEmail);
	};

	const findEmailByUserId: FindEmailByUserId = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) return user.email;
		}
		return null;
	};

	const findUserContactByUserId: FindUserContactByUserId = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				return {
					email: user.email,
					emailVerified: user.emailVerified,
					queueDigestOptOutAt: user.queueDigestOptOutAt,
					registeredAt: user.registeredAt,
					earlyIntentionalSaves: earlyIntentionalSaves.get(user.id) ?? 0,
					deletedAt: user.deletedAt,
					mainlandChinaSeenAt: user.mainlandChinaSeenAt,
					locale: user.locale,
					systemLocale: user.systemLocale,
				};
			}
		}
		return null;
	};

	const findUserById: FindUserById = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				return {
					userId: user.id,
					email: user.email,
					emailVerified: user.emailVerified,
					registeredAt: user.registeredAt,
					appearance: user.appearance,
					textSize: user.textSize,
					locale: user.locale,
					displayName: user.displayName,
					signupOAuthClientId: user.signupOAuthClientId,
					deletedAt: user.deletedAt,
					ageLockedAt: user.ageLockedAt,
					activationThresholdReachedAt: user.activationThresholdReachedAt,
					keepOfferDismissedAt: user.keepOfferDismissedAt,
					earlyIntentionalSaves: earlyIntentionalSaves.get(user.id) ?? 0,
					kindleAddress: user.kindleAddress,
				};
			}
		}
		return null;
	};

	const countEarlyIntentionalSave: CountEarlyIntentionalSave = async ({ userId, at }) => {
		const user = [...users.values()].find((candidate) => candidate.id === userId);
		const windowStart = new Date(at.getTime() - EARLY_INTENTIONAL_SAVE_WINDOW_MS).toISOString();
		if (!user || user.registeredAt < windowStart) return { inWindow: false };
		const count = (earlyIntentionalSaves.get(userId) ?? 0) + 1;
		earlyIntentionalSaves.set(userId, count);
		return {
			inWindow: true,
			count,
			registeredAt: user.registeredAt,
			signupOAuthClientId: user.signupOAuthClientId,
		};
	};

	const findUserPasswordStatus: FindUserPasswordStatus = async (userId) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				if (user.passwordHash === undefined) return { kind: "not-set" };
				return { kind: "set", updatedAt: user.passwordUpdatedAt };
			}
		}
		return null;
	};

	const findHomeReadlist: FindHomeReadlist = async (id) =>
		[...users.values()].find((user) => user.id === id && !user.deletedAt)?.homeReadlist;

	const setHomeReadlist: SetHomeReadlist = async ({ userId, preference }) => {
		const user = [...users.values()].find((user) => user.id === userId && !user.deletedAt);
		if (!user) return false;
		user.homeReadlist = preference;
		return true;
	};

	const setUserLocale: SetUserLocale = async ({ userId, locale }) => {
		const user = [...users.values()].find((user) => user.id === userId && !user.deletedAt);
		if (!user) return false;
		user.locale = locale;
		for (const session of sessions.values()) {
			if (session.userId === userId) session.locale = locale;
		}
		return true;
	};

	const recordSystemLocale: RecordSystemLocale = async ({ userId, locale }) => {
		const user = [...users.values()].find((user) => user.id === userId && !user.deletedAt);
		if (!user) return;
		user.systemLocale = locale;
		for (const session of sessions.values()) {
			if (session.userId === userId) session.systemLocale = locale;
		}
	};

	const recordMainlandChinaSeen: RecordMainlandChinaSeen = async ({ userId, at }) => {
		const user = [...users.values()].find((user) => user.id === userId && !user.deletedAt && !user.mainlandChinaSeenAt);
		if (!user) return;
		user.mainlandChinaSeenAt = at.toISOString();
	};

	const setUserAppearance: SetUserAppearance = async ({ userId, appearance }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.appearance = appearance;
				return;
			}
		}
	};

	const setUserTextSize: SetUserTextSize = async ({ userId, textSize }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.textSize = textSize;
				return;
			}
		}
	};

	const setUserDisplayName: SetUserDisplayName = async ({ userId, displayName }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.displayName = displayName;
				return;
			}
		}
	};

	const setQueueDigestOptOut: SetQueueDigestOptOut = async ({ userId, optedOutAt }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.queueDigestOptOutAt = optedOutAt;
				return;
			}
		}
	};

	const setKindleAddress: SetKindleAddress = async ({ userId, kindleAddress }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.kindleAddress = kindleAddress;
				if (kindleAddress === undefined) {
					user.weeklyBook = undefined;
					user.weeklyBookIssue = undefined;
				}
				return;
			}
		}
	};

	const setWeeklyBook: SetWeeklyBook = async ({ userId, on, at }) => {
		const user = [...users.values()].find((candidate) => candidate.id === userId);
		if (!user) return "refused";
		if (!on) {
			user.weeklyBook = undefined;
			user.weeklyBookIssue = undefined;
			return "saved";
		}
		if (user.kindleAddress === undefined || !user.emailVerified || user.deletedAt !== undefined) return "refused";
		user.weeklyBook = "on";
		user.weeklyBookDueAt ??= at.toISOString();
		return "saved";
	};

	const listDueWeeklyBooks: ListDueWeeklyBooks = async ({ dueBy }) =>
		[...users.values()]
			.flatMap((user) =>
				user.weeklyBook === "on" && user.weeklyBookDueAt !== undefined && user.weeklyBookDueAt <= dueBy.toISOString()
					? [{ userId: user.id, dueAt: user.weeklyBookDueAt }]
					: [],
			)
			.sort((a, b) => a.dueAt.localeCompare(b.dueAt));

	const findWeeklyBookReader: FindWeeklyBookReader = async (userId) => {
		const user = [...users.values()].find((candidate) => candidate.id === userId);
		if (!user) return null;
		return {
			email: AccountEmailSchema.parse(user.email),
			emailVerified: user.emailVerified,
			on: user.weeklyBook === "on",
			kindleAddress: user.kindleAddress,
			dueAt: user.weeklyBookDueAt,
			sentAt: user.weeklyBookSentAt,
			issue: user.weeklyBookIssue,
			deletedAt: user.deletedAt,
			ageLockedAt: user.ageLockedAt,
			locale: user.locale,
			systemLocale: user.systemLocale,
		};
	};

	const weeklyBookUserDueAt = (due: { userId: UserId; email: string; dueAt: string }): StoredUser | undefined => {
		const user = users.get(due.email);
		return user?.id === due.userId && user.weeklyBook === "on" && user.weeklyBookDueAt === due.dueAt
			? user
			: undefined;
	};

	const claimWeeklyBook: ClaimWeeklyBook = async (claim) => {
		const user = weeklyBookUserDueAt(claim);
		if (
			!user ||
			user.kindleAddress !== claim.kindleAddress ||
			!user.emailVerified ||
			user.deletedAt !== undefined ||
			user.ageLockedAt !== undefined
		) {
			return "lost";
		}
		user.weeklyBookDueAt = claim.nextDueAt.toISOString();
		user.weeklyBookIssue = { dueAt: claim.dueAt, claimedAt: claim.claimedAt.toISOString(), urls: [...claim.urls] };
		return "claimed";
	};

	const postponeWeeklyBook: PostponeWeeklyBook = async ({ nextDueAt, ...due }) => {
		const user = weeklyBookUserDueAt(due);
		if (user) user.weeklyBookDueAt = nextDueAt.toISOString();
	};

	const finishWeeklyBook: FinishWeeklyBook = async ({ userId, email, sentAt }) => {
		const user = users.get(email);
		if (user?.id !== userId) return;
		user.weeklyBookSentAt = sentAt.toISOString();
		user.weeklyBookIssue = undefined;
	};

	const markActivationThresholdReached: MarkActivationThresholdReached = async ({ userId, at }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.activationThresholdReachedAt = at.toISOString();
				return;
			}
		}
	};

	const setKeepOfferDismissed: SetKeepOfferDismissed = async ({ userId, dismissedAt }) => {
		for (const user of users.values()) {
			if (user.id === userId) {
				user.keepOfferDismissedAt = dismissedAt.toISOString();
				return;
			}
		}
	};

	const updatePassword: UpdatePassword = async ({ email, password, updatedAt }) => {
		const normalizedEmail = normalizeEmail(email);
		const user = users.get(normalizedEmail);
		assert(user, `Cannot update password: no user found for ${normalizedEmail}`);
		user.passwordHash = await _hashPassword(password);
		user.passwordUpdatedAt = updatedAt;
	};

	const getAcquisitionAttribution = async (email: string): Promise<UserAcquisitionAttribution | undefined> => {
		const user = users.get(normalizeEmail(email));
		return user?.attribution;
	};

	const deleteUser = async (email: string): Promise<void> => {
		users.delete(normalizeEmail(email));
		const claimKey = gmailIdentityKey(email);
		if (claimKey !== null) {
			gmailClaims.delete(claimKey);
		}
	};

	const backdateRegistration = async (params: { userId: UserId; registeredAt: string }): Promise<void> => {
		const user = [...users.values()].find((stored) => stored.id === params.userId);
		assert(user, `Cannot backdate registration: no user found for ${params.userId}`);
		user.registeredAt = params.registeredAt;
	};

	return {
		createUser,
		createUserWithPasswordHash,
		createGoogleUser,
		createAppleUser,
		saveAppleRefreshToken,
		findAppleRefreshTokenByUserId,
		findUserByEmail,
		verifyCredentials,
		createSession,
		getSessionUserId,
		renewSession,
		destroySession,
		destroyUserSessions,
		destroyOAuthGrantSessions,
		closeUserAccount,
		markAccountDeleted,
		markAgeLocked,
		clearAgeLock,
		findExportRecipient,
		markExportDelivered,
		markExportFailed,
		countEarlyIntentionalSave,
		markEmailVerified,
		markSessionEmailVerified,
		setSessionReadlistFilter,
		findSessionReadlistFilter,
		findSessionOAuthGrant,
		markSessionAdminMfaVerified,
		findSessionAdminMfaVerifiedAt,
		userExistsByEmail,
		updatePassword,
		findEmailByUserId,
		findUserContactByUserId,
		findUserById,
		findUserPasswordStatus,
		setUserAppearance,
		setUserTextSize,
		setUserLocale,
		recordSystemLocale,
		recordMainlandChinaSeen,
		findHomeReadlist,
		setHomeReadlist,
		setUserDisplayName,
		setQueueDigestOptOut,
		setKindleAddress,
		setWeeklyBook,
		listDueWeeklyBooks,
		findWeeklyBookReader,
		claimWeeklyBook,
		postponeWeeklyBook,
		finishWeeklyBook,
		markActivationThresholdReached,
		setKeepOfferDismissed,
		getAcquisitionAttribution,
		deleteUser,
		backdateRegistration,
	};
}
