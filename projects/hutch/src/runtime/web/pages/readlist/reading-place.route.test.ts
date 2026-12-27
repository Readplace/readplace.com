import assert from "node:assert/strict";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture, type TestAppFixture } from "@packages/test-fixtures";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

type Harness = ReturnType<typeof useApp>;
type Agent = Awaited<ReturnType<typeof loginAgent>>;

const WORK = ReadlistSlugSchema.parse("work");
const URL = "https://example.com/half-read?edition=7";
const ID = ReaderArticleHashId.from(URL).value;
const PLACE = { words: "The paragraph the reader stopped at", block: 4, within: 30 };

interface Setup {
	fixture: TestAppFixture;
	harness: Harness;
	agent: Agent;
	userId: UserId;
	placeIn: (url: string) => Promise<unknown>;
}

async function setup(): Promise<Setup> {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in test user must exist");
	const { userId } = user;
	const placeIn = async (url: string) => (await fixture.readingPlaces.loadReadingPlaces(userId))(url);
	return { fixture, harness, agent, userId, placeIn };
}

async function saveInWork({ harness, userId }: Setup): Promise<void> {
	await harness.articleStore.createReadlistDefinition({
		userId,
		slug: WORK,
		label: "Work",
		createdAt: new Date("2026-09-30T02:00:00.000Z"),
	});
	await harness.articleStore.saveReadlistArticle({
		userId,
		readlist: WORK,
		url: URL,
		metadata: { title: "Half read", siteName: "example.com", excerpt: "Parsed blurb.", wordCount: 3 },
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" },
		savedAt: new Date("2026-09-30T03:04:05.000Z"),
	});
}

function send(agent: Agent, path: string, body: Partial<Record<"url" | "words" | "block" | "within" | "heading" | "part" | "parts", string | number>>) {
	return agent.post(path).type("form").send(body);
}

describe("POST /queue/:id/place", () => {
	it("stores the place of an article held only in another readlist", async () => {
		const app = await setup();
		await saveInWork(app);

		expect((await send(app.agent, `/queue/${ID}/place?queue=work`, PLACE)).status).toBe(204);

		expect(await app.placeIn(URL)).toEqual(PLACE);
	});

	it("stores the page fields, and reads an empty one as absent", async () => {
		const { agent, placeIn } = await setup();
		await send(agent, "/queue/save", { url: URL });

		await send(agent, `/queue/${ID}/place`, { ...PLACE, heading: "section-chapter-2", part: 2, parts: 3 });
		expect(await placeIn(URL)).toStrictEqual({ ...PLACE, heading: "section-chapter-2", part: 2, parts: 3 });

		await send(agent, `/queue/${ID}/place`, { ...PLACE, heading: "", part: "", parts: "" });
		expect(await placeIn(URL)).toStrictEqual(PLACE);
	});

	it("an empty place deletes it", async () => {
		const { agent, placeIn } = await setup();
		await send(agent, "/queue/save", { url: URL });
		await send(agent, `/queue/${ID}/place`, PLACE);
		expect(await placeIn(URL)).toEqual(PLACE);

		expect((await send(agent, `/queue/${ID}/place`, { words: "", block: "", within: "" })).status).toBe(204);

		expect(await placeIn(URL)).toBeUndefined();
	});

	it("a bad body keeps the stored place", async () => {
		const { agent, placeIn } = await setup();
		await send(agent, "/queue/save", { url: URL });
		await send(agent, `/queue/${ID}/place`, PLACE);

		for (const body of [
			{},
			{ ...PLACE, words: "x".repeat(121) },
			{ words: "Another paragraph" },
			{ ...PLACE, words: "Another paragraph", block: "" },
			{ ...PLACE, words: "Another paragraph", block: -1 },
			{ ...PLACE, words: "Another paragraph", within: 100 },
			{ ...PLACE, words: "Another paragraph", within: 1.5 },
			{ ...PLACE, words: "Another paragraph", part: 0, parts: 3 },
			{ ...PLACE, words: "Another paragraph", part: 1, parts: "many" },
		]) {
			expect((await send(agent, `/queue/${ID}/place`, body)).status).toBe(204);
			expect(await placeIn(URL)).toEqual(PLACE);
		}
	});

	it("404 for another reader's article and a malformed id", async () => {
		const { fixture, harness, agent } = await setup();
		const created = await harness.auth.createUser({ email: "other@example.com", password: "password123" });
		assert(created.ok, "the other reader must sign up");
		await harness.articleStore.saveArticle({
			userId: created.userId,
			url: URL,
			metadata: { title: "Half read", siteName: "example.com", excerpt: "Parsed blurb.", wordCount: 3 },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "web" },
			savedAt: new Date("2026-09-30T03:04:05.000Z"),
			saveTrigger: "manual",
		});

		expect((await send(agent, `/queue/${ID}/place`, PLACE)).status).toBe(404);
		expect((await send(agent, "/queue/not-an-id/place", PLACE)).status).toBe(404);

		expect((await fixture.readingPlaces.loadReadingPlaces(created.userId))(URL)).toBeUndefined();
	});

	it("only deleting the last copy removes the place", async () => {
		const app = await setup();
		const { agent, placeIn } = app;
		await saveInWork(app);
		await send(agent, "/queue/save", { url: URL });
		await send(agent, `/queue/${ID}/place`, PLACE);

		await send(agent, `/queue/${ID}/delete?queue=work`, {});
		expect(await placeIn(URL)).toEqual(PLACE);

		await send(agent, `/queue/${ID}/delete`, {});
		expect(await placeIn(URL)).toBeUndefined();
	});
});
