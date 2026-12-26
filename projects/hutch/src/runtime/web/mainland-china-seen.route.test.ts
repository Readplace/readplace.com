import assert from "node:assert/strict";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER } from "@packages/viewer-identity";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import request from "supertest";
import { TEST_EDGE_SECRET, type TestAppHarness, useTestServer } from "../test-app";
import { SIREN_MEDIA_TYPE } from "./api/siren";
import { STOREFRONT_COOKIE_NAME, STOREFRONT_HEADER } from "./generated-content-of";
import { saveAccessTokenForClient } from "./test-helpers/oauth-token";

const useApp = useTestServer();

const VIEWED_FROM_CHINA = { [EDGE_SECRET_HEADER]: TEST_EDGE_SECRET, [VIEWER_COUNTRY_HEADER]: "CN" };
const VIEWED_FROM_AUSTRALIA = { [EDGE_SECRET_HEADER]: TEST_EDGE_SECRET, [VIEWER_COUNTRY_HEADER]: "AU" };
const SEEN_AT = new Date("2026-12-26T10:00:00.000Z");

async function reader(fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN)) {
	fixture.shared.now = () => SEEN_AT;
	const recorded = jest.spyOn(fixture.auth, "recordMainlandChinaSeen");
	const harness = useApp(fixture);
	const created = await fixture.auth.createUser({ email: "china-reader@example.com", password: "password123" });
	assert(created.ok, "User creation failed");
	const { userId } = created;
	const session = await fixture.auth.createSession({ userId, emailVerified: true });
	return {
		harness,
		userId,
		recorded,
		sessionCookie: `${SESSION_COOKIE_NAME}=${session}`,
		seenAt: async () => {
			const contact = await fixture.auth.findUserContactByUserId(userId);
			assert(contact, "the reader's contact must exist");
			return contact.mainlandChinaSeenAt;
		},
	};
}

function appToken(subject: { harness: TestAppHarness; userId: Awaited<ReturnType<typeof reader>>["userId"] }) {
	return saveAccessTokenForClient(subject.harness, { userId: subject.userId, clientId: "ios-app" });
}

describe("China mainland readers get no AI-written text: remembering a signed-in reader for their emails", () => {
	it.each<{ name: string; headers: Record<string, string>; cookies: string[]; seenAt: string | undefined }>([
		{ name: "a trusted edge stating CN", headers: VIEWED_FROM_CHINA, cookies: [], seenAt: SEEN_AT.toISOString() },
		{ name: "the China storefront cookie", headers: {}, cookies: [`${STOREFRONT_COOKIE_NAME}=CHN`], seenAt: SEEN_AT.toISOString() },
		{ name: "a trusted edge stating another country", headers: VIEWED_FROM_AUSTRALIA, cookies: [], seenAt: undefined },
		{ name: "no signal", headers: {}, cookies: [], seenAt: undefined },
	])("records $seenAt for a cookie sign-in with $name", async ({ headers, cookies, seenAt }) => {
		const subject = await reader();

		const response = await request(subject.harness.server)
			.get("/privacy")
			.set({ ...headers, Cookie: [subject.sessionCookie, ...cookies].join("; ") });

		expect(response.status).toBe(200);
		expect(await subject.seenAt()).toBe(seenAt);
	});

	it("records a reader whose account the age lock has paused, on a page the lock answers", async () => {
		const subject = await reader();
		await subject.harness.auth.markAgeLocked({ userId: subject.userId, at: SEEN_AT.toISOString() });
		const session = await subject.harness.auth.createSession({ userId: subject.userId, emailVerified: true });

		const response = await request(subject.harness.server)
			.get("/queue")
			.set({ ...VIEWED_FROM_CHINA, Cookie: `${SESSION_COOKIE_NAME}=${session}` });

		expect(response.status).toBe(403);
		expect(await subject.seenAt()).toBe(SEEN_AT.toISOString());
	});

	it("writes nothing for a signed-out visitor with a signal", async () => {
		const { harness, recorded } = await reader();

		const response = await request(harness.server).get("/privacy").set(VIEWED_FROM_CHINA);

		expect(response.status).toBe(200);
		expect(recorded).toHaveBeenCalledTimes(0);
	});

	it.each<{ name: string; headers: Record<string, string>; seenAt: string | undefined }>([
		{ name: "the China storefront header", headers: { [STOREFRONT_HEADER]: "CHN" }, seenAt: SEEN_AT.toISOString() },
		{ name: "a trusted edge stating CN", headers: VIEWED_FROM_CHINA, seenAt: SEEN_AT.toISOString() },
		{ name: "another storefront", headers: { [STOREFRONT_HEADER]: "AUS" }, seenAt: undefined },
	])("records $seenAt for an app request with $name", async ({ headers, seenAt }) => {
		const subject = await reader();

		const response = await request(subject.harness.server)
			.get("/queue")
			.set({ ...headers, Accept: SIREN_MEDIA_TYPE, Authorization: `Bearer ${await appToken(subject)}` });

		expect(response.status).toBe(200);
		expect(await subject.seenAt()).toBe(seenAt);
	});

	it("writes nothing for an assistant's MCP request from a computer in China", async () => {
		const subject = await reader();

		const response = await request(subject.harness.server)
			.post("/mcp")
			.set({ ...VIEWED_FROM_CHINA, Accept: "application/json, text/event-stream", Authorization: `Bearer ${await appToken(subject)}` })
			.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });

		expect(response.status).toBe(200);
		expect(subject.recorded).toHaveBeenCalledTimes(0);
	});

	it.each([
		{ thrown: new Error("throttled"), error: new Error("throttled") },
		{ thrown: "throttled", error: undefined },
	])("still serves the page when the write throws $thrown, and logs the reader by user id", async ({ thrown, error }) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const logged: Array<{ message: string; error: Error | undefined }> = [];
		fixture.shared.logError = (message, cause) => {
			logged.push({ message, error: cause });
		};
		fixture.auth.recordMainlandChinaSeen = async () => {
			throw thrown;
		};
		const subject = await reader(fixture);

		const response = await request(subject.harness.server)
			.get("/privacy")
			.set({ ...VIEWED_FROM_CHINA, Cookie: subject.sessionCookie });

		expect(response.status).toBe(200);
		expect(logged).toEqual([
			{ message: `[mainland-china-seen] recording the reader failed; serving the request (user ${subject.userId})`, error },
		]);
	});
});
