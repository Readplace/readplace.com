import assert from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import request from "supertest";
import { useTestServer } from "../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";

import type { UserId } from "@packages/domain/user";
import { MinutesSchema } from "@packages/domain/article";
import { initIngestRefreshRefusal } from "../../oauth-refresh/ingest-refusal";
import { SESSION_COOKIE_NAME } from "@packages/web-session";

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function sessionIdOf(response: request.Response): string {
	const setCookie = response.headers["set-cookie"];
	const cookies = Array.isArray(setCookie) ? setCookie : [];
	const cookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
	assert(cookie, "expected the hutch_sid session cookie");
	return cookie.slice(`${SESSION_COOKIE_NAME}=`.length).split(";")[0];
}

function textOf(root: ParentNode, selector: string): string {
	const element = root.querySelector(selector);
	assert(element, `"${selector}" must render`);
	return (element.textContent ?? "").trim();
}

function generatePKCE() {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}

async function obtainTokenPair(
	harness: ReturnType<typeof useApp>,
	email: string,
): Promise<{ accessToken: string; refreshToken: string }> {
	const pkce = generatePKCE();
	await harness.auth.createUser({ email, password: "password123" });

	const agent = request.agent(harness.server);
	await agent.post("/login").type("form").send({ email, password: "password123" });

	const authorizeResponse = await agent
		.post("/oauth/authorize")
		.type("form")
		.send({
			client_id: TEST_CLIENT_ID,
			redirect_uri: TEST_REDIRECT_URI,
			response_type: "code",
			code_challenge: pkce.challenge,
			code_challenge_method: "S256",
			state: "token-pair-state",
			disclosure_version: "2026-12-26",
			action: "approve",
		});

	const code = new URL(authorizeResponse.headers.location).searchParams.get("code");
	assert(code, "Authorization code must be present in redirect");

	const tokenResponse = await request(harness.server)
		.post("/oauth/token")
		.type("form")
		.send({
			grant_type: "authorization_code",
			code,
			redirect_uri: TEST_REDIRECT_URI,
			client_id: TEST_CLIENT_ID,
			code_verifier: pkce.verifier,
		});

	assert(tokenResponse.status === 200, "token exchange must succeed");
	return {
		accessToken: tokenResponse.body.access_token,
		refreshToken: tokenResponse.body.refresh_token,
	};
}

const TEST_USER_ID = "test-user-123" as UserId;
const TEST_CLIENT_ID = "hutch-firefox-extension";
const TEST_REDIRECT_URI = "http://127.0.0.1:3000/oauth/callback";

const useApp = useTestServer();

it.each(["refresh_token=one&refresh_token=two", "refresh_token[nested]=invalid"])("keeps malformed refresh credentials visible to monitoring: %s", async refreshToken => {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const response = await request(harness.server).post("/oauth/token").type("form")
		.send(`grant_type=refresh_token&client_id=${TEST_CLIENT_ID}&${refreshToken}`);
	expect(response.status).toBe(400);
	const refused = harness.analytics.events.find(event => event.event === "oauth_token_refused");
	expect(refused).toMatchObject({ event: "oauth_token_refused", grant_type: "refresh_token", refresh_refusal: { status: 400, reason: "unknown" } });
	const record = jest.fn();
	await initIngestRefreshRefusal(record)({ message: JSON.stringify(refused), timestamp: 123, source: "source", id: "id" });
	expect(record.mock.calls).toHaveLength(1);
});

describe("OAuth routes", () => {
	describe("GET /oauth/authorize", () => {
		it("redirects to login if not authenticated", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(303);
			expect(response.headers.location).toContain("/login");
		});

		it("redirects to signup with the authorize URL as return when screen_hint=signup and unauthenticated", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
				screen_hint: "signup",
			});

			expect(response.status).toBe(303);
			const location = response.headers.location;
			expect(location.startsWith("/signup?return=")).toBe(true);
			const returnUrl = new URLSearchParams(location.split("?")[1]).get("return");
			assert(returnUrl, "signup redirect must carry a return param");
			expect(returnUrl.startsWith("/oauth/authorize")).toBe(true);
			expect(returnUrl).toContain("screen_hint=signup");
		});

		it("redirects to login (not signup) with the authorize URL as return when screen_hint is absent and unauthenticated", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(303);
			const location = response.headers.location;
			expect(location.startsWith("/login?return=")).toBe(true);
			const returnUrl = new URLSearchParams(location.split("?")[1]).get("return");
			assert(returnUrl, "login redirect must carry a return param");
			expect(returnUrl.startsWith("/oauth/authorize")).toBe(true);
		});

		it("shows authorization form when authenticated", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(200);
			const document = new JSDOM(response.text).window.document;
			expect(document.title).toBe("Connect the Readplace Firefox Extension — Readplace");
			expect(textOf(document, ".oauth-authorize__title")).toBe("Connect the Readplace Firefox Extension");
			expect(textOf(document, ".oauth-authorize__text")).toBe(
				"Allow the Readplace Firefox Extension to access your readlists so you can save, manage, and remove articles directly from your browser. When you save a page, or open a saved link that Readplace couldn't load, the extension can send Readplace a copy of the page as your browser shows it. Anyone who saves or opens the same link can be shown that copy, even if you had to sign in to the site to see it.",
			);
			const notice = document.querySelector('[data-test-alert="consent-notice"]');
			assert(notice, "the consent notice slot must render");
			expect(notice.classList.contains("alert--hidden")).toBe(true);
			const account = document.querySelector("[data-test-consent-account]");
			assert(account, "the account section must render");
			expect(account.classList.contains("oauth-authorize__account--visible")).toBe(true);
			expect(textOf(account, "h2")).toBe("Account");
			expect(textOf(account, "p")).toBe("You're signed in as test@example.com");
			const form = document.querySelector('form[action^="/oauth/authorize"]');
			assert(form, "the consent form must render");
			expect(
				Array.from(form.querySelectorAll('button[name="action"]'), (button) => [
					button.getAttribute("value"),
					button.textContent?.trim(),
					button.className,
				]),
			).toEqual([
				["deny", "Cancel", "btn btn--neutral"],
				["approve", "Allow access", "btn btn--primary"],
				["switch", "Use a different account", "oauth-authorize__switch"],
			]);
		});

		it.each([
			{
				clientId: "hutch-chrome-extension",
				redirectUri: "http://127.0.0.1:3000/oauth/callback",
				heading: "Connect the Readplace Chrome Extension",
				body: "Allow the Readplace Chrome Extension to access your readlists so you can save, manage, and remove articles directly from your browser. When you save a page, or open a saved link that Readplace couldn't load, the extension can send Readplace a copy of the page as your browser shows it. Anyone who saves or opens the same link can be shown that copy, even if you had to sign in to the site to see it.",
			},
			{
				clientId: "ios-app",
				redirectUri: "readplace://oauth-callback",
				heading: "Connect the Readplace iOS App",
				body: "Allow the Readplace iOS App to access your readlists so you can save, manage, and remove articles from your phone. When you share a link or a PDF to Readplace, or open a saved link that Readplace couldn't load, the app can send Readplace a copy of the page as it loads in the app, or of the PDF as you shared it. Anyone who saves or opens the same link can be shown that copy, even if you had to sign in to get the PDF.",
			},
			{
				clientId: "android-app",
				redirectUri: "readplace://oauth-callback/android",
				heading: "Connect the Readplace Android App",
				body: "Allow the Readplace Android App to access your readlists so you can save, manage, and remove articles from your phone. When you share a link or a PDF to Readplace, or open a saved link that Readplace couldn't load, the app can send Readplace a copy of the page as it loads in the app, or of the PDF as you shared it. Anyone who saves or opens the same link can be shown that copy, even if you had to sign in to get the PDF.",
			},
			{
				clientId: "obsidian-plugin",
				redirectUri: "http://127.0.0.1:3000/oauth/obsidian",
				heading: "Connect Readplace for Obsidian",
				body: "Allow Readplace for Obsidian to read your readlists so it can copy the articles you save into your vault as notes. It receives the same access as every Readplace app.",
			},
		])("asks to connect $clientId in the words of its client group", async ({ clientId, redirectUri, heading, body }) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent.get("/oauth/authorize").query({
				client_id: clientId,
				redirect_uri: redirectUri,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(200);
			const document = new JSDOM(response.text).window.document;
			expect(textOf(document, ".oauth-authorize__title")).toBe(heading);
			expect(textOf(document, ".oauth-authorize__text")).toBe(body);
		});

		it("gives Cancel, Allow access and Use a different account their own tracked formaction, each still reaching the authorize handler", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const page = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
				state: "formaction-state",
			});
			const form = new JSDOM(page.text).window.document.querySelector('form[action^="/oauth/authorize"]');
			assert(form, "the consent form must render");
			const hiddenFields = Object.fromEntries(
				Array.from(form.querySelectorAll('input[type="hidden"]'), (input) => [
					input.getAttribute("name") ?? "",
					input.getAttribute("value") ?? "",
				]),
			);
			const buttons = Array.from(form.querySelectorAll('button[name="action"]'), (button) => ({
				action: button.getAttribute("value") ?? "",
				formaction: button.getAttribute("formaction") ?? "",
			}));
			expect(buttons).toEqual([
				{ action: "deny", formaction: "/oauth/authorize?utm_source=oauth-authorize&utm_medium=internal&utm_content=deny" },
				{ action: "approve", formaction: "/oauth/authorize?utm_source=oauth-authorize&utm_medium=internal&utm_content=approve" },
				{ action: "switch", formaction: "/oauth/authorize?utm_source=oauth-authorize&utm_medium=internal&utm_content=switch-account" },
			]);

			const submit = (button: { action: string; formaction: string }) =>
				agent.post(button.formaction).type("form").send({ ...hiddenFields, action: button.action });
			const [deny, approve, switchAccount] = buttons;

			expect(hiddenFields.disclosure_version).toBe("2026-12-26");
			expect(page.text).toContain("read your saved newsletter issues");
			expect(page.text).toContain("use your Readplace inbox");
			const withoutVersion = { ...hiddenFields };
			delete withoutVersion.disclosure_version;
			for (const fields of [
				{ ...withoutVersion, action: "approve" },
				{ ...hiddenFields, disclosure_version: "older", action: "approve" },
				{ ...hiddenFields, action: "unknown" },
				hiddenFields,
			]) {
				const refused = await agent.post(approve.formaction).type("form").send(fields);
				expect(refused.status).toBe(400);
				expect(refused.headers.location).toBeUndefined();
				expect(refused.body).toEqual({
					error: "invalid_request",
					error_description: "Reopen the authorization page and choose Allow access to connect this app.",
				});
			}
			const approved = await submit(approve);
			expect(approved.status).toBe(302);
			const code = new URL(approved.headers.location).searchParams.get("code");
			assert(code, "the approval must produce a code");
			const stored = await harness.oauthModel.getAuthorizationCode(code);
			assert(stored, "the code must carry the consent record");
			expect(stored.user.signedIn).toMatchObject({ consent: { disclosureVersion: "2026-12-26", action: "approve" } });
			const denied = await submit(deny);
			expect(denied.status).toBe(302);
			expect(denied.headers.location).toContain("error=access_denied");
			const switched = await submit(switchAccount);
			expect(switched.status).toBe(303);
			expect(switched.headers.location.startsWith("/login?return=")).toBe(true);
		});

		it("still offers the switch but omits the signed-in line when the email lookup misses", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				auth: { ...fixture.auth, findEmailByUserId: async () => null },
			});
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(200);
			const document = new JSDOM(response.text).window.document;
			const account = document.querySelector("[data-test-consent-account]");
			assert(account, "the account section must render");
			expect(account.classList.contains("oauth-authorize__account--hidden")).toBe(true);
			expect(textOf(document, 'button[value="switch"]')).toBe("Use a different account");
		});

		it("shows a self-registered client's redirect destination host with a recognise-it notice", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const registration = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Definitely Readplace" });
			const clientId = registration.body.client_id;

			await harness.auth.createUser({ email: "consent@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "consent@example.com",
				password: "password123",
			});

			const response = await agent.get("/oauth/authorize").query({
				client_id: clientId,
				redirect_uri: CLAUDE_CALLBACK,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(200);
			const document = new JSDOM(response.text).window.document;
			expect(textOf(document, ".oauth-authorize__title")).toBe("Connect Definitely Readplace");
			expect(textOf(document, ".oauth-authorize__text")).toBe(
				"Allow Definitely Readplace to read and change your readlists. Its tools can save and open articles, change their read status and organize them into readlists.",
			);
			const notice = document.querySelector('[data-test-alert="consent-notice"]');
			assert(notice, "the consent notice must render");
			expect(notice.classList.contains("alert--visible")).toBe(true);
			expect(notice.getAttribute("data-test-alert-variant")).toBe("warning");
			expect(textOf(notice, "[data-test-alert-message]")).toBe(
				"Definitely Readplace registered itself with Readplace and will send your authorization to claude.ai. Continue only if you recognise it.",
			);
			expect(Array.from(notice.querySelectorAll("strong"), (strong) => strong.textContent)).toEqual([
				"Definitely Readplace",
				"claude.ai",
			]);
		});

		it("returns 400 for unknown client", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: "unknown-client",
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client");
		});

		it("returns 400 for invalid redirect_uri", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: "https://evil.com/callback",
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});

		it("returns 400 for missing parameters", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});

		it("refuses code_challenge_method=plain, since /developers documents PKCE with S256 only", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "plain",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
			expect(response.body.error_description).toContain("code_challenge_method");
		});

		it("names the offending parameter for an unsupported screen_hint value", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
				screen_hint: "register",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
			expect(response.body.error_description).toContain("screen_hint");
		});
	});

	describe("POST /oauth/authorize", () => {
		it("returns 401 if not authenticated", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					disclosure_version: "2026-12-26",
					action: "approve",
				});

			expect(response.status).toBe(401);
		});

		it("redirects with error when denied", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					action: "deny",
				});

			expect(response.status).toBe(302);
			expect(response.headers.location).toContain("error=access_denied");
		});

		it("includes state in deny redirect when provided", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					state: "test-state-123",
					action: "deny",
				});

			expect(response.status).toBe(302);
			expect(response.headers.location).toContain("state=test-state-123");
		});

		it("approves authorization and redirects with code", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const pkce = generatePKCE();
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: pkce.challenge,
					code_challenge_method: "S256",
					state: "test-state",
					disclosure_version: "2026-12-26",
					action: "approve",
				});

			expect(response.status).toBe(302);
			expect(response.headers.location).toContain("code=");
		});

		it("returns 400 for deny with missing required fields", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					action: "deny",
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});

		it("returns 400 for deny with invalid redirect_uri (prevents open redirect)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: "https://evil.com/callback",
					action: "deny",
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});

		it("switches account: clears the session and returns to login with the authorize request preserved", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					state: "test-state",
					screen_hint: "login",
					action: "switch",
				});

			expect(response.status).toBe(303);
			const location = response.headers.location;
			expect(location.startsWith("/login?return=")).toBe(true);

			const params = new URLSearchParams(location.split("?")[1]);
			expect(params.get("prompt")).toBe("select_account");
			const returnUrl = params.get("return");
			assert(returnUrl, "switch redirect must carry a return param");
			expect(returnUrl.startsWith("/oauth/authorize")).toBe(true);
			expect(returnUrl).toContain(`client_id=${TEST_CLIENT_ID}`);
			expect(returnUrl).toContain("state=test-state");
			expect(returnUrl).toContain("screen_hint=login");

			// The session cookie is cleared…
			const rawSetCookie = response.headers["set-cookie"];
			const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie : [];
			expect(setCookie.some((c) => c.startsWith("hutch_sid=;"))).toBe(true);
			// …and the destroyed session no longer authenticates a follow-up request.
			const followUp = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});
			expect(followUp.status).toBe(303);
			expect(followUp.headers.location).toContain("/login");
		});

		it("tells the browser to clear the origin's storage on a switch, so the next account never reads articles the last one kept offline", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					action: "switch",
				});

			expect(response.status).toBe(303);
			expect(response.headers["clear-site-data"]).toBe('"storage"');
		});

		it("returns 400 for switch with invalid redirect_uri and keeps the session (no grief-logout)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: "https://evil.com/callback",
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "S256",
					action: "switch",
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");

			// The session survived the rejected switch — the user is still authenticated.
			const stillAuthed = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});
			expect(stillAuthed.status).toBe(200);
			expect(stillAuthed.text).toContain("Use a different account");
		});

		it("returns 400 for switch with code_challenge_method=plain and keeps the session", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
					code_challenge_method: "plain",
					action: "switch",
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");

			const stillAuthed = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});
			expect(stillAuthed.status).toBe(200);
		});

		it("returns 400 for switch with missing required fields", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const response = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					action: "switch",
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});
	});

	describe("POST /oauth/token", () => {
		it("returns 429 past the per-IP token rate limit", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, oauthToken: { limit: 1, windowSeconds: 3600 } },
			};
			const harness = useApp(fixture);

			const first = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({ grant_type: "authorization_code", code: "invalid" });
			const throttled = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({ grant_type: "authorization_code", code: "invalid" });

			expect(first.status).not.toBe(429);
			expect(throttled.status).toBe(429);
			expect(String(throttled.headers["retry-after"])).toMatch(/^\d+$/);
		});

		it("exchanges authorization code for access token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const pkce = generatePKCE();
			await harness.auth.createUser({
				email: "test@example.com",
				password: "password123",
			});

			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "test@example.com",
				password: "password123",
			});

			const authorizeResponse = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: TEST_REDIRECT_URI,
					response_type: "code",
					code_challenge: pkce.challenge,
					code_challenge_method: "S256",
					state: "token-test-state",
					disclosure_version: "2026-12-26",
					action: "approve",
				});

			const redirectUrl = new URL(authorizeResponse.headers.location);
			const code = redirectUrl.searchParams.get("code");
			assert(code, "Authorization code must be present in redirect");

			const tokenResponse = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({
					grant_type: "authorization_code",
					code,
					redirect_uri: TEST_REDIRECT_URI,
					client_id: TEST_CLIENT_ID,
					code_verifier: pkce.verifier,
				});

			expect(tokenResponse.status).toBe(200);
			expect(typeof tokenResponse.body.access_token).toBe("string");
			expect(typeof tokenResponse.body.refresh_token).toBe("string");
			expect(tokenResponse.body.token_type).toBe("Bearer");
		});

		it("rotates the refresh token so two concurrent grants yield one success and one rejection", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { refreshToken } = await obtainTokenPair(harness, "concurrent@example.com");

			const grant = () =>
				request(harness.server).post("/oauth/token").type("form").send({
					grant_type: "refresh_token",
					refresh_token: refreshToken,
					client_id: TEST_CLIENT_ID,
				});

			const [a, b] = await Promise.all([grant(), grant()]);
			const statuses = [a.status, b.status].sort((x, y) => x - y);
			expect(statuses).toEqual([200, 400]);

			const success = a.status === 200 ? a : b;
			const failure = a.status === 400 ? a : b;
			expect(failure.body.error).toBe("invalid_grant");
			expect(typeof success.body.refresh_token).toBe("string");
			expect(success.body.refresh_token).not.toBe(refreshToken);
		});

		it("accepts the rotated refresh token and refuses the spent one", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { refreshToken } = await obtainTokenPair(harness, "rotate@example.com");

			const first = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: TEST_CLIENT_ID,
			});
			expect(first.status).toBe(200);
			const rotated = first.body.refresh_token;
			expect(rotated).not.toBe(refreshToken);

			const spent = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: TEST_CLIENT_ID,
			});
			expect(spent.status).toBe(400);
			expect(spent.body.error).toBe("invalid_grant");

			const rotatedGrant = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: rotated,
				client_id: TEST_CLIENT_ID,
			});
			expect(rotatedGrant.status).toBe(200);
		});

		it("keeps a refresh token valid for 180 days, since oauth2-server's unconfigured default is two weeks and silently signs out a reader who is away that long", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const before = Date.now();
			const { accessToken } = await obtainTokenPair(harness, "lifetime@example.com");
			const after = Date.now();

			const stored = await harness.oauthModel.getAccessToken(accessToken);
			assert(stored, "the issued token pair must be stored");
			assert(stored.refreshTokenExpiresAt, "the stored refresh token must carry an expiry");
			const lifetimeMs = 180 * 24 * 60 * 60 * 1000;
			expect(stored.refreshTokenExpiresAt.getTime()).toBeGreaterThanOrEqual(before + lifetimeMs);
			expect(stored.refreshTokenExpiresAt.getTime()).toBeLessThanOrEqual(after + lifetimeMs);
		});

		it("gives the rotated refresh token the same 180 days, so a reader who keeps refreshing never reaches an expiry", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { refreshToken } = await obtainTokenPair(harness, "rotated-lifetime@example.com");

			const before = Date.now();
			const rotation = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: TEST_CLIENT_ID,
			});
			const after = Date.now();
			expect(rotation.status).toBe(200);

			const stored = await harness.oauthModel.getAccessToken(rotation.body.access_token);
			assert(stored, "the rotated token pair must be stored");
			assert(stored.refreshTokenExpiresAt, "the rotated refresh token must carry an expiry");
			const lifetimeMs = 180 * 24 * 60 * 60 * 1000;
			expect(stored.refreshTokenExpiresAt.getTime()).toBeGreaterThanOrEqual(before + lifetimeMs);
			expect(stored.refreshTokenExpiresAt.getTime()).toBeLessThanOrEqual(after + lifetimeMs);
		});

		it("logs oauth_token_issued for a successful exchange without leaking the token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { refreshToken } = await obtainTokenPair(harness, "issued@example.com");

			const issued = harness.analytics.events.filter((e) => e.event === "oauth_token_issued");
			expect(issued.length).toBeGreaterThanOrEqual(1);
			expect(issued[0]).toMatchObject({
				stream: "analytics",
				event: "oauth_token_issued",
				grant_type: "authorization_code",
				client_id: TEST_CLIENT_ID,
			});
			expect(JSON.stringify(harness.analytics.events)).not.toContain(refreshToken);
		});

		it("logs oauth_token_refused with reason rejected for a spent refresh token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { refreshToken } = await obtainTokenPair(harness, "refused@example.com");

			await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: TEST_CLIENT_ID,
			});
			const spent = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: TEST_CLIENT_ID,
			});
			expect(spent.status).toBe(400);

			const refused = harness.analytics.events.filter((e) => e.event === "oauth_token_refused");
			expect(refused.length).toBeGreaterThanOrEqual(1);
			expect(refused[refused.length - 1]).toMatchObject({
				event: "oauth_token_refused",
				grant_type: "refresh_token",
				client_id: TEST_CLIENT_ID,
				status: 400,
				reason: "rejected",
			});
		});

		it("logs oauth_token_refused with reason rate_limited on a 429", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, oauthToken: { limit: 1, windowSeconds: 3600 } },
			};
			const harness = useApp(fixture);

			await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: "whatever",
				client_id: TEST_CLIENT_ID,
			});
			const throttled = await request(harness.server).post("/oauth/token").type("form").send({
				grant_type: "refresh_token",
				refresh_token: "whatever",
				client_id: TEST_CLIENT_ID,
			});
			expect(throttled.status).toBe(429);

			const refused = harness.analytics.events.filter((e) => e.event === "oauth_token_refused");
			expect(refused.some((e) => "reason" in e && e.reason === "rate_limited")).toBe(true);
		});

		it("classifies an unknown grant type and a missing client id as other/missing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({ grant_type: "client_credentials" });
			expect(response.status).toBeGreaterThanOrEqual(400);

			const refused = harness.analytics.events.filter((e) => e.event === "oauth_token_refused");
			expect(refused[refused.length - 1]).toMatchObject({
				event: "oauth_token_refused",
				grant_type: "other",
				client_id: "missing",
			});
		});
	});

	describe("POST /oauth/revoke", () => {
		it("revokes refresh token and returns 200", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const client = await harness.oauthModel.getClient(TEST_CLIENT_ID, "");
			assert(client, "Test client must exist");

			await harness.oauthModel.saveToken(
				{
					accessToken: "revoke-access",
					accessTokenExpiresAt: new Date(Date.now() + 3600000),
					refreshToken: "revoke-refresh",
					refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
					client,
					user: { id: TEST_USER_ID },
				},
				client,
				{ id: TEST_USER_ID },
			);

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({ token: "revoke-refresh" });

			expect(response.status).toBe(200);

			expect(await harness.oauthModel.refresh.rotate({ clientId: TEST_CLIENT_ID, refreshToken: "revoke-refresh", now: Date.now() })).toMatchObject({ ok: false, reason: "revoked" });
			const revocations = harness.analytics.events.filter((event) => event.event === "oauth_token_revoked");
			expect(JSON.parse(JSON.stringify(revocations))).toEqual([
				{
					stream: "analytics",
					event: "oauth_token_revoked",
					timestamp: expect.any(String),
					client_id: TEST_CLIENT_ID,
					grant_id: expect.any(String),
					outcome: "revoked",
					token_kind: "refresh",
					visitor_hash: expect.any(String),
				},
			]);
			expect(JSON.stringify(revocations)).not.toContain("revoke-refresh");
		});

		it("returns 400 without token parameter", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
			expect(harness.analytics.events.filter((event) => event.event === "oauth_token_revoked")).toEqual([]);
		});

		it("revokes via access token and removes associated refresh token", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const client = await harness.oauthModel.getClient(TEST_CLIENT_ID, "");
			assert(client, "Test client must exist");

			await harness.oauthModel.saveToken(
				{
					accessToken: "access-for-revoke",
					accessTokenExpiresAt: new Date(Date.now() + 3600000),
					refreshToken: "refresh-for-revoke",
					refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
					client,
					user: { id: TEST_USER_ID },
				},
				client,
				{ id: TEST_USER_ID },
			);

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({ token: "access-for-revoke" });

			expect(response.status).toBe(200);

			expect(await harness.oauthModel.refresh.rotate({ clientId: TEST_CLIENT_ID, refreshToken: "refresh-for-revoke", now: Date.now() })).toMatchObject({ ok: false, reason: "revoked" });
			expect(harness.analytics.events.filter((event) => event.event === "oauth_token_revoked")).toEqual([
				expect.objectContaining({ client_id: TEST_CLIENT_ID, outcome: "revoked", token_kind: "access" }),
			]);
		});

		it.each(["ios-app", "android-app"])("destroys only the sessions of the %s grant that signed out, keeping the web login, the extension and another phone", async (clientId) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const phoneClient = await harness.oauthModel.getClient(clientId, "");
			assert(phoneClient, `Built-in ${clientId} client must exist`);
			const extensionClient = await harness.oauthModel.getClient(TEST_CLIENT_ID, "");
			assert(extensionClient, "Test client must exist");
			const issue = async (prefix: string, client: typeof phoneClient) => {
				await harness.oauthModel.saveToken(
					{
						accessToken: `${prefix}-access`,
						accessTokenExpiresAt: new Date(Date.now() + 3600000),
						refreshToken: `${prefix}-refresh`,
						refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
						client,
						user: { id: TEST_USER_ID, emailVerified: true },
					},
					client,
					{ id: TEST_USER_ID, emailVerified: true },
				);
			};
			await issue("phone-a", phoneClient);
			await issue("phone-b", phoneClient);
			await issue("extension", extensionClient);
			const mintSession = async (accessToken: string) => {
				const response = await request(harness.server).post("/auth/session").set("Authorization", `Bearer ${accessToken}`);
				expect(response.status).toBe(204);
				return sessionIdOf(response);
			};
			const renewSession = async (input: { sessionId: string; accessToken: string }) => {
				const response = await request(harness.server)
					.post("/auth/session")
					.set("Cookie", `${SESSION_COOKIE_NAME}=${input.sessionId}`)
					.set("Authorization", `Bearer ${input.accessToken}`);
				expect(response.status).toBe(204);
				expect(sessionIdOf(response)).toBe(input.sessionId);
			};

			const webLogin = await harness.auth.createSession({ userId: TEST_USER_ID, emailVerified: true });
			const extensionRenewedLogin = await harness.auth.createSession({ userId: TEST_USER_ID, emailVerified: true });
			await renewSession({ sessionId: extensionRenewedLogin, accessToken: "extension-access" });
			const phoneAMinted = await mintSession("phone-a-access");
			const phoneARenewed = await harness.auth.createSession({ userId: TEST_USER_ID, emailVerified: true });
			await renewSession({ sessionId: phoneARenewed, accessToken: "phone-a-access" });
			const phoneBMinted = await mintSession("phone-b-access");

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({ token: "phone-a-refresh" });

			expect(response.status).toBe(200);
			const signedIn = { userId: TEST_USER_ID, emailVerified: true, ageLocked: false, expiresAt: expect.any(Number) };
			expect(await harness.auth.getSessionUserId(webLogin)).toEqual(signedIn);
			expect(await harness.auth.getSessionUserId(extensionRenewedLogin)).toEqual(signedIn);
			expect(await harness.auth.getSessionUserId(phoneAMinted)).toBeNull();
			expect(await harness.auth.getSessionUserId(phoneARenewed)).toBeNull();
			expect(await harness.auth.getSessionUserId(phoneBMinted)).toEqual(signedIn);
			expect(await harness.oauthModel.refresh.rotate({ clientId, refreshToken: "phone-a-refresh", now: Date.now() })).toMatchObject({ ok: false, reason: "revoked" });
			const otherPhone = await harness.oauthModel.getAccessToken("phone-b-access");
			assert(otherPhone, "Another phone's token must survive this phone's sign-out");
			expect(otherPhone.user.id).toBe(TEST_USER_ID);
			const extension = await harness.oauthModel.getAccessToken("extension-access");
			assert(extension, "The extension token must survive the phone sign-out so its device re-mints instead of being signed out");
			expect(extension.user.id).toBe(TEST_USER_ID);
		});

		it("keeps other sessions and tokens when the revoked token belongs to an extension", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const extensionClient = await harness.oauthModel.getClient(TEST_CLIENT_ID, "");
			assert(extensionClient, "Test client must exist");
			const iosClient = await harness.oauthModel.getClient("ios-app", "");
			assert(iosClient, "Built-in ios-app client must exist");

			await harness.oauthModel.saveToken(
				{
					accessToken: "extension-revoke-access",
					accessTokenExpiresAt: new Date(Date.now() + 3600000),
					refreshToken: "extension-revoke-refresh",
					refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
					client: extensionClient,
					user: { id: TEST_USER_ID },
				},
				extensionClient,
				{ id: TEST_USER_ID },
			);
			await harness.oauthModel.saveToken(
				{
					accessToken: "ios-bystander-access",
					accessTokenExpiresAt: new Date(Date.now() + 3600000),
					refreshToken: "ios-bystander-refresh",
					refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
					client: iosClient,
					user: { id: TEST_USER_ID },
				},
				iosClient,
				{ id: TEST_USER_ID },
			);

			const session = await harness.auth.createSession({ userId: TEST_USER_ID, emailVerified: true });
			const renewal = await request(harness.server)
				.post("/auth/session")
				.set("Cookie", `${SESSION_COOKIE_NAME}=${session}`)
				.set("Authorization", "Bearer extension-revoke-access");
			expect(renewal.status).toBe(204);
			expect(sessionIdOf(renewal)).toBe(session);

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({ token: "extension-revoke-refresh" });

			expect(response.status).toBe(200);
			expect(await harness.auth.getSessionUserId(session)).toEqual({
				userId: TEST_USER_ID,
				emailVerified: true,
				ageLocked: false,
				expiresAt: expect.any(Number),
			});
			expect(await harness.oauthModel.refresh.rotate({ clientId: TEST_CLIENT_ID, refreshToken: "extension-revoke-refresh", now: Date.now() })).toMatchObject({ ok: false, reason: "revoked" });
			const bystander = await harness.oauthModel.getAccessToken("ios-bystander-access");
			assert(bystander, "The iOS token must survive an extension-scoped revoke");
			expect(bystander.user.id).toBe(TEST_USER_ID);
		});

		it("returns 200 for non-existent token (RFC compliance)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/oauth/revoke")
				.send({ token: "non-existent-token" });

			expect(response.status).toBe(200);
			const revocations = harness.analytics.events.filter((event) => event.event === "oauth_token_revoked");
			expect(revocations).toEqual([
				expect.objectContaining({ client_id: "unknown", outcome: "not_found", token_kind: "unknown" }),
			]);
			expect(JSON.stringify(revocations)).not.toContain("non-existent-token");
		});
	});

	describe("GET /oauth/callback", () => {
		it("returns authorization complete page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server).get("/oauth/callback");

			expect(response.status).toBe(200);
			expect(response.text).toContain("Authorization Complete");
			expect(response.text).toContain("You may close this window");
		});
	});

	describe("POST /oauth/register", () => {
		it("returns 201 with RFC 7591 metadata, no-store, and no client_secret", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Claude" });

			expect(response.status).toBe(201);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(typeof response.body.client_id).toBe("string");
			expect(typeof response.body.client_id_issued_at).toBe("number");
			expect(response.body.client_name).toBe("Claude");
			expect(response.body.redirect_uris).toEqual([CLAUDE_CALLBACK]);
			expect(response.body.grant_types).toEqual(["authorization_code", "refresh_token"]);
			expect(response.body.response_types).toEqual(["code"]);
			expect(response.body.token_endpoint_auth_method).toBe("none");
			expect(response.body).not.toHaveProperty("client_secret");
		});

		it("accepts loopback redirect URIs (127.0.0.1 and [::1])", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const ipv4 = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://127.0.0.1:8080/cb"] });
			const ipv6 = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://[::1]:8080/cb"] });

			expect(ipv4.status).toBe(201);
			expect(ipv6.status).toBe(201);
		});

		it("rejects an http://localhost redirect URI as invalid_redirect_uri, as /developers documents", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://localhost:8080/cb"] });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_redirect_uri");
		});

		it("rejects a custom-scheme redirect URI as invalid_redirect_uri, as /developers documents", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["com.example.app:/cb"] });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_redirect_uri");
		});

		it("accepts an https://localhost redirect URI, as /developers documents", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["https://localhost:8443/cb"] });
			expect(response.status).toBe(201);
		});

		it("names the client after the first redirect URI's host without its port when client_name is omitted", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://127.0.0.1:8765/callback"] });
			expect(response.status).toBe(201);
			expect(response.body.client_name).toBe("127.0.0.1");
		});

		it("accepts exactly 32 redirect_uris, a 2,048-character URI and a 120-character client_name", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const prefix = "https://app.example/cb?x=";
			const longestUri = `${prefix}${"a".repeat(2048 - prefix.length)}`;
			assert.equal(longestUri.length, 2048);

			const maxUris = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: Array.from({ length: 32 }, (_, i) => `https://app.example/cb${i}`) });
			const maxUriLength = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [longestUri] });
			const maxName = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "n".repeat(120) });

			expect(maxUris.status).toBe(201);
			expect(maxUris.body.redirect_uris).toHaveLength(32);
			expect(maxUriLength.status).toBe(201);
			expect(maxName.status).toBe(201);
			expect(maxName.body.client_name).toBe("n".repeat(120));
		});

		it("rejects a body with no redirect_uris as invalid_client_metadata", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).post("/oauth/register").send({});
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client_metadata");
		});

		it("rejects more than 32 redirect_uris as invalid_client_metadata", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const redirect_uris = Array.from({ length: 33 }, (_, i) => `https://app.example/cb${i}`);
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client_metadata");
		});

		it("rejects a redirect_uri longer than 2048 chars as invalid_client_metadata", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const overlongUri = `https://app.example/cb?x=${"a".repeat(2048)}`;
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [overlongUri] });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client_metadata");
		});

		it("rejects a client_name longer than 120 chars as invalid_client_metadata", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "n".repeat(121) });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client_metadata");
		});

		it("rejects a non-https, non-loopback redirect_uri as invalid_redirect_uri", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://evil.example/cb"] });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_redirect_uri");
		});

		it("rejects a malformed redirect_uri as invalid_redirect_uri", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["not a url"] });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_redirect_uri");
		});

		it("rejects token_endpoint_auth_method other than none", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).post("/oauth/register").send({
				redirect_uris: [CLAUDE_CALLBACK],
				token_endpoint_auth_method: "client_secret_basic",
			});
			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_client_metadata");
		});

		it("rejects unsupported grant_types and response_types", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const badGrant = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], grant_types: ["password"] });
			const badResponse = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], response_types: ["token"] });

			expect(badGrant.status).toBe(400);
			expect(badGrant.body.error).toBe("invalid_client_metadata");
			expect(badResponse.status).toBe(400);
			expect(badResponse.body.error).toBe("invalid_client_metadata");
		});

		it("rate-limits registration per IP", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, oauthRegister: { limit: 1, windowSeconds: 3600 } },
			};
			const harness = useApp(fixture);

			const first = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK] });
			const second = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK] });

			expect(first.status).toBe(201);
			expect(second.status).toBe(429);
		});
	});

	describe("dynamic client end-to-end", () => {
		it("registers, authorizes and exchanges a token for a self-registered client", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const pkce = generatePKCE();

			const registration = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Claude" });
			expect(registration.status).toBe(201);
			const clientId = registration.body.client_id;

			await harness.auth.createUser({ email: "agent@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "agent@example.com",
				password: "password123",
			});

			const authorizeResponse = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: clientId,
					redirect_uri: CLAUDE_CALLBACK,
					response_type: "code",
					code_challenge: pkce.challenge,
					code_challenge_method: "S256",
					state: "dyn-state",
					disclosure_version: "2026-12-26",
					action: "approve",
				});

			expect(authorizeResponse.status).toBe(302);
			const code = new URL(authorizeResponse.headers.location).searchParams.get("code");
			assert(code, "Authorization code must be present");

			const tokenResponse = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({
					grant_type: "authorization_code",
					code,
					redirect_uri: CLAUDE_CALLBACK,
					client_id: clientId,
					code_verifier: pkce.verifier,
				});

			expect(tokenResponse.status).toBe(200);
			expect(typeof tokenResponse.body.access_token).toBe("string");
			expect(typeof tokenResponse.body.refresh_token).toBe("string");
		});

		it("rejects a redirect_uri the dynamic client did not register", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const registration = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: [CLAUDE_CALLBACK] });
			const clientId = registration.body.client_id;

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: clientId,
				redirect_uri: "https://attacker.example/cb",
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});

		it("refuses a dynamic client's loopback redirect_uri on a port it did not register", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const registration = await request(harness.server)
				.post("/oauth/register")
				.send({ redirect_uris: ["http://127.0.0.1:8080/cb"] });
			expect(registration.status).toBe(201);

			const response = await request(harness.server).get("/oauth/authorize").query({
				client_id: registration.body.client_id,
				redirect_uri: "http://127.0.0.1:9090/cb",
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
			});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe("invalid_request");
		});
	});

	describe("built-in client on a dynamic loopback port", () => {
		// The dev/e2e server binds a free port that is not in a built-in client's
		// fixed redirect list; the extension login flow uses that exact origin. The
		// model augments built-in redirect URIs for a 127.0.0.1 appOrigin so
		// oauth2-server's exact match accepts it at authorize and token time.
		const DYNAMIC_ORIGIN = "http://127.0.0.1:54321";
		const DYNAMIC_REDIRECT = `${DYNAMIC_ORIGIN}/oauth/callback`;

		it("completes authorize and token for a port outside the built-in list", async () => {
			const harness = useApp(createDefaultTestAppFixture(DYNAMIC_ORIGIN));
			const pkce = generatePKCE();
			await harness.auth.createUser({ email: "loop@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "loop@example.com",
				password: "password123",
			});

			const authorizeResponse = await agent
				.post("/oauth/authorize")
				.type("form")
				.send({
					client_id: TEST_CLIENT_ID,
					redirect_uri: DYNAMIC_REDIRECT,
					response_type: "code",
					code_challenge: pkce.challenge,
					code_challenge_method: "S256",
					state: "loopback-state",
					disclosure_version: "2026-12-26",
					action: "approve",
				});

			expect(authorizeResponse.status).toBe(302);
			const code = new URL(authorizeResponse.headers.location).searchParams.get("code");
			assert(code, "authorize must redirect with a code, not reject the dynamic-port redirect_uri");

			const tokenResponse = await request(harness.server)
				.post("/oauth/token")
				.type("form")
				.send({
					grant_type: "authorization_code",
					code,
					redirect_uri: DYNAMIC_REDIRECT,
					client_id: TEST_CLIENT_ID,
					code_verifier: pkce.verifier,
				});

			expect(tokenResponse.status).toBe(200);
			expect(typeof tokenResponse.body.access_token).toBe("string");
		});
	});

	describe("RFC 8707 resource parameter", () => {
		it("is accepted on GET /oauth/authorize without breaking the flow", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			await harness.auth.createUser({ email: "res@example.com", password: "password123" });
			const agent = request.agent(harness.server);
			await agent.post("/login").type("form").send({
				email: "res@example.com",
				password: "password123",
			});

			const response = await agent.get("/oauth/authorize").query({
				client_id: TEST_CLIENT_ID,
				redirect_uri: TEST_REDIRECT_URI,
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
				resource: "http://localhost:3000/mcp",
			});

			expect(response.status).toBe(200);
		});
	});
});

describe("consent seed save on approve", () => {
	const DAY_MS = 24 * 60 * 60 * 1000;

	async function registerMcpClient(harness: ReturnType<typeof useApp>): Promise<string> {
		const registration = await request(harness.server)
			.post("/oauth/register")
			.send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "An Assistant" });
		return registration.body.client_id;
	}

	async function loginFreshUser(
		harness: ReturnType<typeof useApp>,
		email: string,
	): Promise<{ agent: ReturnType<typeof request.agent>; userId: UserId }> {
		const created = await harness.auth.createUser({ email, password: "password123" });
		assert(created.ok, "user should be created");
		const agent = request.agent(harness.server);
		await agent.post("/login").type("form").send({ email, password: "password123" });
		return { agent, userId: created.userId };
	}

	async function approve(
		agent: ReturnType<typeof request.agent>,
		clientId: string,
		redirectUri: string,
	) {
		const pkce = generatePKCE();
		return agent.post("/oauth/authorize").type("form").send({
			client_id: clientId,
			redirect_uri: redirectUri,
			response_type: "code",
			code_challenge: pkce.challenge,
			code_challenge_method: "S256",
			state: "seed-state",
			disclosure_version: "2026-12-26",
			action: "approve",
		});
	}

	it("authorises an MCP client without automatically saving a founder article", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "seed-me@example.com");
		const response = await approve(agent, clientId, CLAUDE_CALLBACK);
		expect(response.status).toBe(302);
		const location = new URL(response.headers.location);
		expect(location.origin + location.pathname).toBe(CLAUDE_CALLBACK);
		expect(location.searchParams.get("code")).toBeTruthy();
		expect(location.searchParams.get("state")).toBe("seed-state");
		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toEqual([]);
	});

	it("does not seed for a built-in client — an extension or native app authorising keeps the empty-list behaviour", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent, userId } = await loginFreshUser(harness, "builtin@example.com");

		const response = await approve(agent, TEST_CLIENT_ID, TEST_REDIRECT_URI);

		expect(response.status).toBe(302);
		expect(new URL(response.headers.location).searchParams.get("code")).toBeTruthy();
		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("does not seed when the account already has a saved article", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "hassaves@example.com");
		await harness.articleStore.saveArticle({
			userId,
			url: "https://prior.example.com/read-me",
			metadata: { title: "Prior", siteName: "prior.example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "web" },
			savedAt: new Date(),
			saveTrigger: "manual",
		});

		await approve(agent, clientId, CLAUDE_CALLBACK);

		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(1);
	});

	it("does not seed a locked account (email unverified past the window)", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.now = () => new Date(Date.now() + 8 * DAY_MS);
		const harness = useApp(fixture);
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "locked@example.com");

		await approve(agent, clientId, CLAUDE_CALLBACK);

		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("does not seed a free-plan account (cancelled subscription)", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "readonly@example.com");
		await harness.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_x", customerId: "cus_x" });
		await harness.subscriptionProviders.markCancelledByUserId({ userId });

		await approve(agent, clientId, CLAUDE_CALLBACK);

		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("does not seed on deny", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "deny@example.com");

		await agent.post("/oauth/authorize").type("form").send({
			client_id: clientId,
			redirect_uri: CLAUDE_CALLBACK,
			state: "deny-state",
			action: "deny",
		});

		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("does not seed and does not throw when the approve carries no client_id", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent, userId } = await loginFreshUser(harness, "noclient@example.com");
		const pkce = generatePKCE();

		await agent.post("/oauth/authorize").type("form").send({
			redirect_uri: CLAUDE_CALLBACK,
			response_type: "code",
			code_challenge: pkce.challenge,
			code_challenge_method: "S256",
			disclosure_version: "2026-12-26",
			action: "approve",
		});

		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("authorisation leaves the save pipeline idle", async () => {
		const fixture = {
			...createDefaultTestAppFixture(TEST_APP_ORIGIN),
			freshness: {
				refreshArticleIfStale: async () => {
					throw new Error("boom");
				},
			},
		};
		const harness = useApp(fixture);
		const clientId = await registerMcpClient(harness);
		const { agent, userId } = await loginFreshUser(harness, "boom@example.com");
		const response = await approve(agent, clientId, CLAUDE_CALLBACK);
		expect(response.status).toBe(302);
		expect(new URL(response.headers.location).searchParams.get("code")).toBeTruthy();
		expect((await harness.articleStore.findArticlesByUser({ userId })).articles).toEqual([]);
	});
});
