import assert from "node:assert/strict";
import { MinutesSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { JSDOM } from "jsdom";
import { loginAgent, useTestServer } from "../../../test-app";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);
const useApp = useTestServer();
const HOUR = 3_600_000;
const HAND_PICKED_PATH = "/queue?scope=hand-picked";

type Harness = ReturnType<typeof useApp>;
type Agent = Awaited<ReturnType<typeof loginAgent>>;

async function page(agent: Agent, path: string): Promise<Document> {
	return new JSDOM((await agent.get(path).expect(200)).text).window.document;
}

async function listed(agent: Agent, path: string): Promise<(string | null)[]> {
	return Array.from((await page(agent, path)).querySelectorAll("[data-test-article] [data-test-article-url]"), (link) => link.getAttribute("href"));
}

async function importOutsideHandPicked(harness: Harness, article: { url: string; readlist?: string }): Promise<void> {
	const reader = await harness.auth.findUserByEmail("test@example.com");
	assert(reader, "the signed-in reader must exist");
	const save = {
		userId: reader.userId,
		url: article.url,
		metadata: { title: article.url, siteName: "example.org", excerpt: "", wordCount: 0 },
		estimatedReadTime: MinutesSchema.parse(0),
		provenance: { kind: "import" as const },
		savedAt: new Date(Date.now() - HOUR),
		saveTrigger: "manual" as const,
	};
	if (article.readlist === undefined) {
		await harness.articleStore.saveArticle(save);
		return;
	}
	await harness.articleStore.saveReadlistArticle({ ...save, readlist: ReadlistSlugSchema.parse(article.readlist) });
}

function previewForm(doc: Document): { action: string; offered: (string | null)[]; fields: Record<string, string[]> } {
	const form = doc.querySelector<HTMLFormElement>("form[action*='/manage/preview']");
	assert(form, "the Bulk Action form must render");
	const action = form.getAttribute("action");
	assert(action, "the Bulk Action form must post somewhere");
	const fields: Record<string, string[]> = {};
	for (const input of form.querySelectorAll<HTMLInputElement>("input[type=hidden]")) {
		fields[input.name] = [...(fields[input.name] ?? []), input.value];
	}
	return { action, offered: Array.from(form.querySelectorAll(".menu__item"), (item) => item.getAttribute("value")), fields };
}

function count(doc: Document, key: string): string | null | undefined {
	return doc.querySelector(`main [data-test-bulk-count="${key}"]`)?.textContent;
}

it("adds the articles previewed in “All” to Hand Picked above earlier picks, and leaves nothing to restore", async () => {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const imported = "https://example.org/imported-an-hour-ago";
	const savedByHand = "https://example.org/saved-by-hand";
	await importOutsideHandPicked(harness, { url: imported });
	await agent.post("/queue/save").type("form").send({ url: savedByHand });
	expect(await listed(agent, HAND_PICKED_PATH)).toEqual([savedByHand]);

	const listing = await page(agent, "/queue?saved=month");
	const form = previewForm(listing);
	expect(form.offered).toEqual(["pick", "read", "read-everywhere", "remove"]);
	expect(listing.querySelector(".menu__item[value=pick]")?.textContent).toBe(t("manage.action.pick"));
	const preview = await agent.post(form.action).type("form").send({ action: "pick", extent: "all" }).expect(303);

	const ready = await page(agent, preview.headers.location);
	expect(ready.querySelector("main [data-test-bulk-action]")?.textContent).toBe("Add to Hand Picked");
	expect(ready.querySelector("main [data-test-bulk-operation=confirm]")?.textContent).toBe("Add to Hand Picked");
	expect(count(ready, "selected")).toBe("2");
	expect(await listed(agent, HAND_PICKED_PATH)).toEqual([savedByHand]);

	await agent.post(`${preview.headers.location}/confirm`).expect(303);

	const done = await page(agent, preview.headers.location);
	expect(done.querySelector("main [role=status]")?.textContent).toBe(t("manage.state.completed"));
	expect(count(done, "completed")).toBe("1");
	expect(count(done, "skipped")).toBe("1");
	expect(Array.from(done.querySelectorAll("main [data-test-bulk-count]"), (tile) => tile.getAttribute("data-test-bulk-count"))).toEqual(["selected", "completed", "skipped", "failed"]);
	await agent.post(`${preview.headers.location}/restore`).expect(409);
	expect(await listed(agent, HAND_PICKED_PATH)).toEqual([imported, savedByHand]);
	expect(await listed(agent, "/queue")).toEqual([savedByHand, imported]);
});

it("adds back an article on this page that the reader had removed from Hand Picked", async () => {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const url = "https://example.org/removed-from-hand-picked";
	await agent.post("/queue/save").type("form").send({ url });
	const [articleId] = previewForm(await page(agent, "/queue?saved=month")).fields.visible;
	await agent.post(`/queue/${articleId}/delete?scope=hand-picked`).expect(303);
	expect(await listed(agent, HAND_PICKED_PATH)).toEqual([]);

	const form = previewForm(await page(agent, "/queue?saved=month"));
	const preview = await agent.post(form.action).type("form").send({ action: "pick", extent: "page", visible: form.fields.visible }).expect(303);
	await agent.post(`${preview.headers.location}/confirm`).expect(303);

	expect(count(await page(agent, preview.headers.location), "completed")).toBe("1");
	expect(await listed(agent, HAND_PICKED_PATH)).toEqual([url]);
});

it("refuses a selection that is already Hand Picked", async () => {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	await agent.post("/queue/save").type("form").send({ url: "https://example.org/already-picked" });

	const form = previewForm(await page(agent, "/queue?source=picked"));

	expect(form.offered).toEqual(["read", "read-everywhere", "remove"]);
	await agent.post(form.action).type("form").send({ action: "pick", extent: "all" }).expect(400);
	await agent.post(form.action).type("form").send({ action: "remove", extent: "all" }).expect(303);
});

it("refuses a selection made in a custom readlist", async () => {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const created = await agent.post("/queue/queues").type("form").send({ label: "Research" });
	const research = new URL(created.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(research, "creating a readlist must land the reader on it");
	for (let i = 0; i < 101; i++) await importOutsideHandPicked(harness, { url: `https://example.org/research-${i}`, readlist: research });

	const form = previewForm(await page(agent, `/queue?queue=${research}&saved=month`));

	expect(form.offered).toEqual(["read", "read-everywhere", "remove"]);
	await agent.post(form.action).type("form").send({ action: "pick", extent: "all", originCreatedAt: form.fields.originCreatedAt }).expect(400);
	await agent.post(form.action).type("form").send({ action: "remove", extent: "all", originCreatedAt: form.fields.originCreatedAt }).expect(303);
});
