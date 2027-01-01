import assert from "node:assert/strict";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

type TestAgent = Awaited<ReturnType<typeof loginAgent>>;
type TestHarness = ReturnType<typeof useApp>;

const WORK = ReadlistSlugSchema.parse("work");
const WORK_URL = "https://example.com/only-in-work";
const WORK_ID = ReaderArticleHashId.from(WORK_URL).value;

async function setup(): Promise<{ harness: TestHarness; agent: TestAgent; userId: UserId }> {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in test user must exist");
	return { harness, agent, userId: user.userId };
}

async function save(agent: TestAgent, slug: string): Promise<string> {
	const url = `https://example.com/${slug}`;
	await agent.post("/queue/save").type("form").send({ url });
	return ReaderArticleHashId.from(url).value;
}

async function saveOnlyInWork(harness: TestHarness, userId: UserId): Promise<void> {
	await harness.articleStore.createReadlistDefinition({
		userId,
		slug: WORK,
		label: "Work",
		createdAt: new Date("2026-09-30T02:00:00.000Z"),
	});
	await harness.articleStore.saveReadlistArticle({
		userId,
		readlist: WORK,
		url: WORK_URL,
		metadata: { title: "Only In Work", siteName: "example.com", excerpt: "Parsed blurb.", wordCount: 3 },
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" },
		savedAt: new Date("2026-09-30T03:04:05.000Z"),
	});
}

async function readerMain(agent: TestAgent, path: string): Promise<Element> {
	const response = await agent.get(path);
	assert.equal(response.status, 200, `${path} must open`);
	const main = new JSDOM(response.text).window.document.querySelector("main");
	assert(main, `${path} must render a <main>`);
	return main;
}

function pickSize(agent: TestAgent, path: string, textSize: string) {
	return agent.post(path).type("form").send({ textSize });
}

describe("Text size in the reader", () => {
	it("opens every article at the size the reader set", async () => {
		const { agent } = await setup();
		const first = await save(agent, "first");
		const second = await save(agent, "second");
		expect((await readerMain(agent, `/queue/${second}/view`)).className).toBe("reader");

		const response = await pickSize(agent, `/queue/${first}/text-size`, "large");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/queue/${first}/view`);
		const large = "reader reader--text-large";
		expect((await readerMain(agent, `/queue/${second}/view`)).className).toBe(large);
		expect((await readerMain(agent, `/queue/${second}/view?platform=ios`)).className).toBe(large);
		const skeleton = (await readerMain(agent, "/queue")).querySelector("template[data-reader-skeleton]");
		assert(skeleton, "the listing must carry the reader's skeleton");
		expect(skeleton.getAttribute("data-main-class")).toBe(large);
	});

	it("sets the size from an article held only in a custom readlist", async () => {
		const { harness, agent, userId } = await setup();
		await saveOnlyInWork(harness, userId);

		const response = await pickSize(agent, `/queue/${WORK_ID}/text-size?queue=work&section=2`, "largest");

		expect(response.status).toBe(303);
		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect(location.pathname).toBe(`/queue/${WORK_ID}/view`);
		expect(location.searchParams.get("queue")).toBe("work");
		expect(location.searchParams.get("section")).toBe("2");
		expect((await readerMain(agent, response.headers.location)).className).toBe("reader reader--text-largest");
	});

	it.each([
		{ surface: "the web", query: "queue=work" },
		{ surface: "the iPhone app", query: "queue=work&platform=ios" },
	])("opens More options with the saved size on $surface", async ({ query }) => {
		const { harness, agent, userId } = await setup();
		await saveOnlyInWork(harness, userId);
		await pickSize(agent, `/queue/${WORK_ID}/text-size?queue=work`, "extra-large");

		const main = await readerMain(agent, `/queue/${WORK_ID}/view?${query}`);

		const row = main.querySelector("[data-test-reader-menu-panel] > [data-test-reader-text-size]");
		assert(row, "the menu must hold the text size row");
		const action = row.getAttribute("action");
		assert(action, "the text size row must be a form that posts");
		const url = new URL(action, TEST_APP_ORIGIN);
		expect(url.pathname).toBe(`/queue/${WORK_ID}/text-size`);
		expect(url.search).toBe(`?${query}`);
		expect(row.getAttribute("hx-post")).toBe(action);
		expect(row.getAttribute("data-saved")).toBe("extra-large");
		expect(Array.from(row.querySelectorAll("option"), (option) => [option.value, option.textContent, option.hasAttribute("selected")])).toEqual([
			["small", "Small", false],
			["default", "Default", false],
			["large", "Large", false],
			["extra-large", "Extra large", true],
			["largest", "Largest", false],
		]);
	});

	it("selects Default when the reader never chose a size", async () => {
		const { agent } = await setup();
		const id = await save(agent, "never-chosen");

		const main = await readerMain(agent, `/queue/${id}/view`);

		const chosen = Array.from(main.querySelectorAll("[data-test-text-size-select] option[selected]"), (option) => option.textContent);
		expect(chosen).toEqual(["Default"]);
	});

	it("changes nothing for an unknown size", async () => {
		const { harness, agent, userId } = await setup();
		const id = await save(agent, "unknown-size");
		await pickSize(agent, `/queue/${id}/text-size`, "small");

		const unknown = await pickSize(agent, `/queue/${id}/text-size`, "huge");
		const absent = await agent.post(`/queue/${id}/text-size`);

		expect(unknown.status).toBe(303);
		expect(absent.status).toBe(303);
		expect((await harness.auth.findUserById(userId))?.textSize).toBe("small");
	});

	it("answers 204 to htmx", async () => {
		const { harness, agent, userId } = await setup();
		const id = await save(agent, "htmx");

		const response = await pickSize(agent, `/queue/${id}/text-size`, "extra-large").set("HX-Request", "true");

		expect(response.status).toBe(204);
		expect((await harness.auth.findUserById(userId))?.textSize).toBe("extra-large");
	});

	it("answers 404 for an article the reader has not saved", async () => {
		const { harness, agent, userId } = await setup();
		const unsaved = ReaderArticleHashId.from("https://example.com/unsaved").value;

		expect((await pickSize(agent, `/queue/${unsaved}/text-size`, "large")).status).toBe(404);
		expect((await pickSize(agent, "/queue/not-an-id/text-size", "large")).status).toBe(404);
		expect((await harness.auth.findUserById(userId))?.textSize).toBe(undefined);
	});
});
