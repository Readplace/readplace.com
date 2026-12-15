import assert from "node:assert/strict";
import request from "supertest";
import { EmailLinkOrdinalSchema } from "@packages/domain/inbox";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { loginAgent, useTestServer } from "./test-app";

const useApp = useTestServer();

function localeCookieOf(setCookie: string | string[] | undefined): string | undefined {
	const cookies = Array.isArray(setCookie) ? setCookie : setCookie === undefined ? [] : [setCookie];
	return cookies.find((cookie) => cookie.startsWith("readplace_locale="));
}

async function australianSessionCookie(fixture: ReturnType<typeof createDefaultTestAppFixture>): Promise<string> {
	const created = await fixture.auth.createUser({ email: "au@example.com", password: "password123", locale: "en-AU" });
	assert(created.ok, "the en-AU reader must be created");
	const sessionId = await fixture.auth.createSession({ userId: created.userId, emailVerified: true });
	return `${SESSION_COOKIE_NAME}=${sessionId}`;
}

describe("inbox reader locale", () => {
	it("serves en-US with Content-Language and Vary when the reader states no language", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/inbox");

		expect(response.status).toBe(200);
		expect(response.headers["content-language"]).toBe("en-US");
		expect(response.headers.vary).toMatch(/Accept-Language/);
		expect(response.text).toContain('<html lang="en-US">');
	});

	it("serves en-AU to a reader whose browser asks for en-AU", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/inbox").set("Accept-Language", "en-AU");

		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.text).toContain('<html lang="en-AU">');
	});

	it("stores a signed-out reader's ?locale choice in the cookie and redirects without the parameter", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/inbox?x=1&locale=en-AU&y=2");

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/inbox?x=1&y=2");
		expect(response.headers["cache-control"]).toBe("no-store");
		const cookie = localeCookieOf(response.headers["set-cookie"]);
		expect(cookie).toMatch(/^readplace_locale=en-AU;/);
		expect(cookie).toMatch(/HttpOnly/);
		expect(cookie).toMatch(/SameSite=Lax/);
	});

	it("lets the signed-out reader's cookie win over Accept-Language", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/inbox")
			.set("Cookie", "readplace_locale=en-AU")
			.set("Accept-Language", "en-US");

		expect(response.headers["content-language"]).toBe("en-AU");
	});

	it("stores a signed-in reader's ?locale choice on the user row and serves it on the next request", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const writes = jest.spyOn(fixture.auth, "setUserLocale");
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/inbox?locale=en-AU");

		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/inbox");
		expect(localeCookieOf(response.headers["set-cookie"])).toBeUndefined();
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "the logged-in reader must exist");
		expect(writes).toHaveBeenCalledWith({ userId: user.userId, locale: "en-AU" });
		const row = await fixture.auth.findUserById(user.userId);
		assert(row, "the logged-in reader's row must exist");
		expect(row.locale).toBe("en-AU");

		const next = await agent.get("/inbox").set("Accept-Language", "en-US");

		expect(next.status).toBe(200);
		expect(next.headers["content-language"]).toBe("en-AU");
		expect(next.text).toContain('<html lang="en-AU">');
	});

	it("serves a signed-in reader the language stored on their session", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const cookie = await australianSessionCookie(fixture);

		const response = await request(harness.server)
			.get("/inbox")
			.set("Cookie", `${cookie}; readplace_locale=en-US`)
			.set("Accept-Language", "en-US");

		expect(response.status).toBe(200);
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.text).toContain('<html lang="en-AU">');
	});

	it("varies the link card on both Cookie and Accept-Language", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "the logged-in reader must exist");
		const receivedAtMessageId = "2026-06-24T09:00:00.000Z#<card@x>";
		await fixture.inboxEmail.inboxEmailLinkStore.putLink({
			userId: user.userId,
			receivedAtMessageId,
			ordinal: EmailLinkOrdinalSchema.parse("0000"),
			url: "https://example.com/post",
			resolvedUrl: undefined,
			status: "pending",
			title: undefined,
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: undefined,
			skipReason: undefined,
			anchorText: undefined,
		});

		const response = await agent.get(`/inbox/${encodeURIComponent(receivedAtMessageId)}/links/0000/card`);

		expect(response.status).toBe(200);
		expect(response.headers.vary).toMatch(/Cookie/);
		expect(response.headers.vary).toMatch(/Accept-Language/);
	});
});
