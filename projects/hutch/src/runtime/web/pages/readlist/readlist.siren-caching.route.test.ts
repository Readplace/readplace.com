import { NATIVE_CLIENT_HEADER } from "@packages/web-shell";
import assert from "node:assert/strict";
import request from "supertest";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { HOME_READLIST_HEADER, SAVE_CONTINUITY_HEADER } from "../../onboarding/native-client";
import { SIREN_DISCOVERY_MAX_AGE_SECONDS } from "../../siren-discovery-cache";
import { createAccessToken } from "../../test-helpers/oauth-token";
import { useTestServer, loginAgent } from "../../../test-app";

const useApp = useTestServer();

function varyFields(header: string | undefined): string[] {
	assert(header, "Vary header must be set on the Siren collection");
	return header.split(",").map((field) => field.trim().toLowerCase());
}

describe("Siren discovery caching (GET /queue)", () => {
	it("lets the iOS app hold the collection for the server-defined lifetime, keyed on every header that shapes it", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`)
			.set(NATIVE_CLIENT_HEADER, "ios");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe(
			`private, max-age=${SIREN_DISCOVERY_MAX_AGE_SECONDS}`,
		);
		expect(varyFields(response.headers.vary)).toEqual([
			"accept",
			"accept-language",
			"origin",
			"authorization",
			"user-agent",
			NATIVE_CLIENT_HEADER,
			SAVE_CONTINUITY_HEADER,
			HOME_READLIST_HEADER,
		]);
		const etag = response.headers.etag;
		assert(etag, "the collection must carry an ETag so a stale copy can revalidate");
		expect(etag.startsWith('W/"')).toBe(true);
	});

	it("caches an addressed readlist on the same terms as the mainline, under an ETag of its own", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);
		const readlist = ReadlistSlugSchema.parse("work");
		await harness.articleStore.createReadlistDefinition({
			userId: UserIdSchema.parse("test-user-123"),
			slug: readlist,
			label: "Work",
			createdAt: new Date("2026-03-04T10:00:00.000Z"),
		});
		const readCollection = (path: string) =>
			request(harness.server)
				.get(path)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${token}`)
				.set(NATIVE_CLIENT_HEADER, "ios");

		const mainline = await readCollection("/queue");
		const scoped = await readCollection(`/queue?readlist=${readlist}`);

		expect(scoped.status).toBe(200);
		expect(scoped.headers["cache-control"]).toBe(mainline.headers["cache-control"]);
		expect(varyFields(scoped.headers.vary)).toEqual(varyFields(mainline.headers.vary));
		const etag = scoped.headers.etag;
		assert(etag, "the readlist collection must carry an ETag so a stale copy can revalidate");
		expect(etag.startsWith('W/"')).toBe(true);
		expect(new Set([mainline.headers.etag, etag]).size).toBe(2);
	});

	it("holds the iOS app to revalidation on the redirect that canonicalises a retired-key readlist URL, instead of the collection's lifetime", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);
		const readlist = ReadlistSlugSchema.parse("work");
		await harness.articleStore.createReadlistDefinition({
			userId: UserIdSchema.parse("test-user-123"),
			slug: readlist,
			label: "Work",
			createdAt: new Date("2026-03-04T10:00:00.000Z"),
		});

		const response = await request(harness.server)
			.get(`/queue?queue=${readlist}`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`)
			.set(NATIVE_CLIENT_HEADER, "ios");

		expect([response.status, response.headers.location, response.headers["cache-control"]]).toEqual([
			303,
			`/queue?readlist=${readlist}&status=unread&page=1`,
			"private, no-cache",
		]);
		expect(varyFields(response.headers.vary)).toEqual([
			"accept",
			"accept-language",
			"origin",
			"authorization",
			"user-agent",
			NATIVE_CLIENT_HEADER,
			SAVE_CONTINUITY_HEADER,
			HOME_READLIST_HEADER,
		]);
	});

	it("makes every other Siren client revalidate, so only the app trades freshness for the one-round-trip save", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`);

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(varyFields(response.headers.vary)).toEqual([
			"accept",
			"accept-language",
			"origin",
			"authorization",
			"user-agent",
			NATIVE_CLIENT_HEADER,
			SAVE_CONTINUITY_HEADER,
			HOME_READLIST_HEADER,
		]);
	});

	it("answers a revalidation of an unchanged collection with 304 and no body", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);
		const readCollection = () =>
			request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${token}`)
				.set(NATIVE_CLIENT_HEADER, "ios");

		const first = await readCollection();
		const etag = first.headers.etag;
		assert(etag, "first read must carry an ETag");

		const revalidated = await readCollection().set("If-None-Match", etag);

		expect(revalidated.status).toBe(304);
		expect(revalidated.text).toBe("");
		expect(revalidated.headers.etag).toBe(etag);
	});

	it("re-ships the collection when a save happened since the cached copy was taken", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const token = await createAccessToken(harness);
		const readCollection = () =>
			request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${token}`)
				.set(NATIVE_CLIENT_HEADER, "ios");

		const before = await readCollection();
		const staleEtag = before.headers.etag;
		assert(staleEtag, "first read must carry an ETag");

		const saved = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/siren-caching-save" });
		expect(saved.status).toBe(201);

		const after = await readCollection().set("If-None-Match", staleEtag);

		expect(after.status).toBe(200);
		expect(after.body.entities).toHaveLength(1);
		expect(after.body.entities[0].properties.url).toBe(
			"https://example.com/siren-caching-save",
		);
	});

	it("holds the browser listing for a short window, keyed on every header that shapes it", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/queue");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, max-age=5");
		expect(varyFields(response.headers.vary)).toEqual(["accept", "accept-language", "origin", "cookie"]);
		const etag = response.headers.etag;
		assert(etag, "the browser listing must carry an ETag so a stale copy can revalidate");
		expect(etag.startsWith('W/"')).toBe(true);
	});
});

describe("Siren caching of a find-articles result", () => {
	const NOW = new Date("2026-04-25T12:00:00.000Z");

	it("makes the app ask before reusing a result page, and answers 304 while it holds", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({ ...fixture, shared: { ...fixture.shared, now: () => NOW } });
		const token = await createAccessToken(harness);
		const readResults = (etag?: string) => {
			const pending = request(harness.server)
				.get("/queue?status=unread&find=articles&q=rust&saved=week")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${token}`)
				.set(NATIVE_CLIENT_HEADER, "ios");
			return etag === undefined ? pending : pending.set("If-None-Match", etag);
		};

		const results = await readResults();
		const etag = results.headers.etag;
		assert(etag, "a result page must carry an ETag so a reused copy can revalidate");
		const revalidated = await readResults(etag);
		const plain = await request(harness.server)
			.get("/queue?status=unread")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`)
			.set(NATIVE_CLIENT_HEADER, "ios");

		expect([results.status, results.headers["cache-control"]]).toEqual([200, "private, no-cache"]);
		expect(revalidated.status).toBe(304);
		expect(plain.headers["cache-control"]).toBe(`private, max-age=${SIREN_DISCOVERY_MAX_AGE_SECONDS}`);
	});
});
