import assert from "node:assert/strict";
import request from "supertest";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { MAX_POLLS } from "@packages/web-shell";
import { z } from "zod";
import { loginAgent, useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { createAccessToken } from "../../test-helpers/oauth-token";

const useApp = useTestServer();

const fixedNow = new Date("2026-11-05T10:03:20.000Z");
const PENDING: ArticleCrawl = {
	status: "pending",
	startedAt: new Date(fixedNow.getTime() - 40_000).toISOString(),
	stage: "crawl-fetching",
};

const Article = z.looseObject({
	class: z.array(z.string()),
	properties: z.looseObject({
		id: z.string(),
		processing: z.object({ refresh: z.object({ href: z.string(), afterSeconds: z.number() }) }).optional(),
		messages: z.array(z.object({ type: z.string(), content: z.object({ body: z.string() }) })).optional(),
	}),
	actions: z.array(z.object({ name: z.string(), href: z.string() })),
});

function appWithCrawl(crawl: ArticleCrawl | undefined) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	return useApp({
		...fixture,
		articleCrawl: { ...fixture.articleCrawl, findArticleCrawlStatus: async () => crawl },
		shared: { ...fixture.shared, now: () => fixedNow },
	});
}

const USER_ID = UserIdSchema.parse("test-user-123");
const SAVED_URL = "https://example.com/polled";
const SAVED_ID = ReaderArticleHashId.from(SAVED_URL).value;

async function readerWithSavedItem(crawl: ArticleCrawl | undefined) {
	const harness = appWithCrawl(crawl);
	const token = await createAccessToken(harness);
	const saved = await request(harness.server)
		.post("/queue")
		.set("Authorization", `Bearer ${token}`)
		.set("Accept", SIREN_MEDIA_TYPE)
		.type("json")
		.send({ url: SAVED_URL });
	expect(saved.status).toBe(201);
	const pollCard = (query: string) =>
		request(harness.server)
			.get(`/queue/${SAVED_ID}/card${query}`)
			.set("Authorization", `Bearer ${token}`)
			.set("Accept", SIREN_MEDIA_TYPE);
	return { harness, pollCard };
}

describe("GET /queue/:id/card over Siren", () => {
	it("answers the item as a top-level article entity with the next poll, and revalidating headers", async () => {
		const { pollCard } = await readerWithSavedItem(PENDING);

		const response = await pollCard("?poll=5");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body).not.toHaveProperty("rel");
		const entity = Article.parse(response.body);
		expect(entity.class).toEqual(["article"]);
		expect(entity.properties.processing?.refresh).toEqual({
			href: `/queue/${SAVED_ID}/card?status=unread&poll=6`,
			afterSeconds: 3,
		});
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(response.headers.vary).toContain("Accept");
		expect(response.headers.vary).toContain("Authorization");
	});

	it.each(["ios", "android"])("refreshes the %s collection after removing an inferred pick and keeps the canonical save", async (platform) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN, { handPickedRevision: () => "via-v1" });
		const harness = useApp(fixture);
		const token = await createAccessToken(harness);
		const api = (call: request.Test) => call.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`).set("X-Readplace-Client", platform);
		const picked = "/queue?scope=hand-picked";
		const empty = await api(request(harness.server).get(picked)).expect(200);
		expect(empty.body.entities).toEqual([]);
		await harness.articleStore.saveArticle({
			userId: USER_ID, url: SAVED_URL, savedAt: new Date(),
			metadata: { title: "Observatory notes", siteName: "Example", wordCount: 1, excerpt: "" },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "client", clientName: "chrome" },
			saveTrigger: "automatic",
		});
		const refreshed = await api(request(harness.server).get(picked)).set("If-None-Match", empty.headers.etag).expect(200);
		const Item = z.object({
			properties: z.object({ id: z.string() }),
			links: z.array(z.object({ rel: z.array(z.string()), href: z.string() })),
			actions: z.array(z.object({ name: z.string(), href: z.string(), fields: z.array(z.object({ name: z.string(), value: z.string().optional() })).optional() })),
		});
		const [item] = z.array(Item).length(1).parse(refreshed.body.entities);
		expect(item.properties.id).toBe(SAVED_ID);
		const open = item.links.find((link) => link.rel.includes("read"));
		const remove = item.actions.find((action) => action.name === "remove-from-hand-picked");
		assert(open && remove?.fields);
		expect(new URL(open.href, TEST_APP_ORIGIN).searchParams.get("scope")).toBe("hand-picked");
		const removed = await api(request(harness.server).post(remove.href)).type("form")
			.send(Object.fromEntries(remove.fields.map((field) => [field.name, field.value]))).expect(303);
		const after = await api(request(harness.server).get(removed.headers.location)).set("If-None-Match", refreshed.headers.etag).expect(200);
		expect(after.body.entities).toEqual([]);
		const all = await api(request(harness.server).get("/queue")).expect(200);
		expect(z.array(Item).parse(all.body.entities).map((entry) => entry.properties.id)).toEqual([SAVED_ID]);
	});

	it("keeps the addressed readlist, status and order in the refresh and in the item's actions", async () => {
		const { harness, pollCard } = await readerWithSavedItem(PENDING);
		const work = ReadlistSlugSchema.parse("work");
		await harness.articleStore.createReadlistDefinition({ userId: USER_ID, slug: work, label: "Work", createdAt: new Date() });

		const response = await pollCard(`?readlist=${work}&status=read&order=asc&poll=1`);

		const entity = Article.parse(response.body);
		const query = `readlist=${work}&status=read&order=asc`;
		expect(entity.properties.processing?.refresh.href).toBe(`/queue/${SAVED_ID}/card?${query}&poll=2`);
		expect(entity.actions.find((action) => action.name === "update-status")?.href).toBe(
			`/queue/${SAVED_ID}/status?${query}`,
		);
	});

	it("carries a warning and no processing past the poll budget", async () => {
		const { pollCard } = await readerWithSavedItem(PENDING);

		const response = await pollCard(`?poll=${MAX_POLLS}`);

		const { properties } = Article.parse(response.body);
		expect(properties.processing).toBeUndefined();
		expect(properties.messages?.map((message) => message.type)).toEqual(["warning"]);
		expect(properties.messages?.[0]?.content.body).toContain("Taking a while");
	});

	it("carries no processing once the work settled", async () => {
		const { pollCard } = await readerWithSavedItem({ status: "failed", outcomeRevision: 1, reason: "boom" });

		const response = await pollCard("?poll=1");

		expect(Article.parse(response.body).properties.processing).toBeUndefined();
	});

	it("refuses an unknown id with the unknown-article refusal", async () => {
		const harness = appWithCrawl(PENDING);
		const token = await createAccessToken(harness);

		const response = await request(harness.server)
			.get("/queue/0123456789abcdef0123456789abcdef/card")
			.set("Authorization", `Bearer ${token}`)
			.set("Accept", SIREN_MEDIA_TYPE);

		expect(response.status).toBe(404);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(JSON.stringify(response.body)).toContain("unknown-article");
	});

	it("leaves the HTML card's ETag and 304 as they were", async () => {
		const harness = appWithCrawl(PENDING);
		const agent = await loginAgent(harness.server, harness.auth);
		await agent.post("/queue/save").type("form").send({ url: SAVED_URL });

		const first = await agent.get(`/queue/${SAVED_ID}/card?poll=1`);
		const { etag } = first.headers;
		assert(etag, "the HTML card must carry an ETag");
		const second = await agent.get(`/queue/${SAVED_ID}/card?poll=1`).set("If-None-Match", etag);

		expect(second.status).toBe(304);
	});
});
