import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { bookmarkId } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import { MAX_POLLS } from "@packages/web-shell";
import { ArticlePurgedAfterRequest } from "@packages/provider-contracts/article-store";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { loginAgent, useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { saveAccessTokenForUser } from "../../test-helpers/oauth-token";

const useApp = useTestServer();
const TRACKER = "https://javascriptweekly.com/link/100000/rss?subscriber=private&issue=123";

function documentOf(html: string) {
	return new JSDOM(html).window.document;
}

async function savedBookmark() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	await agent.post("/queue/save").type("form").send({ url: TRACKER }).expect(303);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user);
	const id = bookmarkId(user.userId, TRACKER);
	const article = await fixture.articleStore.findArticleById(id, user.userId);
	assert(article?.bookmark);
	const bookmark = article.bookmark;
	const save = {
		userId: user.userId,
		url: TRACKER,
		metadata: article.metadata,
		estimatedReadTime: article.estimatedReadTime,
		provenance: { kind: "web" as const },
		savedAt: article.savedAt,
		requestedAt: article.savedAt,
		saveTrigger: "manual" as const,
	};
	return {
		harness,
		agent,
		userId: user.userId,
		base: `/queue/${id.value}`,
		exhaust: () => fixture.articleStore.saveArticleAsRequested({ ...save, bookmark: { ...bookmark, status: "exhausted" } }),
		resolve: () => fixture.articleStore.saveArticleAsRequested({ ...save, resolvingBookmark: bookmark, url: "https://example.com/story" }),
	};
}

describe("Private link before article retrieval", () => {
	it("lets the owner mark a pending link read, file it in a new queue and delete all copies", async () => {
		const { agent, base } = await savedBookmark();
		await agent.post(`${base}/status`).type("form").send({ status: "read" }).expect(303);
		const done = documentOf((await agent.get("/queue?tab=done").expect(200)).text);
		expect(done.querySelector("[data-test-submitted-link]")?.textContent).toBe(TRACKER);
		const moved = await agent.post(`${base}/move`).type("form").send({ from: "default", label: "Finance" }).expect(303);
		const queue = new URL(moved.headers.location, TEST_APP_ORIGIN).searchParams.get("moved_to");
		assert(queue);
		const filed = documentOf((await agent.get(`${base}/card?queue=${queue}`).expect(200)).text);
		expect(filed.querySelector("[data-test-open-original]")?.getAttribute("href")).toBe(TRACKER);
		await agent.post(`${base}/status?queue=${queue}`).type("form").send({ status: "unread" }).expect(303);
		const unread = documentOf((await agent.get("/queue").expect(200)).text);
		expect(unread.querySelector("[data-test-submitted-link]")?.textContent).toBe(TRACKER);
		await agent.post(`${base}/delete-all?queue=${queue}`).type("form").send({}).expect(303);
		await agent.get(`${base}/card?queue=${queue}`).expect(404);
		await agent.get(`${base}/card`).expect(404);
	});

	it("lets the owner delete a link after retries run out", async () => {
		const { agent, base, exhaust } = await savedBookmark();
		await exhaust();
		await agent.post(`${base}/delete`).type("form").send({}).expect(303);
		await agent.get(`${base}/card`).expect(404);
	});

	it("serves the submitted link in a fresh session, through the last poll and after retries run out", async () => {
		const { harness, base, exhaust } = await savedBookmark();
		const reader = request.agent(harness.server).set("User-Agent", BROWSER_USER_AGENT);
		await reader.post("/login").type("form").send({ email: "test@example.com", password: "password123" });
		const listing = documentOf((await reader.get("/queue").expect(200)).text);
		const card = listing.querySelector("article[data-test-article]");
		expect(card?.querySelector("[data-test-submitted-link]")?.textContent).toBe(TRACKER);
		expect(card?.querySelector("[data-test-open-original]")?.getAttribute("href")).toEqual(TRACKER);
		expect(card?.getAttribute("data-content-state")).toBe("processing");
		const cardUrl = card?.getAttribute("hx-get");
		const readerUrl = card?.querySelector("[data-test-article-title]")?.getAttribute("href");
		assert(cardUrl && readerUrl);
		const first = await reader.get(cardUrl).expect(200);
		const opened = documentOf((await reader.get(readerUrl).expect(200)).text);
		expect(opened.querySelector("main.reader")?.getAttribute("data-content-state")).toBe("processing");
		expect(opened.querySelector("[data-test-original-link]")?.getAttribute("href")).toEqual(TRACKER);
		expect(opened.querySelector("[data-test-reader-slot] [data-test-open-original]")?.getAttribute("href")).toEqual(TRACKER);
		expect(opened.querySelector("#reader-sharing-off")?.textContent).toContain("Sharing is off");
		const readerPoll = opened.querySelector("[data-test-reader-slot]")?.getAttribute("hx-get");
		assert(readerPoll);
		const preparing = await reader.get(readerUrl).set("Accept", "text/markdown").expect(200);
		expect(preparing.text).toContain("readplace_content_status: processing");
		const pending = documentOf((await reader.get(readerPoll).expect(200)).text);
		expect(pending.querySelector("[data-test-reader-slot]")?.getAttribute("hx-get")).toContain("poll=2");
		expect(pending.querySelector("[data-test-open-original]")?.getAttribute("href")).toEqual(TRACKER);
		const slow = documentOf((await reader.get(`${base}/reader?poll=${MAX_POLLS}`).expect(200)).text);
		expect(slow.querySelector("[data-test-reader-failed-primary]")?.getAttribute("href")).toBe(TRACKER);
		await reader.get(`${base}/summary?poll=1`).expect(286);
		await exhaust();
		const settled = await reader.get(cardUrl).set("If-None-Match", first.headers.etag).expect(200);
		const terminal = documentOf(settled.text);
		expect(terminal.querySelector("article")?.getAttribute("data-content-state")).toBe("unavailable");
		expect(terminal.querySelector("[data-test-bookmark=exhausted]")?.textContent).toContain("Your link is saved.");
		expect(terminal.querySelector("[data-test-open-original]")?.getAttribute("href")).toBe(TRACKER);
		expect(terminal.querySelector("article")?.getAttribute("data-card-status")).toBe("terminal");
		const exhausted = documentOf((await reader.get(readerUrl).expect(200)).text);
		expect(exhausted.querySelector("main.reader")?.getAttribute("data-content-state")).toBe("unavailable");
		expect(exhausted.querySelector("[data-test-reader-failed-primary]")?.getAttribute("href")).toBe(TRACKER);
		await reader.get(readerPoll).expect(204).expect("HX-Refresh", "true");
		const stopped = documentOf((await reader.get(`${base}/reader?poll=1`).expect(200)).text);
		expect(stopped.querySelector("[data-test-reader-notice]")?.textContent).toContain("Your link is saved");
		const markdown = await reader.get(readerUrl).set("Accept", "text/markdown").expect(200);
		expect(markdown.text).toContain("readplace_content_status: failed");
		expect(markdown.text).toContain(TRACKER);
	});

	it("keeps the private card and its refresh link consistent across Siren reads", async () => {
		const { harness, userId, exhaust } = await savedBookmark();
		const token = await saveAccessTokenForUser(harness, userId);
		const siren = (path: string) => request(harness.server).get(path)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${token}`).expect(200);
		const list = await siren("/queue");
		const saved = list.body.entities[0].properties;
		expect(saved).toMatchObject({ url: TRACKER, contentState: "processing" });
		const refresh = saved.processing.refresh.href;
		expect((await siren(refresh)).body.properties).toMatchObject({ contentVersion: saved.contentVersion, contentState: "processing" });
		await exhaust();
		const fallback = (await siren(refresh)).body.properties;
		expect(fallback).toMatchObject({ url: TRACKER, contentState: "unavailable" });
		expect(fallback.processing).toBeUndefined();
	});

	it("finds the reader's submitted URL while pending, after retries fail and after resolution", async () => {
		const { harness, userId, exhaust, resolve } = await savedBookmark();
		const token = await saveAccessTokenForUser(harness, userId);
		const other = await saveAccessTokenForUser(harness, UserIdSchema.parse("other-lookup-reader"));
		const siren = (path: string, reader: string) => request(harness.server).get(path)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${reader}`).expect(200);
		const root = await siren("/", token);
		const lookup = root.body.actions.find((action: { name: string }) => action.name === "lookup-article");
		assert(lookup);
		const find = async (reader: string, filters: { status?: string; page?: number } = {}) => {
			const result = await siren(lookup.href, reader).query({ url: TRACKER, preparePick: "1", ...filters });
			return result.body.entities.map((item: { properties: { url: string } }) => item.properties.url);
		};

		expect(await find(token)).toEqual([TRACKER]);
		expect(await find(token, { status: "read" })).toEqual([]);
		expect(await find(token, { page: 2 })).toEqual([]);
		expect(await find(other)).toEqual([]);
		await exhaust();
		expect(await find(token)).toEqual([TRACKER]);
		await resolve();
		expect(await find(token)).toEqual(["https://example.com/story"]);
		expect(await find(other)).toEqual([]);
	});

	it("opens the canonical reader once the resolver attaches the article", async () => {
		const { agent, base, resolve } = await savedBookmark();
		const opened = documentOf((await agent.get(`${base}/view`).expect(200)).text);
		const poll = opened.querySelector("[data-test-reader-slot]")?.getAttribute("hx-get");
		assert(poll);
		await resolve();
		await agent.get(poll).expect("HX-Refresh", "true");
		const updated = documentOf((await agent.get(`${base}/view`).expect(200)).text);
		expect(updated.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe("https://example.com/story");
	});

	it("keeps the private reader and its panels inaccessible to another account", async () => {
		const { harness, base, agent } = await savedBookmark();
		const other = request.agent(harness.server).set("User-Agent", BROWSER_USER_AGENT);
		const account = { email: "other@example.com", password: "password123" };
		await harness.auth.createUser(account);
		await other.post("/login").type("form").send(account);
		await other.get(`${base}/view`).expect(303).expect("Location", "/queue");
		for (const path of ["card", "reader", "summary"]) await other.get(`${base}/${path}`).expect(404);
		await other.post(`${base}/delete-all`).type("form").send({}).expect(303);
		await agent.get(`${base}/card`).expect(200);
	});
});

describe("A save into a readlist that is being deleted", () => {
	const STORY = "https://example.com/filed-story";

	async function readerWithClosingReadlist() {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const store = fixture.articleStore;
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user);
		const { userId } = user;
		const token = await saveAccessTokenForUser(harness, userId);
		const create = async (label: string) => {
			const created = await agent.post("/queue/queues").type("form").send({ label }).expect(303);
			return ReadlistSlugSchema.parse(new URL(created.headers.location, TEST_APP_ORIGIN).searchParams.get("queue"));
		};
		const open = await create("Weekend");
		const closing = await create("Finance");
		const siren = async (path: string) => {
			const answer = await request(harness.server).get(path)
				.set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).redirects(1).expect(200);
			return answer.body;
		};
		return { harness, store, agent, userId, token, open, closing, siren };
	}
	type Reader = Awaited<ReturnType<typeof readerWithClosingReadlist>>;
	interface NamedSave { url: string; readlists: readonly string[] }

	async function saveOverSiren(reader: Reader, save: NamedSave & { collection: string }): Promise<string> {
		const body = await reader.siren(save.collection);
		const action = body.actions.find((candidate: { name: string }) => candidate.name === "save-article");
		assert(action, "the collection must advertise save-article");
		const entries: { label: string; href: string }[] = body.properties.readlists;
		const answer = await request(reader.harness.server).post(action.href)
			.set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${reader.token}`)
			.send({ url: save.url, readlists: entries.filter(({ label }) => save.readlists.includes(label)).map(({ href }) => href) })
			.expect(201);
		return JSON.stringify(answer.body.properties.messages);
	}

	const SAVES: { save: string; send: (reader: Reader, url: string) => Promise<string> }[] = [
		{
			save: "save-article on the readlist's own collection",
			send: (reader, url) => saveOverSiren(reader, { url, collection: `/queue?readlist=${reader.closing}`, readlists: ["Weekend"] }),
		},
		{
			save: "save-article naming it among its readlists",
			send: (reader, url) => saveOverSiren(reader, { url, collection: "/queue", readlists: ["Weekend", "Finance"] }),
		},
		{
			save: "save_link over MCP",
			send: async (reader, url) => {
				const answer = await request(reader.harness.server).post("/mcp")
					.set("Authorization", `Bearer ${reader.token}`)
					.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_link", arguments: { url, readlists: [reader.open, reader.closing] } } })
					.expect(200);
				return JSON.stringify(answer.body.result.structuredContent);
			},
		},
	];

	async function listed(reader: Reader, path: string): Promise<(string | null | undefined)[]> {
		return Array.from(
			documentOf((await reader.agent.get(path).expect(200)).text).querySelectorAll("article[data-test-article]"),
			(card) => card.querySelector("[data-test-submitted-link]")?.textContent
				?? card.querySelector("[data-test-article-url]")?.getAttribute("href"),
		);
	}

	async function saveUnresolved(send: (reader: Reader, url: string) => Promise<string>) {
		const reader = await readerWithClosingReadlist();
		const { store, userId, closing } = reader;
		await store.closeReadlistDefinition({ userId, slug: closing, deletingAt: new Date() });
		const answer = await send(reader, TRACKER);
		const article = await store.findArticleById(bookmarkId(userId, TRACKER), userId);
		assert(article?.bookmark, "the unresolved link must be in the reader's list before any worker runs");
		const bookmark = article.bookmark;
		const requested = {
			userId, url: TRACKER, metadata: article.metadata, estimatedReadTime: article.estimatedReadTime,
			provenance: { kind: "web" as const }, savedAt: article.savedAt, requestedAt: article.savedAt, saveTrigger: "manual" as const,
		};
		return {
			...reader,
			reader,
			answer,
			base: `/queue/${article.id.value}`,
			exhaust: () => store.saveArticleAsRequested({ ...requested, bookmark: { ...bookmark, status: "exhausted" } }),
			resolve: () => store.saveArticleAsRequested({ ...requested, resolvingBookmark: bookmark, url: STORY }),
		};
	}

	describe.each(SAVES)("$save", ({ send }) => {
		it("an unresolved link saved into a readlist that is being deleted is still in the \"All\" readlist, and the answer does not name that readlist", async () => {
			const { reader, answer, closing, exhaust } = await saveUnresolved(send);

			expect(answer).toContain("Weekend");
			expect(answer.includes("Finance")).toBe(false);
			expect(await listed(reader, "/queue")).toEqual([TRACKER]);
			await exhaust();
			expect(await listed(reader, "/queue")).toEqual([TRACKER]);
			expect(await listed(reader, `/queue?queue=${closing}`)).toEqual([]);
		});

		it("a later resolution of a link saved into a readlist that is being deleted keeps the reader's state and stays out of that readlist", async () => {
			const { reader, open, closing, base, agent, exhaust, resolve } = await saveUnresolved(send);
			await exhaust();
			await agent.post(`${base}/status`).type("form").send({ status: "read" }).expect(303);
			await resolve();
			expect(await listed(reader, "/queue")).toEqual([]);
			expect(await listed(reader, "/queue?tab=done")).toEqual([STORY]);
			expect(await listed(reader, `/queue?queue=${closing}`)).toEqual([]);
			expect(await listed(reader, `/queue?queue=${closing}&tab=done`)).toEqual([]);
			expect(await listed(reader, `/queue?queue=${open}&tab=done`)).toEqual([STORY]);
		});

		it("a later resolution does not return the link to a named readlist the reader removed it from", async () => {
			const { reader, open, base, agent, resolve } = await saveUnresolved(send);
			await agent.post(`${base}/delete?queue=${open}`).type("form").send({}).expect(303);

			await resolve();

			expect(await listed(reader, `/queue?queue=${open}`)).toEqual([]);
			expect(await listed(reader, "/queue")).toEqual([STORY]);
		});

		it("a later resolution does not return the link to \"All\" when the reader removed it from there", async () => {
			const { reader, open, base, agent, resolve } = await saveUnresolved(send);
			await agent.post(`${base}/delete`).type("form").send({}).expect(303);

			await assert.rejects(resolve(), ArticlePurgedAfterRequest);

			expect(await listed(reader, "/queue")).toEqual([]);
			expect(await listed(reader, `/queue?queue=${open}`)).toEqual([TRACKER]);
		});

		it("a resolved link is saved in \"All\" and the open readlist, and the answer names only those", async () => {
			const reader = await readerWithClosingReadlist();
			const { store, userId, open, closing } = reader;
			await store.closeReadlistDefinition({ userId, slug: closing, deletingAt: new Date() });

			const answer = await send(reader, STORY);

			expect(answer).toContain("Weekend");
			expect(answer.includes("Finance")).toBe(false);
			expect(await listed(reader, "/queue")).toEqual([STORY]);
			expect(await listed(reader, `/queue?queue=${open}`)).toEqual([STORY]);
			expect(await listed(reader, `/queue?queue=${closing}`)).toEqual([]);
		});
	});
});
