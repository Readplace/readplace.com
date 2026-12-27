import { HomeReadlistSlugSchema } from "@packages/domain/readlist";
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import {
	type DynamoDBDocumentClient,
	TransactWriteCommand,
	TransactionCanceledException,
	defineDynamoTable,
	dynamoField,
	forEachQueryPage,
	writeIfCondition,
} from "@packages/storage-client";
import { z } from "zod";
import {
	AccountEmailSchema,
	UserIdSchema,
	AppearancePreferenceSchema,
	TextSizeSchema,
	DisplayNameSchema,
	KindleAddressSchema,
	normalizeEmail,
	canonicalizeEmail,
	gmailIdentityKey,
	hashPassword,
	verifyPassword,
	type UserId,
	type CanonicalEmail,
} from "@packages/domain/user";
import { type OAuthClientId, OAuthClientIdSchema } from "@packages/domain/oauth";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@packages/translations/locale";
import { SESSION_TTL_SECONDS, SessionRow, initGetSessionUserId, initRecordSystemLocale, initSetUserLocale } from "@packages/web-session";
import type {
	ClaimWeeklyBook,
	CloseUserAccount,
	CountEarlyIntentionalSave,
	CreateAppleUser,
	CreateGoogleUser,
	CreateSession,
	CreateUserWithPasswordHash,
	DestroyOAuthGrantSessions,
	DestroySession,
	DestroyUserSessions,
	FindAppleRefreshTokenByUserId,
	FindEmailByUserId,
	FindExportRecipient,
	MarkExportDelivered,
	MarkExportFailed,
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
	ClearAgeLock,
	MarkEmailVerified,
	PostponeWeeklyBook,
	RenewSession,
	MarkSessionEmailVerified,
	ObserveSession,
	SaveAppleRefreshToken,
	MarkActivationThresholdReached,
	SetKeepOfferDismissed,
	SetQueueDigestOptOut,
	SetKindleAddress,
	SetWeeklyBook,
	MarkSessionAdminMfaVerified,
	SetSessionReadlistFilter,
	SetUserAppearance,
	SetUserTextSize,
	SetUserLocale,
	RecordSystemLocale,
	RecordMainlandChinaSeen,
	FindHomeReadlist,
	SetHomeReadlist,
	SetUserDisplayName,
	UpdatePassword,
	UserAcquisitionAttribution,
	UserExistsByEmail,
	VerifyCredentials,
} from "@packages/provider-contracts/auth";

const UserRow = z.object({
	email: z.string(),
	userId: UserIdSchema,
	passwordHash: dynamoField(z.string()),
	passwordUpdatedAt: dynamoField(z.string()),
	/* Only on rows that signed in with Apple; revoked and deleted with the
	 * account (App Store 5.1.1(v)). */
	appleRefreshToken: dynamoField(z.string()),
	emailVerified: dynamoField(z.boolean()),
	/* Optional in the schema so reads of pre-backfill rows don't throw; new writes always set it. */
	registeredAt: dynamoField(z.string()),
	/* Optional so reads of pre-backfill rows don't throw; new writes always set it. */
	canonicalEmail: dynamoField(z.string()),
	/* Acquisition attribution captured from the hutch_click cookie at signup.
	 * All optional via dynamoField: organic landings carry only first_seen_at /
	 * landing_path, and legacy rows predate the columns entirely. */
	utm_source: dynamoField(z.string()),
	utm_medium: dynamoField(z.string()),
	utm_campaign: dynamoField(z.string()),
	utm_content: dynamoField(z.string()),
	referrer_host: dynamoField(z.string()),
	first_seen_at: dynamoField(z.string()),
	landing_path: dynamoField(z.string()),
	deletedAt: dynamoField(z.string()),
	homeReadlist: dynamoField(z.object({ slug: HomeReadlistSlugSchema, createdAt: z.string().optional() })),
	appearance: dynamoField(AppearancePreferenceSchema),
	textSize: dynamoField(TextSizeSchema),
	locale: dynamoField(z.enum(SUPPORTED_LOCALES)),
	systemLocale: dynamoField(z.enum(SUPPORTED_LOCALES)),
	mainlandChinaSeenAt: dynamoField(z.string()),
	displayName: dynamoField(DisplayNameSchema),
	signupOAuthClientId: dynamoField(OAuthClientIdSchema),
	queueDigestOptOutAt: dynamoField(z.string()),
	kindleAddress: dynamoField(KindleAddressSchema),
	weeklyBook: dynamoField(z.literal("on")),
	weeklyBookDueAt: dynamoField(z.string()),
	weeklyBookSentAt: dynamoField(z.string()),
	weeklyBookIssue: dynamoField(z.object({ dueAt: z.string(), claimedAt: z.string(), urls: z.array(z.string()) })),
	earlyIntentionalSaves: dynamoField(z.number()),
	activationThresholdReachedAt: dynamoField(z.string()),
	keepOfferDismissedAt: dynamoField(z.string()),
	exportDeliveredRequestedAt: dynamoField(z.string()),
	exportFailedRequestedAt: dynamoField(z.string()),
	ageLockedAt: dynamoField(z.string()),
});

const EARLY_INTENTIONAL_SAVE_WINDOW_MS = 72 * 3_600_000;

/* Gmail uniqueness claims live in the users table under this PK prefix. Zod
 * rejects "#" in emails, so a claim PK can never collide with a delivery-email
 * PK. Claim items carry ownerUserId (never userId), keeping them out of the
 * GSI. */
const CLAIM_PK_PREFIX = "canonical#";

function liveUserRow<T extends { deletedAt?: string }>(row: T | undefined): T | undefined {
	return row && !row.deletedAt ? row : undefined;
}

function defineUsersTable(deps: { client: DynamoDBDocumentClient; usersTableName: string }) {
	return defineDynamoTable({
		client: deps.client,
		tableName: deps.usersTableName,
		schema: UserRow,
	});
}

function initUserRowLookups(users: ReturnType<typeof defineUsersTable>) {
	const findUserRowByUserId = async (userId: UserId) =>
		(
			await users.query({
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": userId },
				Limit: 1,
			})
		).items[0];

	const findEmailByUserId: FindEmailByUserId = async (userId) => {
		const row = await findUserRowByUserId(userId);
		return row ? row.email : null;
	};

	const findUserContactByUserId: FindUserContactByUserId = async (userId) => {
		const row = await findUserRowByUserId(userId);
		if (!row) return null;
		return {
			email: row.email,
			emailVerified: row.emailVerified === true,
			queueDigestOptOutAt: row.queueDigestOptOutAt,
			registeredAt: row.registeredAt,
			earlyIntentionalSaves: row.earlyIntentionalSaves ?? 0,
			deletedAt: row.deletedAt,
			locale: row.locale,
			systemLocale: row.systemLocale,
			mainlandChinaSeenAt: row.mainlandChinaSeenAt,
		};
	};

	return { findUserRowByUserId, findEmailByUserId, findUserContactByUserId };
}

export function initDynamoDbUserContact(deps: {
	client: DynamoDBDocumentClient;
	usersTableName: string;
}): {
	findEmailByUserId: FindEmailByUserId;
	findUserContactByUserId: FindUserContactByUserId;
} {
	const { findEmailByUserId, findUserContactByUserId } = initUserRowLookups(defineUsersTable(deps));
	return { findEmailByUserId, findUserContactByUserId };
}

export function initDynamoDbWeeklyBook(deps: {
	client: DynamoDBDocumentClient;
	usersTableName: string;
}): {
	setWeeklyBook: SetWeeklyBook;
	listDueWeeklyBooks: ListDueWeeklyBooks;
	findWeeklyBookReader: FindWeeklyBookReader;
	claimWeeklyBook: ClaimWeeklyBook;
	postponeWeeklyBook: PostponeWeeklyBook;
	finishWeeklyBook: FinishWeeklyBook;
} {
	const users = defineUsersTable(deps);
	const { findEmailByUserId } = initUserRowLookups(users);

	const setWeeklyBook: SetWeeklyBook = async ({ userId, on, at }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return "refused";
		const outcome = await writeIfCondition(() =>
			users.update({
				Key: { email },
				...(on
					? {
							UpdateExpression:
								"SET weeklyBook = :on, weeklyBookDueAt = if_not_exists(weeklyBookDueAt, :at)",
							ConditionExpression:
								"attribute_exists(kindleAddress) AND emailVerified = :verified AND attribute_not_exists(deletedAt)",
							ExpressionAttributeValues: { ":on": "on", ":at": at.toISOString(), ":verified": true },
						}
					: {
							UpdateExpression: "REMOVE weeklyBook, weeklyBookIssue",
							ConditionExpression: "attribute_exists(email)",
						}),
			}),
		);
		return outcome.kind === "written" ? "saved" : "refused";
	};

	const listDueWeeklyBooks: ListDueWeeklyBooks = async ({ dueBy }) => {
		const due: Awaited<ReturnType<ListDueWeeklyBooks>> = [];
		await forEachQueryPage(
			users,
			{
				IndexName: "weekly-book-index",
				KeyConditionExpression: "weeklyBook = :on AND weeklyBookDueAt <= :dueBy",
				ExpressionAttributeValues: { ":on": "on", ":dueBy": dueBy.toISOString() },
			},
			async (rows) => {
				for (const row of rows) {
					assert(row.weeklyBookDueAt, "every weekly-book-index row carries its range key");
					due.push({ userId: row.userId, dueAt: row.weeklyBookDueAt });
				}
			},
		);
		return due;
	};

	const findWeeklyBookReader: FindWeeklyBookReader = async (userId) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return null;
		const row = await users.get(
			{ email },
			{
				projection: [
					"email", "userId", "emailVerified", "kindleAddress", "weeklyBook", "weeklyBookDueAt",
					"weeklyBookSentAt", "weeklyBookIssue", "deletedAt", "ageLockedAt", "locale", "systemLocale",
				],
				consistentRead: true,
			},
		);
		if (row === undefined || row.userId !== userId) return null;
		return {
			email: AccountEmailSchema.parse(row.email),
			emailVerified: row.emailVerified === true,
			on: row.weeklyBook === "on",
			kindleAddress: row.kindleAddress,
			dueAt: row.weeklyBookDueAt,
			sentAt: row.weeklyBookSentAt,
			issue: row.weeklyBookIssue,
			deletedAt: row.deletedAt,
			ageLockedAt: row.ageLockedAt,
			locale: row.locale,
			systemLocale: row.systemLocale,
		};
	};

	const claimWeeklyBook: ClaimWeeklyBook = async (claim) => {
		const outcome = await writeIfCondition(() =>
			users.update({
				Key: { email: claim.email },
				UpdateExpression: "SET weeklyBookDueAt = :nextDueAt, weeklyBookIssue = :issue",
				ConditionExpression:
					"userId = :userId AND weeklyBook = :on AND weeklyBookDueAt = :dueAt AND kindleAddress = :kindleAddress AND emailVerified = :verified AND attribute_not_exists(deletedAt) AND attribute_not_exists(ageLockedAt)",
				ExpressionAttributeValues: {
					":nextDueAt": claim.nextDueAt.toISOString(),
					":issue": { dueAt: claim.dueAt, claimedAt: claim.claimedAt.toISOString(), urls: claim.urls },
					":userId": claim.userId,
					":on": "on",
					":dueAt": claim.dueAt,
					":kindleAddress": claim.kindleAddress,
					":verified": true,
				},
			}),
		);
		return outcome.kind === "written" ? "claimed" : "lost";
	};

	const postponeWeeklyBook: PostponeWeeklyBook = async ({ userId, email, dueAt, nextDueAt }) => {
		await writeIfCondition(() =>
			users.update({
				Key: { email },
				UpdateExpression: "SET weeklyBookDueAt = :nextDueAt",
				ConditionExpression: "userId = :userId AND weeklyBook = :on AND weeklyBookDueAt = :dueAt",
				ExpressionAttributeValues: {
					":nextDueAt": nextDueAt.toISOString(),
					":userId": userId,
					":on": "on",
					":dueAt": dueAt,
				},
			}),
		);
	};

	const finishWeeklyBook: FinishWeeklyBook = async ({ userId, email, sentAt }) => {
		await writeIfCondition(() =>
			users.update({
				Key: { email },
				UpdateExpression: "SET weeklyBookSentAt = :sentAt REMOVE weeklyBookIssue",
				ConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":sentAt": sentAt.toISOString(), ":userId": userId },
			}),
		);
	};

	return {
		setWeeklyBook,
		listDueWeeklyBooks,
		findWeeklyBookReader,
		claimWeeklyBook,
		postponeWeeklyBook,
		finishWeeklyBook,
	};
}

export function initDynamoDbAuth(deps: {
	client: DynamoDBDocumentClient;
	usersTableName: string;
	sessionsTableName: string;
	observeSession: ObserveSession;
}): {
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
	markAgeLocked: MarkAgeLocked;
	clearAgeLock: ClearAgeLock;
	findExportRecipient: FindExportRecipient;
	markExportDelivered: MarkExportDelivered;
	markExportFailed: MarkExportFailed;
	countEarlyIntentionalSave: CountEarlyIntentionalSave;
	markEmailVerified: MarkEmailVerified;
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
} {
	const users = defineUsersTable(deps);
	const { findUserRowByUserId, findEmailByUserId, findUserContactByUserId } = initUserRowLookups(users);
	const sessions = defineDynamoTable({
		client: deps.client,
		tableName: deps.sessionsTableName,
		schema: SessionRow,
	});
	/* Matches the KEYS_ONLY projection of the sessions userId-index. */
	const sessionKeysByUser = defineDynamoTable({
		client: deps.client,
		tableName: deps.sessionsTableName,
		schema: z.object({ sessionId: z.string() }),
	});
	/** Persists a new user row, guarded by attribute_not_exists(email). For Gmail
	 * mailboxes it also writes the canonical claim item in the same transaction so
	 * the two-key uniqueness commit is atomic; a lost race on either key cancels
	 * the whole write and surfaces as email-already-exists. */
	const writeNewUserRow = async (params: {
		userRow: Record<string, unknown>;
		userId: UserId;
		gmailClaimKey: CanonicalEmail | null;
	}): Promise<{ ok: true } | { ok: false; reason: "email-already-exists" }> => {
		const { userRow, userId, gmailClaimKey } = params;
		if (gmailClaimKey === null) {
			const outcome = await writeIfCondition(() =>
				users.put({
					Item: userRow,
					ConditionExpression: "attribute_not_exists(email)",
				}),
			);
			return outcome.kind === "written" ? { ok: true } : { ok: false, reason: "email-already-exists" };
		}
		try {
			await deps.client.send(
				new TransactWriteCommand({
					TransactItems: [
						{
							Put: {
								TableName: deps.usersTableName,
								Item: userRow,
								ConditionExpression: "attribute_not_exists(email)",
							},
						},
						{
							Put: {
								TableName: deps.usersTableName,
								Item: { email: `${CLAIM_PK_PREFIX}${gmailClaimKey}`, ownerUserId: userId },
								ConditionExpression: "attribute_not_exists(email)",
							},
						},
					],
				}),
			);
			return { ok: true };
		} catch (error) {
			if (error instanceof TransactionCanceledException) {
				// Both puts in the Gmail two-key commit are conditioned on
				// attribute_not_exists, so a lost race on either the delivery email or
				// the canonical claim cancels with ConditionalCheckFailed. Any other
				// cancellation (throttling, conflict, validation) is a distinct,
				// often-retryable failure that must propagate, not read as a duplicate.
				const reasons = error.CancellationReasons;
				const rowRejected = reasons?.[0]?.Code === "ConditionalCheckFailed";
				const claimRejected = reasons?.[1]?.Code === "ConditionalCheckFailed";
				if (rowRejected || claimRejected) {
					return { ok: false, reason: "email-already-exists" };
				}
			}
			throw error;
		}
	};

	const createUserWithPasswordHash: CreateUserWithPasswordHash = async ({ email, passwordHash, attribution, signupOAuthClientId, locale }) => {
		const normalizedEmail = normalizeEmail(email);
		assert(!normalizedEmail.startsWith(CLAIM_PK_PREFIX), `Email collides with the claim namespace: ${email}`);
		const userId = UserIdSchema.parse(randomBytes(16).toString("hex"));
		const at = new Date().toISOString();

		const result = await writeNewUserRow({
			userRow: {
				email: normalizedEmail,
				userId,
				passwordHash,
				passwordUpdatedAt: at,
				emailVerified: false,
				registeredAt: at,
				canonicalEmail: canonicalizeEmail(email),
				...(signupOAuthClientId === null ? {} : { signupOAuthClientId }),
				...(locale === undefined ? {} : { locale }),
				...(attribution ?? {}),
			},
			userId,
			gmailClaimKey: gmailIdentityKey(email),
		});
		return result.ok ? { ok: true, userId } : result;
	};

	/** A user created from a federated identity provider (Google/Apple): verified
	 * email, no password hash. The provider's `sub` is deliberately never stored,
	 * users are keyed by normalized email. The Gmail canonical claim still applies,
	 * so an Apple ID backed by a Gmail address contends for the same uniqueness
	 * claim. Apple rows additionally carry the refresh token that account deletion
	 * revokes; Google persists no token. */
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
		locale?: SupportedLocale;
	}) => {
		const normalizedEmail = normalizeEmail(email);
		assert(!normalizedEmail.startsWith(CLAIM_PK_PREFIX), `Email collides with the claim namespace: ${email}`);

		const result = await writeNewUserRow({
			userRow: {
				email: normalizedEmail,
				userId,
				emailVerified: true,
				registeredAt: new Date().toISOString(),
				canonicalEmail: canonicalizeEmail(email),
				...(appleRefreshToken === undefined ? {} : { appleRefreshToken }),
				...(signupOAuthClientId === null ? {} : { signupOAuthClientId }),
				...(locale === undefined ? {} : { locale }),
				...(attribution ?? {}),
			},
			userId,
			gmailClaimKey: gmailIdentityKey(email),
		});
		return result.ok ? { ok: true as const, userId } : result;
	};
	const createGoogleUser: CreateGoogleUser = createFederatedUser;
	const createAppleUser: CreateAppleUser = createFederatedUser;

	const saveAppleRefreshToken: SaveAppleRefreshToken = async ({ email, appleRefreshToken }) => {
		const normalizedEmail = normalizeEmail(email);
		await users.update({
			Key: { email: normalizedEmail },
			UpdateExpression: "SET appleRefreshToken = :token",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":token": appleRefreshToken },
		});
	};

	const findAppleRefreshTokenByUserId: FindAppleRefreshTokenByUserId = async (userId) => {
		const row = await findUserRowByUserId(userId);
		return row?.appleRefreshToken ?? null;
	};

	const findUserByEmail: FindUserByEmail = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		const row = liveUserRow(
			await users.get(
				{ email: normalizedEmail },
				{ projection: ["email", "userId", "emailVerified", "registeredAt", "deletedAt", "locale"] },
			),
		);
		if (!row) return null;
		return {
			userId: row.userId,
			emailVerified: row.emailVerified === true,
			registeredAt: row.registeredAt,
			locale: row.locale,
		};
	};

	const verifyCredentials: VerifyCredentials = async ({ email, password }) => {
		const normalizedEmail = normalizeEmail(email);
		const row = liveUserRow(await users.get({ email: normalizedEmail }));
		if (!row) {
			await verifyPassword(password, undefined);
			return { ok: false, reason: "invalid-credentials" };
		}

		const valid = await verifyPassword(password, row.passwordHash);
		if (!valid) return { ok: false, reason: "invalid-credentials" };

		return { ok: true, userId: row.userId, emailVerified: row.emailVerified === true };
	};

	const findSessionCopiedFields = async (
		userId: UserId,
	): Promise<{ ageLocked: boolean; locale: SupportedLocale | undefined; systemLocale: SupportedLocale | undefined }> => {
		const email = await findEmailByUserId(userId);
		if (email === null) return { ageLocked: false, locale: undefined, systemLocale: undefined };
		const row = await users.get({ email }, { projection: ["email", "userId", "ageLockedAt", "locale", "systemLocale"], consistentRead: true });
		return { ageLocked: row?.ageLockedAt !== undefined, locale: row?.locale, systemLocale: row?.systemLocale };
	};

	const createSession: CreateSession = async ({ userId, emailVerified, oauthGrantId }) => {
		const sessionId = randomBytes(32).toString("hex");
		const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
		const { ageLocked, locale, systemLocale } = await findSessionCopiedFields(userId);

		await sessions.put({
			Item: {
				sessionId,
				userId,
				emailVerified,
				expiresAt,
				...(oauthGrantId === undefined ? {} : { oauthGrantId }),
				...(ageLocked ? { ageLocked } : {}),
				...(locale === undefined ? {} : { locale }),
				...(systemLocale === undefined ? {} : { systemLocale }),
			},
		});
		deps.observeSession({ event: "session_created", sessionId, userId, expiresAt });

		return sessionId;
	};

	const renewSession: RenewSession = async ({ sessionId, oauthGrantId }) => {
		const now = Math.floor(Date.now() / 1000);
		const outcome = await writeIfCondition(() =>
			sessions.update({
				Key: { sessionId },
				UpdateExpression: oauthGrantId === undefined ? "SET expiresAt = :expiresAt" : "SET expiresAt = :expiresAt, oauthGrantId = :grant",
				ReturnValues: "ALL_OLD",
				ConditionExpression: "attribute_exists(sessionId) AND expiresAt >= :now",
				ExpressionAttributeValues: { ":expiresAt": now + SESSION_TTL_SECONDS, ":now": now, ...(oauthGrantId === undefined ? {} : { ":grant": oauthGrantId }) },
			}),
		);
		if (outcome.kind === "condition-failed") return "session-gone";
		const previous = outcome.result;
		deps.observeSession({ event: "session_renewed", sessionId, userId: previous.Attributes?.userId, previousExpiresAt: previous.Attributes?.expiresAt, expiresAt: now + SESSION_TTL_SECONDS });
		return "renewed";
	};

	const getSessionUserId: GetSessionUserId = initGetSessionUserId({
		client: deps.client,
		sessionsTableName: deps.sessionsTableName,
		observeSession: deps.observeSession,
	});

	const destroySession: DestroySession = async (sessionId) => {
		const previous = await sessions.delete({ Key: { sessionId }, ReturnValues: "ALL_OLD" });
		deps.observeSession({ event: "session_deleted", sessionId, userId: previous.Attributes?.userId, expiresAt: previous.Attributes?.expiresAt });
	};

	const destroyUserSessions: DestroyUserSessions = async (userId) => {
		await forEachQueryPage(
			sessionKeysByUser,
			{
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": userId },
			},
			async (rows) => {
				await Promise.all(rows.map((row) => destroySession(row.sessionId)));
			},
		);
	};

	const destroyOAuthGrantSessions: DestroyOAuthGrantSessions = async ({ userId, oauthGrantId }) => {
		await forEachQueryPage(
			sessionKeysByUser,
			{
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": userId },
			},
			async (rows) => {
				await Promise.all(rows.map(async (row) => {
					const outcome = await writeIfCondition(() =>
						sessions.delete({
							Key: { sessionId: row.sessionId },
							ConditionExpression: "oauthGrantId = :grant",
							ExpressionAttributeValues: { ":grant": oauthGrantId },
							ReturnValues: "ALL_OLD",
						}),
					);
					if (outcome.kind === "condition-failed") return;
					const previous = outcome.result;
					deps.observeSession({ event: "session_deleted", sessionId: row.sessionId, userId: previous.Attributes?.userId, expiresAt: previous.Attributes?.expiresAt });
				}));
			},
		);
	};

	const markEmailVerified: MarkEmailVerified = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		await users.update({
			Key: { email: normalizedEmail },
			UpdateExpression: "SET emailVerified = :val",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":val": true },
		});
	};

	const markSessionEmailVerified: MarkSessionEmailVerified = async (sessionId) => {
		await sessions.update({
			Key: { sessionId },
			UpdateExpression: "SET emailVerified = :val",
			ExpressionAttributeValues: { ":val": true },
		});
	};

	const setSessionReadlistFilter: SetSessionReadlistFilter = async ({ sessionId, filter }) => {
		const empty = filter.time.length === 0 && filter.saved.length === 0 && !filter.managedSource;
		await writeIfCondition(() =>
			sessions.update({
				Key: { sessionId },
				UpdateExpression: empty ? "REMOVE readlistFilter" : "SET readlistFilter = :filter",
				ConditionExpression: "attribute_exists(sessionId)",
				...(empty ? {} : { ExpressionAttributeValues: { ":filter": filter } }),
			}),
		);
	};

	const findSessionReadlistFilter: FindSessionReadlistFilter = async (sessionId) => {
		const row = await sessions.get({ sessionId });
		return row?.readlistFilter;
	};

	const findSessionOAuthGrant: FindSessionOAuthGrant = async (sessionId) => {
		const row = await sessions.get({ sessionId });
		return row?.oauthGrantId;
	};

	const markSessionAdminMfaVerified: MarkSessionAdminMfaVerified = async ({ sessionId, at, email, totpStep }) => {
		const claim = await writeIfCondition(() =>
			users.update({
				Key: { email: normalizeEmail(email) },
				UpdateExpression: "SET adminTotpLastStep = :step",
				ConditionExpression:
					"attribute_exists(email) AND (attribute_not_exists(adminTotpLastStep) OR adminTotpLastStep < :step)",
				ExpressionAttributeValues: { ":step": totpStep },
			}),
		);
		if (claim.kind === "condition-failed") return { kind: "code-already-used" };
		await writeIfCondition(() =>
			sessions.update({
				Key: { sessionId },
				UpdateExpression: "SET adminMfaVerifiedAt = :at",
				ConditionExpression: "attribute_exists(sessionId)",
				ExpressionAttributeValues: { ":at": at },
			}),
		);
		return { kind: "verified" };
	};

	const findSessionAdminMfaVerifiedAt: FindSessionAdminMfaVerifiedAt = async (sessionId) => {
		const row = await sessions.get({ sessionId }, { consistentRead: true });
		return row?.adminMfaVerifiedAt;
	};

	const userExistsByEmail: UserExistsByEmail = async (email) => {
		const normalizedEmail = normalizeEmail(email);
		const { count } = await users.query({
			KeyConditionExpression: "email = :email",
			ExpressionAttributeValues: { ":email": normalizedEmail },
			Select: "COUNT",
		});
		return count > 0;
	};

	const closeUserAccount: CloseUserAccount = async (userId) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		const claimKey = gmailIdentityKey(email);
		if (claimKey === null) {
			await users.delete({ Key: { email } });
			return;
		}
		await deps.client.send(
			new TransactWriteCommand({
				TransactItems: [
					{ Delete: { TableName: deps.usersTableName, Key: { email } } },
					{
						Delete: {
							TableName: deps.usersTableName,
							Key: { email: `${CLAIM_PK_PREFIX}${claimKey}` },
						},
					},
				],
			}),
		);
	};

	const markAccountDeleted: MarkAccountDeleted = async ({ userId, at }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await users.update({
			Key: { email },
			UpdateExpression: "SET deletedAt = if_not_exists(deletedAt, :at)",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":at": at },
		});
	};

	const markAgeLocked: MarkAgeLocked = async ({ userId, at }) => {
		const email = await findEmailByUserId(userId);
		assert(email !== null, "markAgeLocked: no user row for userId");
		await users.update({
			Key: { email },
			UpdateExpression: "SET ageLockedAt = if_not_exists(ageLockedAt, :at)",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":at": at },
		});
	};

	const clearAgeLock: ClearAgeLock = async (userId) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return "not-locked";
		const outcome = await writeIfCondition(() =>
			users.update({
				Key: { email },
				UpdateExpression: "REMOVE ageLockedAt",
				ConditionExpression: "attribute_exists(ageLockedAt) AND attribute_not_exists(deletedAt)",
			}),
		);
		return outcome.kind === "condition-failed" ? "not-locked" : "unlocked";
	};

	const findExportRecipient: FindExportRecipient = async (userId) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return null;
		const row = await users.get(
			{ email },
			{ projection: ["email", "userId", "deletedAt", "exportDeliveredRequestedAt", "exportFailedRequestedAt", "kindleAddress", "weeklyBook", "weeklyBookSentAt", "locale", "systemLocale"], consistentRead: true },
		);
		if (row === undefined || row.userId !== userId) return null;
		return {
			email: row.email,
			deletedAt: row.deletedAt,
			exportDeliveredRequestedAt: row.exportDeliveredRequestedAt,
			exportFailedRequestedAt: row.exportFailedRequestedAt,
			kindleAddress: row.kindleAddress,
			weeklyBook: row.weeklyBook,
			weeklyBookSentAt: row.weeklyBookSentAt,
			locale: row.locale,
			systemLocale: row.systemLocale,
		};
	};

	const markExportDelivered: MarkExportDelivered = async ({ userId, email, requestedAt }) => {
		await writeIfCondition(() =>
			users.update({
				Key: { email },
				UpdateExpression: "SET exportDeliveredRequestedAt = :requestedAt",
				ConditionExpression:
					"attribute_exists(email) AND userId = :userId AND (attribute_not_exists(exportDeliveredRequestedAt) OR exportDeliveredRequestedAt < :requestedAt)",
				ExpressionAttributeValues: { ":requestedAt": requestedAt, ":userId": userId },
			}),
		);
	};

	const markExportFailed: MarkExportFailed = async ({ userId, requestedAt }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await writeIfCondition(() =>
			users.update({
				Key: { email },
				UpdateExpression: "SET exportFailedRequestedAt = :requestedAt",
				ConditionExpression:
					"userId = :userId AND attribute_not_exists(deletedAt) AND (attribute_not_exists(exportFailedRequestedAt) OR exportFailedRequestedAt < :requestedAt) AND (attribute_not_exists(exportDeliveredRequestedAt) OR exportDeliveredRequestedAt < :requestedAt)",
				ExpressionAttributeValues: { ":requestedAt": requestedAt, ":userId": userId },
			}),
		);
	};

	const findUserById: FindUserById = async (userId) => {
		const row = await findUserRowByUserId(userId);
		if (!row) return null;
		return {
			userId: row.userId,
			email: row.email,
			emailVerified: row.emailVerified === true,
			registeredAt: row.registeredAt,
			appearance: row.appearance,
			textSize: row.textSize,
			locale: row.locale,
			displayName: row.displayName,
			signupOAuthClientId: row.signupOAuthClientId ?? null,
			deletedAt: row.deletedAt,
			activationThresholdReachedAt: row.activationThresholdReachedAt,
			keepOfferDismissedAt: row.keepOfferDismissedAt,
			earlyIntentionalSaves: row.earlyIntentionalSaves ?? 0,
			ageLockedAt: row.ageLockedAt,
			kindleAddress: row.kindleAddress,
		};
	};

	const countEarlyIntentionalSave: CountEarlyIntentionalSave = async ({ userId, at }) => {
		const row = await findUserRowByUserId(userId);
		if (!row) return { inWindow: false };
		const outcome = await writeIfCondition(() =>
			users.update({
				Key: { email: row.email },
				UpdateExpression: "ADD earlyIntentionalSaves :one",
				ConditionExpression: "registeredAt >= :windowStart",
				ExpressionAttributeValues: {
					":one": 1,
					":windowStart": new Date(at.getTime() - EARLY_INTENTIONAL_SAVE_WINDOW_MS).toISOString(),
				},
				ReturnValues: "ALL_NEW",
			}),
		);
		if (outcome.kind === "condition-failed") return { inWindow: false };
		const { Attributes } = outcome.result;
		assert(Attributes, "an update with ReturnValues ALL_NEW always returns the item");
		assert(Attributes.earlyIntentionalSaves, "ADD always leaves the counter on the row");
		assert(Attributes.registeredAt, "the window condition only passes on a row with registeredAt");
		return {
			inWindow: true,
			count: Attributes.earlyIntentionalSaves,
			registeredAt: Attributes.registeredAt,
			signupOAuthClientId: Attributes.signupOAuthClientId ?? null,
		};
	};

	const findUserPasswordStatus: FindUserPasswordStatus = async (userId) => {
		const row = await findUserRowByUserId(userId);
		if (!row) return null;
		if (row.passwordHash === undefined) return { kind: "not-set" };
		return { kind: "set", updatedAt: row.passwordUpdatedAt };
	};

	const findHomeReadlist: FindHomeReadlist = async (userId) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return undefined;
		const row = await users.get({ email }, {
			projection: ["email", "userId", "deletedAt", "homeReadlist"],
			consistentRead: true,
		});
		return liveUserRow(row)?.homeReadlist;
	};

	const setHomeReadlist: SetHomeReadlist = async ({ userId, preference }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return false;
		await users.update({
			Key: { email },
			UpdateExpression: "SET homeReadlist = :preference",
			ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
			ExpressionAttributeValues: { ":userId": userId, ":preference": preference },
		});
		return true;
	};

	const setUserAppearance: SetUserAppearance = async ({ userId, appearance }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await users.update({
			Key: { email },
			UpdateExpression: "SET appearance = :appearance",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":appearance": appearance },
		});
	};

	const setUserTextSize: SetUserTextSize = async ({ userId, textSize }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await users.update({
			Key: { email },
			UpdateExpression: "SET textSize = :textSize",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":textSize": textSize },
		});
	};

	const setUserLocale = initSetUserLocale(deps);
	const recordSystemLocale = initRecordSystemLocale(deps);

	const recordMainlandChinaSeen: RecordMainlandChinaSeen = async ({ userId, at }) => {
		const row = await findUserRowByUserId(userId);
		if (row === undefined || row.mainlandChinaSeenAt !== undefined) return;
		await writeIfCondition(() =>
			users.update({
				Key: { email: row.email },
				UpdateExpression: "SET mainlandChinaSeenAt = :at",
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt) AND attribute_not_exists(mainlandChinaSeenAt)",
				ExpressionAttributeValues: { ":userId": userId, ":at": at.toISOString() },
			}),
		);
	};

	const setUserDisplayName: SetUserDisplayName = async ({ userId, displayName }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		if (displayName === undefined) {
			await users.update({
				Key: { email },
				UpdateExpression: "REMOVE displayName",
				ConditionExpression: "attribute_exists(email)",
			});
			return;
		}
		await users.update({
			Key: { email },
			UpdateExpression: "SET displayName = :displayName",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":displayName": displayName },
		});
	};

	const setQueueDigestOptOut: SetQueueDigestOptOut = async ({ userId, optedOutAt }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		if (optedOutAt === undefined) {
			await users.update({
				Key: { email },
				UpdateExpression: "REMOVE queueDigestOptOutAt",
				ConditionExpression: "attribute_exists(email)",
			});
			return;
		}
		await users.update({
			Key: { email },
			UpdateExpression: "SET queueDigestOptOutAt = :optedOutAt",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":optedOutAt": optedOutAt },
		});
	};

	const markActivationThresholdReached: MarkActivationThresholdReached = async ({ userId, at }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await users.update({
			Key: { email },
			UpdateExpression: "SET activationThresholdReachedAt = :at",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":at": at.toISOString() },
		});
	};

	const setKeepOfferDismissed: SetKeepOfferDismissed = async ({ userId, dismissedAt }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		await users.update({
			Key: { email },
			UpdateExpression: "SET keepOfferDismissedAt = :dismissedAt",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":dismissedAt": dismissedAt.toISOString() },
		});
	};

	const setKindleAddress: SetKindleAddress = async ({ userId, kindleAddress }) => {
		const email = await findEmailByUserId(userId);
		if (email === null) return;
		if (kindleAddress === undefined) {
			await users.update({
				Key: { email },
				UpdateExpression: "REMOVE kindleAddress, weeklyBook, weeklyBookIssue",
				ConditionExpression: "attribute_exists(email)",
			});
			return;
		}
		await users.update({
			Key: { email },
			UpdateExpression: "SET kindleAddress = :kindleAddress",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":kindleAddress": kindleAddress },
		});
	};

	const updatePassword: UpdatePassword = async ({ email, password, updatedAt }) => {
		const normalizedEmail = normalizeEmail(email);
		const passwordHash = await hashPassword(password);
		await users.update({
			Key: { email: normalizedEmail },
			UpdateExpression: "SET passwordHash = :hash, passwordUpdatedAt = :updatedAt",
			ConditionExpression: "attribute_exists(email)",
			ExpressionAttributeValues: { ":hash": passwordHash, ":updatedAt": updatedAt },
		});
	};

	return {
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
		...initDynamoDbWeeklyBook(deps),
		markActivationThresholdReached,
		setKeepOfferDismissed,
	};
}
