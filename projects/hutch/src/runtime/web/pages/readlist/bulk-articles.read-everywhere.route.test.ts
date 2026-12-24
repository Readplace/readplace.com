import assert from "node:assert/strict";
import type { Server } from "node:http";
import request from "supertest";
import { JSDOM } from "jsdom";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { loginAgent, useTestServer } from "../../../test-app";
import { newSelection } from "../../../bulk-articles/selection";
import { initInMemoryBulkSelections } from "../../../bulk-articles/selection-store";
import { initLocalBulkOperations } from "../../../bulk-articles/local-operations";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);
const view = (html: string) => new JSDOM(html).window.document;
const count = (doc: Document, key: string) => doc.querySelector(`main [data-test-bulk-count="${key}"]`)?.textContent;
const countKeys = (doc: Document) => Array.from(doc.querySelectorAll("main [data-test-bulk-count]"), tile => tile.getAttribute("data-test-bulk-count"));
const actionTitle = (doc: Document) => doc.querySelector("main [data-test-bulk-action]")?.textContent;
const stateLabel = (doc: Document) => doc.querySelector("main [data-test-bulk-state]")?.textContent;
const HOUR = 3600_000;

async function loginSecondReader(server: Server, auth: { createUser: (input: { email: string; password: string }) => Promise<unknown> }) {
	await auth.createUser({ email: "second@example.com", password: "password123" });
	const agent = request.agent(server);
	await agent.post("/login").type("form").send({ email: "second@example.com", password: "password123" });
	return agent;
}

describe("marking selected articles read in every readlist", () => {
	const useLocalApp = useTestServer();

	it("marks one article read in All, Weekend and Work and leaves unselected and other readers' articles unread", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { server, auth } = useLocalApp(fixture);
		const agent = await loginAgent(server, auth);
		const shared = "https://example.org/shared-reading";
		const unrelated = "https://example.org/unrelated-reading";
		await agent.post("/queue/save").type("form").send({ url: unrelated });
		await agent.post("/queue/save").type("form").send({ url: shared });
		const other = await loginSecondReader(server, auth);
		await other.post("/queue/save").type("form").send({ url: shared });
		const user = await fixture.auth.findUserByEmail("test@example.com");
		const second = await fixture.auth.findUserByEmail("second@example.com");
		assert(user && second);
		for (const label of ["Weekend", "Work"]) await agent.post("/queue/queues").type("form").send({ label });
		const lists = await fixture.articleStore.listReadlistDefinitions(user.userId);
		const saved = await fixture.articleStore.findArticleByUrl(shared);
		const unrelatedSave = await fixture.articleStore.findArticleByUrl(unrelated);
		assert(saved && unrelatedSave && lists.length === 2);
		for (const list of lists) {
			await fixture.articleStore.assignSavedArticleToReadlist({ userId: user.userId, readlist: list.slug, from: DEFAULT_READLIST_SLUG, url: shared, savedAt: new Date() });
			await fixture.articleStore.assignSavedArticleToReadlist({ userId: user.userId, readlist: list.slug, from: DEFAULT_READLIST_SLUG, url: unrelated, savedAt: new Date() });
		}

		const listing = view((await agent.get("/queue?saved=month").expect(200)).text);
		const button = listing.querySelector("form[action*='/manage/preview'] button[value=read-everywhere]");
		expect(button?.textContent).toBe("Mark as read in every readlist");
		expect(view((await agent.get("/queue?tab=done").expect(200)).text).querySelector("button[value=read-everywhere]")).toBeNull();
		await agent.post("/queue/manage/preview?tab=done&saved=month").type("form").send({ extent: "all", action: "read-everywhere" }).expect(409);

		const card = [...listing.querySelectorAll("input[name=visible]")].map(input => input.getAttribute("value"));
		expect(card).toContain(saved.id.value);
		const preview = await agent.post("/queue/manage/preview?saved=month").type("form")
			.send({ extent: "page", action: "read-everywhere", visible: saved.id.value }).expect(303);
		const status = async () => view((await agent.get(preview.headers.location).expect(200)).text);
		const before = await status();
		expect(actionTitle(before)).toBe("Mark as read in every readlist");
		expect(count(before, "selected")).toBe("1");
		await agent.post(`${preview.headers.location}/confirm`).expect(303);
		const finished = await status();
		expect(stateLabel(finished)).toBe("Finished");
		expect(count(finished, "completed")).toBe("1");
		expect(count(finished, "skipped")).toBe("0");

		expect(await fixture.articleStore.findArticleById(saved.id, user.userId)).toMatchObject({ status: "read" });
		for (const list of lists) {
			expect(await fixture.articleStore.findReadlistArticleById({ id: saved.id, userId: user.userId, readlist: list.slug })).toMatchObject({ status: "read" });
			expect(await fixture.articleStore.findReadlistArticleById({ id: unrelatedSave.id, userId: user.userId, readlist: list.slug })).toMatchObject({ status: "unread" });
		}
		expect(await fixture.articleStore.findArticleById(unrelatedSave.id, user.userId)).toMatchObject({ status: "unread" });
		expect(await fixture.articleStore.findArticleById(saved.id, second.userId)).toMatchObject({ status: "unread" });
		const readTab = view((await agent.get("/queue?tab=done&saved=month").expect(200)).text);
		expect([...readTab.querySelectorAll("input[name=visible]")].map(input => input.getAttribute("value"))).toEqual([saved.id.value]);
	});

	it("keeps the legacy action's narrower label and scope for a job created with it", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { server, auth } = useLocalApp(fixture);
		const agent = await loginAgent(server, auth);
		const url = "https://example.org/legacy-reading";
		await agent.post("/queue/save").type("form").send({ url });
		await agent.post("/queue/queues").type("form").send({ label: "Morning" });
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user);
		const [list] = await fixture.articleStore.listReadlistDefinitions(user.userId);
		assert(list);
		await fixture.articleStore.assignSavedArticleToReadlist({ userId: user.userId, readlist: list.slug, from: DEFAULT_READLIST_SLUG, url, savedAt: new Date() });
		const legacy = await agent.post("/queue/manage/preview?saved=month").type("form").send({ extent: "all", action: "read" }).expect(303);
		const preview = view((await agent.get(legacy.headers.location).expect(200)).text);
		expect(actionTitle(preview)).toBe(t("manage.action.read"));
		await agent.post(`${legacy.headers.location}/confirm`).expect(303);
		const saved = await fixture.articleStore.findArticleByUrl(url);
		assert(saved);
		expect(await fixture.articleStore.findArticleById(saved.id, user.userId)).toMatchObject({ status: "read" });
		expect(await fixture.articleStore.findReadlistArticleById({ id: saved.id, userId: user.userId, readlist: list.slug })).toMatchObject({ status: "unread" });
	});

	it("files nothing into a readlist that is being deleted and restores nothing into one", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { server, auth } = useLocalApp(fixture);
		const agent = await loginAgent(server, auth);
		const url = "https://example.org/closing-destination";
		await agent.post("/queue/save").type("form").send({ url });
		for (const label of ["Weekend", "Work"]) await agent.post("/queue/queues").type("form").send({ label });
		const user = await fixture.auth.findUserByEmail("test@example.com");
		const saved = await fixture.articleStore.findArticleByUrl(url);
		assert(user && saved);
		const { userId } = user;
		const lists = await fixture.articleStore.listReadlistDefinitions(userId);
		const weekend = lists.find(list => list.label === "Weekend");
		const work = lists.find(list => list.label === "Work");
		assert(weekend && work);
		await fixture.articleStore.assignSavedArticleToReadlist({ userId, readlist: work.slug, from: DEFAULT_READLIST_SLUG, url, savedAt: new Date() });
		const filing = await agent.post("/queue/manage/preview?saved=month").type("form").send({ extent: "all", action: `file/${weekend.slug}` }).expect(303);
		await fixture.articleStore.closeReadlistDefinition({ userId, slug: weekend.slug, deletingAt: new Date() });
		await agent.post(`${filing.headers.location}/confirm`).expect(303);
		expect(count(view((await agent.get(filing.headers.location).expect(200)).text), "skipped")).toBe("1");
		expect(await fixture.articleStore.findReadlistArticleById({ id: saved.id, userId, readlist: weekend.slug })).toBeNull();

		for (let index = 0; index < 100; index++) {
			await fixture.articleStore.saveReadlistArticle({
				userId, readlist: work.slug, url: `https://example.org/crowd/${index}`, savedAt: new Date(),
				metadata: saved.metadata, estimatedReadTime: saved.estimatedReadTime, provenance: { kind: "web" },
			});
		}
		const removal = await agent.post(`/queue/manage/preview?queue=${work.slug}&saved=month`).type("form")
			.send({ extent: "all", action: "remove", originCreatedAt: work.createdAt.toISOString() }).expect(303);
		await agent.post(`${removal.headers.location}/confirm`).expect(303);
		await fixture.articleStore.closeReadlistDefinition({ userId, slug: work.slug, deletingAt: new Date() });
		await agent.post(`${removal.headers.location}/restore`);
		expect(await fixture.articleStore.findReadlistArticleById({ id: saved.id, userId, readlist: work.slug })).toBeNull();
		expect(await fixture.articleStore.findArticleById(saved.id, userId)).toMatchObject({ status: "unread" });
	});

	it("skips an article whose save changed after preview and counts it once", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { server, auth } = useLocalApp(fixture);
		const agent = await loginAgent(server, auth);
		const urls = ["https://example.org/kept-unread", "https://example.org/changed-before-confirm"];
		for (const url of urls) await agent.post("/queue/save").type("form").send({ url });
		const preview = await agent.post("/queue/manage/preview?saved=month").type("form").send({ extent: "all", action: "read-everywhere" }).expect(303);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		const changed = await fixture.articleStore.findArticleByUrl(urls[1]);
		assert(user && changed);
		await fixture.articleStore.updateArticleStatus(changed.id, user.userId, "read");
		await fixture.articleStore.updateArticleStatus(changed.id, user.userId, "unread");
		await agent.post(`${preview.headers.location}/confirm`).expect(303);
		const finished = view((await agent.get(preview.headers.location).expect(200)).text);
		expect(count(finished, "completed")).toBe("1");
		expect(count(finished, "skipped")).toBe("1");
		expect(await fixture.articleStore.findArticleById(changed.id, user.userId)).toMatchObject({ status: "unread" });
	});
});

describe("unfinished work of the new action", () => {
	const store = initInMemoryBulkSelections();
	const dispatch = jest.fn(async () => {});
	const useApp = useTestServer({ bulkArticles: { store, dispatch } });

	it("names the remainder of a failed run as unfinished articles and offers to retry it", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { server, auth } = useApp(fixture);
		const agent = await loginAgent(server, auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user);
		const job = newSelection(user.userId, { extent: "all", source: "all", status: "unread", page: 1, order: "desc", action: { kind: "read-everywhere" } }, new Date());
		await store.create(job);
		store.checkpoint({ ...job, state: "failed", failedState: "running", generation: 4, selected: 10, completed: 1, failed: 9 });
		const location = `/queue/manage/${job.id}`;
		const failed = view((await agent.get(location).expect(200)).text);
		expect(count(failed, "completed")).toBe("1");
		expect(count(failed, "unfinished")).toBe("9");
		expect(countKeys(failed)).toEqual(["selected", "completed", "skipped", "unfinished"]);
		expect(failed.querySelector("main [data-test-bulk-operation=retry]")?.textContent).toBe("Retry unfinished work");
		await agent.post(`${location}/retry`).expect(303);
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ id: job.id, generation: 4, intent: "retry" }));
		const resumed = await store.get(user.userId, job.id);
		assert(resumed);
		store.checkpoint({ ...resumed, state: "completed", generation: 5, completed: 10 });
		const finished = view((await agent.get(location).expect(200)).text);
		expect(count(finished, "completed")).toBe("10");
		expect(count(finished, "failed")).toBe("0");

		const legacy = newSelection(user.userId, { extent: "all", source: "all", status: "unread", page: 1, order: "desc", action: { kind: "read" } }, new Date());
		await store.create(legacy);
		store.checkpoint({ ...legacy, state: "failed", failedState: "running", generation: 2, selected: 3, completed: 1, failed: 2 });
		const historical = view((await agent.get(`/queue/manage/${legacy.id}`).expect(200)).text);
		expect(count(historical, "failed")).toBe("2");
		expect(countKeys(historical)).toEqual(["selected", "completed", "skipped", "failed"]);
	});
});

describe("the new action's confirmation window", () => {
	const useLocalApp = useTestServer();

	it("shows the confirm-by time and refuses the preview once it expired", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let instant = Date.now();
		fixture.shared.now = () => new Date(instant);
		const { server, auth } = useLocalApp(fixture);
		const agent = await loginAgent(server, auth);
		await agent.post("/queue/save").type("form").send({ url: "https://example.org/window" });
		instant = Date.now() + 60_000;
		const created = instant;
		const preview = await agent.post("/queue/manage/preview?saved=month").type("form").send({ extent: "all", action: "read-everywhere" }).expect(303);
		const first = view((await agent.get(preview.headers.location).expect(200)).text);
		expect(first.querySelector("main time")?.getAttribute("datetime")).toBe(new Date(Math.floor(created / 1000) * 1000 + HOUR).toISOString());
		instant = created + 25 * HOUR;
		await agent.get(preview.headers.location).expect(410);
		await agent.post(`${preview.headers.location}/confirm`).expect(410);
	});
});

describe("a local preparation that outlives the confirmation window", () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	let instant = Date.now();
	const now = () => new Date(instant);
	fixture.shared.now = now;
	const pages: number[] = [];
	const ops = initLocalBulkOperations({
		articles: { ...fixture.articleStore, findArticlesByUser: async query => {
			pages.push(query.page ?? 1);
			instant += 25 * HOUR;
			return fixture.articleStore.findArticlesByUser(query);
		} },
		findArticleById: fixture.articleStore.findArticleById, findUserById: fixture.auth.findUserById,
		publishLinkQueued: fixture.events.publishLinkQueued, publishLinkDequeued: fixture.events.publishLinkDequeued, now,
	});
	const useApp = useTestServer({ bulkArticles: ops });

	it("reads the final page once, settles the dispatcher and answers the preview with 410", async () => {
		const { server, auth } = useApp(fixture);
		const agent = await loginAgent(server, auth);
		await agent.post("/queue/save").type("form").send({ url: "https://example.org/late-page" });
		instant = Date.now() + 60_000;
		const preview = await agent.post("/queue/manage/preview?saved=month").type("form").send({ extent: "all", action: "read-everywhere" }).expect(303);
		expect(pages).toEqual([1]);
		await agent.get(preview.headers.location).expect(410);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user);
		expect(await ops.store.get(user.userId, String(preview.headers.location.split("/").at(-1)))).toMatchObject({ state: "preparing", selected: 0 });
	});
});
