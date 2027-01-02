import assert from "node:assert/strict";
import { MinutesSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture, createFakeSummaryProvider } from "@packages/test-fixtures";
import { describeUntrackedCtas, findUntrackedCtas } from "@packages/web-test-harness";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { saveAccessTokenForUser } from "../../test-helpers/oauth-token";

const useApp = useTestServer();

const NOW = new Date("2026-04-25T12:00:00.000Z");
const DAY = 24 * 3_600_000;
const ROW = "[data-test-minutes]";
const CARD = "[data-test-minutes-answer]";

type TestHarness = ReturnType<typeof useApp>;
type TestAgent = Awaited<ReturnType<typeof loginAgent>>;

interface SeededArticle {
	url: string;
	title: string;
	minutes: number;
	savedAt?: Date;
	readlist?: string;
}

function pinnedFixture() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	return { ...fixture, summary, shared: { ...fixture.shared, now: () => NOW } };
}

async function readerId(harness: TestHarness): Promise<UserId> {
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the signed-in reader must exist");
	return user.userId;
}

async function seed(harness: TestHarness, articles: SeededArticle[]): Promise<void> {
	const userId = await readerId(harness);
	for (const article of articles) {
		const save = {
			userId,
			url: article.url,
			metadata: { title: article.title, siteName: "example.com", excerpt: "", wordCount: article.minutes * 238 },
			estimatedReadTime: MinutesSchema.parse(article.minutes),
			provenance: { kind: "web" as const },
			savedAt: article.savedAt ?? new Date(NOW.getTime() - DAY),
			saveTrigger: "manual" as const,
		};
		if (article.readlist === undefined) await harness.articleStore.saveArticle(save);
		else await harness.articleStore.saveReadlistArticle({ ...save, readlist: ReadlistSlugSchema.parse(article.readlist) });
	}
}

async function createReadlist(agent: TestAgent, label: string): Promise<string> {
	const response = await agent.post("/queue/queues").type("form").send({ label });
	const slug = new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

async function page(agent: TestAgent, path: string): Promise<Document> {
	const response = await agent.get(path);
	expect(response.status).toBe(200);
	return parse(response.text);
}

async function shown(agent: TestAgent, path: string) {
	const doc = await page(agent, path);
	return {
		rows: doc.querySelectorAll("[data-test-article-list] [data-test-article]").length,
		controls: doc.querySelectorAll(ROW).length,
		cards: doc.querySelectorAll(CARD).length,
	};
}

async function seedTwoPagesAndThreeRead(harness: TestHarness): Promise<void> {
	const userId = await readerId(harness);
	await seed(
		harness,
		Array.from({ length: 23 }, (_, index) => ({
			url: `https://example.com/tides-${index}`,
			title: `Tides ${index}`,
			minutes: 6,
		})),
	);
	for (const index of [0, 1, 2]) {
		const article = (await harness.articleStore.findArticlesByUser({ userId })).articles[index];
		assert(article, "an article to mark read must be listed");
		await harness.articleStore.updateArticleStatus(article.id, userId, "read");
	}
	await seed(harness, [
		{ url: "https://example.com/tides-again-1", title: "Tides again 1", minutes: 6 },
		{ url: "https://example.com/tides-again-2", title: "Tides again 2", minutes: 6 },
		{ url: "https://example.com/tides-again-3", title: "Tides again 3", minutes: 6 },
	]);
}

function element(root: ParentNode, selector: string): Element {
	const found = root.querySelector(selector);
	assert(found, `${selector} must be rendered`);
	return found;
}

function textOf(node: Element | null): string | undefined {
	return node?.textContent?.replace(/\s+/g, " ").trim();
}

function queryOf(link: Element): URLSearchParams {
	return new URL(link.getAttribute("href") ?? "", TEST_APP_ORIGIN).searchParams;
}

function optionsOf(doc: Document): Element[] {
	return Array.from(element(doc, ROW).querySelectorAll("[data-test-minutes-option]"));
}

function pressedMarks(doc: Document): (string | null)[][] {
	return optionsOf(doc).map((option) => [
		option.getAttribute("data-test-minutes-option"),
		option.getAttribute("aria-current"),
		option.getAttribute("aria-describedby"),
	]);
}

function offeredLinks(doc: Document): Element[] {
	return Array.from(element(doc, CARD).querySelectorAll("[data-test-minutes-article]"));
}

function offeredTitles(doc: Document): (string | undefined)[] {
	return offeredLinks(doc).map((link) => textOf(link.querySelector(".readlist-minutes__title")));
}

const NOTHING_PRESSED = [
	["10", null, null],
	["20", null, null],
	["40", null, null],
];

describe("GET /queue with minutes to spare", () => {
	it("offers three times and no card until one is pressed", async () => {
		const fixture = pinnedFixture();
		const readTimeRanges: unknown[] = [];
		const harness = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				findArticlesByUser: async (query) => {
					if (query.discovery) readTimeRanges.push(query.discovery.readTimeRanges);
					return fixture.articleStore.findArticlesByUser(query);
				},
			},
		});
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(harness, [
			{ url: "https://example.com/five", title: "Five", minutes: 5 },
			{ url: "https://example.com/six", title: "Six", minutes: 6 },
			{ url: "https://example.com/seven", title: "Seven", minutes: 7 },
		]);

		const plain = await page(agent, "/queue");

		expect(textOf(plain.getElementById(element(plain, ROW).getAttribute("aria-labelledby") ?? ""))).toBe("Minutes to spare");
		expect(optionsOf(plain).map((option) => [textOf(option), option.getAttribute("aria-label")])).toEqual([
			["10", "10 minutes"],
			["20", "20 minutes"],
			["40", "40 minutes"],
		]);
		expect(pressedMarks(plain)).toEqual(NOTHING_PRESSED);
		expect(plain.querySelectorAll(CARD)).toHaveLength(0);
		expect(readTimeRanges).toEqual([]);

		expect(offeredTitles(await page(agent, "/queue?minutes=10"))).toEqual(["Seven", "Six"]);
		expect(readTimeRanges).toEqual([[{ belowMinutes: 11 }]]);
	});

	it("answers with two, one or no article", async () => {
		const fixture = pinnedFixture();
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(harness, [
			{ url: "https://example.com/twelve", title: "Twelve", minutes: 12, savedAt: new Date(NOW.getTime() - 7 * DAY) },
			{ url: "https://example.com/eighteen", title: "Eighteen", minutes: 18, savedAt: new Date("2026-03-01T12:00:00.000Z") },
			{ url: "https://example.com/thirty", title: "Thirty", minutes: 30 },
		]);

		const two = await page(agent, "/queue?minutes=20");
		expect(textOf(two.getElementById("readlist-minutes-answer"))).toBe("2 articles, each 20 minutes or less");
		expect(offeredTitles(two)).toEqual(["Eighteen", "Twelve"]);
		expect(offeredLinks(two).map((link) => textOf(link.querySelector("[data-test-minutes-reason]")))).toEqual([
			"Takes 18 of your 20 minutes, saved Mar 1, 2026",
			"Takes 12 of your 20 minutes, saved 7d ago",
		]);
		expect(offeredLinks(two).map((link) => textOf(link.querySelector(".readlist-minutes__facts")))).toEqual([
			"example.com 18 min read",
			"example.com 12 min read",
		]);
		expect(pressedMarks(two)).toEqual([
			["10", null, null],
			["20", "true", "readlist-minutes-answer"],
			["40", null, null],
		]);

		await fixture.articleCrawl.markCrawlFailed({ url: "https://example.com/eighteen", reason: "blocked" });
		const one = await page(agent, "/queue?minutes=20");
		expect(textOf(one.getElementById("readlist-minutes-answer"))).toBe("1 article takes 20 minutes or less");
		expect(offeredTitles(one)).toEqual(["Twelve"]);

		const none = await page(agent, "/queue?minutes=10");
		expect(textOf(none.getElementById("readlist-minutes-answer"))).toBe("Nothing unread here takes 10 minutes or less");
		expect(textOf(element(none, CARD).querySelector(".readlist-minutes__none"))).toBe(
			"Articles with no reading time or no text to open aren't counted.",
		);
		expect(offeredTitles(none)).toEqual([]);
	});

	it("answers from the open readlist only", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		const work = await createReadlist(agent, "Work");
		await seed(harness, [
			{ url: "https://example.com/five", title: "Five", minutes: 5, readlist: work },
			{ url: "https://example.com/six", title: "Six", minutes: 6, readlist: work },
			{ url: "https://example.com/seven", title: "Seven", minutes: 7, readlist: work },
			{ url: "https://example.com/eight", title: "Eight", minutes: 8 },
			{ url: "https://example.com/nine", title: "Nine", minutes: 9 },
			{ url: "https://example.com/ten", title: "Ten", minutes: 10 },
		]);

		const named = await page(agent, `/queue?queue=${work}&minutes=10`);
		const all = await page(agent, "/queue?minutes=10");

		expect(offeredTitles(named)).toEqual(["Seven", "Six"]);
		expect(offeredLinks(named).map((link) => queryOf(link).get("queue"))).toEqual([work, work]);
		expect(offeredTitles(all)).toEqual(["Ten", "Nine"]);
		expect(offeredLinks(all).map((link) => queryOf(link).get("queue"))).toEqual([null, null]);
	});

	it("ignores 15 minutes", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(harness, [
			{ url: "https://example.com/five", title: "Five", minutes: 5 },
			{ url: "https://example.com/six", title: "Six", minutes: 6 },
			{ url: "https://example.com/seven", title: "Seven", minutes: 7 },
		]);
		expect(offeredTitles(await page(agent, "/queue?minutes=10"))).toEqual(["Seven", "Six"]);

		const other = await page(agent, "/queue?minutes=15");

		expect(pressedMarks(other)).toEqual(NOTHING_PRESSED);
		expect(other.querySelectorAll(CARD)).toHaveLength(0);
	});

	it("shows the row on the first page of a list of two pages", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		await seedTwoPagesAndThreeRead(harness);

		expect(await shown(agent, "/queue?queue=default&minutes=10")).toEqual({ rows: 20, controls: 1, cards: 1 });
	});

	it.each([
		{ place: "a search", query: "q=tides", rows: 20 },
		{ place: "a filter", query: "time=5-10", rows: 20 },
		{ place: "page 2", query: "page=2", rows: 3 },
		{ place: "the Read tab", query: "tab=done", rows: 3 },
	])("leaves the row out of $place", async ({ query, rows }) => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		await seedTwoPagesAndThreeRead(harness);

		expect(await shown(agent, `/queue?queue=default&minutes=10&${query}`)).toEqual({ rows, controls: 0, cards: 0 });
	});

	it("leaves the row out of a list of two", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		const pair = await createReadlist(agent, "Pair");
		await seed(harness, [
			{ url: "https://example.com/first", title: "First", minutes: 5, readlist: pair },
			{ url: "https://example.com/second", title: "Second", minutes: 6, readlist: pair },
		]);

		expect(await shown(agent, `/queue?queue=${pair}&minutes=10`)).toEqual({ rows: 2, controls: 0, cards: 0 });
	});

	it("keeps the row and drops the card when an article is marked read in a named readlist", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		const work = await createReadlist(agent, "Work");
		await seed(harness, [
			{ url: "https://example.com/five", title: "Five", minutes: 5, readlist: work },
			{ url: "https://example.com/six", title: "Six", minutes: 6, readlist: work },
			{ url: "https://example.com/seven", title: "Seven", minutes: 7, readlist: work },
			{ url: "https://example.com/eight", title: "Eight", minutes: 8, readlist: work },
		]);
		const answered = await page(agent, `/queue?queue=${work}&minutes=10`);
		const articleId = element(answered, CARD).querySelector("[data-test-minutes-article]")?.getAttribute("data-test-minutes-article");
		assert(articleId, "the card must offer an article");

		const response = await agent
			.post(`/queue/${articleId}/status?swap=card&queue=${work}`)
			.set("HX-Request", "true")
			.type("form")
			.send({ status: "read" });

		expect(response.status).toBe(200);
		const redrawn = parse(response.text);
		expect(redrawn.querySelectorAll("[data-test-article-list] [data-test-article]")).toHaveLength(3);
		expect(pressedMarks(redrawn)).toEqual(NOTHING_PRESSED);
		expect(redrawn.querySelectorAll(CARD)).toHaveLength(0);
	});

	it("tags every link with the values the read-out counts", async () => {
		const harness = useApp(pinnedFixture());
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(harness, [
			{ url: "https://example.com/twelve", title: "Twelve", minutes: 12 },
			{ url: "https://example.com/eighteen", title: "Eighteen", minutes: 18 },
			{ url: "https://example.com/thirty", title: "Thirty", minutes: 30 },
		]);

		const doc = await page(agent, "/queue?minutes=20");

		const links = [...element(doc, ROW).querySelectorAll("a"), ...element(doc, CARD).querySelectorAll("a")];
		expect(links.map((link) => [queryOf(link).get("utm_source"), queryOf(link).get("utm_content"), queryOf(link).get("minutes")])).toEqual([
			["queue-minutes", "minutes-10", "10"],
			["queue-minutes", "minutes-20", "20"],
			["queue-minutes", "minutes-40", "40"],
			["queue-minutes", "close", null],
			["queue-minutes", "open-article", null],
			["queue-minutes", "open-article", null],
		]);
		expect(describeUntrackedCtas(findUntrackedCtas(doc.documentElement.outerHTML, { skipSelectors: [], ownOrigin: TEST_APP_ORIGIN }))).toEqual([]);
	});

	it("gives the apps the same body with and without minutes", async () => {
		const harness = useApp(pinnedFixture());
		await loginAgent(harness.server, harness.auth);
		await seed(harness, [
			{ url: "https://example.com/five", title: "Five", minutes: 5 },
			{ url: "https://example.com/six", title: "Six", minutes: 6 },
			{ url: "https://example.com/seven", title: "Seven", minutes: 7 },
		]);
		const token = await saveAccessTokenForUser(harness, await readerId(harness));
		const siren = (path: string) =>
			request(harness.server).get(path).set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`);

		const plain = await siren("/queue");
		const withMinutes = await siren("/queue?minutes=20");

		expect([plain.status, plain.body.entities.length]).toEqual([200, 3]);
		expect(withMinutes.body).toEqual(plain.body);
	});
});
