import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initGetSessionUserId } from "./get-session-user-id";

/** Returns the given row as the GetItem result, or an empty result (no Item)
 * when `row` is undefined — mirroring DynamoDB's miss. */
function createFakeClient(row?: Record<string, unknown>): DynamoDBDocumentClient {
	const client: Partial<DynamoDBDocumentClient> = {
		send: (async () => (row ? { Item: row } : {})) as DynamoDBDocumentClient["send"],
	};
	return client as DynamoDBDocumentClient;
}

function initWith(row?: Record<string, unknown>) {
	return initGetSessionUserId({
		observeSession: () => {},
		client: createFakeClient(row),
		sessionsTableName: "sessions",
	});
}

const FUTURE = Math.floor(Date.now() / 1000) + 3600;
const PAST = Math.floor(Date.now() / 1000) - 3600;

describe("initGetSessionUserId", () => {
	it("records a storage failure separately from a missing or expired session", async () => {
		const observed: unknown[] = [];
		const error = new Error("database unavailable");
		const client: Partial<DynamoDBDocumentClient> = { send: (async () => { throw error; }) as DynamoDBDocumentClient["send"] };
		const lookup = initGetSessionUserId({ client: client as DynamoDBDocumentClient, sessionsTableName: "sessions", observeSession: event => { observed.push(event); } });
		await expect(lookup("cookie")).rejects.toBe(error);
		expect(observed).toEqual([{ event: "session_unavailable", sessionId: "cookie", reason: "lookup_error" }]);
	});
	it("returns the principal for a live session row", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
			emailVerified: true,
		});

		expect(await getSessionUserId("sid")).toEqual({ userId: "user-1", emailVerified: true, ageLocked: false, expiresAt: FUTURE });
	});

	it("treats a missing emailVerified attribute as not verified", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
		});

		expect(await getSessionUserId("sid")).toEqual({ userId: "user-1", emailVerified: false, ageLocked: false, expiresAt: FUTURE });
	});

	it("carries the age lock the session was created with", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
			emailVerified: true,
			ageLocked: true,
		});

		expect(await getSessionUserId("sid")).toEqual({ userId: "user-1", emailVerified: true, ageLocked: true, expiresAt: FUTURE });
	});

	it("carries the reader's language choice copied onto the session row", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
			emailVerified: true,
			locale: "en-AU",
		});

		expect(await getSessionUserId("sid")).toStrictEqual({ userId: "user-1", emailVerified: true, ageLocked: false, expiresAt: FUTURE, locale: "en-AU" });
	});

	it("carries the language the reader's browser last asked for, copied onto the session row", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
			emailVerified: true,
			systemLocale: "en-AU",
		});

		expect(await getSessionUserId("sid")).toStrictEqual({ userId: "user-1", emailVerified: true, ageLocked: false, expiresAt: FUTURE, systemLocale: "en-AU" });
	});

	it("omits the language when the session row holds no choice", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: FUTURE,
			emailVerified: true,
		});

		expect(await getSessionUserId("sid")).toStrictEqual({ userId: "user-1", emailVerified: true, ageLocked: false, expiresAt: FUTURE });
	});

	it("returns null when no row exists", async () => {
		expect(await initWith()("sid")).toBeNull();
	});

	it("returns null for an expired row even though it is still present", async () => {
		const getSessionUserId = initWith({
			sessionId: "sid",
			userId: "user-1",
			expiresAt: PAST,
			emailVerified: true,
		});

		expect(await getSessionUserId("sid")).toBeNull();
	});
});
