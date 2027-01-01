import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { emailLocaleOf, SUPPORTED_LOCALES } from "@packages/translations/locale";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { useTestServer, loginAgent } from "../test-app";
import { createAccessToken } from "./test-helpers/oauth-token";
import { SIREN_MEDIA_TYPE } from "./api/siren";
import { LANDING_PAGE_CONTENT } from "./pages/landing-pages";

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

function headLinks(html: string) {
	const { document } = new JSDOM(html).window;
	return {
		canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		alternates: Array.from(document.querySelectorAll('link[rel="alternate"][hreflang]')).map((link) => [
			link.getAttribute("hreflang"),
			link.getAttribute("href"),
		]),
	};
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
		it("serves the URL's language and stores it in the language cookie without redirecting", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp?x=1&locale=en-AU&y=2").set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(response.headers.location).toBeUndefined();
			expect(response.headers["content-language"]).toBe("en-AU");
			expect(response.text).toContain(AU_SPELLING);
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

	describe("the footer's language links", () => {
		function languageLinks(html: string): (string | null)[] {
			return Array.from(new JSDOM(html).window.document.querySelectorAll("[data-test-footer-locales] a"), (link) =>
				link.getAttribute("hreflang"),
			);
		}

		it("offer a signed-out reader every language", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/install?client=chrome").set("Accept", HTML);

			expect(languageLinks(response.text)).toEqual([...SUPPORTED_LOCALES]);
		});

		it("win over the language cookie, en-US included", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server)
				.get("/install?client=chrome&locale=en-US")
				.set("Accept", HTML)
				.set("Cookie", "readplace_locale=en-AU");

			expect(response.headers["content-language"]).toBe("en-US");
		});

		it("are not shown to a signed-in reader, whose Account page holds the choice", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "locale-footer@example.com");

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(200);
			expect(languageLinks(response.text)).toEqual([]);
		});
	});

	describe("signed in with ?locale", () => {
		it("serves the account's saved language, sets no cookie and stores nothing", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "locale-signed-in@example.com");
			await fixture.auth.setUserLocale({ userId: reader.userId, locale: "en-US" });
			const writes = jest.spyOn(fixture.auth, "setUserLocale");

			const response = await request(harness.server)
				.get("/mcp?locale=en-AU")
				.set("Accept", HTML)
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-US");
			expect(response.text).toContain(US_SPELLING);
			expect(localeCookieOf(response)).toBeUndefined();
			expect(writes).not.toHaveBeenCalled();
			expect(headLinks(response.text).canonical).toBe("https://readplace.com/mcp");
		});

		it("negotiates from Accept-Language for an account with no saved language, ignoring ?locale", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "locale-unset@example.com");
			const writes = jest.spyOn(fixture.auth, "setUserLocale");

			const response = await request(harness.server)
				.get("/mcp?locale=en-US")
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU")
				.set("Cookie", reader.firstCookie);

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-AU");
			expect(writes).not.toHaveBeenCalled();
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBeUndefined();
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

	});

	describe("ignored overrides", () => {
		it("answers HEAD with ?locale in the URL's language without a cookie", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).head("/mcp?locale=en-AU").set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(localeCookieOf(response)).toBeUndefined();
			expect(response.headers["content-language"]).toBe("en-AU");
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

	describe("hreflang alternates", () => {
		const landingPath = `/${Object.keys(LANDING_PAGE_CONTENT)[0]}`;
		const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

		function alternatesOf(path: string) {
			return [
				["en-US", `https://readplace.com${path}`],
				["en-AU", `https://readplace.com${path}?locale=en-AU`],
				["x-default", `https://readplace.com${path}`],
			];
		}

		it.each(["/", "/install", "/mcp", "/import", "/login", landingPath])(
			"links %s to its en-US, en-AU and x-default versions",
			async (path) => {
				const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

				const bare = await request(server).get(path).set("Accept", HTML).set("User-Agent", GOOGLEBOT);
				const australian = await request(server)
					.get(`${path}?locale=en-AU`)
					.set("Accept", HTML)
					.set("User-Agent", GOOGLEBOT);

				expect(bare.status).toBe(200);
				expect(documentLanguage(bare.text)).toBe("en-US");
				expect(bare.headers["content-language"]).toBe("en-US");
				expect(headLinks(bare.text)).toEqual({
					canonical: `https://readplace.com${path}`,
					alternates: alternatesOf(path),
				});
				expect(australian.status).toBe(200);
				expect(australian.headers.location).toBeUndefined();
				expect(documentLanguage(australian.text)).toBe("en-AU");
				expect(australian.headers["content-language"]).toBe("en-AU");
				expect(headLinks(australian.text)).toEqual({
					canonical: `https://readplace.com${path}?locale=en-AU`,
					alternates: alternatesOf(path),
				});
				expect(localeCookieOf(australian)).toMatch(/^readplace_locale=en-AU;/);
			},
		);

		it("keeps the bare canonical when Accept-Language renders the bare URL in en-AU", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/mcp").set("Accept", HTML).set("Accept-Language", "en-AU");

			expect(documentLanguage(response.text)).toBe("en-AU");
			expect(headLinks(response.text).canonical).toBe("https://readplace.com/mcp");
		});

		it("renders no alternate on a noindex page", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/privacy").set("Accept", HTML);

			expect(response.status).toBe(200);
			expect(headLinks(response.text).alternates).toEqual([]);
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

	describe("the language the browser last asked for", () => {
		it("records it on the account while the page keeps the account's chosen language", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "locale-recorded@example.com");
			await fixture.auth.setUserLocale({ userId: reader.userId, locale: "en-US" });

			const response = await request(harness.server)
				.get("/mcp")
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU,en;q=0.9")
				.set("Cookie", reader.firstCookie);

			expect(response.headers["content-language"]).toBe("en-US");
			expect(response.text).toContain(US_SPELLING);
			const contact = await fixture.auth.findUserContactByUserId(reader.userId);
			expect(contact?.systemLocale).toBe("en-AU");
		});

		it("writes the reader's emails in it once the account follows System Settings", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "locale-system-settings@example.com");
			await fixture.auth.setUserLocale({ userId: reader.userId, locale: "en-US" });
			await request(harness.server)
				.get("/mcp")
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU")
				.set("Cookie", reader.secondCookie);

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.firstCookie)
				.type("form")
				.send({ locale: "system" });
			expect(post.status).toBe(303);

			const contact = await fixture.auth.findUserContactByUserId(reader.userId);
			assert(contact, "the reader's contact must exist");
			expect(emailLocaleOf(contact)).toBe("en-AU");
		});

		it("records nothing for a Bearer request", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const writes = jest.spyOn(fixture.auth, "recordSystemLocale");
			const harness = useApp(fixture);
			const accessToken = await createAccessToken(harness);

			const response = await request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Accept-Language", "en-AU")
				.set("Authorization", `Bearer ${accessToken}`);

			expect(response.status).toBe(200);
			expect(writes).not.toHaveBeenCalled();
		});
	});
});
