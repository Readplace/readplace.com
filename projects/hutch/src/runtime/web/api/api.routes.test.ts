import { NATIVE_CLIENT_HEADER } from "@packages/web-shell";
import assert from "node:assert/strict";
import request from "supertest";
import { loginAgent, useTestServer } from "../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createFakePublishRecrawlLinkInitiated,
	createFakePublishSaveAnonymousLink,
	createNoopLogError,
	initCrawlThenParse,
} from "@packages/test-fixtures";
import { initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { MinutesSchema } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, READLIST_LABEL_MAX_LENGTH, READLIST_MAX_PER_USER, type ReadlistSlug, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { AssignToReadlistOutcome } from "@packages/provider-contracts/article-store";

import { SIREN_MEDIA_TYPE } from "./siren";
import { parseReadlistUrl } from "../pages/readlist/readlist.url";
import { SIREN_DISCOVERY_MAX_AGE_SECONDS } from "../siren-discovery-cache";
import {
	createAccessToken,
	saveAccessTokenForClient,
	saveAccessTokenForUser,
} from "../test-helpers/oauth-token";
import { readlistHref } from "./readlist-href";
import {
	readlistCreateRejections,
	readlistLimitMessage,
	readlistRenameRejections,
	readlistUnknownArticleMessage,
	readlistUnknownDestinationMessage,
} from "../pages/readlist/readlist.error";
import { buildQueryString } from "./collection-query";

const useApp = useTestServer();

async function loginAndSave(
	harness: ReturnType<typeof useApp>,
	params: { email: string; urlCount: number },
) {
	await harness.auth.createUser({ email: params.email, password: "password123" });
	const agent = request.agent(harness.server);
	await agent
		.post("/login")
		.type("form")
		.send({ email: params.email, password: "password123" });
	for (let i = 0; i < params.urlCount; i++) {
		await agent
			.post("/queue/save")
			.type("form")
			.send({ url: `https://example.com/article-${i}` });
	}
	const loginResult = await harness.auth.verifyCredentials({
		email: params.email,
		password: "password123",
	});
	assert(loginResult.ok);
	return loginResult.userId;
}

describe("GET /queue (Siren content negotiation)", () => {
	it("returns 401 without token when requesting Siren", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE);

		expect(response.status).toBe(401);
		expect(response.headers["www-authenticate"]).toBe(
			`Bearer resource_metadata="${TEST_APP_ORIGIN}/.well-known/oauth-protected-resource"`,
		);
		expect(response.body.class).toContain("error");
		expect(response.body.properties.code).toBe("missing-token");
	});

	it("points a client without a token at protected-resource metadata naming the Siren API", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const challenge = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE);

		const pointer = /resource_metadata="([^"]+)"/.exec(challenge.headers["www-authenticate"]);
		assert(pointer, "the 401 must carry a resource_metadata pointer");
		const metadata = await request(harness.server).get(new URL(pointer[1]).pathname);
		expect(metadata.status).toBe(200);
		expect(metadata.body.resource).toBe(TEST_APP_ORIGIN);
		expect(metadata.body.authorization_servers).toEqual([TEST_APP_ORIGIN]);
	});

	it("returns empty collection for new user", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.type).toContain("application/vnd.siren+json");
		expect(response.body.class).toContain("collection");
		expect(response.body.class).toContain("articles");
		expect(response.body.entities).toEqual([]);
	});

	it("returns articles after saving via HTML form", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		await harness.auth.createUser({ email: "test@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "test@example.com", password: "password123" });
		await agent
			.post("/queue/save")
			.type("form")
			.send({ url: "https://example.com/article" });

		const loginResult = await harness.auth.verifyCredentials({ email: "test@example.com", password: "password123" });
		assert(loginResult.ok);
		const userId = loginResult.userId;

		const accessToken = await saveAccessTokenForUser(harness, userId);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.entities).toHaveLength(1);
		expect(response.body.entities[0].rel).toContain("item");
		expect(response.body.entities[0].properties.url).toBe("https://example.com/article");
	});

	it("returns 401 with invalid token", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", "Bearer invalid-token");

		expect(response.status).toBe(401);
		expect(response.headers["www-authenticate"]).toBe(
			`Bearer error="invalid_token", resource_metadata="${TEST_APP_ORIGIN}/.well-known/oauth-protected-resource"`,
		);
		expect(response.body.properties.code).toBe("invalid-token");
	});

	it("supports status filter parameter", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue?status=unread")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.class).toContain("collection");
	});

	it("supports order parameter", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue?order=asc")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.class).toContain("collection");
	});

	it("supports page parameter", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue?page=2")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		const selfLink = response.body.links?.find(
			(l: { rel: string[] }) => l.rel.includes("self"),
		);
		expect(selfLink?.href).toContain("page=2");
	});

	it("pages a browser extension at the size its popup displays", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "ext@example.com", urlCount: 11 });
		const accessToken = await saveAccessTokenForClient(harness, {
			userId,
			clientId: "hutch-chrome-extension",
		});

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.entities).toHaveLength(10);
		expect(response.body.properties.pageSize).toBe(10);
		expect(response.body.properties.pages).toEqual([
			{ label: "1", rel: "current", href: "/queue?status=unread&page=1" },
			{ label: "2", rel: "next", href: "/queue?status=unread&page=2" },
		]);
	});

	it("keeps the iPhone app on the default page size", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "ios@example.com", urlCount: 11 });
		const accessToken = await saveAccessTokenForClient(harness, { userId, clientId: "ios-app" });

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.entities).toHaveLength(11);
		expect(response.body.properties.pageSize).toBe(20);
		expect(response.body.properties.pages).toEqual([
			{ label: "1", rel: "current", href: "/queue?status=unread&page=1" },
		]);
	});

	it("advertises the pages around the one it served", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "pages@example.com", urlCount: 25 });
		const accessToken = await saveAccessTokenForClient(harness, {
			userId,
			clientId: "hutch-chrome-extension",
		});

		const response = await request(harness.server)
			.get("/queue?page=2")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.properties.pages).toEqual([
			{ label: "1", rel: "prev", href: "/queue?status=unread&page=1" },
			{ label: "2", rel: "current", href: "/queue?status=unread&page=2" },
			{ label: "3", rel: "next", href: "/queue?status=unread&page=3" },
		]);
	});

	it("labels the listing's total and advertises both sort orders with newest first current", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "count-and-sort@example.com", urlCount: 4 });
		const accessToken = await saveAccessTokenForClient(harness, {
			userId,
			clientId: "hutch-chrome-extension",
		});

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect({ total: response.body.properties.total, sort: response.body.properties.sort }).toEqual({
			total: { label: "4 Saved Articles" },
			sort: [
				{ label: "Newest first", rel: "current", order: "desc", href: "/queue?status=unread&order=desc" },
				{ label: "Oldest first", rel: "sort", order: "asc", href: "/queue?status=unread&order=asc" },
			],
		});
	});

	it("advertises a single page when a url filter narrows the collection", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "filter@example.com", urlCount: 11 });
		const accessToken = await saveAccessTokenForClient(harness, {
			userId,
			clientId: "hutch-chrome-extension",
		});

		const response = await request(harness.server)
			.get("/queue?url=https%3A%2F%2Fexample.com%2Farticle-3")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.entities).toHaveLength(1);
		expect(response.body.properties.pages).toEqual([
			{
				label: "1",
				rel: "current",
				href: "/queue?status=unread&page=1&url=https%3A%2F%2Fexample.com%2Farticle-3",
			},
		]);
	});

	it("includes search action", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const filterAction = response.body.actions?.find(
			(a: { name: string }) => a.name === "search",
		);
		assert(filterAction, "expected search action");
		expect(filterAction.method).toBe("GET");
		expect(filterAction.fields.map((f: { name: string }) => f.name)).toEqual([
			"status",
			"order",
			"page",
			"url",
		]);
	});

	it("includes save-article action", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const saveAction = response.body.actions?.find(
			(a: { name: string }) => a.name === "save-article",
		);
		assert(saveAction, "expected save-article action");
		expect(saveAction.method).toBe("POST");
		expect(saveAction.fields).toEqual([
			{ name: "url", type: "url" },
			{ name: "readlists", type: "text", maxItems: READLIST_MAX_PER_USER },
			{ name: "pickGesture", type: "hidden" },
		]);
	});

	it("sends a Siren client that names a readlist under the retired queue key to the same listing under the readlist key", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue?queue=default&status=read&order=asc&page=2&url=https%3A%2F%2Fexample.com%2Farticle")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect([response.status, response.headers.location]).toEqual([
			303,
			"/queue?status=read&order=asc&page=2&url=https%3A%2F%2Fexample.com%2Farticle",
		]);
	});

	it("answers the mainline named under the readlist key with the byte-identical collection a shipped client already reads", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const userId = await loginAndSave(harness, { email: "queue-param@example.com", urlCount: 1 });
		const accessToken = await saveAccessTokenForUser(harness, userId);

		const withoutReadlist = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);
		const withReadlist = await request(harness.server)
			.get("/queue?readlist=default")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(withReadlist.status).toBe(200);
		expect(withoutReadlist.body.entities).toHaveLength(1);
		expect(withReadlist.body).toEqual(withoutReadlist.body);
	});
});

describe("POST /queue (Siren save article)", () => {
	it("saves an article and returns Siren entity", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		expect(response.status).toBe(201);
		expect(response.type).toContain("application/vnd.siren+json");
		expect(response.body.class).toContain("article");
		expect(response.body.properties.url).toBe("https://example.com/article");
		expect(response.body.properties.id).toBeDefined();
		expect(response.body.properties.savedAt).toBeDefined();
		expect(response.body.properties.messages).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to your reading list" } },
		]);
	});

	it("points Location at the saved article's self link, which answers that article to the same bearer", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		const saved = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/located" });
		const selfLinks = saved.body.links.filter((link: { rel: string[] }) => link.rel.includes("self"));

		const followed = await request(harness.server)
			.get(saved.headers.location)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect({
			status: saved.status,
			location: saved.headers.location,
			selfLinks,
			followed: [followed.status, followed.body.class, followed.body.properties.id],
		}).toEqual({
			status: 201,
			location: `/queue/${saved.body.properties.id}/card`,
			selfLinks: [{ rel: ["self"], href: saved.headers.location }],
			followed: [200, ["article"], saved.body.properties.id],
		});
	});

	it("points a save-content answer's Location at the saved article's self link", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const saved = await request(harness.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/captured")
			.field("mediaType", "text/html")
			.attach("content", Buffer.from("<html><body><p>captured</p></body></html>"), "content");

		expect([saved.status, saved.headers.location]).toEqual([
			201,
			saved.body.links.find((link: { rel: string[] }) => link.rel.includes("self")).href,
		]);
	});

	it("tells a re-saver of an unread article it was already saved and bumped to the top", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		const saveAgain = () =>
			request(harness.server)
				.post("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.set("Content-Type", "application/json")
				.send({ url: "https://example.com/twice" });
		await saveAgain();

		const response = await saveAgain();

		expect(response.status).toBe(201);
		expect(response.body.properties.messages).toEqual([
			{ type: "success", content: { type: "text/html", body: "Already saved" } },
			{ type: "success", content: { type: "text/html", body: "Bumped to the top of the list" } },
		]);
	});

	it("confirms a re-save of a read article as saved, since it is back in the unread list", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		const saveAgain = () =>
			request(harness.server)
				.post("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.set("Content-Type", "application/json")
				.send({ url: "https://example.com/read-then-saved" });
		const first = await saveAgain();
		await request(harness.server)
			.post(`/queue/${first.body.properties.id}/status`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send({ status: "read" });

		const response = await saveAgain();

		expect(response.status).toBe(201);
		expect(response.body.properties.messages).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to your reading list" } },
		]);
	});

	it("claims no queue move when the merged save wrote nothing", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				saveArticle: async (params) => ({
					...(await fixture.articleStore.saveArticle(params)),
					createdUserArticle: false,
					wroteUserArticle: false,
				}),
			},
		});
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/kept-position" });

		expect(response.status).toBe(201);
		expect(response.body.properties.messages).toEqual([
			{ type: "success", content: { type: "text/html", body: "Already saved" } },
		]);
	});

	it("returns 422 for invalid URL", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "not-a-url" });

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-url");
	});

	it("returns the article collection for a non-saveable scheme", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/already-saved" });

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "chrome://newtab/" });

		expect(response.status).toBe(422);
		expect(response.body.class).toEqual(["collection", "articles"]);
		expect(response.body.entities).toHaveLength(1);
		expect(response.body.entities[0].properties.url).toBe(
			"https://example.com/already-saved",
		);
		expect(response.body.properties.warning).toEqual({
			code: "unsupported_scheme",
			message: expect.stringMatching(/http/),
		});
	});

	it("carries neither a total nor a sort on the refusal, whose collection lists every status", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "chrome://newtab/" });

		expect(response.status).toBe(422);
		expect(Object.keys(response.body.properties).sort()).toEqual([
			"browseReadlists",
			"pageSize",
			"pages",
			"readlists",
			"tabs",
			"warning",
		]);
	});

	it("returns the article collection with a private_network warning when the host is local", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "http://localhost:3000/queue" });

		expect(response.status).toBe(422);
		expect(response.body.class).toEqual(["collection", "articles"]);
		expect(response.body.properties.warning).toEqual({
			code: "private_network",
			message: expect.stringMatching(/[Pp]rivate-network/),
		});
	});

	it("returns the article collection with a private_network warning for a .home.arpa host", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "http://router.home.arpa/" });

		expect(response.status).toBe(422);
		expect(response.body.properties.warning.code).toBe("private_network");
	});

	it("returns 401 without token", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		expect(response.status).toBe(401);
	});

	it("returns 406 when session-authenticated user POSTs without Siren Accept", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		await harness.auth.createUser({ email: "test@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "test@example.com", password: "password123" });

		const response = await agent
			.post("/queue")
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		expect(response.status).toBe(406);
	});

	it("returns 201 with fallback article when fetch fails", async () => {
		const crawlArticle = async () => ({ status: "failed" as const, decision: undefined });
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({ logWarn: jest.fn(), coverageRules: { inspect: () => [] }, siteRules: [], readabilityAdditions, logError: createNoopLogError() }).parseHtml });
		const applyParseResult = createFakeApplyParseResult({
			articleStore: fixture.articleStore,
			articleCrawl: fixture.articleCrawl,
			parseArticle,
		});
		const harness = useApp({
			...fixture,
			parser: { parseArticle, crawlArticle },
			events: {
				publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
				publishLinkQueued: fixture.events.publishLinkQueued,
				publishLinkDequeued: fixture.events.publishLinkDequeued,
				publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
				publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
				publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
				publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
				publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
				publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
				publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
				publishRemoveMyContent: fixture.events.publishRemoveMyContent,
				publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
				publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
				publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
			},
		});
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/broken" });

		expect(response.status).toBe(201);
		expect(response.body.properties.title).toBe("Article from example.com");
	});

	it("does not advertise a delete action on a saved article — deletion is website-only", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const deleteAction = response.body.actions?.find(
			(a: { name: string }) => a.name === "delete",
		);
		expect(deleteAction).toBeUndefined();
	});

	it("includes update-status action on saved article", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const updateStatus = response.body.actions?.find(
			(a: { name: string }) => a.name === "update-status",
		);
		assert(updateStatus, "expected update-status action");
		expect(updateStatus.method).toBe("POST");
		expect(updateStatus.href).toContain("/status");
		expect(updateStatus.type).toBe("application/x-www-form-urlencoded");
		expect(updateStatus.fields).toEqual([
			{ name: "status", type: "hidden", value: "read" },
		]);
	});
});

describe("GET /queue status tabs (Siren)", () => {
	async function saveAndMarkRead(harness: ReturnType<typeof useApp>, accessToken: string) {
		const saveResponse = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/read-me" });
		const articleId: string = saveResponse.body.properties.id;
		await request(harness.server)
			.post(`/queue/${articleId}/status`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send({ status: "read" });
		return articleId;
	}

	it("advertises both tabs with the served one current and a toggle back to unread on each read item", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		const articleId = await saveAndMarkRead(harness, accessToken);

		const response = await request(harness.server)
			.get("/queue?status=read")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.properties.tabs).toEqual([
			{ label: "To Read", rel: "tab", href: "/queue?status=unread" },
			{ label: "Read", rel: "current", href: "/queue?status=read" },
		]);
		expect(response.body.entities.map((e: { properties: { id: string } }) => e.properties.id)).toEqual([articleId]);
		const updateStatus = response.body.entities[0].actions.find(
			(a: { name: string }) => a.name === "update-status",
		);
		expect(updateStatus).toEqual(
			expect.objectContaining({
				title: "Mark as unread",
				href: `/queue/${articleId}/status?status=read`,
				fields: [{ name: "status", type: "hidden", value: "unread" }],
			}),
		);
	});

	it("marks the To Read tab current on the default listing", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.properties.tabs).toEqual([
			{ label: "To Read", rel: "current", href: "/queue?status=unread" },
			{ label: "Read", rel: "tab", href: "/queue?status=read" },
		]);
	});

	it("marks oldest first current when the listing is served oldest first", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue?order=asc")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.body.properties.sort).toEqual([
			{ label: "Newest first", rel: "sort", order: "desc", href: "/queue?status=unread&order=desc" },
			{ label: "Oldest first", rel: "current", order: "asc", href: "/queue?status=unread&order=asc" },
		]);
	});

	it("sends a client that toggles an item from the Read tab back to the Read tab", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		await saveAndMarkRead(harness, accessToken);
		const listing = await request(harness.server)
			.get("/queue?status=read")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);
		const updateStatus = listing.body.entities[0].actions.find(
			(a: { name: string }) => a.name === "update-status",
		);
		assert(updateStatus, "expected update-status action on the read item");

		const mutation = await request(harness.server)
			.post(updateStatus.href)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send(Object.fromEntries(updateStatus.fields.map((f: { name: string; value: string }) => [f.name, f.value])))
			.redirects(0);

		expect(mutation.status).toBe(303);
		const location = new URL(mutation.headers.location, TEST_APP_ORIGIN);
		expect(parseReadlistUrl(Object.fromEntries(location.searchParams)).tab).toBe("done");

		const landed = await request(harness.server)
			.get(`${location.pathname}${location.search}`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(landed.status).toBe(200);
		expect(landed.body.properties.tabs.find((t: { rel: string }) => t.rel === "current")?.label).toBe("Read");
		expect(landed.body.entities).toEqual([]);
	});
});

describe("POST /queue (Siren re-save read article)", () => {
	it("marks a read article as unread when saved again", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const saveResponse = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/resave-siren" });

		const articleId = saveResponse.body.properties.id;

		await request(harness.server)
			.post(`/queue/${articleId}/status`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ status: "read" });

		const resaveResponse = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/resave-siren" });

		expect(resaveResponse.status).toBe(201);
		expect(resaveResponse.body.properties.status).toBe("unread");

		const listResponse = await request(harness.server)
			.get("/queue?status=unread")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(listResponse.body.entities).toHaveLength(1);
	});
});

describe("POST /queue/:id/delete (Siren)", () => {
	it("redirects to collection via 303 after deleting", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const saveResponse = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const articleId = saveResponse.body.properties.id;

		const deleteResponse = await request(harness.server)
			.post(`/queue/${articleId}/delete`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Prefer", "return=representation")
			.set("Authorization", `Bearer ${accessToken}`)
			.redirects(0);

		expect(deleteResponse.status).toBe(303);
		expect(deleteResponse.headers.location).toBe("/queue?status=unread");
	});

	it("returns empty collection after following the redirect", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const saveResponse = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const articleId = saveResponse.body.properties.id;

		const deleteResponse = await request(harness.server)
			.post(`/queue/${articleId}/delete`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Prefer", "return=representation")
			.set("Authorization", `Bearer ${accessToken}`)
			.redirects(0);

		assert(deleteResponse.headers.location, "expected Location header");
		const collectionResponse = await request(harness.server)
			.get(deleteResponse.headers.location)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(collectionResponse.status).toBe(200);
		expect(collectionResponse.body.class).toContain("collection");
		expect(collectionResponse.body.entities).toEqual([]);
	});
});

describe("extension-alive cookie middleware", () => {
	it("sets the alive cookie as httpOnly on the Siren entry point before login", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.redirects(0);

		expect(response.status).toBe(401);
		const setCookie = response.headers["set-cookie"];
		assert(Array.isArray(setCookie), "expected Set-Cookie header");
		const cookie = setCookie.find((c: string) => c.startsWith("hutch_ext_alive="));
		assert(cookie, "expected hutch_ext_alive cookie");
		expect(cookie).toContain("hutch_ext_alive=1");
		expect(cookie).toContain("Path=/");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Max-Age=");
		// httpOnly is what blocks the extension content script (or any other JS)
		// from forging or renewing this cookie via document.cookie.
		expect(cookie).toContain("HttpOnly");
	});

	it("does not set the alive cookie on browser session requests", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		await harness.auth.createUser({ email: "test@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "test@example.com", password: "password123" });

		const response = await agent
			.get("/queue")
			.set("Accept", "text/html");

		expect(response.status).toBe(200);
		const setCookie = response.headers["set-cookie"];
		const cookies = Array.isArray(setCookie) ? setCookie : [];
		const cookie = cookies.find((c: string) => c.startsWith("hutch_ext_alive="));
		expect(cookie).toBeUndefined();
	});

	it("renews the hutch_ext_saved cookie on a Siren request when it is already present", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Cookie", "hutch_ext_saved=1")
			.redirects(0);

		expect(response.status).toBe(401);
		const setCookie = response.headers["set-cookie"];
		assert(Array.isArray(setCookie), "expected Set-Cookie header");
		const cookie = setCookie.find((c: string) => c.startsWith("hutch_ext_saved="));
		assert(cookie, "expected hutch_ext_saved cookie to be renewed");
		expect(cookie).toContain("hutch_ext_saved=1");
		expect(cookie).toContain("Max-Age=");
		expect(cookie).toContain("HttpOnly");
	});

	it("does not set hutch_ext_saved on a Siren request when the cookie is absent", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.redirects(0);

		expect(response.status).toBe(401);
		const setCookie = response.headers["set-cookie"];
		const cookies = Array.isArray(setCookie) ? setCookie : [];
		const cookie = cookies.find((c: string) => c.startsWith("hutch_ext_saved="));
		expect(cookie).toBeUndefined();
	});
});

describe("GET / (Siren entry point)", () => {
	it("answers a bearer with the collection /queue answers, without a redirect", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/entry-point-article" });
		const readEntity = (path: string) =>
			request(harness.server)
				.get(path)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.redirects(0);

		const entryPoint = await readEntity("/");
		const collection = await readEntity("/queue");

		expect(entryPoint.status).toBe(200);
		expect(entryPoint.headers.location).toBeUndefined();
		expect(entryPoint.type).toContain("application/vnd.siren+json");
		expect(entryPoint.body.entities).toHaveLength(1);
		expect(entryPoint.body).toEqual(collection.body);
	});

	it("names /queue as the collection's self", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const self = response.body.links.find((link: { rel: string[] }) => link.rel.includes("self"));
		assert(self, "the collection must carry a self link");
		expect(new URL(self.href, TEST_APP_ORIGIN).pathname).toBe("/queue");
	});

	it("challenges a Siren client without a token", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.redirects(0);

		expect(response.status).toBe(401);
		expect(response.headers.location).toBeUndefined();
		expect(response.headers["www-authenticate"]).toBe(
			`Bearer resource_metadata="${TEST_APP_ORIGIN}/.well-known/oauth-protected-resource"`,
		);
		expect(response.body.properties.code).toBe("missing-token");
	});

	it("challenges a cookie-session Siren client the way /queue does", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const entryPoint = await agent.get("/").set("Accept", SIREN_MEDIA_TYPE).redirects(0);
		const collection = await agent.get("/queue").set("Accept", SIREN_MEDIA_TYPE).redirects(0);

		expect(entryPoint.status).toBe(collection.status);
		expect(entryPoint.headers["www-authenticate"]).toBe(collection.headers["www-authenticate"]);
		expect(entryPoint.body).toEqual(collection.body);
		expect(entryPoint.status).toBe(401);
		expect(entryPoint.body.properties.code).toBe("missing-token");
	});

	it("rejects a bearer the server does not accept", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", "Bearer invalid-token")
			.redirects(0);

		expect(response.status).toBe(401);
		expect(response.headers["www-authenticate"]).toBe(
			`Bearer error="invalid_token", resource_metadata="${TEST_APP_ORIGIN}/.well-known/oauth-protected-resource"`,
		);
		expect(response.body.properties.code).toBe("invalid-token");
	});

	it("rejects an expired bearer", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const client = await harness.oauthModel.getClient("hutch-firefox-extension", "");
		assert(client, "Test OAuth client must exist");
		const expired = await harness.oauthModel.saveToken(
			{
				accessToken: "expired-access-token",
				accessTokenExpiresAt: new Date(Date.now() - 60000),
				refreshToken: "expired-refresh-token",
				refreshTokenExpiresAt: new Date(Date.now() + 3600000),
				client,
				user: { id: "test-user-123" },
			},
			client,
			{ id: "test-user-123" },
		);
		assert(expired, "Token should be saved");

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${expired.accessToken}`)
			.redirects(0);

		expect(response.status).toBe(401);
		expect(response.headers["www-authenticate"]).toBe(
			`Bearer error="invalid_token", resource_metadata="${TEST_APP_ORIGIN}/.well-known/oauth-protected-resource"`,
		);
		expect(response.body.properties.code).toBe("invalid-token");
	});

	it("lets the iOS app hold the collection for the server-defined lifetime, keyed on Authorization", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set(NATIVE_CLIENT_HEADER, "ios");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe(
			`private, max-age=${SIREN_DISCOVERY_MAX_AGE_SECONDS}`,
		);
		expect(response.headers.vary).toContain("Authorization");
	});

	it("makes every other Siren client revalidate the collection, keyed on Authorization", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(response.headers.vary).toContain("Authorization");
	});

	it("returns home page HTML when Accept is not Siren", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.get("/")
			.set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.type).toContain("text/html");
	});

	/** Firefox extensions send a CORS preflight for fetches with non-simple headers (Accept: application/vnd.siren+json, Authorization). Without an OPTIONS handler here the preflight 404s and firefox aborts the fetch with NetworkError. */
	it("handles CORS preflight from extension origin", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.options("/")
			.set("Origin", "moz-extension://d3b07384-d113-4ec6-a7b8-5f7e3b4c9a12")
			.set("Access-Control-Request-Method", "GET")
			.set("Access-Control-Request-Headers", "authorization,accept");

		expect(response.status).toBe(204);
		expect(response.headers["access-control-allow-origin"]).toBe(
			"moz-extension://d3b07384-d113-4ec6-a7b8-5f7e3b4c9a12",
		);
		expect(response.headers["access-control-allow-headers"]?.toLowerCase()).toContain("authorization");
		expect(response.headers["access-control-allow-headers"]?.toLowerCase()).toContain("accept");
		expect(response.headers["access-control-allow-headers"]?.toLowerCase()).toContain("x-readplace-home-readlist");
	});

	it("keeps the signed-in browser's redirect out of every cache", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/").set("Accept", "text/html").redirects(0);

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue?scope=home");
		expect(response.headers["cache-control"]).toBeUndefined();
	});

	it("keeps the home page per-visitor, since the A/B arm rides a cookie", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/").set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
	});
});

describe("GET /queue?url= (Siren URL filter)", () => {
	it("returns matching article when URL filter matches", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article-1" });

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article-2" });

		const response = await request(harness.server)
			.get("/queue?url=https://example.com/article-1")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.entities).toHaveLength(1);
		expect(response.body.entities[0].properties.url).toBe("https://example.com/article-1");
		expect(response.body.properties.total).toEqual({ label: "1 Saved Article" });
	});

	it("returns empty collection when URL filter has no match", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const response = await request(harness.server)
			.get("/queue?url=https://example.com/nonexistent")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.body.entities).toHaveLength(0);
	});
});

describe("Article sub-entity actions", () => {
	it("does not advertise a delete action on article sub-entities in collection — deletion is website-only", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const entity = response.body.entities[0];
		const deleteAction = entity.actions?.find(
			(a: { name: string }) => a.name === "delete",
		);
		expect(deleteAction).toBeUndefined();
	});

	it("includes update-status action on article sub-entities in collection", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const entity = response.body.entities[0];
		const updateStatus = entity.actions?.find(
			(a: { name: string }) => a.name === "update-status",
		);
		assert(updateStatus, "expected update-status action on sub-entity");
		expect(updateStatus.method).toBe("POST");
		expect(updateStatus.href).toContain("/status");
		expect(updateStatus.type).toBe("application/x-www-form-urlencoded");
		expect(updateStatus.fields).toEqual([
			{ name: "status", type: "hidden", value: "read" },
		]);
	});

	function itemActionNames(body: { entities?: { actions?: { name: string }[] }[] }): string[][] {
		return (body.entities ?? []).map((entity) => (entity.actions ?? []).map((action) => action.name));
	}

	function saveWithBearer(harness: ReturnType<typeof useApp>, params: { accessToken: string; url: string }) {
		return request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${params.accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: params.url });
	}

	it("withholds add-to-readlist from the Firefox extension's collection rows, which its AMO-signed build would render as a button that posts no readlists", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		await saveWithBearer(harness, { accessToken, url: "https://example.com/article" });

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(itemActionNames(response.body)).toEqual([["update-status"]]);
	});

	it("withholds add-to-readlist from the rows of the 422 collection a Firefox extension's rejected save returns", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);
		await saveWithBearer(harness, { accessToken, url: "https://example.com/article" });

		const response = await saveWithBearer(harness, { accessToken, url: "chrome://newtab/" });

		expect(response.status).toBe(422);
		expect(itemActionNames(response.body)).toEqual([["update-status"]]);
	});

	it("keeps add-to-readlist on the article a Firefox extension's save returns, whose saved view renders its messages and links but no actions", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await saveWithBearer(harness, { accessToken, url: "https://example.com/article" });

		expect(response.status).toBe(201);
		expect(response.body.actions.map((action: { name: string }) => action.name)).toEqual([
			"update-status",
			"add-to-readlist",
		]);
	});

	it.each(["hutch-chrome-extension", "ios-app", "android-app"] as const)(
		"advertises add-to-readlist on the collection rows %s reads",
		async (clientId) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const userId = await loginAndSave(harness, { email: `${clientId}@example.com`, urlCount: 1 });
			const accessToken = await saveAccessTokenForClient(harness, { userId, clientId });

			const response = await request(harness.server)
				.get("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);

			expect(response.status).toBe(200);
			expect(itemActionNames(response.body)).toEqual([["update-status", "add-to-readlist"]]);
		},
	);
});

describe("needsBrowserCapture on the Siren collection", () => {
	const BLOCKED_URL = "https://example.com/edge-blocked";
	const READY_URL = "https://example.com/readable";

	async function seedBlockedAndReadyRows() {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const parseArticle: typeof fixture.parser.parseArticle = async (url) =>
			url === BLOCKED_URL
				? { ok: false, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) }
				: fixture.parser.parseArticle(url);
		const applyParseResult = createFakeApplyParseResult({
			articleStore: fixture.articleStore,
			articleCrawl: fixture.articleCrawl,
			parseArticle,
		});
		const harness = useApp({
			...fixture,
			parser: { parseArticle, crawlArticle: fixture.parser.crawlArticle },
			events: {
				...fixture.events,
				publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			},
		});
		const accessToken = await createAccessToken(harness);

		for (const url of [BLOCKED_URL, READY_URL]) {
			await request(harness.server)
				.post("/queue")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.set("Content-Type", "application/json")
				.send({ url });
		}

		return { harness, accessToken };
	}

	function captureFlagByUrl(
		entities: Array<{ properties: { url: string; needsBrowserCapture: unknown } }>,
	): Record<string, unknown> {
		return Object.fromEntries(
			entities.map((entity) => [
				entity.properties.url,
				entity.properties.needsBrowserCapture,
			]),
		);
	}

	it("flags the edge-blocked row and only that row, so a client offers the capture on the article that needs it", async () => {
		const { harness, accessToken } = await seedBlockedAndReadyRows();

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(captureFlagByUrl(response.body.entities)).toEqual({
			[BLOCKED_URL]: true,
			[READY_URL]: false,
		});
	});

	it("carries the same flags on the 422 collection a rejected save returns, so re-rendering the list keeps the affordance", async () => {
		const { harness, accessToken } = await seedBlockedAndReadyRows();

		const response = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "chrome://newtab/" });

		expect(response.status).toBe(422);
		expect(captureFlagByUrl(response.body.entities)).toEqual({
			[BLOCKED_URL]: true,
			[READY_URL]: false,
		});
	});
});

describe("Content negotiation", () => {
	it("returns HTML when Accept header is text/html", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		await harness.auth.createUser({ email: "test@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "test@example.com", password: "password123" });

		const response = await agent
			.get("/queue")
			.set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.type).toContain("text/html");
	});

	it("returns HTML when Accept header is */*", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		await harness.auth.createUser({ email: "test@example.com", password: "password123" });
		const agent = request.agent(harness.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "test@example.com", password: "password123" });

		const response = await agent
			.get("/queue")
			.set("Accept", "*/*");

		expect(response.status).toBe(200);
		expect(response.type).toContain("text/html");
	});

	it("returns Siren when Accept header is application/vnd.siren+json", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		expect(response.type).toContain("application/vnd.siren+json");
	});
});

describe("Siren readlists", () => {
	const WORK_LABEL = "Work";
	const RECIPES_LABEL = "Recipes";
	const SEED_METADATA = { title: "Seeded", siteName: "example.com", excerpt: "", wordCount: 0 };

	async function readerWithReadlist(
		harness: ReturnType<typeof useApp>,
		params: { email: string; label: string },
	) {
		await harness.auth.createUser({ email: params.email, password: "password123" });
		const agent = request.agent(harness.server);
		await agent.post("/login").type("form").send({ email: params.email, password: "password123" });
		const loginResult = await harness.auth.verifyCredentials({
			email: params.email,
			password: "password123",
		});
		assert(loginResult.ok);
		const userId = loginResult.userId;
		const readlist = ReadlistSlugSchema.parse("work");
		await harness.articleStore.createReadlistDefinition({
			userId,
			slug: readlist,
			label: params.label,
			createdAt: new Date("2026-03-04T10:00:00.000Z"),
		});
		return {
			agent,
			userId,
			readlist,
			accessToken: await saveAccessTokenForClient(harness, { userId, clientId: "hutch-chrome-extension" }),
		};
	}

	function readCollection(
		harness: ReturnType<typeof useApp>,
		params: { accessToken: string; path: string },
	) {
		return request(harness.server)
			.get(params.path)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${params.accessToken}`);
	}

	function saveThrough(
		harness: ReturnType<typeof useApp>,
		params: { accessToken: string; path: string; url: string; readlists?: string[] },
	) {
		return request(harness.server)
			.post(params.path)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${params.accessToken}`)
			.set("Content-Type", "application/json")
			.send(params.readlists ? { url: params.url, readlists: params.readlists } : { url: params.url });
	}

	async function advertisedReadlistHrefs(
		harness: ReturnType<typeof useApp>,
		params: { accessToken: string },
	): Promise<Record<string, string>> {
		const collection = await readCollection(harness, {
			accessToken: params.accessToken,
			path: "/queue",
		});
		return Object.fromEntries(
			collection.body.properties.readlists.map((entry: { label: string; href: string }) => [
				entry.label,
				entry.href,
			]),
		);
	}

	async function readerWithTwoReadlists(
		harness: ReturnType<typeof useApp>,
		params: { email: string },
	) {
		const reader = await readerWithReadlist(harness, { email: params.email, label: WORK_LABEL });
		const recipes = ReadlistSlugSchema.parse("recipes");
		await harness.articleStore.createReadlistDefinition({
			userId: reader.userId,
			slug: recipes,
			label: RECIPES_LABEL,
			createdAt: new Date("2026-03-04T11:00:00.000Z"),
		});
		return { ...reader, recipes, hrefs: await advertisedReadlistHrefs(harness, reader) };
	}

	function articleUrls(body: { entities?: { properties: { url: string } }[] }): string[] {
		return (body.entities ?? []).map((entity) => entity.properties.url);
	}

	function messageBodies(body: { properties: { messages: { content: { body: string } }[] } }): string[] {
		return body.properties.messages.map((message) => message.content.body);
	}

	it("saves into All and leaves out of the answer each readlist that would not take the article", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				saveReadlistArticle: async (params) =>
					params.readlist === "work" ? { outcome: "readlist-gone" } : fixture.articleStore.saveReadlistArticle(params),
			},
		});
		const { accessToken, hrefs } = await readerWithTwoReadlists(harness, { email: "readlists-save-refused@example.com" });

		const nowhere = await saveThrough(harness, { accessToken, path: hrefs[WORK_LABEL], url: "https://example.com/filed-nowhere" });
		const partly = await saveThrough(harness, {
			accessToken, path: hrefs[WORK_LABEL], url: "https://example.com/filed-partly", readlists: [hrefs[RECIPES_LABEL]],
		});

		expect([nowhere.status, partly.status]).toEqual([201, 201]);
		expect(messageBodies(nowhere.body)).toEqual(["Article saved", "Saved to 'All'"]);
		expect(messageBodies(partly.body)).toEqual(["Article saved", "Saved to 'Recipes'"]);
		expect(articleUrls((await readCollection(harness, { accessToken, path: "/queue" })).body)).toEqual([
			"https://example.com/filed-partly",
			"https://example.com/filed-nowhere",
		]);
	});

	const IOS_BUILD_133 = "Readplace/133 CFNetwork/3860.700.1 Darwin/25.6.0";

	it("redirects a retired-key address of a readlist the reader does not own to the mainline listing", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken } = await readerWithReadlist(harness, {
			email: "readlists-redirect-unowned@example.com",
			label: WORK_LABEL,
		});

		const response = await readCollection(harness, {
			accessToken,
			path: "/queue?queue=nobodys&status=read",
		});

		expect([response.status, response.headers.location]).toEqual([303, "/queue?status=read&page=1"]);
	});

	it("serves an address naming the readlist under both keys without a redirect", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-both-keys@example.com",
			label: WORK_LABEL,
		});

		const response = await readCollection(harness, {
			accessToken,
			path: `/queue?queue=${readlist}&readlist=${readlist}`,
		});

		expect([
			response.status,
			response.body.links.find((link: { rel: string[] }) => link.rel.includes("self")).href,
		]).toEqual([200, `/queue?readlist=${readlist}&status=unread&page=1`]);
	});

	it("keeps serving the browser's retired-key readlist page without a redirect", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent, readlist } = await readerWithReadlist(harness, {
			email: "readlists-html-retired-key@example.com",
			label: WORK_LABEL,
		});

		const response = await agent.get(`/queue?queue=${readlist}`).set("Accept", "text/html");

		expect(response.status).toBe(200);
	});

	it("serves an iPhone build before 134 its readlist under the retired key on every href, without a redirect", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-old-ios-listing@example.com",
			label: WORK_LABEL,
		});

		const response = await readCollection(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
		}).set("User-Agent", IOS_BUILD_133);

		expect({
			status: response.status,
			readlists: response.body.properties.readlists,
			self: response.body.links.find((link: { rel: string[] }) => link.rel.includes("self")).href,
			saveArticle: response.body.actions.find(
				(action: { name: string }) => action.name === "save-article",
			).href,
		}).toEqual({
			status: 200,
			readlists: [
				{ label: "All", rel: "readlist", href: "/queue", pinned: false },
				{ label: WORK_LABEL, rel: "current", href: `/queue?queue=${readlist}`, pinned: false },
			],
			self: `/queue?queue=${readlist}&status=unread&page=1`,
			saveArticle: `/queue?queue=${readlist}`,
		});
	});

	it("points an iPhone build before 134 back to the readlist it saved into under the retired key", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-old-ios-save@example.com",
			label: WORK_LABEL,
		});

		const saved = await request(harness.server)
			.post(`/queue?queue=${readlist}`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("User-Agent", IOS_BUILD_133)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/old-ios-save" });

		expect([
			saved.status,
			saved.body.links.find((link: { rel: string[] }) => link.rel.includes("collection")).href,
		]).toEqual([201, `/queue?queue=${readlist}`]);
	});

	it("advertises every readlist the reader owns on the default listing, with the mainline current", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-listing@example.com",
			label: WORK_LABEL,
		});

		const response = await readCollection(harness, { accessToken, path: "/queue" });

		expect(response.body.properties.readlists).toEqual([
			{ label: "All", rel: "current", href: "/queue", pinned: false },
			{ label: WORK_LABEL, rel: "readlist", href: `/queue?readlist=${readlist}`, pinned: false },
		]);
	});

	it("lists only the addressed readlist's saves and carries it on every href the collection builds", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { userId, readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-scoped@example.com",
			label: WORK_LABEL,
		});
		await saveThrough(harness, { accessToken, path: "/queue", url: "https://example.com/in-all" });
		await harness.articleStore.saveReadlistArticle({
			userId,
			readlist,
			url: "https://example.com/in-work",
			metadata: SEED_METADATA,
			estimatedReadTime: MinutesSchema.parse(0),
			provenance: { kind: "web" },
			savedAt: new Date("2026-03-05T10:00:00.000Z"),
		});

		const response = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		const article = response.body.entities[0];

		expect({
			urls: articleUrls(response.body),
			readlists: response.body.properties.readlists,
			self: response.body.links.find((link: { rel: string[] }) => link.rel.includes("self")).href,
			tabs: response.body.properties.tabs.map((tab: { href: string }) => tab.href),
			sort: response.body.properties.sort.map((entry: { href: string }) => entry.href),
			read: article.links.find((link: { rel: string[] }) => link.rel.includes("read")).href,
			updateStatus: article.actions.find((action: { name: string }) => action.name === "update-status")
				.href,
			saveArticle: response.body.actions.find(
				(action: { name: string }) => action.name === "save-article",
			).href,
		}).toEqual({
			urls: ["https://example.com/in-work"],
			readlists: [
				{ label: "All", rel: "readlist", href: "/queue", pinned: false },
				{ label: WORK_LABEL, rel: "current", href: `/queue?readlist=${readlist}`, pinned: false },
			],
			self: `/queue?readlist=${readlist}&status=unread&page=1`,
			tabs: [`/queue?readlist=${readlist}&status=unread`, `/queue?readlist=${readlist}&status=read`],
			sort: [
				`/queue?readlist=${readlist}&status=unread&order=desc`,
				`/queue?readlist=${readlist}&status=unread&order=asc`,
			],
			read: `/queue/${article.properties.id}/view?readlist=${readlist}`,
			updateStatus: `/queue/${article.properties.id}/status?readlist=${readlist}&status=unread`,
			saveArticle: `/queue?readlist=${readlist}`,
		});
	});

	it("answers a readlist the reader does not own with the byte-identical mainline collection", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken } = await readerWithReadlist(harness, {
			email: "readlists-unowned@example.com",
			label: WORK_LABEL,
		});
		await saveThrough(harness, { accessToken, path: "/queue", url: "https://example.com/in-all" });

		const mainline = await readCollection(harness, { accessToken, path: "/queue" });
		const unowned = await readCollection(harness, { accessToken, path: "/queue?readlist=nobodys" });

		expect(unowned.status).toBe(200);
		expect(unowned.body).toEqual(mainline.body);
	});

	it("sends a client that toggles an item inside a readlist back to that readlist's Read tab", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-toggle@example.com",
			label: WORK_LABEL,
		});
		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/toggle-in-work",
		});
		await request(harness.server)
			.post(`/queue/${saved.body.properties.id}/status?queue=${readlist}`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send({ status: "read" });
		const onRead = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}&status=read`,
		});
		const updateStatus = onRead.body.entities[0].actions.find(
			(action: { name: string }) => action.name === "update-status",
		);

		const mutation = await request(harness.server)
			.post(updateStatus.href)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send(
				Object.fromEntries(
					updateStatus.fields.map((field: { name: string; value: string }) => [
						field.name,
						field.value,
					]),
				),
			)
			.redirects(0);

		expect(mutation.status).toBe(303);
		const location = new URL(mutation.headers.location, TEST_APP_ORIGIN);
		expect(parseReadlistUrl(Object.fromEntries(location.searchParams))).toEqual({
			readlist,
			tab: "done",
			order: undefined,
			page: 1,
		});
	});

	it("opens the owner reader through the read link of an article that lives only in a readlist", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent, userId, readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-reader@example.com",
			label: WORK_LABEL,
		});
		await harness.articleStore.saveReadlistArticle({
			userId,
			readlist,
			url: "https://example.com/only-in-work",
			metadata: SEED_METADATA,
			estimatedReadTime: MinutesSchema.parse(0),
			provenance: { kind: "web" },
			savedAt: new Date("2026-03-05T10:00:00.000Z"),
		});
		const collection = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		const readHref = collection.body.entities[0].links.find((link: { rel: string[] }) =>
			link.rel.includes("read"),
		).href;

		const reader = await agent.get(readHref);

		expect(reader.status).toBe(200);
	});

	it("files a save through a readlist's collection into that readlist and names it in the confirmation", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-save@example.com",
			label: WORK_LABEL,
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/filed-into-work",
		});

		expect(saved.status).toBe(201);
		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		expect(
			saved.body.links.find((link: { rel: string[] }) => link.rel.includes("collection")).href,
		).toBe(`/queue?readlist=${readlist}`);
		const inAll = await readCollection(harness, { accessToken, path: "/queue" });
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect([articleUrls(inAll.body), articleUrls(inWork.body)]).toEqual([
			["https://example.com/filed-into-work"],
			["https://example.com/filed-into-work"],
		]);
	});

	it("names the mainline readlist when a reader who owns several saves through the bare collection", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-save-all@example.com",
			label: WORK_LABEL,
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/filed-into-all",
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'All'"]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect(articleUrls(inWork.body)).toEqual([]);
	});

	it("files into the mainline readlist when the save names one the reader does not own", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken } = await readerWithReadlist(harness, {
			email: "readlists-save-unowned@example.com",
			label: WORK_LABEL,
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue?queue=nobodys",
			url: "https://example.com/filed-nowhere",
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'All'"]);
		expect(
			saved.body.links.find((link: { rel: string[] }) => link.rel.includes("collection")).href,
		).toBe("/queue");
	});

	it("treats a URL already in the mainline as a fresh save when a readlist's collection addresses it", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-save-again-elsewhere@example.com",
			label: WORK_LABEL,
		});
		await saveThrough(harness, { accessToken, path: "/queue", url: "https://example.com/both" });

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/both",
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
	});

	it("answers a re-save inside a readlist with the bumped-to-top copy and puts the row first in that readlist", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-resave@example.com",
			label: WORK_LABEL,
		});
		const intoWork = { accessToken, path: `/queue?queue=${readlist}` };
		await saveThrough(harness, { ...intoWork, url: "https://example.com/first" });
		await saveThrough(harness, { ...intoWork, url: "https://example.com/second" });

		const resaved = await saveThrough(harness, { ...intoWork, url: "https://example.com/first" });

		expect(messageBodies(resaved.body)).toEqual([
			"Already saved",
			"Bumped to the top of the list",
		]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect(articleUrls(inWork.body)).toEqual([
			"https://example.com/first",
			"https://example.com/second",
		]);
	});

	it("clears the read status inside the addressed readlist when a read article is saved there again", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-resave-read@example.com",
			label: WORK_LABEL,
		});
		const intoWork = { accessToken, path: `/queue?queue=${readlist}` };
		const saved = await saveThrough(harness, { ...intoWork, url: "https://example.com/read-again" });
		await request(harness.server)
			.post(`/queue/${saved.body.properties.id}/status?queue=${readlist}`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.type("form")
			.send({ status: "read" });

		await saveThrough(harness, { ...intoWork, url: "https://example.com/read-again" });

		const unread = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}&status=unread`,
		});
		expect(articleUrls(unread.body)).toEqual(["https://example.com/read-again"]);
	});

	it("files a save into every readlist the client ticked and names them all", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, recipes, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-many@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/filed-into-both",
			readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work' and 'Recipes'"]);
		expect(
			saved.body.links.find((link: { rel: string[] }) => link.rel.includes("collection")).href,
		).toBe(`/queue?readlist=${readlist}`);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		const inRecipes = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${recipes}`,
		});
		expect([articleUrls(inWork.body), articleUrls(inRecipes.body)]).toEqual([
			["https://example.com/filed-into-both"],
			["https://example.com/filed-into-both"],
		]);
	});

	it("commits the unresolved link to every selected readlist before dispatching one attempt", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const { readlist, recipes, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-queue-unresolved@example.com",
		});

		const queued = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://archive.ph/abc",
			readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]],
		});

		expect(queued.status).toBe(201);
		expect(messageBodies(queued.body)).toEqual(["Article saved", "Saved to 'Work' and 'Recipes'"]);
		const { submitLinks } = fixture.submitLink;
		expect(submitLinks).toEqual([expect.objectContaining({
			readlist: "default", url: "https://archive.ph/abc", saveAttemptId: expect.any(String), bookmarkCommitted: true,
		})]);
		for (const path of ["/queue", `/queue?readlist=${readlist}`, `/queue?readlist=${recipes}`]) {
			const collection = await readCollection(harness, { accessToken, path });
			expect(articleUrls(collection.body)).toContain("https://archive.ph/abc");
		}
	});

	it("leaves the reader's other readlists alone when the save names no readlists", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, recipes, accessToken } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-none-ticked@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/only-where-addressed",
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		const inRecipes = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${recipes}`,
		});
		expect([articleUrls(inWork.body), articleUrls(inRecipes.body)]).toEqual([
			["https://example.com/only-where-addressed"],
			[],
		]);
	});

	it("ignores a ticked readlist the reader does not own", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken } = await readerWithReadlist(harness, {
			email: "readlists-save-ticked-unowned@example.com",
			label: WORK_LABEL,
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/one-owned-queue",
			readlists: ["/queue?queue=nobodys"],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect(articleUrls(inWork.body)).toEqual(["https://example.com/one-owned-queue"]);
	});

	it("ignores the mainline readlist's own href, which every save already lands in", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-ticked-mainline@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/mainline-ticked",
			readlists: [hrefs.All],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		const inAll = await readCollection(harness, { accessToken, path: "/queue" });
		expect(articleUrls(inAll.body)).toEqual(["https://example.com/mainline-ticked"]);
	});

	it("files one copy when the client ticks the readlist the save already addresses", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-ticked-twice@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: `/queue?queue=${readlist}`,
			url: "https://example.com/ticked-twice",
			readlists: [hrefs[WORK_LABEL], hrefs[WORK_LABEL]],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect(articleUrls(inWork.body)).toEqual(["https://example.com/ticked-twice"]);
	});

	it("announces a fresh save when a link the reader already holds is ticked into a readlist it was missing from", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { recipes, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-into-new-queue@example.com",
		});
		await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/already-held",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/already-held",
			readlists: [hrefs[RECIPES_LABEL]],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Recipes'"]);
		const inRecipes = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${recipes}`,
		});
		expect(articleUrls(inRecipes.body)).toEqual(["https://example.com/already-held"]);
	});

	it("tells a re-saver nothing new was filed when the link already sits in every ticked readlist", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-ticked-again@example.com",
		});
		const intoBoth = {
			accessToken,
			path: "/queue",
			url: "https://example.com/held-in-both",
			readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]],
		};
		await saveThrough(harness, intoBoth);

		const resaved = await saveThrough(harness, intoBoth);

		expect(messageBodies(resaved.body)).toEqual([
			"Already saved",
			"Bumped to the top of the list",
		]);
	});

	it("still files the readlists an iPhone build before 134 names under the retired queues key", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-legacy-key@example.com",
		});

		const saved = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("User-Agent", IOS_BUILD_133)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/legacy-key", queues: [hrefs[WORK_LABEL]] });

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work'"]);
		const inWork = await readCollection(harness, {
			accessToken,
			path: `/queue?readlist=${readlist}`,
		});
		expect(articleUrls(inWork.body)).toEqual(["https://example.com/legacy-key"]);
	});

	it("files a save from any client but an iPhone build before 134 into All alone, whatever it names under the retired queues key", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken, hrefs } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-retired-key-ignored@example.com",
		});

		const saved = await request(harness.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("User-Agent", "Readplace/134 CFNetwork/3860.700.1 Darwin/25.6.0")
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/retired-key-ignored", queues: [hrefs[WORK_LABEL]] });

		expect([saved.status, messageBodies(saved.body)]).toEqual([201, ["Article saved", "Saved to 'All'"]]);
	});

	it("files a readlist whose href names it under either query key", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { readlist, recipes, accessToken } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-both-href-forms@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/both-href-forms",
			readlists: [`/queue?readlist=${readlist}`, `/queue?queue=${recipes}`],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'Work' and 'Recipes'"]);
	});

	it("ignores a ticked href whose readlist name is malformed", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { accessToken } = await readerWithTwoReadlists(harness, {
			email: "readlists-save-malformed-href@example.com",
		});

		const saved = await saveThrough(harness, {
			accessToken,
			path: "/queue",
			url: "https://example.com/malformed-href",
			readlists: ["/queue?readlist=%%%", `/queue?readlist=${"a".repeat(500)}`],
		});

		expect(messageBodies(saved.body)).toEqual(["Article saved", "Saved to 'All'"]);
	});

	describe("readlist management actions", () => {
		interface Action {
			name: string;
			href: string;
			method: string;
			type?: string;
			fields?: { name: string; value?: string }[];
		}

		function actionNamed(entity: { actions?: Action[] }, name: string): Action {
			const action = entity.actions?.find((candidate) => candidate.name === name);
			assert(action, `expected a ${name} action`);
			return action;
		}

		function submit(
			harness: ReturnType<typeof useApp>,
			params: { accessToken: string; action: Action; body?: Record<string, unknown> },
		) {
			assert.equal(params.action.method, "POST");
			const submission = request(harness.server)
				.post(params.action.href)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${params.accessToken}`)
				.redirects(0);
			if (params.body === undefined) return submission;
			return params.action.type === "application/json"
				? submission.type("json").send(params.body)
				: submission.type("form").send(params.body);
		}

		async function followToCollection(
			harness: ReturnType<typeof useApp>,
			params: { accessToken: string; response: request.Response },
		): Promise<request.Response> {
			let response = params.response;
			while (response.status >= 300 && response.status < 400) {
				response = await readCollection(harness, {
					accessToken: params.accessToken,
					path: response.headers.location,
				});
			}
			return response;
		}

		function addressedBy(location: string) {
			return parseReadlistUrl(Object.fromEntries(new URL(location, TEST_APP_ORIGIN).searchParams));
		}

		function keysOf(location: string) {
			const query = new URL(location, TEST_APP_ORIGIN).searchParams;
			return { queue: query.has("queue"), readlist: query.has("readlist") };
		}

		function answerOf(response: request.Response) {
			return { status: response.status, type: response.type, body: response.body };
		}

		const UNKNOWN_READLIST = {
			status: 404,
			type: SIREN_MEDIA_TYPE,
			body: {
				class: ["error"],
				properties: { code: "unknown-readlist", message: readlistRenameRejections()["unknown-readlist"].message },
			},
		};

		const LONG_LABEL = "L".repeat(READLIST_LABEL_MAX_LENGTH);

		const UNKNOWN_ARTICLE = {
			status: 404,
			type: SIREN_MEDIA_TYPE,
			body: {
				class: ["error"],
				properties: { code: "unknown-article", message: readlistUnknownArticleMessage() },
			},
		};

		interface ArticleEntity {
			properties: { url: string };
			actions?: Action[];
		}

		async function entityListing(
			harness: ReturnType<typeof useApp>,
			params: { accessToken: string; path: string; url: string },
		): Promise<ArticleEntity> {
			const collection = await readCollection(harness, { accessToken: params.accessToken, path: params.path });
			const entity = collection.body.entities.find((candidate: ArticleEntity) => candidate.properties.url === params.url);
			assert(entity, `expected ${params.url} to be listed`);
			return entity;
		}

		async function seedInReadlistOnly(
			harness: ReturnType<typeof useApp>,
			params: { userId: UserId; readlist: ReadlistSlug; url: string },
		) {
			await harness.articleStore.saveReadlistArticle({
				userId: params.userId,
				readlist: params.readlist,
				url: params.url,
				metadata: SEED_METADATA,
				estimatedReadTime: MinutesSchema.parse(0),
				provenance: { kind: "web" },
				savedAt: new Date("2026-03-05T10:00:00.000Z"),
			});
		}

		it("creates a readlist through create-readlist and answers 303 to the new readlist's collection", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { readlist, accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-create@example.com",
				label: WORK_LABEL,
			});
			const all = await readCollection(harness, { accessToken, path: "/queue" });

			const created = await submit(harness, {
				accessToken,
				action: actionNamed(all.body, "create-readlist"),
				body: { label: RECIPES_LABEL },
			});

			expect(created.status).toBe(303);
			const slug = addressedBy(created.headers.location).readlist;
			const collection = await followToCollection(harness, { accessToken, response: created });
			expect({
				readlists: collection.body.properties.readlists,
				rename: actionNamed(collection.body, "rename-readlist").href,
				delete: actionNamed(collection.body, "delete-readlist").href,
			}).toEqual({
				readlists: [
					{ label: "All", rel: "readlist", href: "/queue", pinned: false },
					{ label: WORK_LABEL, rel: "readlist", href: readlistHref({ readlist, readlistKey: "readlist" }), pinned: false },
					{ label: RECIPES_LABEL, rel: "current", href: readlistHref({ readlist: slug, readlistKey: "readlist" }), pinned: false },
				],
				rename: `/queue/queues/${slug}/rename`,
				delete: `/queue/queues/${slug}/delete`,
			});
		});

		it.each([
			{ code: "invalid-name", label: "" },
			{ code: "reserved-name", label: "All" },
			{ code: "name-taken", label: WORK_LABEL },
		] as const)(
			"refuses a create-readlist label with 422 $code and leaves the readlists as they were",
			async ({ code, label }) => {
				const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
				const { accessToken } = await readerWithReadlist(harness, {
					email: `readlist-actions-create-${code}@example.com`,
					label: WORK_LABEL,
				});
				const all = await readCollection(harness, { accessToken, path: "/queue" });

				const response = await submit(harness, {
					accessToken,
					action: actionNamed(all.body, "create-readlist"),
					body: { label },
				});

				expect(answerOf(response)).toEqual({
					status: 422,
					type: SIREN_MEDIA_TYPE,
					body: { class: ["error"], properties: { code, message: readlistCreateRejections()[code].message } },
				});
				expect(Object.keys(await advertisedReadlistHrefs(harness, { accessToken }))).toEqual(["All", WORK_LABEL]);
			},
		);

		it("refuses create-readlist with 422 limit-reached once the reader holds the most readlists allowed", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-create-limit@example.com",
				label: WORK_LABEL,
			});
			for (let extra = 1; extra < READLIST_MAX_PER_USER; extra++) {
				await harness.articleStore.createReadlistDefinition({
					userId,
					slug: ReadlistSlugSchema.parse(`extra-${extra}`),
					label: `Extra ${extra}`,
					createdAt: new Date("2026-03-04T12:00:00.000Z"),
				});
			}
			const all = await readCollection(harness, { accessToken, path: "/queue" });

			const response = await submit(harness, {
				accessToken,
				action: actionNamed(all.body, "create-readlist"),
				body: { label: "One too many" },
			});

			expect(answerOf(response)).toEqual({
				status: 422,
				type: SIREN_MEDIA_TYPE,
				body: { class: ["error"], properties: { code: "limit-reached", message: readlistLimitMessage() } },
			});
		});

		it("renames a readlist through rename-readlist and answers 303 to the renamed readlist's collection", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { readlist, accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-rename@example.com",
				label: WORK_LABEL,
			});
			const hrefs = await advertisedReadlistHrefs(harness, { accessToken });
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });

			const renamed = await submit(harness, {
				accessToken,
				action: actionNamed(work.body, "rename-readlist"),
				body: { label: "Office" },
			});

			expect(renamed.status).toBe(303);
			expect(addressedBy(renamed.headers.location).readlist).toBe(readlist);
			const collection = await followToCollection(harness, { accessToken, response: renamed });
			expect(collection.body.properties.readlists).toEqual([
				{ label: "All", rel: "readlist", href: "/queue", pinned: false },
				{ label: "Office", rel: "current", href: hrefs[WORK_LABEL], pinned: false },
			]);
		});

		it.each([
			{ code: "invalid-name", label: "" },
			{ code: "name-taken", label: LONG_LABEL },
		] as const)("refuses a rename-readlist label with 422 $code", async ({ code, label }) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, accessToken } = await readerWithReadlist(harness, {
				email: `readlist-actions-rename-${code}@example.com`,
				label: WORK_LABEL,
			});
			await harness.articleStore.createReadlistDefinition({
				userId,
				slug: ReadlistSlugSchema.parse("long"),
				label: LONG_LABEL,
				createdAt: new Date("2026-03-04T11:00:00.000Z"),
			});
			const hrefs = await advertisedReadlistHrefs(harness, { accessToken });
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });

			const response = await submit(harness, {
				accessToken,
				action: actionNamed(work.body, "rename-readlist"),
				body: { label },
			});

			expect(answerOf(response)).toEqual({
				status: 422,
				type: SIREN_MEDIA_TYPE,
				body: { class: ["error"], properties: { code, message: readlistRenameRejections()[code].message } },
			});
			expect(Object.keys(await advertisedReadlistHrefs(harness, { accessToken }))).toEqual([
				"All",
				WORK_LABEL,
				LONG_LABEL,
			]);
		});

		it("answers 404 unknown-readlist to a rename or delete of a readlist that is gone", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-gone@example.com",
				label: WORK_LABEL,
			});
			const hrefs = await advertisedReadlistHrefs(harness, { accessToken });
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });
			const rename = actionNamed(work.body, "rename-readlist");
			const remove = actionNamed(work.body, "delete-readlist");
			expect((await submit(harness, { accessToken, action: remove })).status).toBe(303);

			const renamed = await submit(harness, { accessToken, action: rename, body: { label: "Office" } });
			const deleted = await submit(harness, { accessToken, action: remove });

			expect([answerOf(renamed), answerOf(deleted)]).toEqual([UNKNOWN_READLIST, UNKNOWN_READLIST]);
		});

		it("answers 404 unknown-readlist to a rename or delete whose readlist name is malformed", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-malformed@example.com",
				label: WORK_LABEL,
			});

			const renamed = await request(harness.server)
				.post("/queue/queues/Not_A_Slug/rename")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.type("form")
				.send({ label: "Office" });
			const deleted = await request(harness.server)
				.post("/queue/queues/Not_A_Slug/delete")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);

			expect([answerOf(renamed), answerOf(deleted)]).toEqual([UNKNOWN_READLIST, UNKNOWN_READLIST]);
		});

		it("deletes a readlist through delete-readlist and answers 303 to the default readlist's collection", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken } = await readerWithReadlist(harness, {
				email: "readlist-actions-delete@example.com",
				label: WORK_LABEL,
			});
			const hrefs = await advertisedReadlistHrefs(harness, { accessToken });
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });

			const deleted = await submit(harness, { accessToken, action: actionNamed(work.body, "delete-readlist") });

			expect({ status: deleted.status, location: deleted.headers.location }).toEqual({
				status: 303,
				location: "/queue",
			});
			const collection = await followToCollection(harness, { accessToken, response: deleted });
			expect(collection.body.properties.readlists).toEqual([{ label: "All", rel: "current", href: "/queue", pinned: false }]);
		});

		it.each([
			{ what: "is not a readlist slug", migrateTo: "Not_A_Slug" },
			{ what: "is upper case", migrateTo: "WORK" },
			{ what: "is too long to be a slug", migrateTo: "a".repeat(25) },
			{ what: "is an array", migrateTo: ["recipes", "recipes"] },
			{ what: "is the readlist itself", migrateTo: "work" },
			{ what: "is All", migrateTo: DEFAULT_READLIST_SLUG },
			{ what: "is another account's readlist", migrateTo: "ffffffffffffffff" },
		])("answers 404 unknown-destination to a delete-readlist whose destination $what, and keeps the readlist and its articles", async ({ migrateTo }) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken, hrefs, userId, readlist } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-delete-damaged-destination@example.com",
			});
			await saveThrough(harness, {
				accessToken,
				path: `/queue?queue=${readlist}`,
				url: "https://example.com/kept-in-work",
			});
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });

			const deleted = await submit(harness, {
				accessToken,
				action: actionNamed(work.body, "delete-readlist"),
				body: { migrate_to: migrateTo },
			});

			expect(answerOf(deleted)).toEqual({
				status: 404,
				type: SIREN_MEDIA_TYPE,
				body: {
					class: ["error"],
					properties: { code: "unknown-destination", message: readlistUnknownDestinationMessage() },
				},
			});
			expect(await harness.articleStore.countReadlistArticles({ userId, readlist })).toBe(1);
			expect(Object.keys(await advertisedReadlistHrefs(harness, { accessToken }))).toEqual([
				"All",
				WORK_LABEL,
				RECIPES_LABEL,
			]);
		});

		it("files an article listed in All into every readlist add-to-readlist names and answers 303 to All", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-add-from-all@example.com",
			});
			const url = "https://example.com/file-from-all";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const entity = await entityListing(harness, { accessToken, path: "/queue", url });

			const filed = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]] },
			});

			expect(filed.status).toBe(303);
			expect(addressedBy(filed.headers.location)).toEqual({
				readlist: DEFAULT_READLIST_SLUG,
				tab: "queue",
				order: undefined,
				page: 1,
			});
			expect((await followToCollection(harness, { accessToken, response: filed })).status).toBe(200);
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });
			const recipes = await readCollection(harness, { accessToken, path: hrefs[RECIPES_LABEL] });
			expect([articleUrls(work.body), articleUrls(recipes.body)]).toEqual([[url], [url]]);
		});

		it("answers 303 again when the readlist already holds the article, keeping one copy", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-add-twice@example.com",
			});
			const url = "https://example.com/file-twice";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const action = actionNamed(await entityListing(harness, { accessToken, path: "/queue", url }), "add-to-readlist");

			const first = await submit(harness, { accessToken, action, body: { readlists: [hrefs[WORK_LABEL]] } });
			const second = await submit(harness, { accessToken, action, body: { readlists: [hrefs[WORK_LABEL]] } });

			expect([first.status, second.status]).toEqual([303, 303]);
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });
			expect(articleUrls(work.body)).toEqual([url]);
		});

		it("files an article that lives only in a readlist from that readlist's collection and answers 303 back to it", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-add-from-readlist@example.com",
			});
			const url = "https://example.com/only-in-work-filed";
			await seedInReadlistOnly(harness, { userId, readlist, url });
			const entity = await entityListing(harness, { accessToken, path: hrefs[WORK_LABEL], url });

			const filed = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[RECIPES_LABEL]] },
			});

			expect(filed.status).toBe(303);
			expect(addressedBy(filed.headers.location).readlist).toBe(readlist);
			const recipes = await readCollection(harness, { accessToken, path: hrefs[RECIPES_LABEL] });
			expect(articleUrls(recipes.body)).toEqual([url]);
		});

		it("answers an iPhone before 134 with add-to-readlist and create-readlist Locations that key the readlist as queue", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-old-ios-locations@example.com",
			});
			const url = "https://example.com/old-ios-filed";
			await seedInReadlistOnly(harness, { userId, readlist, url });
			const listing = await readCollection(harness, { accessToken, path: `/queue?queue=${readlist}` }).set(
				"User-Agent",
				IOS_BUILD_133,
			);
			const entity = listing.body.entities.find((candidate: ArticleEntity) => candidate.properties.url === url);
			assert(entity, `expected ${url} to be listed`);

			const filed = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[RECIPES_LABEL]] },
			}).set("User-Agent", IOS_BUILD_133);
			const created = await submit(harness, {
				accessToken,
				action: actionNamed(listing.body, "create-readlist"),
				body: { label: "Travel" },
			}).set("User-Agent", IOS_BUILD_133);

			expect({
				filed: [filed.status, keysOf(filed.headers.location), addressedBy(filed.headers.location).readlist],
				created: [created.status, keysOf(created.headers.location)],
			}).toEqual({
				filed: [303, { queue: true, readlist: false }, readlist],
				created: [303, { queue: true, readlist: false }],
			});
		});

		it("answers an iPhone before 134 with rename-readlist and remove-from-readlist Locations that key the readlist as queue", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, readlist, accessToken } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-old-ios-rename-remove@example.com",
			});
			const url = "https://example.com/old-ios-removed";
			await seedInReadlistOnly(harness, { userId, readlist, url });
			const listing = await readCollection(harness, { accessToken, path: `/queue?queue=${readlist}` }).set(
				"User-Agent",
				IOS_BUILD_133,
			);
			const entity = listing.body.entities.find((candidate: ArticleEntity) => candidate.properties.url === url);
			assert(entity, `expected ${url} to be listed`);

			const removed = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "remove-from-readlist"),
			}).set("User-Agent", IOS_BUILD_133);
			const renamed = await submit(harness, {
				accessToken,
				action: actionNamed(listing.body, "rename-readlist"),
				body: { label: "Office" },
			}).set("User-Agent", IOS_BUILD_133);

			expect({
				removed: [removed.status, keysOf(removed.headers.location), addressedBy(removed.headers.location).readlist],
				renamed: [renamed.status, keysOf(renamed.headers.location), addressedBy(renamed.headers.location).readlist],
			}).toEqual({
				removed: [303, { queue: true, readlist: false }, readlist],
				renamed: [303, { queue: true, readlist: false }, readlist],
			});
		});

		it("answers an iPhone before 134 that deletes another readlist with a Location keying the readlist it is viewing as queue", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-old-ios-delete@example.com",
			});
			const recipes = await readCollection(harness, { accessToken, path: hrefs[RECIPES_LABEL] });
			const action = actionNamed(recipes.body, "delete-readlist");

			const deleted = await submit(harness, {
				accessToken,
				action: { ...action, href: `${action.href}?queue=${readlist}` },
			}).set("User-Agent", IOS_BUILD_133);

			expect([deleted.status, keysOf(deleted.headers.location), addressedBy(deleted.headers.location).readlist]).toEqual([
				303,
				{ queue: true, readlist: false },
				readlist,
			]);
		});

		it("answers an iPhone before 134 that deletes through the advertised href with a Location that names no readlist", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-old-ios-delete-advertised@example.com",
			});
			const recipes = await readCollection(harness, { accessToken, path: hrefs[RECIPES_LABEL] });

			const deleted = await submit(harness, {
				accessToken,
				action: actionNamed(recipes.body, "delete-readlist"),
			}).set("User-Agent", IOS_BUILD_133);

			expect([deleted.status, keysOf(deleted.headers.location)]).toEqual([303, { queue: false, readlist: false }]);
		});

		it.each([
			{
				what: "names only All and a readlist the reader does not own",
				body: { readlists: ["/queue", "/queue?readlist=nobodys"] },
			},
			{ what: "sends readlists that are not a list", body: { readlists: "/queue" } },
			{ what: "sends no body", body: undefined },
		])("answers 404 unknown-readlist to an add-to-readlist that $what", async ({ body }) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-add-unknown-readlist@example.com",
			});
			const url = "https://example.com/add-unknown-readlist";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const entity = await entityListing(harness, { accessToken, path: "/queue", url });

			const response = await submit(harness, { accessToken, action: actionNamed(entity, "add-to-readlist"), body });

			expect(answerOf(response)).toEqual(UNKNOWN_READLIST);
		});

		it("answers 404 unknown-article to an add-to-readlist whose readlist no longer holds the article", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-add-stale@example.com",
			});
			const url = "https://example.com/only-in-work-stale";
			await seedInReadlistOnly(harness, { userId, readlist, url });
			const entity = await entityListing(harness, { accessToken, path: hrefs[WORK_LABEL], url });
			const removed = await submit(harness, { accessToken, action: actionNamed(entity, "remove-from-readlist") });
			expect(removed.status).toBe(303);

			const response = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[RECIPES_LABEL]] },
			});

			expect(answerOf(response)).toEqual(UNKNOWN_ARTICLE);
		});

		function refusingFilingInto(refusals: Record<string, AssignToReadlistOutcome>) {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			return useApp({
				...fixture,
				articleStore: {
					...fixture.articleStore,
					assignSavedArticleToReadlist: async (params) => {
						const outcome = refusals[params.readlist];
						return outcome ? { outcome } : fixture.articleStore.assignSavedArticleToReadlist(params);
					},
				},
			});
		}

		it.each([
			{ why: "one readlist went away", refusals: { work: "readlist-gone", recipes: "not-in-source" }, answer: UNKNOWN_READLIST },
			{ why: "the article left the listed readlist", refusals: { work: "not-in-source", recipes: "not-in-source" }, answer: UNKNOWN_ARTICLE },
		] as const)("answers $answer.body.properties.code to an add-to-readlist that filed nowhere because $why", async ({ refusals, answer }) => {
			const harness = refusingFilingInto(refusals);
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, { email: "readlist-actions-add-refused@example.com" });
			const url = "https://example.com/add-refused";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const entity = await entityListing(harness, { accessToken, path: "/queue", url });

			const response = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]] },
			});

			expect(answerOf(response)).toEqual(answer);
		});

		it("files into the readlists that remain when one an add-to-readlist names went away", async () => {
			const harness = refusingFilingInto({ work: "readlist-gone" });
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, { email: "readlist-actions-add-partly@example.com" });
			const url = "https://example.com/add-partly";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const entity = await entityListing(harness, { accessToken, path: "/queue", url });

			const response = await submit(harness, {
				accessToken,
				action: actionNamed(entity, "add-to-readlist"),
				body: { readlists: [hrefs[WORK_LABEL], hrefs[RECIPES_LABEL]] },
			});

			expect(response.status).toBe(303);
			expect(articleUrls((await readCollection(harness, { accessToken, path: hrefs[RECIPES_LABEL] })).body)).toEqual([url]);
		});

		it("files an article addressed through Hand Picked from its row in All", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken, hrefs } = await readerWithTwoReadlists(harness, { email: "readlist-actions-add-picked@example.com" });
			const url = "https://example.com/add-from-picked";
			await saveThrough(harness, { accessToken, path: "/queue", url });
			const action = actionNamed(await entityListing(harness, { accessToken, path: "/queue", url }), "add-to-readlist");

			const response = await submit(harness, {
				accessToken,
				action: { ...action, href: `${action.href.split("?")[0]}?scope=hand-picked` },
				body: { readlists: [hrefs[WORK_LABEL]] },
			});

			expect(response.status).toBe(303);
			expect(articleUrls((await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] })).body)).toEqual([url]);
		});

		it("answers 404 unknown-article to an add-to-readlist or remove-from-readlist whose article id is malformed", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-malformed-id@example.com",
			});

			const filed = await submit(harness, {
				accessToken,
				action: { name: "add-to-readlist", href: "/queue/not-a-hash/assign", method: "POST", type: "application/json" },
				body: { readlists: [hrefs[WORK_LABEL]] },
			});
			const removed = await submit(harness, {
				accessToken,
				action: {
					name: "remove-from-readlist",
					href: `/queue/not-a-hash/unassign${buildQueryString({ readlistKey: "readlist", readlist })}`,
					method: "POST",
					type: "application/x-www-form-urlencoded",
				},
			});

			expect([answerOf(filed), answerOf(removed)]).toEqual([UNKNOWN_ARTICLE, UNKNOWN_ARTICLE]);
		});

		it("removes an article from the readlist its collection lists and answers 303 to that readlist's first page, leaving it in All", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-remove@example.com",
			});
			const url = "https://example.com/remove-from-work";
			const work = await readCollection(harness, { accessToken, path: hrefs[WORK_LABEL] });
			const saved = await submit(harness, {
				accessToken,
				action: actionNamed(work.body, "save-article"),
				body: { url },
			});
			expect(saved.status).toBe(201);
			const entity = await entityListing(harness, { accessToken, path: hrefs[WORK_LABEL], url });

			const removed = await submit(harness, { accessToken, action: actionNamed(entity, "remove-from-readlist") });

			expect(removed.status).toBe(303);
			expect(addressedBy(removed.headers.location)).toEqual({ readlist, tab: "queue", order: undefined, page: 1 });
			const after = await followToCollection(harness, { accessToken, response: removed });
			const all = await readCollection(harness, { accessToken, path: "/queue" });
			expect([articleUrls(after.body), articleUrls(all.body)]).toEqual([[], [url]]);
		});

		it("answers 404 unknown-article to a second removal of the same article", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { userId, readlist, accessToken, hrefs } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-remove-twice@example.com",
			});
			const url = "https://example.com/remove-twice";
			await seedInReadlistOnly(harness, { userId, readlist, url });
			const action = actionNamed(
				await entityListing(harness, { accessToken, path: hrefs[WORK_LABEL], url }),
				"remove-from-readlist",
			);

			const first = await submit(harness, { accessToken, action });
			const second = await submit(harness, { accessToken, action });

			expect([first.status, answerOf(second)]).toEqual([303, UNKNOWN_ARTICLE]);
		});

		it("answers 404 unknown-readlist to a remove-from-readlist addressed to All or to a readlist the reader does not own, and keeps the article in All", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { accessToken } = await readerWithTwoReadlists(harness, {
				email: "readlist-actions-remove-unknown-readlist@example.com",
			});
			const url = "https://example.com/remove-unknown-readlist";
			const saved = await saveThrough(harness, { accessToken, path: "/queue", url });
			const id = saved.body.properties.id;

			const fromAll = await request(harness.server)
				.post(`/queue/${id}/unassign`)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);
			const fromUnowned = await request(harness.server)
				.post(`/queue/${id}/unassign${buildQueryString({ readlistKey: "readlist", readlist: ReadlistSlugSchema.parse("nobodys") })}`)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`);

			expect([answerOf(fromAll), answerOf(fromUnowned)]).toEqual([UNKNOWN_READLIST, UNKNOWN_READLIST]);
			const all = await readCollection(harness, { accessToken, path: "/queue" });
			expect(articleUrls(all.body)).toEqual([url]);
		});
	});
});
