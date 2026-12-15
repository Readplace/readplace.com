import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { useTestServer, loginAgent } from "../test-app";
import { createAccessToken } from "./test-helpers/oauth-token";
import { SIREN_MEDIA_TYPE } from "./api/siren";

const useApp = useTestServer();

const US_SPELLING = "Complete the OAuth sign-in to authorize ChatGPT.";
const AU_SPELLING = "Complete the OAuth sign-in to authorise ChatGPT.";
const HTML = "text/html,application/xhtml+xml";

function setCookies(response: { headers: Record<string, string | string[] | undefined> }): string[] {
	const raw = response.headers["set-cookie"];
	if (raw === undefined) return [];
	return Array.isArray(raw) ? raw : [raw];
}

function localeCookieOf(response: { headers: Record<string, string | string[] | undefined> }): string | undefined {
	return setCookies(response).find((cookie) => cookie.startsWith("readplace_locale="));
}

function documentLanguage(html: string): string | null {
	return new JSDOM(html).window.document.documentElement.getAttribute("lang");
}

async function signedInReader(harness: ReturnType<ReturnType<typeof useTestServer>>, email: string) {
	await harness.auth.createUser({ email, password: "password123" });
	const lookup = await harness.auth.findUserByEmail(email);
	assert(lookup, "the reader's account must exist");
	const first = await harness.auth.createSession({ userId: lookup.userId, emailVerified: true });
	const second = await harness.auth.createSession({ userId: lookup.userId, emailVerified: true });
	return {
		userId: lookup.userId,
		firstSession: first,
		secondSession: second,
		firstCookie: `${SESSION_COOKIE_NAME}=${first}`,
		secondCookie: `${SESSION_COOKIE_NAME}=${second}`,
	};
}

describe("the reader's language on hutch", () => {
	describe("negotiation", () => {
		it("serves a page in en-US when the request names no language", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp").set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-US");
			expect(response.headers.vary).toContain("Accept-Language");
			expect(documentLanguage(response.text)).toBe("en-US");
			expect(response.text).toContain(US_SPELLING);
		});

		it("serves a signed-out page in en-AU with Australian spelling when Accept-Language asks for en-AU", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp").set("Accept", HTML).set("Accept-Language", "en-AU");

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(documentLanguage(response.text)).toBe("en-AU");
			expect(response.text).toContain(AU_SPELLING);
			expect(response.text).not.toContain(US_SPELLING);
		});

		it.each([
			["en-AU", "en-AU"],
			["en", "en-US"],
			["en-US", "en-US"],
			["*", "en-US"],
			["en;q=0.9,en-AU;q=0.8", "en-US"],
			["en-GB", "en-US"],
			["en-NZ", "en-US"],
			["fr", "en-US"],
			["", "en-US"],
		])("answers Accept-Language %p with %s", async (acceptLanguage, expected) => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp").set("Accept", HTML).set("Accept-Language", acceptLanguage);

			expect(response.headers["content-language"]).toBe(expected);
		});
	});

	describe("signed out with ?locale", () => {
		it("stores the choice in the language cookie and redirects to the same URL without the parameter", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp?x=1&locale=en-AU&y=2").set("Accept", HTML);

			expect(response.status).toBe(302);
			expect(response.headers.location).toBe("/mcp?x=1&y=2");
			expect(response.headers["cache-control"]).toBe("no-store");
			const cookie = localeCookieOf(response);
			assert(cookie, "the language cookie must be set");
			expect(cookie).toMatch(/^readplace_locale=en-AU;/);
			expect(cookie).toContain("Max-Age=31536000");
			expect(cookie).toContain("HttpOnly");
			expect(cookie).toContain("SameSite=Lax");
			expect(cookie).not.toContain("Domain=");
		});

		it("lets the stored cookie win over Accept-Language on the next request", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server)
				.get("/mcp")
				.set("Accept", HTML)
				.set("Accept-Language", "en-US")
				.set("Cookie", "readplace_locale=en-AU");

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(response.text).toContain(AU_SPELLING);
		});
	});

	describe("signed in with ?locale", () => {
		it("stores the choice on the account and every session, sets no cookie, and serves both sessions in en-AU", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "locale-signed-in@example.com");

			const response = await request(harness.server)
				.get("/mcp?locale=en-AU")
				.set("Accept", HTML)
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(302);
			expect(response.headers.location).toBe("/mcp");
			expect(localeCookieOf(response)).toBeUndefined();
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBe("en-AU");
			expect((await harness.auth.getSessionUserId(reader.firstSession))?.locale).toBe("en-AU");
			expect((await harness.auth.getSessionUserId(reader.secondSession))?.locale).toBe("en-AU");

			for (const cookie of [reader.firstCookie, reader.secondCookie]) {
				const page = await request(harness.server).get("/mcp").set("Accept", HTML).set("Cookie", cookie);
				expect(page.headers["content-language"]).toBe("en-AU");
				expect(page.text).toContain(AU_SPELLING);
			}
		});

		it("lets the account's stored choice win over a language cookie", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "locale-stored@example.com");
			await harness.auth.setUserLocale({ userId: reader.userId, locale: "en-AU" });

			const response = await request(harness.server)
				.get("/mcp")
				.set("Accept", HTML)
				.set("Cookie", `${reader.firstCookie}; readplace_locale=en-US`);

			expect(response.headers["content-language"]).toBe("en-AU");
		});

		it("writes nothing when the account already holds the requested language", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "locale-same@example.com");
			await fixture.auth.setUserLocale({ userId: reader.userId, locale: "en-AU" });
			const writes = jest.spyOn(fixture.auth, "setUserLocale");

			const response = await request(harness.server)
				.get("/mcp?locale=en-AU")
				.set("Accept", HTML)
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(302);
			expect(writes).not.toHaveBeenCalled();
		});

		it("writes nothing for a deleted account and still redirects", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "locale-deleted@example.com");
			await harness.auth.markAccountDeleted({ userId: reader.userId, at: new Date().toISOString() });

			const response = await request(harness.server)
				.get("/mcp?locale=en-AU")
				.set("Accept", HTML)
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(302);
			expect(response.headers.location).toBe("/mcp");
			expect(localeCookieOf(response)).toBeUndefined();
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBeUndefined();
		});
	});

	describe("ignored overrides", () => {
		it("answers HEAD with ?locale like any HEAD", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).head("/mcp?locale=en-AU").set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(localeCookieOf(response)).toBeUndefined();
			expect(response.headers["content-language"]).toBe("en-US");
		});

		it.each([
			"/mcp?locale=fr",
			"/mcp?locale=",
			"/mcp?locale=en-AU&locale=en-US",
		])("renders %s without a redirect, a cookie or a write", async (path) => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const writes = jest.spyOn(fixture.auth, "setUserLocale");
			const { server } = useApp(fixture);

			const response = await request(server).get(path).set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(localeCookieOf(response)).toBeUndefined();
			expect(writes).not.toHaveBeenCalled();
		});
	});

	describe("redirect target", () => {
		it.each([
			"//evil.example/mcp?locale=en-AU",
			"/\\evil.example/mcp?locale=en-AU",
			"/%2F%2Fevil.example?locale=en-AU",
		])("keeps %s on this site", async (path) => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get(path).set("Accept", HTML);

			expect(response.status).toBe(302);
			expect(response.headers.location).toMatch(/^\/[^/\\]/);
		});
	});

	describe("bearer-token requests", () => {
		it("ignores ?locale and writes nothing", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const writes = jest.spyOn(fixture.auth, "setUserLocale");
			const harness = useApp(fixture);
			const accessToken = await createAccessToken(harness);

			const response = await request(harness.server)
				.get("/queue?locale=en-AU")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);

			expect(response.status).toBe(200);
			expect(localeCookieOf(response)).toBeUndefined();
			expect(writes).not.toHaveBeenCalled();
		});

		it("answers in the language Accept-Language names", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const accessToken = await createAccessToken(harness);

			const response = await request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Accept-Language", "en-AU")
				.set("Authorization", `Bearer ${accessToken}`);

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-AU");
		});
	});

	describe("other headers", () => {
		it("sends no Content-Language with a client-dist asset", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/client-dist/htmx.client.js").set("Accept-Language", "en-AU");

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBeUndefined();
		});

		it.each(["/account/status", "/account/invoices"])("varies %s on both Cookie and Accept-Language", async (path) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get(path).set("User-Agent", BROWSER_USER_AGENT);

			expect(response.status).toBe(200);
			expect(response.headers.vary).toContain("Cookie");
			expect(response.headers.vary).toContain("Accept-Language");
		});

		it("varies the readlist card on both Cookie and Accept-Language", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/queue/save").type("form").send({ url: "https://example.com/locale-card" });
			const listing = new JSDOM((await agent.get("/queue")).text).window.document;
			const id = listing
				.querySelector("[data-test-article-list] .readlist-article")
				?.getAttribute("data-test-article");
			assert(id, "the saved article must be listed");

			const response = await agent.get(`/queue/${id}/card`);

			expect(response.status).toBe(200);
			expect(response.headers.vary).toContain("Cookie");
			expect(response.headers.vary).toContain("Accept-Language");
		});
	});
});
