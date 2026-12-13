import assert from "node:assert/strict";
import request from "supertest";
import { authenticatedUserIdFrom, hashPassword, verifyPassword } from "@packages/domain/user";
import { noopLogger } from "@packages/logger";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { useLoopbackServer } from "@packages/web-test-harness";
import { GlobalNav, HtmxOmitted } from "@packages/web-shell";
import { type ResolveLogin, SESSION_COOKIE_NAME, initResolveLogin } from "@packages/web-session";
import type { StoreSignedInLocale } from "@packages/web-shell/reader-locale-negotiation";
import { createBlogApp } from "./app";

const serve = useLoopbackServer();

const guestResolver: ResolveLogin = async () => ({ isAuthenticated: false });

const signedInAu: ResolveLogin = async (cookieHeader) =>
	cookieHeader === "hutch_sid=au"
		? {
				isAuthenticated: true,
				userId: authenticatedUserIdFrom("user-au"),
				emailVerified: true,
				ageLocked: false,
				sessionExpiresAt: 1_800_000_000,
				locale: "en-AU",
			}
		: { isAuthenticated: false };

function makeServer(resolveLogin: ResolveLogin, setUserLocale: StoreSignedInLocale = async () => true) {
	return serve(
		createBlogApp(
			{ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted },
			{
				resolveLogin,
				setUserLocale,
				analyticsLogger: noopLogger,
				salt: "test-salt",
				now: () => new Date("2026-07-01T00:00:00.000Z"),
				generateVisitorId: () => "00000000-0000-4000-8000-000000000000",
				secureCookies: false,
				ownHost: "readplace.test",
				edgeSecret: "",
				appOrigin: "https://readplace.test",
			},
		),
	);
}

function localeCookieOf(setCookie: string | string[] | undefined): string | undefined {
	const cookies = Array.isArray(setCookie) ? setCookie : setCookie === undefined ? [] : [setCookie];
	return cookies.find((cookie) => cookie.startsWith("readplace_locale="));
}

describe("blog-site reader locale", () => {
	it("serves en-US with Content-Language and Vary when the reader states no language", async () => {
		const response = await request(makeServer(guestResolver)).get("/blog");

		expect(response.status).toBe(200);
		expect(response.headers["content-language"]).toBe("en-US");
		expect(response.headers.vary).toMatch(/Accept-Language/);
		expect(response.text).toContain('<html lang="en-US">');
	});

	it("serves en-AU to a reader whose browser asks for en-AU", async () => {
		const response = await request(makeServer(guestResolver)).get("/blog").set("Accept-Language", "en-AU");

		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.text).toContain('<html lang="en-AU">');
	});

	it("stores a signed-out reader's ?locale choice in the cookie and redirects without the parameter", async () => {
		const response = await request(makeServer(guestResolver)).get("/blog?x=1&locale=en-AU&y=2");

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/blog?x=1&y=2");
		expect(response.headers["cache-control"]).toBe("no-store");
		const cookie = localeCookieOf(response.headers["set-cookie"]);
		expect(cookie).toMatch(/^readplace_locale=en-AU;/);
		expect(cookie).toMatch(/HttpOnly/);
		expect(cookie).toMatch(/SameSite=Lax/);
	});

	it("lets the signed-out reader's cookie win over Accept-Language", async () => {
		const response = await request(makeServer(guestResolver))
			.get("/blog")
			.set("Cookie", "readplace_locale=en-AU")
			.set("Accept-Language", "en-US");

		expect(response.headers["content-language"]).toBe("en-AU");
	});

	it("redirects a signed-in reader's ?locale without setting a cookie", async () => {
		const response = await request(makeServer(signedInAu)).get("/blog?locale=en-US").set("Cookie", "hutch_sid=au");

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/blog");
		expect(localeCookieOf(response.headers["set-cookie"])).toBeUndefined();
	});

	it("stores a signed-in reader's ?locale choice on the user row and serves it on the next request", async () => {
		const auth = initInMemoryAuth({ hashPassword, verifyPassword, now: () => new Date("2026-07-01T00:00:00.000Z") });
		const created = await auth.createUser({ email: "reader@example.com", password: "password123" });
		assert(created.ok, "the reader must be created");
		const sessionId = await auth.createSession({ userId: created.userId, emailVerified: true });
		const writes = jest.spyOn(auth, "setUserLocale");
		const server = makeServer(
			initResolveLogin({ getSessionUserId: auth.getSessionUserId, logger: noopLogger }),
			auth.setUserLocale,
		);
		const cookie = `${SESSION_COOKIE_NAME}=${sessionId}`;

		const response = await request(server).get("/blog?locale=en-AU").set("Cookie", cookie);

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/blog");
		expect(writes).toHaveBeenCalledWith({ userId: created.userId, locale: "en-AU" });
		const row = await auth.findUserById(created.userId);
		assert(row, "the reader's row must exist");
		expect(row.locale).toBe("en-AU");

		const next = await request(server).get("/blog").set("Cookie", cookie).set("Accept-Language", "en-US");

		expect(next.headers["content-language"]).toBe("en-AU");
		expect(next.text).toContain('<html lang="en-AU">');
	});

	it("serves a signed-in reader the language stored on their session", async () => {
		const response = await request(makeServer(signedInAu))
			.get("/blog")
			.set("Cookie", "hutch_sid=au")
			.set("Accept-Language", "en-US");

		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.text).toContain('<html lang="en-AU">');
	});
});
