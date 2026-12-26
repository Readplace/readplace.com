import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import request from "supertest";
import { useTestServer } from "../../test-app";
import { bindGrant, refreshWithProof } from "../test-helpers/device-bound-grant";

import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { withDelayedSendEmail } from "./test-helpers/with-delayed-send-email";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAuth } from "@packages/translations/hutch-auth";

const useApp = useTestServer();
const { t } = translator(hutchAuth, DEFAULT_LOCALE);

describe("Forgot password", () => {
	describe("GET /forgot-password", () => {
		it("should render the forgot password form", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('[data-test-form="forgot-password"]')?.getAttribute("action")).toBe("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link");
			const emailInput = doc.querySelector('input[name="email"]');
			assert(emailInput, "email input must be rendered");
			expect(emailInput.getAttribute("type")).toBe("email");
			expect(emailInput.hasAttribute("aria-invalid")).toBe(false);
			expect(emailInput.hasAttribute("aria-describedby")).toBe(false);
		});

		it("should render its fields with the shared form-field primitive", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/forgot-password");

			const doc = new JSDOM(response.text).window.document;
			const input = doc.querySelector('[data-test-form="forgot-password"] input[name="email"]');
			assert(input, "email input must be rendered");
			expect(input.classList.contains("form-input")).toBe(true);
			const field = input.closest(".form-field");
			assert(field, "email input must sit inside a form-field");
			expect(field.querySelector(`label[for="${input.id}"]`)?.classList.contains("form-field__label")).toBe(true);
		});
	});

	describe("POST /forgot-password", () => {
		it("should show confirmation page for existing user", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth } = harness;
			await auth.createUser({ email: "user@example.com", password: "password123" });

			const response = await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Check your email");
		});

		it("should show same confirmation page for non-existing user", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "nobody@example.com" });

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Check your email");
		});

		it("states the configured per-address daily limit on the confirmation page for known and unknown addresses alike", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit.rules.forgotPasswordAccount = { limit: 7, windowSeconds: 86400 };
			const harness = useApp(fixture);
			await harness.auth.createUser({ email: "user@example.com", password: "password123" });
			const requestReset = (email: string) =>
				request(harness.server).post("/forgot-password").type("form").send({ email });

			const limitLines = [await requestReset("user@example.com"), await requestReset("nobody@example.com")]
				.map((response) => new JSDOM(response.text).window.document.querySelector("[data-test-reset-limit]")?.textContent);

			const limitLine = t("forgotPassword.sent.limit", { count: 7 });
			expect(limitLine).toContain("up to 7 times");
			expect(limitLines).toEqual([limitLine, limitLine]);
		});

		it("should send a password reset email for existing user", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "password123" });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			const sent = email.getSentEmails();
			expect(sent).toHaveLength(1);
			expect(sent[0].to).toBe("user@example.com");
			expect(sent[0].from).toContain("Fayner from Readplace <fayner@readplace.com>");
			expect(sent[0].subject).toContain("Reset your password");
			expect(sent[0].html).toContain("reset-password?token&#x3D;");
		});

		it("sends the reset email in the account's chosen language over the one the browser asks for", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			const created = await auth.createUser({ email: "aussie@example.com", password: "password123" });
			assert(created.ok, "the account must be created");
			await auth.setUserLocale({ userId: created.userId, locale: "en-AU" });

			await request(harness.server)
				.post("/forgot-password")
				.set("Accept-Language", "en-US")
				.type("form")
				.send({ email: "aussie@example.com" });

			const sent = email.getSentEmails();
			expect(sent).toHaveLength(1);
			expect(sent[0].html).toContain('<html lang="en-AU">');
		});

		it("sends the reset email in the browser's language when the account follows System Settings", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "system@example.com", password: "password123" });

			await request(harness.server)
				.post("/forgot-password")
				.set("Accept-Language", "en-AU")
				.type("form")
				.send({ email: "system@example.com" });

			const sent = email.getSentEmails();
			expect(sent).toHaveLength(1);
			expect(sent[0].html).toContain('<html lang="en-AU">');
		});

		it("sends the reset link to the account's address alone, so no other mailbox holds a live reset link", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "password123" });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			const sent = email.getSentEmails();
			expect(sent).toHaveLength(1);
			const message = sent[0];
			expect(message.to).toBe("user@example.com");
			expect(message.bcc).toBeUndefined();
		});

		it("sends the reset email before it answers", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				email: withDelayedSendEmail(fixture.email),
			});
			await harness.auth.createUser({ email: "user@example.com", password: "password123" });

			await request(harness.server)
				.post("/forgot-password")
				.type("form")
				.send({ email: "user@example.com" });

			expect(harness.email.getSentEmails().map((sent) => sent.to)).toEqual(["user@example.com"]);
		});

		it("answers with the same confirmation page and logs the failure when the reset email cannot be sent", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const loggedErrors: string[] = [];
			const harness = useApp({
				...fixture,
				email: {
					...fixture.email,
					sendEmail: async () => { throw new Error("Email service down"); },
				},
				shared: {
					...fixture.shared,
					logError: (message) => { loggedErrors.push(message); },
				},
			});
			await harness.auth.createUser({ email: "user@example.com", password: "password123" });

			const response = await request(harness.server)
				.post("/forgot-password")
				.type("form")
				.send({ email: "user@example.com" });

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Check your email");
			expect(loggedErrors).toEqual(["[Email] Password reset email failed"]);
		});

		it("should not send email for non-existing user", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { email } = harness;

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "nobody@example.com" });

			expect(email.getSentEmails()).toHaveLength(0);
		});

		it("should show validation error for invalid email", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "" });

			expect(response.status).toBe(422);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('[data-test-error="email"]')?.textContent).toBe("Enter a valid email address");

			const emailInput = doc.querySelector('input[name="email"]');
			assert(emailInput, "email input must be rendered");
			expect(emailInput.getAttribute("aria-invalid")).toBe("true");
			const emailErrorId = emailInput.getAttribute("aria-describedby");
			assert(emailErrorId, "an invalid email input must point at its error message");
			expect(doc.getElementById(emailErrorId)?.textContent).toBe("Enter a valid email address");
		});
	});

	describe("GET /reset-password", () => {
		it("should render the reset password form with a valid token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/reset-password?token=sometoken");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('[data-test-form="reset-password"]')?.getAttribute("action")).toContain("token=sometoken");
		});

		it("should render its fields with the shared form-field primitive", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/reset-password?token=sometoken");

			const doc = new JSDOM(response.text).window.document;
			for (const name of ["password", "confirmPassword"]) {
				const input = doc.querySelector(`[data-test-form="reset-password"] input[name="${name}"]`);
				assert(input, `${name} input must be rendered`);
				expect(input.classList.contains("form-input")).toBe(true);
				const field = input.closest(".form-field");
				assert(field, `${name} input must sit inside a form-field`);
				expect(field.querySelector(`label[for="${input.id}"]`)?.classList.contains("form-field__label")).toBe(true);
			}
		});

		it("should show error when no token is provided", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/reset-password");

			expect(response.status).toBe(400);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Reset failed");
		});
	});

	describe("POST /reset-password", () => {
		it("should reset password with a valid token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "oldpassword1" });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			const sent = email.getSentEmails();
			const tokenMatch = sent[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");
			const token = tokenMatch[1];

			const response = await request(harness.server)
				.post(`/reset-password?token=${token}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Password reset");
			expect(doc.querySelector(".auth-card__subtitle")?.textContent).toBe(
				"Your password has been updated. Every browser was signed out, and the browser extension, the iPhone or Android app, AI assistants, and the Obsidian plugin were disconnected. Sign in with your new password.",
			);

			const loginResponse = await request(harness.server)
				.post("/login")
				.type("form")
				.send({ email: "user@example.com", password: "newpassword1" });
			expect(loginResponse.status).toBe(303);
		});

		it("destroys every session issued before the reset", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			const created = await auth.createUser({ email: "user@example.com", password: "oldpassword1" });
			assert(created.ok, "User must be created");
			const stolenSession = await auth.createSession({ userId: created.userId, emailVerified: true });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });
			const sent = email.getSentEmails();
			const tokenMatch = sent[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");

			const response = await request(harness.server)
				.post(`/reset-password?token=${tokenMatch[1]}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(200);
			expect(await auth.getSessionUserId(stolenSession)).toBeNull();
		});

		it("invalidates connected app credentials when the password is reset", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "oldpassword1" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({ email: "user@example.com", password: "oldpassword1" });
			const verifier = randomBytes(32).toString("base64url");
			const authorize = await agent.post("/oauth/authorize").type("form").send({
				client_id: "hutch-chrome-extension",
				redirect_uri: "http://127.0.0.1:3000/oauth/callback",
				response_type: "code",
				code_challenge: createHash("sha256").update(verifier).digest("base64url"),
				code_challenge_method: "S256",
				state: "reset",
				disclosure_version: "2026-12-26",
				action: "approve",
			});
			const code = new URL(authorize.headers.location).searchParams.get("code");
			assert(code, "the approval must carry an authorization code");
			const granted = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "authorization_code",
				code,
				redirect_uri: "http://127.0.0.1:3000/oauth/callback",
				client_id: "hutch-chrome-extension",
				code_verifier: verifier,
			});
			assert.equal(granted.status, 200, "the extension must hold a refresh token before the reset");

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });
			const tokenMatch = email.getSentEmails()[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");
			const reset = await request(harness.server)
				.post(`/reset-password?token=${tokenMatch[1]}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });
			expect(reset.status).toBe(200);

			const refreshed = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: granted.body.refresh_token,
				client_id: "hutch-chrome-extension",
			});
			expect(refreshed.status).toBe(400);
			expect(refreshed.body).toMatchObject({ error: "invalid_grant", readplace_reason: "revoked" });
		});

		it("a reset disconnects the app a change kept", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "oldpassword1" });
			const browser = request.agent(harness.server);
			await browser.post("/login").type("form").send({ email: "user@example.com", password: "oldpassword1" });
			const verifier = randomBytes(32).toString("base64url");
			const authorize = await browser.post("/oauth/authorize").type("form").send({
				client_id: "ios-app",
				redirect_uri: "readplace://oauth-callback",
				response_type: "code",
				code_challenge: createHash("sha256").update(verifier).digest("base64url"),
				code_challenge_method: "S256",
				state: "reset",
				disclosure_version: "2026-12-26",
				action: "approve",
			});
			const code = new URL(authorize.headers.location).searchParams.get("code");
			assert(code, "the approval must carry an authorization code");
			const granted = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "authorization_code",
				code,
				redirect_uri: "readplace://oauth-callback",
				client_id: "ios-app",
				code_verifier: verifier,
			});
			assert.equal(granted.status, 200, "the app must hold a refresh token before the change");
			const app = await bindGrant(harness, { clientId: "ios-app", refreshToken: granted.body.refresh_token });
			const inApp = request.agent(harness.server);
			const minted = await inApp.post("/auth/session").set("Authorization", `Bearer ${app.accessToken}`);
			assert.equal(minted.status, 204, "the app's bearer must mint a session");
			const changed = await inApp
				.post("/account/password?platform=ios&shell=app")
				.type("form")
				.send({ currentPassword: "oldpassword1", password: "changedpassword1", confirmPassword: "changedpassword1" });
			assert.equal(changed.status, 303, "the change must land");
			const kept = await refreshWithProof(harness, { clientId: "ios-app", refreshToken: app.refreshToken, key: app.key });
			assert.equal(kept.status, 200, "the change must keep the app it was made from");

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });
			const tokenMatch = email.getSentEmails()[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");
			const reset = await request(harness.server)
				.post(`/reset-password?token=${tokenMatch[1]}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });
			expect(reset.status).toBe(200);

			const refreshed = await refreshWithProof(harness, { clientId: "ios-app", refreshToken: kept.body.refresh_token, key: app.key });
			expect(refreshed.status).toBe(400);
			expect(refreshed.body).toMatchObject({ error: "invalid_grant", readplace_reason: "revoked" });
		});

		it("a reset records when the password last changed", async () => {
			const resetAt = new Date("2026-10-15T09:45:00.000Z");
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.shared.now = () => resetAt;
			const harness = useApp(fixture);
			const { auth, email } = harness;
			const created = await auth.createUser({ email: "user@example.com", password: "oldpassword1" });
			assert(created.ok, "User must be created");

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });
			const sent = email.getSentEmails();
			const tokenMatch = sent[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");

			const response = await request(harness.server)
				.post(`/reset-password?token=${tokenMatch[1]}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(200);
			expect(await auth.findUserPasswordStatus(created.userId)).toEqual({
				kind: "set",
				updatedAt: resetAt.toISOString(),
			});
		});

		it("rejects a token whose account no longer exists", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const token = await harness.passwordReset.createPasswordResetToken({ email: "ghost@example.com" });

			const response = await request(harness.server)
				.post(`/reset-password?token=${token}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(400);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Reset failed");
		});

		it("should reject an invalid token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/reset-password?token=invalidtoken")
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(400);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Reset failed");
		});

		it("should reject a token that has already been used", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "oldpassword1" });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			const sent = email.getSentEmails();
			const tokenMatch = sent[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");
			const token = tokenMatch[1];

			await request(harness.server)
				.post(`/reset-password?token=${token}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			const secondResponse = await request(harness.server)
				.post(`/reset-password?token=${token}`)
				.type("form")
				.send({ password: "anotherpass1", confirmPassword: "anotherpass1" });

			expect(secondResponse.status).toBe(400);
			const doc = new JSDOM(secondResponse.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Reset failed");
		});

		it("should show error when no token is provided", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/reset-password")
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			expect(response.status).toBe(400);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("h1")?.textContent).toBe("Reset failed");
		});

		it("should show validation error for mismatched passwords", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/reset-password?token=sometoken")
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "differentpass" });

			expect(response.status).toBe(422);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('[data-test-error="confirmPassword"]')?.textContent).toBe("Passwords do not match");

			const confirmPasswordInput = doc.querySelector('input[name="confirmPassword"]');
			assert(confirmPasswordInput, "confirm password input must be rendered");
			expect(confirmPasswordInput.getAttribute("aria-invalid")).toBe("true");
			const confirmPasswordErrorId = confirmPasswordInput.getAttribute("aria-describedby");
			assert(confirmPasswordErrorId, "an invalid confirm password input must point at its error message");
			expect(doc.getElementById(confirmPasswordErrorId)?.textContent).toBe("Passwords do not match");

			const passwordInput = doc.querySelector('input[name="password"]');
			assert(passwordInput, "password input must be rendered");
			expect(passwordInput.hasAttribute("aria-invalid")).toBe(false);
			expect(passwordInput.hasAttribute("aria-describedby")).toBe(false);
		});

		it("should show validation error for short password", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/reset-password?token=sometoken")
				.type("form")
				.send({ password: "short", confirmPassword: "short" });

			expect(response.status).toBe(422);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('[data-test-error="password"]')?.textContent).toBe("Password must be at least 8 characters");

			const passwordInput = doc.querySelector('input[name="password"]');
			assert(passwordInput, "password input must be rendered");
			expect(passwordInput.getAttribute("aria-invalid")).toBe("true");
			const passwordErrorId = passwordInput.getAttribute("aria-describedby");
			assert(passwordErrorId, "an invalid password input must point at its error message");
			expect(doc.getElementById(passwordErrorId)?.textContent).toBe("Password must be at least 8 characters");

			const confirmPasswordInput = doc.querySelector('input[name="confirmPassword"]');
			assert(confirmPasswordInput, "confirm password input must be rendered");
			expect(confirmPasswordInput.hasAttribute("aria-invalid")).toBe(false);
			expect(confirmPasswordInput.hasAttribute("aria-describedby")).toBe(false);
		});

		it("should not allow login with old password after reset", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, email } = harness;
			await auth.createUser({ email: "user@example.com", password: "oldpassword1" });

			await request(harness.server)
				.post("/forgot-password?utm_source=auth-forgot&utm_medium=internal&utm_content=send-reset-link")
				.type("form")
				.send({ email: "user@example.com" });

			const sent = email.getSentEmails();
			const tokenMatch = sent[0].html.match(/token&#x3D;([a-f0-9]+)/);
			assert(tokenMatch, "Expected token in password reset email");
			const token = tokenMatch[1];

			await request(harness.server)
				.post(`/reset-password?token=${token}`)
				.type("form")
				.send({ password: "newpassword1", confirmPassword: "newpassword1" });

			const loginResponse = await request(harness.server)
				.post("/login")
				.type("form")
				.send({ email: "user@example.com", password: "oldpassword1" });
			expect(loginResponse.status).toBe(422);
		});
	});

	describe("Login page", () => {
		it("should have a forgot password link", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/login");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const forgotLink = doc.querySelector('a[href^="/forgot-password?utm_source=auth-login"]');
			expect(forgotLink?.textContent).toContain("Forgot your password?");
		});
	});
});
