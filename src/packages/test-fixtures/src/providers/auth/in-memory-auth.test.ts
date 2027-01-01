import assert from "node:assert/strict";
import { OAuthClientIdSchema, OAuthGrantIdSchema } from "@packages/domain/oauth";
import type { UserId } from "@packages/domain/user";
import { AccountEmailSchema, DisplayNameSchema, KindleAddressSchema, UserIdSchema, hashPassword, verifyPassword } from "@packages/domain/user";
import { SESSION_TTL_SECONDS } from "@packages/web-session";
import { initInMemoryAuth } from "./in-memory-auth";

const makeAuth = () => initInMemoryAuth({ hashPassword, verifyPassword, now: () => new Date() });
const makeAuthAt = (clock: { now: Date }) =>
	initInMemoryAuth({ hashPassword, verifyPassword, now: () => clock.now });

describe("initInMemoryAuth", () => {
	describe("createUser", () => {
		it("should create a user and return a userId", async () => {
			const auth = makeAuth();
			const result = await auth.createUser({ email: "test@example.com", password: "password123" });

			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(typeof result.userId).toBe("string");
				expect(result.userId.length).toBeGreaterThan(0);
			}
		});

		it("should reject duplicate email", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });
			const result = await auth.createUser({ email: "test@example.com", password: "otherpassword" });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should treat emails as case-insensitive", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "Test@Example.COM", password: "password123" });
			const result = await auth.createUser({ email: "test@example.com", password: "otherpassword" });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should trim whitespace from emails", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "  test@example.com  ", password: "password123" });
			const result = await auth.createUser({ email: "test@example.com", password: "otherpassword" });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should treat plus aliases as separate users", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "user@example.com", password: "password123" });
			const result = await auth.createUser({ email: "user+tag@example.com", password: "password456" });

			expect(result.ok).toBe(true);
		});
	});

	describe("Gmail mailbox identity", () => {
		it("treats dotted and +tagged Gmail spellings as one mailbox", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });
			const result = await auth.createUser({ email: "johndoe@gmail.com", password: "password456" });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("treats googlemail.com as gmail.com", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "johndoe@gmail.com", password: "password123" });
			const result = await auth.createUser({ email: "john.doe@googlemail.com", password: "password456" });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("shares the Gmail claim across signup methods", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });
			const result = await auth.createGoogleUser({
				email: "johndoe+promo@gmail.com",
				userId: UserIdSchema.parse("google-dupe"),
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("still allows distinct Gmail mailboxes", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });
			const result = await auth.createUser({ email: "jane.doe@gmail.com", password: "password456" });

			expect(result.ok).toBe(true);
		});
	});

	describe("countEarlyIntentionalSave", () => {
		const WINDOW_MS = 72 * 3_600_000;
		const registeredUser = async () => {
			const auth = makeAuth();
			const created = await auth.createUserWithPasswordHash({
				email: "early@example.com",
				passwordHash: "stored",
				attribution: undefined,
				signupOAuthClientId: OAuthClientIdSchema.parse("hutch-firefox-extension"),
			});
			assert(created.ok, "the user must be created");
			const user = await auth.findUserById(created.userId);
			assert(user?.registeredAt, "a created user always has registeredAt");
			return { auth, userId: created.userId, registeredAt: new Date(user.registeredAt) };
		};

		it("increments per call up to the window's edge and carries the signup details", async () => {
			const { auth, userId, registeredAt } = await registeredUser();
			const edge = new Date(registeredAt.getTime() + WINDOW_MS);

			expect(await auth.countEarlyIntentionalSave({ userId, at: registeredAt })).toMatchObject({ inWindow: true, count: 1 });
			expect(await auth.countEarlyIntentionalSave({ userId, at: edge })).toEqual({
				inWindow: true,
				count: 2,
				registeredAt: registeredAt.toISOString(),
				signupOAuthClientId: OAuthClientIdSchema.parse("hutch-firefox-extension"),
			});
		});

		it("does not count a save past the window", async () => {
			const { auth, userId, registeredAt } = await registeredUser();
			const late = new Date(registeredAt.getTime() + WINDOW_MS + 1);

			expect(await auth.countEarlyIntentionalSave({ userId, at: late })).toEqual({ inWindow: false });
			expect(await auth.countEarlyIntentionalSave({ userId, at: registeredAt })).toMatchObject({ count: 1 });
		});

		it("reports an unknown user as out of the window", async () => {
			const auth = makeAuth();

			expect(await auth.countEarlyIntentionalSave({ userId: UserIdSchema.parse("nobody"), at: new Date() })).toEqual({
				inWindow: false,
			});
		});
	});

	describe("createUserWithPasswordHash", () => {
		it("creates a user from a precomputed hash", async () => {
			const auth = makeAuth();
			const passwordHash = await hashPassword("password123");

			const result = await auth.createUserWithPasswordHash({ email: "hashed@example.com", passwordHash, attribution: undefined, signupOAuthClientId: null });

			expect(result.ok).toBe(true);
			const verified = await auth.verifyCredentials({ email: "hashed@example.com", password: "password123" });
			expect(verified.ok).toBe(true);
		});

		it("rejects a duplicate Gmail mailbox", async () => {
			const auth = makeAuth();
			const passwordHash = await hashPassword("password123");
			await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });

			const result = await auth.createUserWithPasswordHash({ email: "johndoe@gmail.com", passwordHash, attribution: undefined, signupOAuthClientId: null });

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});
	});

	describe("deleteUser", () => {
		it("frees a non-Gmail address for reuse", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "temp@example.com", password: "password123" });
			await auth.deleteUser("temp@example.com");

			const result = await auth.createUser({ email: "temp@example.com", password: "password456" });

			expect(result.ok).toBe(true);
		});

		it("releases the Gmail claim so the mailbox can be recreated", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });
			await auth.deleteUser("john.doe@gmail.com");

			const result = await auth.createUser({ email: "johndoe@gmail.com", password: "password456" });

			expect(result.ok).toBe(true);
		});
	});

	describe("closeUserAccount", () => {
		it("removes the user row and releases the Gmail claim", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "john.doe@gmail.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.closeUserAccount(created.userId);

			expect(await auth.findUserById(created.userId)).toBeNull();
			// The released claim lets a dotted spelling of the same mailbox register again.
			const recreated = await auth.createUser({ email: "johndoe@gmail.com", password: "password456" });
			expect(recreated.ok).toBe(true);
		});

		it("removes a non-Gmail user row without touching any claim", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "temp@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.closeUserAccount(created.userId);

			expect(await auth.findUserById(created.userId)).toBeNull();
			const recreated = await auth.createUser({ email: "temp@example.com", password: "password456" });
			expect(recreated.ok).toBe(true);
		});

		it("is a no-op for an unknown userId, leaving existing users intact", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "keep@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.closeUserAccount(UserIdSchema.parse("nobody"));

			expect(await auth.findUserById(created.userId)).not.toBeNull();
		});
	});

	describe("markAccountDeleted", () => {
		it("refuses the password and hides the row once deletion is in flight, while keeping the identity reserved", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "gone@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });

			expect(await auth.verifyCredentials({ email: "gone@example.com", password: "password123" })).toEqual({
				ok: false,
				reason: "invalid-credentials",
			});
			expect(await auth.findUserByEmail("gone@example.com")).toBeNull();
			// The row stays reserved until the async scrub removes it, so a re-signup
			// on the same address is refused rather than resurrecting the account.
			expect(await auth.userExistsByEmail("gone@example.com")).toBe(true);
			const resignup = await auth.createUser({ email: "gone@example.com", password: "password456" });
			expect(resignup).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("keeps the first marker timestamp on a repeat and is a no-op for an unknown userId", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "keep@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });
			await auth.markAccountDeleted({ userId: created.userId, at: "2027-01-01T00:00:00.000Z" });
			await auth.markAccountDeleted({ userId: UserIdSchema.parse("nobody"), at: "2026-08-31T00:00:00.000Z" });

			// The unknown-id call left the real account exactly as the first mark set it.
			expect(await auth.verifyCredentials({ email: "keep@example.com", password: "password123" })).toEqual({
				ok: false,
				reason: "invalid-credentials",
			});
		});
	});

	describe("markAgeLocked and clearAgeLock", () => {
		it("marks new sessions locked and keeps the first lock time", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "young@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.markAgeLocked({ userId: created.userId, at: "2026-11-20T00:00:00.000Z" });
			await auth.markAgeLocked({ userId: created.userId, at: "2026-12-01T00:00:00.000Z" });
			const sessionId = await auth.createSession({ userId: created.userId, emailVerified: false, oauthGrantId: undefined });

			expect((await auth.findUserById(created.userId))?.ageLockedAt).toBe("2026-11-20T00:00:00.000Z");
			expect((await auth.getSessionUserId(sessionId))?.ageLocked).toBe(true);
		});

		it("refuses to lock an unknown user", async () => {
			const auth = makeAuth();

			await expect(
				auth.markAgeLocked({ userId: UserIdSchema.parse("nobody"), at: "2026-11-20T00:00:00.000Z" }),
			).rejects.toThrow("markAgeLocked: no user nobody");
		});

		it("unlocks a locked account once, and leaves a deleted one locked", async () => {
			const auth = makeAuth();
			const kept = await auth.createUser({ email: "kept@example.com", password: "password123" });
			const gone = await auth.createUser({ email: "gone@example.com", password: "password123" });
			assert(kept.ok && gone.ok, "User creation failed");
			await auth.markAgeLocked({ userId: kept.userId, at: "2026-11-20T00:00:00.000Z" });
			await auth.markAgeLocked({ userId: gone.userId, at: "2026-11-20T00:00:00.000Z" });
			await auth.markAccountDeleted({ userId: gone.userId, at: "2026-11-21T00:00:00.000Z" });

			expect(await auth.clearAgeLock(kept.userId)).toBe("unlocked");
			expect(await auth.clearAgeLock(kept.userId)).toBe("not-locked");
			expect(await auth.clearAgeLock(gone.userId)).toBe("not-locked");
			const sessionId = await auth.createSession({ userId: kept.userId, emailVerified: false, oauthGrantId: undefined });
			expect((await auth.getSessionUserId(sessionId))?.ageLocked).toBe(false);
		});
	});

	describe("findExportRecipient and markExportDelivered", () => {
		it("returns the address with no deletedAt and no marker before a first delivery", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			expect(await auth.findExportRecipient(created.userId)).toEqual({
				email: "reader@example.com",
				deletedAt: undefined,
				exportDeliveredRequestedAt: undefined,
			});
		});

		it("carries the reader's stored language", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123", locale: "en-AU" });
			assert(created.ok, "User creation failed");

			expect((await auth.findExportRecipient(created.userId))?.locale).toBe("en-AU");
		});

		it("returns null for an unknown userId", async () => {
			const auth = makeAuth();

			expect(await auth.findExportRecipient(UserIdSchema.parse("nobody"))).toBeNull();
		});

		it("returns deletedAt once the account is marked deleted", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });

			expect(await auth.findExportRecipient(created.userId)).toEqual({
				email: "reader@example.com",
				deletedAt: "2026-08-31T00:00:00.000Z",
				exportDeliveredRequestedAt: undefined,
			});
		});

		it("moves the marker forward only to a newer request", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const mark = (requestedAt: string) =>
				auth.markExportDelivered({ userId: created.userId, email: "reader@example.com", requestedAt });

			await mark("2026-08-30T00:00:00.000Z");
			await mark("2026-08-31T00:00:00.000Z");
			await mark("2026-08-29T00:00:00.000Z");

			expect(await auth.findExportRecipient(created.userId)).toEqual({
				email: "reader@example.com",
				deletedAt: undefined,
				exportDeliveredRequestedAt: "2026-08-31T00:00:00.000Z",
			});
		});

		it("leaves a row owned by another userId and a missing row untouched", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.markExportDelivered({
				userId: UserIdSchema.parse("someone-else"),
				email: "reader@example.com",
				requestedAt: "2026-08-31T00:00:00.000Z",
			});
			await auth.markExportDelivered({
				userId: created.userId,
				email: "gone@example.com",
				requestedAt: "2026-08-31T00:00:00.000Z",
			});

			expect(await auth.findExportRecipient(created.userId)).toEqual({
				email: "reader@example.com",
				deletedAt: undefined,
				exportDeliveredRequestedAt: undefined,
			});
		});
	});


	it("records only the latest export failure on a live account", async () => {
		const auth = makeAuth();
		const gone = await auth.createUser({ email: "gone@example.com", password: "password123" });
		const reader = await auth.createUser({ email: "reader@example.com", password: "password123" });
		assert(gone.ok && reader.ok, "User creation failed");
		const latest = "2026-09-04T00:00:00.000Z";
		await auth.markAccountDeleted({ userId: gone.userId, at: "2026-08-29T00:00:00.000Z" });
		await auth.markExportFailed({ userId: gone.userId, requestedAt: latest });
		await auth.markExportDelivered({ userId: reader.userId, email: "reader@example.com", requestedAt: "2026-08-31T00:00:00.000Z" });
		await auth.markExportFailed({ userId: reader.userId, requestedAt: "2026-08-30T00:00:00.000Z" });
		expect((await auth.findExportRecipient(reader.userId))?.exportFailedRequestedAt).toBeUndefined();
		await auth.markExportFailed({ userId: reader.userId, requestedAt: latest });
		await auth.markExportFailed({ userId: reader.userId, requestedAt: "2026-09-02T00:00:00.000Z" });
		expect((await auth.findExportRecipient(reader.userId))?.exportFailedRequestedAt).toBe(latest);
		expect((await auth.findExportRecipient(gone.userId))?.exportFailedRequestedAt).toBeUndefined();
	});

	describe("verifyCredentials", () => {
		it("should verify correct password", async () => {
			const auth = makeAuth();
			const createResult = await auth.createUser({ email: "test@example.com", password: "password123" });
			if (!createResult.ok) throw new Error("User creation failed");

			const result = await auth.verifyCredentials({ email: "test@example.com", password: "password123" });

			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.userId).toBe(createResult.userId);
			}
		});

		it("should reject wrong password", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });

			const result = await auth.verifyCredentials({ email: "test@example.com", password: "wrongpassword" });

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
		});

		it("should reject nonexistent email", async () => {
			const auth = makeAuth();

			const result = await auth.verifyCredentials({ email: "noone@example.com", password: "password123" });

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
		});

		it("runs the password check for a nonexistent email, so it takes as long as a wrong password", async () => {
			const checks: { password: string; stored: string | undefined }[] = [];
			const auth = initInMemoryAuth({
				hashPassword,
				verifyPassword: async (password, stored) => {
					checks.push({ password, stored });
					return false;
				},
				now: () => new Date(),
			});

			await auth.verifyCredentials({ email: "noone@example.com", password: "password123" });

			expect(checks).toEqual([{ password: "password123", stored: undefined }]);
		});

		it("runs the password check against no stored hash for a deleted account", async () => {
			const checks: { password: string; stored: string | undefined }[] = [];
			const auth = initInMemoryAuth({
				hashPassword,
				verifyPassword: async (password, stored) => {
					checks.push({ password, stored });
					return true;
				},
				now: () => new Date(),
			});
			const created = await auth.createUser({ email: "gone@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });

			const result = await auth.verifyCredentials({ email: "gone@example.com", password: "password123" });

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
			expect(checks).toEqual([{ password: "password123", stored: undefined }]);
		});

		it("should not match plus alias against base email", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "user@example.com", password: "password123" });

			const result = await auth.verifyCredentials({ email: "user+tag@example.com", password: "password123" });

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
		});

		it("should verify with case-insensitive email", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });

			const result = await auth.verifyCredentials({ email: "TEST@Example.COM", password: "password123" });

			expect(result.ok).toBe(true);
		});
	});

	describe("markEmailVerified", () => {
		it("should mark user email as verified", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "user@example.com", password: "password123" });

			await auth.markEmailVerified("user@example.com");
			const result = await auth.verifyCredentials({ email: "user@example.com", password: "password123" });

			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.emailVerified).toBe(true);
			}
		});

		it("should handle case-insensitive email lookup", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "user@example.com", password: "password123" });

			await auth.markEmailVerified("User@Example.COM");
			const result = await auth.verifyCredentials({ email: "user@example.com", password: "password123" });

			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.emailVerified).toBe(true);
			}
		});
	});

	describe("markSessionEmailVerified", () => {
		it("should mark session emailVerified flag to true", async () => {
			const auth = makeAuth();
			const userId = "user-456" as UserId;
			const sessionId = await auth.createSession({ userId, emailVerified: false });

			await auth.markSessionEmailVerified(sessionId);
			const session = await auth.getSessionUserId(sessionId);

			expect(session).toEqual({ userId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
		});

		it("should be a no-op for unknown sessions", async () => {
			const auth = makeAuth();

			await auth.markSessionEmailVerified("nonexistent-session");
		});
	});

	describe("session readlist filter", () => {
		const userId = UserIdSchema.parse("user-filter");

		it("remembers the filter set on a session", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });

			await auth.setSessionReadlistFilter({ sessionId, filter: { time: ["5-10"], saved: ["week"] } });

			expect(await auth.findSessionReadlistFilter(sessionId)).toEqual({ time: ["5-10"], saved: ["week"] });
		});

		it("forgets the filter when it is set to no chips", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });
			await auth.setSessionReadlistFilter({ sessionId, filter: { time: ["5-10"], saved: [] } });

			await auth.setSessionReadlistFilter({ sessionId, filter: { time: [], saved: [] } });

			expect(await auth.findSessionReadlistFilter(sessionId)).toBe(undefined);
		});

		it("starts every new session without a filter", async () => {
			const auth = makeAuth();
			const first = await auth.createSession({ userId, emailVerified: true });
			await auth.setSessionReadlistFilter({ sessionId: first, filter: { time: ["5-10"], saved: [] } });

			const second = await auth.createSession({ userId, emailVerified: true });

			expect(await auth.findSessionReadlistFilter(second)).toBe(undefined);
		});

		it("ignores a filter set on a session that no longer exists", async () => {
			const auth = makeAuth();

			await auth.setSessionReadlistFilter({ sessionId: "gone", filter: { time: ["5-10"], saved: [] } });

			expect(await auth.findSessionReadlistFilter("gone")).toBe(undefined);
		});
	});

	describe("session admin MFA mark", () => {
		const userId = UserIdSchema.parse("user-admin");
		const email = "ops@readplace.com";

		async function adminAuth() {
			const auth = makeAuth();
			await auth.createUser({ email, password: "password123" });
			return auth;
		}

		it("reads back the time the session passed the challenge", async () => {
			const auth = await adminAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });

			const outcome = await auth.markSessionAdminMfaVerified({ sessionId, at: 1_800_000_000, email, totpStep: 10 });

			expect(outcome).toEqual({ kind: "verified" });
			expect(await auth.findSessionAdminMfaVerifiedAt(sessionId)).toBe(1_800_000_000);
		});

		it("starts every new session without the mark", async () => {
			const auth = await adminAuth();
			const first = await auth.createSession({ userId, emailVerified: true });
			await auth.markSessionAdminMfaVerified({ sessionId: first, at: 1_800_000_000, email, totpStep: 10 });

			const second = await auth.createSession({ userId, emailVerified: true });

			expect(await auth.findSessionAdminMfaVerifiedAt(second)).toBe(undefined);
		});

		it("keeps the mark when the session is renewed", async () => {
			const auth = await adminAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });
			await auth.markSessionAdminMfaVerified({ sessionId, at: 1_800_000_000, email, totpStep: 10 });

			expect(await auth.renewSession({ sessionId })).toBe("renewed");

			expect(await auth.findSessionAdminMfaVerifiedAt(sessionId)).toBe(1_800_000_000);
		});

		it("writes nothing for a session that no longer exists", async () => {
			const auth = await adminAuth();

			await auth.markSessionAdminMfaVerified({ sessionId: "gone", at: 1_800_000_000, email, totpStep: 10 });

			expect(await auth.findSessionAdminMfaVerifiedAt("gone")).toBe(undefined);
		});

		it("refuses a step the admin already used, or an older one, and leaves the session unmarked", async () => {
			const auth = await adminAuth();
			const first = await auth.createSession({ userId, emailVerified: true });
			await auth.markSessionAdminMfaVerified({ sessionId: first, at: 1_800_000_000, email, totpStep: 10 });
			const second = await auth.createSession({ userId, emailVerified: true });

			const same = await auth.markSessionAdminMfaVerified({ sessionId: second, at: 1_800_000_001, email, totpStep: 10 });
			const older = await auth.markSessionAdminMfaVerified({ sessionId: second, at: 1_800_000_001, email, totpStep: 9 });

			expect([same, older]).toEqual([{ kind: "code-already-used" }, { kind: "code-already-used" }]);
			expect(await auth.findSessionAdminMfaVerifiedAt(second)).toBe(undefined);
		});

		it("accepts a newer step, and keeps each admin's steps apart", async () => {
			const auth = await adminAuth();
			await auth.createUser({ email: "second@readplace.com", password: "password123" });
			const sessionId = await auth.createSession({ userId, emailVerified: true });
			await auth.markSessionAdminMfaVerified({ sessionId, at: 1_800_000_000, email, totpStep: 10 });

			const newer = await auth.markSessionAdminMfaVerified({ sessionId, at: 1_800_000_030, email, totpStep: 11 });
			const otherAdmin = await auth.markSessionAdminMfaVerified({
				sessionId,
				at: 1_800_000_030,
				email: "Second@Readplace.com",
				totpStep: 10,
			});

			expect([newer, otherAdmin]).toEqual([{ kind: "verified" }, { kind: "verified" }]);
		});

		it("refuses an address with no account", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });

			const outcome = await auth.markSessionAdminMfaVerified({ sessionId, at: 1_800_000_000, email, totpStep: 10 });

			expect(outcome).toEqual({ kind: "code-already-used" });
		});
	});

	describe("session OAuth grant", () => {
		const userId = UserIdSchema.parse("user-grant");
		const iosGrant = OAuthGrantIdSchema.parse("grant-ios");
		const extensionGrant = OAuthGrantIdSchema.parse("grant-extension");

		it("remembers the grant that minted a session", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true, oauthGrantId: iosGrant });

			expect(await auth.findSessionOAuthGrant(sessionId)).toBe(iosGrant);
		});

		it("starts a session minted by a login without a grant", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true });

			expect(await auth.findSessionOAuthGrant(sessionId)).toBe(undefined);
		});

		it("rebinds a renewed session to the grant that renewed it", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true, oauthGrantId: iosGrant });

			expect(await auth.renewSession({ sessionId, oauthGrantId: extensionGrant })).toBe("renewed");

			expect(await auth.findSessionOAuthGrant(sessionId)).toBe(extensionGrant);
		});

		it("keeps the binding when a renewal carries no grant", async () => {
			const auth = makeAuth();
			const sessionId = await auth.createSession({ userId, emailVerified: true, oauthGrantId: iosGrant });

			expect(await auth.renewSession({ sessionId })).toBe("renewed");

			expect(await auth.findSessionOAuthGrant(sessionId)).toBe(iosGrant);
		});

		it("reads no grant for a session that no longer exists", async () => {
			const auth = makeAuth();

			expect(await auth.findSessionOAuthGrant("gone")).toBe(undefined);
		});
	});

	describe("destroyOAuthGrantSessions", () => {
		const userId = UserIdSchema.parse("user-grant");
		const otherUserId = UserIdSchema.parse("user-other");
		const iosGrant = OAuthGrantIdSchema.parse("grant-ios");
		const otherPhoneGrant = OAuthGrantIdSchema.parse("grant-other-phone");
		const extensionGrant = OAuthGrantIdSchema.parse("grant-extension");

		it("destroys only the user's sessions minted with or renewed onto the grant", async () => {
			const auth = makeAuth();
			const minted = await auth.createSession({ userId, emailVerified: true, oauthGrantId: iosGrant });
			const renewedOnto = await auth.createSession({ userId, emailVerified: true });
			expect(await auth.renewSession({ sessionId: renewedOnto, oauthGrantId: iosGrant })).toBe("renewed");
			const webLogin = await auth.createSession({ userId, emailVerified: true });
			const otherPhone = await auth.createSession({ userId, emailVerified: true, oauthGrantId: otherPhoneGrant });
			const reboundAway = await auth.createSession({ userId, emailVerified: true, oauthGrantId: iosGrant });
			expect(await auth.renewSession({ sessionId: reboundAway, oauthGrantId: extensionGrant })).toBe("renewed");
			const otherUser = await auth.createSession({ userId: otherUserId, emailVerified: true, oauthGrantId: iosGrant });

			await auth.destroyOAuthGrantSessions({ userId, oauthGrantId: iosGrant });

			expect(await auth.getSessionUserId(minted)).toBe(null);
			expect(await auth.getSessionUserId(renewedOnto)).toBe(null);
			expect(await auth.getSessionUserId(webLogin)).toEqual({ userId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
			expect(await auth.getSessionUserId(otherPhone)).toEqual({ userId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
			expect(await auth.getSessionUserId(reboundAway)).toEqual({ userId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
			expect(await auth.getSessionUserId(otherUser)).toEqual({ userId: otherUserId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
		});
	});

	describe("findUserByEmail", () => {
		it("should return null for unknown email", async () => {
			const auth = makeAuth();

			const result = await auth.findUserByEmail("noone@example.com");

			expect(result).toBeNull();
		});

		it("should return userId and unverified flag after createUser", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const result = await auth.findUserByEmail("test@example.com");

			expect(result).toEqual({
				userId: created.userId,
				emailVerified: false,
				registeredAt: expect.any(String),
			});
		});

		it("should reflect markEmailVerified", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });
			await auth.markEmailVerified("test@example.com");

			const result = await auth.findUserByEmail("test@example.com");

			expect(result?.emailVerified).toBe(true);
		});

		it("should handle case-insensitive email lookup", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "user@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const result = await auth.findUserByEmail("USER@Example.COM");

			expect(result).toEqual({
				userId: created.userId,
				emailVerified: false,
				registeredAt: expect.any(String),
			});
		});

		it("should record registeredAt as an ISO 8601 UTC timestamp captured at user creation", async () => {
			const auth = makeAuth();
			const before = Date.now();
			await auth.createUser({ email: "test@example.com", password: "password123" });
			const after = Date.now();

			const result = await auth.findUserByEmail("test@example.com");
			assert(result?.registeredAt, "registeredAt must be set");
			expect(result.registeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

			const ts = new Date(result.registeredAt).getTime();
			expect(ts).toBeGreaterThanOrEqual(before);
			expect(ts).toBeLessThanOrEqual(after);
		});

		it("should record registeredAt for Google users too", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("google-user-rt");
			const before = Date.now();
			await auth.createGoogleUser({ email: "google@example.com", userId, signupOAuthClientId: null });
			const after = Date.now();

			const result = await auth.findUserByEmail("google@example.com");
			assert(result?.registeredAt, "registeredAt must be set");
			expect(result.registeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

			const ts = new Date(result.registeredAt).getTime();
			expect(ts).toBeGreaterThanOrEqual(before);
			expect(ts).toBeLessThanOrEqual(after);
		});
	});

	describe("backdateRegistration", () => {
		it("should move the user's registeredAt to the given time", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.backdateRegistration({ userId: created.userId, registeredAt: "2020-01-01T00:00:00.000Z" });

			expect((await auth.findUserById(created.userId))?.registeredAt).toBe("2020-01-01T00:00:00.000Z");
		});

		it("should refuse an unknown userId", async () => {
			const auth = makeAuth();

			await expect(
				auth.backdateRegistration({ userId: UserIdSchema.parse("nobody"), registeredAt: "2020-01-01T00:00:00.000Z" }),
			).rejects.toThrow("Cannot backdate registration: no user found for nobody");
		});
	});

	describe("findUserById", () => {
		it("should return null for an unknown userId", async () => {
			const auth = makeAuth();

			const result = await auth.findUserById(UserIdSchema.parse("nobody"));

			expect(result).toBeNull();
		});

		it("should return the verification flag and registeredAt for an unverified user", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const result = await auth.findUserById(created.userId);

			expect(result).toEqual({
				userId: created.userId,
				email: "test@example.com",
				emailVerified: false,
				registeredAt: expect.any(String),
				signupOAuthClientId: null,
				earlyIntentionalSaves: 0,
			});
		});

		it("should carry the crossing instant, the dismissal instant and the early save count", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const at = new Date("2026-12-08T10:00:00.000Z");
			await auth.countEarlyIntentionalSave({ userId: created.userId, at: new Date() });
			await auth.markActivationThresholdReached({ userId: created.userId, at });
			await auth.setKeepOfferDismissed({
				userId: created.userId,
				dismissedAt: new Date("2026-12-09T10:00:00.000Z"),
			});

			const result = await auth.findUserById(created.userId);

			expect(result).toMatchObject({
				activationThresholdReachedAt: "2026-12-08T10:00:00.000Z",
				keepOfferDismissedAt: "2026-12-09T10:00:00.000Z",
				earlyIntentionalSaves: 1,
			});
		});

		it("should leave every account alone when the keep-offer setters name an unknown user", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const nobody = UserIdSchema.parse("nobody");
			const at = new Date("2026-12-08T10:00:00.000Z");

			await auth.markActivationThresholdReached({ userId: nobody, at });
			await auth.setKeepOfferDismissed({ userId: nobody, dismissedAt: at });

			expect(await auth.findUserById(created.userId)).toMatchObject({
				activationThresholdReachedAt: undefined,
				keepOfferDismissedAt: undefined,
			});
		});

		it("should reflect markEmailVerified", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.markEmailVerified("test@example.com");

			const result = await auth.findUserById(created.userId);

			expect(result?.emailVerified).toBe(true);
		});

		it("should carry the display name the reader set", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.setUserDisplayName({ userId: created.userId, displayName: DisplayNameSchema.parse("James Davis") });

			const result = await auth.findUserById(created.userId);

			expect(result?.displayName).toBe("James Davis");
		});
	});

	describe("findUserPasswordStatus", () => {
		it("returns null for an unknown userId", async () => {
			const auth = makeAuth();

			const status = await auth.findUserPasswordStatus(UserIdSchema.parse("nobody"));

			expect(status).toBeNull();
		});

		it("records the password as changed at the instant a password account registered", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const user = await auth.findUserById(created.userId);
			assert(user?.registeredAt, "registeredAt must be set");

			const status = await auth.findUserPasswordStatus(created.userId);

			expect(status).toEqual({ kind: "set", updatedAt: user.registeredAt });
		});

		it("records the password as changed at registration for an account created from a precomputed hash", async () => {
			const auth = makeAuth();
			const created = await auth.createUserWithPasswordHash({
				email: "test@example.com",
				passwordHash: await hashPassword("password123"),
				attribution: undefined,
				signupOAuthClientId: null,
			});
			assert(created.ok, "User creation failed");
			const user = await auth.findUserById(created.userId);
			assert(user?.registeredAt, "registeredAt must be set");

			const status = await auth.findUserPasswordStatus(created.userId);

			expect(status).toEqual({ kind: "set", updatedAt: user.registeredAt });
		});

		it("reports no password for an account that signs in with Google", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("google-user-123");
			await auth.createGoogleUser({ email: "google@example.com", userId, signupOAuthClientId: null });

			const status = await auth.findUserPasswordStatus(userId);

			expect(status).toEqual({ kind: "not-set" });
		});

		it("reports the instant the password was last updated", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "test@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.updatePassword({
				email: "test@example.com",
				password: "a-new-password",
				updatedAt: "2026-10-15T08:00:00.000Z",
			});

			expect(await auth.findUserPasswordStatus(created.userId)).toEqual({
				kind: "set",
				updatedAt: "2026-10-15T08:00:00.000Z",
			});
			expect(await auth.verifyCredentials({ email: "test@example.com", password: "a-new-password" })).toEqual({
				ok: true,
				userId: created.userId,
				emailVerified: false,
			});
		});
	});

	describe("createGoogleUser", () => {
		it("should create a user without a password and verified email", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("google-user-123");

			const result = await auth.createGoogleUser({ email: "google@example.com", userId, signupOAuthClientId: null });

			expect(result).toEqual({ ok: true, userId });
			const lookup = await auth.findUserByEmail("google@example.com");
			expect(lookup).toEqual({
				userId,
				emailVerified: true,
				registeredAt: expect.any(String),
			});
		});

		it("should reject duplicate email", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });

			const result = await auth.createGoogleUser({
				email: "test@example.com",
				userId: UserIdSchema.parse("other-id"),
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should normalize email case", async () => {
			const auth = makeAuth();
			await auth.createGoogleUser({
				email: "Google@Example.COM",
				userId: UserIdSchema.parse("google-user-1"),
				signupOAuthClientId: null,
			});

			const result = await auth.createGoogleUser({
				email: "google@example.com",
				userId: UserIdSchema.parse("google-user-2"),
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should produce a user that cannot log in with any password", async () => {
			const auth = makeAuth();
			await auth.createGoogleUser({
				email: "google-only@example.com",
				userId: UserIdSchema.parse("google-user-only"),
				signupOAuthClientId: null,
			});

			const result = await auth.verifyCredentials({
				email: "google-only@example.com",
				password: "any-password",
			});

			expect(result).toEqual({ ok: false, reason: "invalid-credentials" });
		});
	});

	describe("signupOAuthClientId", () => {
		const clientId = OAuthClientIdSchema.parse("ios-app");

		it("stores the client a hashed-password signup came through", async () => {
			const auth = makeAuth();
			const created = await auth.createUserWithPasswordHash({
				email: "hashed-client@example.com",
				passwordHash: "hashed",
				attribution: undefined,
				signupOAuthClientId: clientId,
			});
			assert(created.ok, "User creation failed");

			const user = await auth.findUserById(created.userId);
			assert(user, "user must be returned");
			expect(user.signupOAuthClientId).toBe("ios-app");
		});

		it("stores the client a Google signup came through", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("google-client");
			await auth.createGoogleUser({ email: "google-client@example.com", userId, signupOAuthClientId: clientId });

			const user = await auth.findUserById(userId);
			assert(user, "user must be returned");
			expect(user.signupOAuthClientId).toBe("ios-app");
		});

		it("stores the client an Apple signup came through", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("apple-client");
			await auth.createAppleUser({
				email: "apple-client@example.com",
				userId,
				appleRefreshToken: "apple-refresh-123",
				signupOAuthClientId: clientId,
			});

			const user = await auth.findUserById(userId);
			assert(user, "user must be returned");
			expect(user.signupOAuthClientId).toBe("ios-app");
		});

		it("holds no client for a user made through createUser", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "plain@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const user = await auth.findUserById(created.userId);
			assert(user, "user must be returned");
			expect(user.signupOAuthClientId).toBeNull();
		});
	});

	describe("createAppleUser", () => {
		it("should create a user without a password and verified email", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("apple-user-123");

			const result = await auth.createAppleUser({
				email: "apple@example.com",
				userId,
				appleRefreshToken: "apple-refresh-123",
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: true, userId });
			const lookup = await auth.findUserByEmail("apple@example.com");
			expect(lookup).toEqual({
				userId,
				emailVerified: true,
				registeredAt: expect.any(String),
			});
		});

		it("should reject duplicate email", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "test@example.com", password: "password123" });

			const result = await auth.createAppleUser({
				email: "test@example.com",
				userId: UserIdSchema.parse("other-id"),
				appleRefreshToken: "apple-refresh-dup",
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});

		it("should normalize email case", async () => {
			const auth = makeAuth();
			await auth.createAppleUser({
				email: "Apple@Example.COM",
				userId: UserIdSchema.parse("apple-user-1"),
				appleRefreshToken: "apple-refresh-1",
				signupOAuthClientId: null,
			});

			const result = await auth.createAppleUser({
				email: "apple@example.com",
				userId: UserIdSchema.parse("apple-user-2"),
				appleRefreshToken: "apple-refresh-2",
				signupOAuthClientId: null,
			});

			expect(result).toEqual({ ok: false, reason: "email-already-exists" });
		});
	});

	describe("Apple refresh token storage", () => {
		it("stores the token at Apple signup and resolves it by userId", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("apple-user-123");
			await auth.createAppleUser({
				email: "apple@example.com",
				userId,
				appleRefreshToken: "apple-refresh-123",
				signupOAuthClientId: null,
			});

			expect(await auth.findAppleRefreshTokenByUserId(userId)).toBe("apple-refresh-123");
		});

		it("returns null for users who never signed in with Apple", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "password@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			expect(await auth.findAppleRefreshTokenByUserId(created.userId)).toBe(null);
		});

		it("returns null for an unknown userId", async () => {
			const auth = makeAuth();

			expect(await auth.findAppleRefreshTokenByUserId(UserIdSchema.parse("ghost"))).toBe(null);
		});

		it("saveAppleRefreshToken overwrites the stored token for an existing user", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("apple-user-123");
			await auth.createAppleUser({
				email: "apple@example.com",
				userId,
				appleRefreshToken: "apple-refresh-old",
				signupOAuthClientId: null,
			});

			await auth.saveAppleRefreshToken({
				email: "Apple@Example.com",
				appleRefreshToken: "apple-refresh-new",
			});

			expect(await auth.findAppleRefreshTokenByUserId(userId)).toBe("apple-refresh-new");
		});

		it("saveAppleRefreshToken rejects for an unknown email, mirroring the conditional Dynamo update", async () => {
			const auth = makeAuth();

			await expect(
				auth.saveAppleRefreshToken({
					email: "ghost@example.com",
					appleRefreshToken: "apple-refresh-x",
				}),
			).rejects.toThrow(/no user found/);
		});
	});

	describe("findUserContactByUserId", () => {
		it("returns email and unverified flag for a known userId", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "contact@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const contact = await auth.findUserContactByUserId(created.userId);

			expect(contact).toEqual({
				email: "contact@example.com",
				emailVerified: false,
				registeredAt: expect.any(String),
				earlyIntentionalSaves: 0,
			});
		});

		it("reports emailVerified=true for Google users", async () => {
			const auth = makeAuth();
			const userId = UserIdSchema.parse("google-contact");
			await auth.createGoogleUser({ email: "g@example.com", userId, signupOAuthClientId: null });

			const contact = await auth.findUserContactByUserId(userId);

			expect(contact).toEqual({
				email: "g@example.com",
				emailVerified: true,
				registeredAt: expect.any(String),
				earlyIntentionalSaves: 0,
			});
		});

		it("returns null for an unknown userId", async () => {
			const auth = makeAuth();

			const contact = await auth.findUserContactByUserId("nobody" as UserId);

			expect(contact).toBeNull();
		});

		it("reports no queue digest opt-out for a user who never opted out", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "contact@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const contact = await auth.findUserContactByUserId(created.userId);

			expect(contact).toStrictEqual({
				email: "contact@example.com",
				emailVerified: false,
				queueDigestOptOutAt: undefined,
				registeredAt: expect.any(String),
				earlyIntentionalSaves: 0,
				deletedAt: undefined,
				locale: undefined,
				systemLocale: undefined,
				mainlandChinaSeenAt: undefined,
			});
		});

		it("carries the reader's stored language", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "aussie@example.com", password: "password123", locale: "en-AU" });
			assert(created.ok, "User creation failed");

			const contact = await auth.findUserContactByUserId(created.userId);

			expect(contact?.locale).toBe("en-AU");
		});

		it("carries the signup instant and the early intentional save count", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "counted@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const before = await auth.findUserContactByUserId(created.userId);
			assert(before?.registeredAt, "createUser stamps registeredAt");

			await auth.countEarlyIntentionalSave({ userId: created.userId, at: new Date(before.registeredAt) });
			await auth.countEarlyIntentionalSave({ userId: created.userId, at: new Date(before.registeredAt) });

			const contact = await auth.findUserContactByUserId(created.userId);
			assert.equal(contact?.earlyIntentionalSaves, 2);
			assert.equal(contact?.registeredAt, before.registeredAt);
		});
	});

	describe("setUserDisplayName", () => {
		it("clears the display name when it is set to undefined", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.setUserDisplayName({ userId: created.userId, displayName: DisplayNameSchema.parse("James Davis") });

			await auth.setUserDisplayName({ userId: created.userId, displayName: undefined });

			const user = await auth.findUserById(created.userId);
			expect(user).toStrictEqual({
				userId: created.userId,
				email: "reader@example.com",
				emailVerified: false,
				registeredAt: expect.any(String),
				appearance: undefined,
				textSize: undefined,
				locale: undefined,
				displayName: undefined,
				deletedAt: undefined,
				signupOAuthClientId: null,
				activationThresholdReachedAt: undefined,
				keepOfferDismissedAt: undefined,
				ageLockedAt: undefined,
				kindleAddress: undefined,
				earlyIntentionalSaves: 0,
			});
		});

		it("is a no-op for an unknown userId, leaving existing users intact", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.setUserDisplayName({
				userId: UserIdSchema.parse("nobody"),
				displayName: DisplayNameSchema.parse("James Davis"),
			});

			const user = await auth.findUserById(created.userId);
			expect(user).toStrictEqual({
				userId: created.userId,
				email: "reader@example.com",
				emailVerified: false,
				registeredAt: expect.any(String),
				appearance: undefined,
				textSize: undefined,
				locale: undefined,
				displayName: undefined,
				deletedAt: undefined,
				signupOAuthClientId: null,
				activationThresholdReachedAt: undefined,
				keepOfferDismissedAt: undefined,
				ageLockedAt: undefined,
				kindleAddress: undefined,
				earlyIntentionalSaves: 0,
			});
		});
	});

	describe("setUserTextSize", () => {
		it("stores the size on that reader alone, and does nothing for an unknown user", async () => {
			const auth = makeAuth();
			const reader = await auth.createUser({ email: "reader@example.com", password: "password123" });
			const other = await auth.createUser({ email: "other@example.com", password: "password123" });
			assert(reader.ok && other.ok, "User creation failed");

			await auth.setUserTextSize({ userId: other.userId, textSize: "large" });
			await auth.setUserTextSize({ userId: UserIdSchema.parse("nobody"), textSize: "largest" });

			expect((await auth.findUserById(reader.userId))?.textSize).toBe(undefined);
			expect((await auth.findUserById(other.userId))?.textSize).toBe("large");
		});
	});

	describe("setKindleAddress", () => {
		it("stores the address where both the account page and the data export read it, and removes it", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			const kindleAddress = KindleAddressSchema.parse("reader@kindle.com");

			await auth.setKindleAddress({ userId: created.userId, kindleAddress });

			expect((await auth.findUserById(created.userId))?.kindleAddress).toBe("reader@kindle.com");
			expect((await auth.findExportRecipient(created.userId))?.kindleAddress).toBe("reader@kindle.com");

			await auth.setKindleAddress({ userId: created.userId, kindleAddress: undefined });

			expect((await auth.findUserById(created.userId))?.kindleAddress).toBeUndefined();
		});

		it("is a no-op for an unknown userId", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.setKindleAddress({
				userId: UserIdSchema.parse("nobody"),
				kindleAddress: KindleAddressSchema.parse("reader@kindle.com"),
			});

			expect((await auth.findUserById(created.userId))?.kindleAddress).toBeUndefined();
		});
	});

	describe("setQueueDigestOptOut", () => {
		it("records the opt-out instant on the user's contact", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.setQueueDigestOptOut({
				userId: created.userId,
				optedOutAt: "2026-09-30T10:00:00.000Z",
			});

			const contact = await auth.findUserContactByUserId(created.userId);
			expect(contact?.queueDigestOptOutAt).toBe("2026-09-30T10:00:00.000Z");
		});

		it("clears the opt-out instant when opting back in", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.setQueueDigestOptOut({
				userId: created.userId,
				optedOutAt: "2026-09-30T10:00:00.000Z",
			});

			await auth.setQueueDigestOptOut({ userId: created.userId, optedOutAt: undefined });

			const contact = await auth.findUserContactByUserId(created.userId);
			expect(contact).toStrictEqual({
				email: "reader@example.com",
				emailVerified: false,
				queueDigestOptOutAt: undefined,
				registeredAt: expect.any(String),
				earlyIntentionalSaves: 0,
				deletedAt: undefined,
				locale: undefined,
				systemLocale: undefined,
				mainlandChinaSeenAt: undefined,
			});
		});

		it("is a no-op for an unknown userId, leaving existing users intact", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			await auth.setQueueDigestOptOut({
				userId: UserIdSchema.parse("nobody"),
				optedOutAt: "2026-09-30T10:00:00.000Z",
			});

			const contact = await auth.findUserContactByUserId(created.userId);
			expect(contact).toStrictEqual({
				email: "reader@example.com",
				emailVerified: false,
				queueDigestOptOutAt: undefined,
				registeredAt: expect.any(String),
				earlyIntentionalSaves: 0,
				deletedAt: undefined,
				locale: undefined,
				systemLocale: undefined,
				mainlandChinaSeenAt: undefined,
			});
		});
	});

	describe("sessions", () => {
		it("should create a session and resolve the userId", async () => {
			const auth = makeAuth();
			const userId = "user-123" as UserId;
			const sessionId = await auth.createSession({ userId, emailVerified: false });

			const resolved = await auth.getSessionUserId(sessionId);

			expect(resolved).toEqual({ userId, emailVerified: false, ageLocked: false, expiresAt: expect.any(Number) });
		});

		it("should return null for unknown session", async () => {
			const auth = makeAuth();

			const resolved = await auth.getSessionUserId("nonexistent-session");

			expect(resolved).toBeNull();
		});

		it("should destroy a session", async () => {
			const auth = makeAuth();
			const userId = "user-123" as UserId;
			const sessionId = await auth.createSession({ userId, emailVerified: false });

			await auth.destroySession(sessionId);
			const resolved = await auth.getSessionUserId(sessionId);

			expect(resolved).toBeNull();
		});
	});

	describe("getAcquisitionAttribution", () => {
		it("returns the attribution stored at signup", async () => {
			const auth = makeAuth();
			const attribution = {
				utm_source: "hackernews",
				first_seen_at: "2026-06-01T00:00:00.000Z",
				landing_path: "/",
			};
			await auth.createUser({ email: "attr@example.com", password: "password123", attribution });

			expect(await auth.getAcquisitionAttribution("attr@example.com")).toEqual(attribution);
		});

		it("returns undefined when the user was created without attribution", async () => {
			const auth = makeAuth();
			await auth.createUser({ email: "organic@example.com", password: "password123" });

			expect(await auth.getAcquisitionAttribution("organic@example.com")).toBeUndefined();
		});

		it("returns undefined for an unknown email (no matching row)", async () => {
			const auth = makeAuth();
			expect(await auth.getAcquisitionAttribution("missing@example.com")).toBeUndefined();
		});
	});

	describe("session lifetime", () => {
		it("reads an expired session as no session", async () => {
			const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
			const auth = makeAuthAt(clock);
			const sessionId = await auth.createSession({ userId: UserIdSchema.parse("u1"), emailVerified: true });

			clock.now = new Date(clock.now.getTime() + (SESSION_TTL_SECONDS + 1) * 1000);

			expect(await auth.getSessionUserId(sessionId)).toBeNull();
		});

		it("renewing a live session moves its expiry a full window from now", async () => {
			const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
			const auth = makeAuthAt(clock);
			const sessionId = await auth.createSession({ userId: UserIdSchema.parse("u1"), emailVerified: true });

			clock.now = new Date(clock.now.getTime() + 100 * 24 * 60 * 60 * 1000);
			expect(await auth.renewSession({ sessionId })).toBe("renewed");

			const session = await auth.getSessionUserId(sessionId);
			assert(session, "the renewed session is still live");
			expect(session.expiresAt).toBe(Math.floor(clock.now.getTime() / 1000) + SESSION_TTL_SECONDS);
		});

		it("reports session-gone and leaves no row when a renewal loses to a logout", async () => {
			const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
			const auth = makeAuthAt(clock);
			const sessionId = await auth.createSession({ userId: UserIdSchema.parse("u1"), emailVerified: true });

			await auth.destroySession(sessionId);

			expect(await auth.renewSession({ sessionId })).toBe("session-gone");
			expect(await auth.getSessionUserId(sessionId)).toBeNull();
		});

		it("refuses to resurrect an expired session", async () => {
			const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
			const auth = makeAuthAt(clock);
			const sessionId = await auth.createSession({ userId: UserIdSchema.parse("u1"), emailVerified: true });

			clock.now = new Date(clock.now.getTime() + (SESSION_TTL_SECONDS + 1) * 1000);

			expect(await auth.renewSession({ sessionId })).toBe("session-gone");
		});
	});

	describe("reader language choice", () => {
		it("stores the language each creator is given and copies it onto a new session", async () => {
			const auth = makeAuth();
			const password = await auth.createUser({ email: "password@example.com", password: "password123", locale: "en-AU" });
			const hashed = await auth.createUserWithPasswordHash({ email: "hashed@example.com", passwordHash: "hash", attribution: undefined, signupOAuthClientId: null, locale: "en-AU" });
			const google = await auth.createGoogleUser({ email: "google@example.com", userId: UserIdSchema.parse("google-1"), signupOAuthClientId: null, locale: "en-AU" });
			const apple = await auth.createAppleUser({ email: "apple@example.com", userId: UserIdSchema.parse("apple-1"), appleRefreshToken: "token", signupOAuthClientId: null, locale: "en-AU" });
			assert(password.ok && hashed.ok && google.ok && apple.ok, "every creator should succeed");

			for (const userId of [password.userId, hashed.userId, google.userId, apple.userId]) {
				expect((await auth.findUserById(userId))?.locale).toBe("en-AU");
				const sessionId = await auth.createSession({ userId, emailVerified: true });
				expect((await auth.getSessionUserId(sessionId))?.locale).toBe("en-AU");
			}
		});

		it("leaves the language off the user and the session when none was given", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "plain@example.com", password: "password123" });
			assert(created.ok, "User creation failed");

			const sessionId = await auth.createSession({ userId: created.userId, emailVerified: true });

			expect((await auth.findUserById(created.userId))?.locale).toBeUndefined();
			expect(await auth.getSessionUserId(sessionId)).toStrictEqual({ userId: created.userId, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) });
		});

		it("writes the choice to the user and to every one of their sessions, leaving other users alone", async () => {
			const auth = makeAuth();
			const reader = await auth.createUser({ email: "reader@example.com", password: "password123" });
			const other = await auth.createUser({ email: "other@example.com", password: "password123" });
			assert(reader.ok && other.ok, "User creation failed");
			const laptop = await auth.createSession({ userId: reader.userId, emailVerified: true });
			const phone = await auth.createSession({ userId: reader.userId, emailVerified: true });
			const otherSession = await auth.createSession({ userId: other.userId, emailVerified: true });

			expect(await auth.setUserLocale({ userId: reader.userId, locale: "en-AU" })).toBe(true);

			expect((await auth.findUserById(reader.userId))?.locale).toBe("en-AU");
			expect((await auth.getSessionUserId(laptop))?.locale).toBe("en-AU");
			expect((await auth.getSessionUserId(phone))?.locale).toBe("en-AU");
			expect((await auth.getSessionUserId(otherSession))?.locale).toBeUndefined();
		});

		it("clears the choice from the user and every one of their sessions when the reader picks System Settings", async () => {
			const auth = makeAuth();
			const reader = await auth.createUser({ email: "reader@example.com", password: "password123", locale: "en-AU" });
			assert(reader.ok, "User creation failed");
			const laptop = await auth.createSession({ userId: reader.userId, emailVerified: true });

			expect(await auth.setUserLocale({ userId: reader.userId, locale: undefined })).toBe(true);

			expect((await auth.findUserById(reader.userId))?.locale).toBeUndefined();
			expect((await auth.getSessionUserId(laptop))?.locale).toBeUndefined();
		});

		it("refuses a user that does not exist", async () => {
			const auth = makeAuth();

			expect(await auth.setUserLocale({ userId: UserIdSchema.parse("missing"), locale: "en-AU" })).toBe(false);
		});

		it("refuses a user whose deletion is in flight", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "gone@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });

			expect(await auth.setUserLocale({ userId: created.userId, locale: "en-AU" })).toBe(false);
			expect((await auth.findUserById(created.userId))?.locale).toBeUndefined();
		});
	});

	describe("recordMainlandChinaSeen", () => {
		it("keeps the first date the reader was seen", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.recordMainlandChinaSeen({ userId: created.userId, at: new Date("2026-12-26T10:00:00.000Z") });
			await auth.recordMainlandChinaSeen({ userId: created.userId, at: new Date("2026-12-27T10:00:00.000Z") });

			const contact = await auth.findUserContactByUserId(created.userId);

			expect(contact?.mainlandChinaSeenAt).toBe("2026-12-26T10:00:00.000Z");
		});

		it("writes nothing for a user whose deletion is in flight or who does not exist", async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: "gone@example.com", password: "password123" });
			assert(created.ok, "User creation failed");
			await auth.markAccountDeleted({ userId: created.userId, at: "2026-08-31T00:00:00.000Z" });
			const at = new Date("2026-12-26T10:00:00.000Z");

			await auth.recordMainlandChinaSeen({ userId: created.userId, at });
			await auth.recordMainlandChinaSeen({ userId: UserIdSchema.parse("missing"), at });

			const contact = await auth.findUserContactByUserId(created.userId);
			assert(contact, "a tombstoned row stays readable");
			expect(contact.mainlandChinaSeenAt).toBeUndefined();
		});
	});

	describe("weekly book", () => {
		const EMAIL = AccountEmailSchema.parse("reader@example.com");
		const KINDLE = KindleAddressSchema.parse("reader@kindle.com");
		const AT = new Date("2026-12-20T00:00:00.000Z");
		const DUE_AT = AT.toISOString();
		const NEXT = new Date("2026-12-26T23:30:00.000Z");
		type Auth = ReturnType<typeof makeAuth>;

		const createReader = async () => {
			const auth = makeAuth();
			const created = await auth.createUser({ email: EMAIL, password: "password123" });
			assert(created.ok, "User creation failed");
			return { auth, userId: created.userId };
		};
		const createEligible = async () => {
			const reader = await createReader();
			await reader.auth.markEmailVerified(EMAIL);
			await reader.auth.setKindleAddress({ userId: reader.userId, kindleAddress: KINDLE });
			return reader;
		};
		const createDue = async () => {
			const reader = await createEligible();
			expect(await reader.auth.setWeeklyBook({ userId: reader.userId, on: true, at: AT })).toBe("saved");
			return reader;
		};
		const claimOf = (userId: UserId) => ({
			userId,
			email: EMAIL,
			kindleAddress: KINDLE,
			dueAt: DUE_AT,
			nextDueAt: NEXT,
			claimedAt: AT,
			urls: ["https://example.com/a"],
		});

		it("refuses to turn on without an address, a verified email or a live account", async () => {
			const noAddress = await createReader();
			await noAddress.auth.markEmailVerified(EMAIL);
			const unverified = await createReader();
			await unverified.auth.setKindleAddress({ userId: unverified.userId, kindleAddress: KINDLE });
			const deleted = await createEligible();
			await deleted.auth.markAccountDeleted({ userId: deleted.userId, at: DUE_AT });

			for (const { auth, userId } of [noAddress, unverified, deleted]) {
				expect(await auth.setWeeklyBook({ userId, on: true, at: AT })).toBe("refused");
				expect((await auth.findWeeklyBookReader(userId))?.on).toBe(false);
			}
		});

		it("refuses, finds and lists nothing for an unknown reader", async () => {
			const auth = makeAuth();
			const nobody = UserIdSchema.parse("nobody");

			expect(await auth.setWeeklyBook({ userId: nobody, on: true, at: AT })).toBe("refused");
			expect(await auth.findWeeklyBookReader(nobody)).toBeNull();
			expect(await auth.listDueWeeklyBooks({ dueBy: NEXT })).toEqual([]);
		});

		it("keeps the due time when the reader turns it off and on again", async () => {
			const { auth, userId } = await createDue();

			expect(await auth.setWeeklyBook({ userId, on: false, at: NEXT })).toBe("saved");
			expect(await auth.listDueWeeklyBooks({ dueBy: NEXT })).toEqual([]);
			await auth.setWeeklyBook({ userId, on: true, at: NEXT });

			expect(await auth.listDueWeeklyBooks({ dueBy: AT })).toEqual([{ userId, dueAt: DUE_AT }]);
		});

		it("lists due readers earliest first and leaves out one who is not due yet", async () => {
			const { auth, userId } = await createDue();
			const addReader = async (reader: { email: string; at: Date }) => {
				const created = await auth.createUser({ email: reader.email, password: "password123" });
				assert(created.ok, "User creation failed");
				await auth.markEmailVerified(reader.email);
				await auth.setKindleAddress({ userId: created.userId, kindleAddress: KINDLE });
				await auth.setWeeklyBook({ userId: created.userId, on: true, at: reader.at });
				return created.userId;
			};
			const earlierAt = new Date("2026-12-19T00:00:00.000Z");
			const earlier = await addReader({ email: "earlier@example.com", at: earlierAt });
			await addReader({ email: "later@example.com", at: NEXT });

			expect(await auth.listDueWeeklyBooks({ dueBy: AT })).toEqual([
				{ userId: earlier, dueAt: earlierAt.toISOString() },
				{ userId, dueAt: DUE_AT },
			]);
		});

		it("claims a due week once and finishes it", async () => {
			const { auth, userId } = await createDue();

			expect(await auth.claimWeeklyBook(claimOf(userId))).toBe("claimed");
			expect(await auth.claimWeeklyBook(claimOf(userId))).toBe("lost");
			expect(await auth.findWeeklyBookReader(userId)).toMatchObject({
				dueAt: NEXT.toISOString(),
				issue: { dueAt: DUE_AT, claimedAt: DUE_AT, urls: ["https://example.com/a"] },
			});

			await auth.finishWeeklyBook({ userId, email: EMAIL, sentAt: AT });

			const finished = await auth.findWeeklyBookReader(userId);
			expect(finished?.sentAt).toBe(DUE_AT);
			expect(finished?.issue).toBeUndefined();
		});

		const lostCases: [string, (reader: { auth: Auth; userId: UserId }) => Promise<unknown>][] = [
			["turned the book off", ({ auth, userId }) => auth.setWeeklyBook({ userId, on: false, at: AT })],
			["changed the address", ({ auth, userId }) =>
				auth.setKindleAddress({ userId, kindleAddress: KindleAddressSchema.parse("other@kindle.com") })],
			["is deleting the account", ({ auth, userId }) => auth.markAccountDeleted({ userId, at: DUE_AT })],
			["was age locked", ({ auth, userId }) => auth.markAgeLocked({ userId, at: DUE_AT })],
		];
		it.each(lostCases)("loses the claim when the reader %s", async (_case, change) => {
			const reader = await createDue();
			await change(reader);

			expect(await reader.auth.claimWeeklyBook(claimOf(reader.userId))).toBe("lost");
		});

		it("loses the claim for a row that belongs to another reader", async () => {
			const { auth } = await createDue();

			expect(await auth.claimWeeklyBook(claimOf(UserIdSchema.parse("someone-else")))).toBe("lost");
		});

		it("postpones only the due time it was asked about", async () => {
			const { auth, userId } = await createDue();

			await auth.postponeWeeklyBook({ userId, email: EMAIL, dueAt: "2026-12-13T00:00:00.000Z", nextDueAt: NEXT });
			expect((await auth.findWeeklyBookReader(userId))?.dueAt).toBe(DUE_AT);
			await auth.postponeWeeklyBook({ userId, email: EMAIL, dueAt: DUE_AT, nextDueAt: NEXT });
			expect((await auth.findWeeklyBookReader(userId))?.dueAt).toBe(NEXT.toISOString());
		});

		it("records no send on another reader's row", async () => {
			const { auth, userId } = await createDue();

			await auth.finishWeeklyBook({ userId: UserIdSchema.parse("someone-else"), email: EMAIL, sentAt: AT });

			expect((await auth.findWeeklyBookReader(userId))?.sentAt).toBeUndefined();
		});

		it("turns off and drops the claimed book when the address is removed, and stays on when it changes", async () => {
			const { auth, userId } = await createDue();
			await auth.claimWeeklyBook(claimOf(userId));

			await auth.setKindleAddress({ userId, kindleAddress: KindleAddressSchema.parse("other@kindle.com") });
			expect((await auth.findWeeklyBookReader(userId))?.on).toBe(true);

			await auth.setKindleAddress({ userId, kindleAddress: undefined });
			const removed = await auth.findWeeklyBookReader(userId);
			expect(removed?.on).toBe(false);
			expect(removed?.issue).toBeUndefined();
			expect(removed?.dueAt).toBe(NEXT.toISOString());
		});
	});
});
