import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type Highlight, HighlightIdSchema, MinutesSchema, type ReaderArticleHashId } from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import { createDefaultTestAppFixture, type TestAppFixture } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, TEST_APP_ORIGIN, useTestServer } from "../../../test-app";

const useApp = useTestServer();

const CONTENT_HASH = "current-body";
const PRIVATE_UPLOAD_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";

async function signedIn(fixture: TestAppFixture) {
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in reader must exist");
	return { harness, agent, userId: user.userId };
}

async function save(
	fixture: TestAppFixture,
	input: { userId: UserId; url: string; title: string; siteName?: string },
): Promise<ReaderArticleHashId> {
	await fixture.articleStore.saveArticle({
		userId: input.userId,
		url: input.url,
		metadata: { title: input.title, siteName: input.siteName ?? "example.com", excerpt: "Blurb.", wordCount: 900 },
		estimatedReadTime: MinutesSchema.parse(4),
		provenance: { kind: "web" },
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
		saveTrigger: "manual",
	});
	await fixture.articleStore.setCanonicalContentHash({ url: input.url, canonicalContentHash: CONTENT_HASH });
	const saved = await fixture.articleStore.findArticleByUrl(input.url);
	assert(saved, "the saved article must be stored");
	return saved.id;
}

async function createReadlist(agent: Awaited<ReturnType<typeof loginAgent>>, label: string): Promise<string> {
	const created = await agent.post("/queue/queues").type("form").send({ label });
	const slug = new URL(created.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

async function highlight(
	fixture: TestAppFixture,
	input: { userId: UserId; url: string; exact: string; day?: number } & Partial<
		Pick<Highlight, "anchorState" | "anchoredContentHash" | "basisQuote" | "note">
	>,
): Promise<void> {
	const { userId, url, day = 1, ...stored } = input;
	const createdAt = new Date(Date.UTC(2026, 10, day));
	const created = await fixture.highlights.createHighlight({
		userId,
		replacedIds: [],
		highlights: [
			{
				highlightId: HighlightIdSchema.parse(crypto.randomUUID()),
				highlightOf: ArticleResourceUniqueId.parse(url).value,
				prefix: "",
				suffix: "",
				start: 0,
				end: input.exact.length,
				anchoredContentHash: CONTENT_HASH,
				anchorState: "anchored",
				orderKey: 0,
				createdAt,
				updatedAt: createdAt,
				anchorRevision: 1,
				...stored,
			},
		],
	});
	assert.equal(created.status, "created");
}

function doc(html: string): Document {
	return new JSDOM(html).window.document;
}

function textOf(root: ParentNode, selector: string): string {
	return root.querySelector(selector)?.textContent?.trim() ?? "";
}

function cardStateOf(page: Document): string | null | undefined {
	return page.querySelector("[data-test-highlights-state]")?.getAttribute("data-test-highlights-state");
}

function runsOf(page: Document) {
	return Array.from(page.querySelectorAll("[data-test-highlight-run]"), (run) => ({
		title: textOf(run, "[data-test-highlight-article]"),
		site: textOf(run, "[data-test-highlight-site]"),
		quotes: Array.from(run.querySelectorAll("[data-test-highlight-quote]"), (quote) => quote.textContent),
	}));
}

function titleHrefsOf(page: Document): (string | null)[] {
	return Array.from(page.querySelectorAll("[data-test-highlight-article]"), (link) => link.getAttribute("href"));
}

describe("GET /highlights", () => {
	it("sends a signed-out reader to login", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/highlights");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/login?return=%2Fhighlights");
	});

	it("shows each highlight in its state", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const url = "https://example.com/states";
		await save(fixture, { userId, url, title: "Every state" });
		await highlight(fixture, { userId, url, exact: "placed words", day: 7, note: "First line\nSecond line" });
		await highlight(fixture, { userId, url, exact: "moved words", day: 6, anchorState: "moved" });
		await highlight(fixture, { userId, url, exact: "old words", day: 5, basisQuote: "new words" });
		await highlight(fixture, { userId, url, exact: "lost words", day: 4, anchorState: "orphaned" });
		await highlight(fixture, { userId, url, exact: "waiting words", day: 3, anchoredContentHash: "older-body", anchorState: "orphaned" });

		const response = await agent.get("/highlights");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(response.headers.vary).toContain("Cookie");
		const page = doc(response.text);
		expect(page.title).toBe("Highlights — Readplace");
		expect(page.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
		expect(cardStateOf(page)).toBe("list");
		expect(textOf(page, "[data-test-highlights-count]")).toBe("5 Highlights");
		expect(
			Array.from(page.querySelectorAll("[data-test-highlight]"), (row) => ({
				state: row.getAttribute("data-test-highlight-state"),
				quote: textOf(row, "[data-test-highlight-quote]"),
				edited: textOf(row, "[data-test-highlight-edited]"),
				note: textOf(row, "[data-test-highlight-note]"),
				notFound: textOf(row, "[data-test-highlight-orphan]"),
				date: textOf(row, "[data-test-highlight-date]"),
			})),
		).toEqual([
			{ state: "anchored", quote: "placed words", edited: "", note: "First line\nSecond line", notFound: "", date: "Highlighted Nov 7, 2026" },
			{ state: "moved", quote: "moved words", edited: "", note: "", notFound: "", date: "Highlighted Nov 6, 2026" },
			{
				state: "anchored",
				quote: "new words",
				edited: "Edited in this version. You highlighted: “old words”",
				note: "",
				notFound: "",
				date: "Highlighted Nov 5, 2026",
			},
			{ state: "orphaned", quote: "lost words", edited: "", note: "", notFound: "Not found in this version", date: "Highlighted Nov 4, 2026" },
			{ state: "pending", quote: "waiting words", edited: "", note: "", notFound: "", date: "Highlighted Nov 3, 2026" },
		]);
	});

	it("links the title to a readlist that holds the article", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const lookups: (readonly string[] | undefined)[] = [];
		const { listUserSavesForUrls } = fixture.articleStore;
		fixture.articleStore.listUserSavesForUrls = async (params) => {
			lookups.push(params.readlists);
			return listUserSavesForUrls(params);
		};
		const { agent, userId } = await signedIn(fixture);
		const inAll = "https://example.com/in-all";
		const inNamed = "https://example.com/in-named";
		const inAllId = await save(fixture, { userId, url: inAll, title: "In All" });
		await highlight(fixture, { userId, url: inAll, exact: "all", day: 2 });

		const onlyAll = doc((await agent.get("/highlights")).text);

		const utm = "utm_source=highlights-page&utm_medium=internal&utm_content=article";
		expect(titleHrefsOf(onlyAll)).toEqual([`/queue/${inAllId.value}/view?${utm}`]);
		expect(lookups).toEqual([["default"]]);

		const inNamedId = await save(fixture, { userId, url: inNamed, title: "In a named readlist" });
		await highlight(fixture, { userId, url: inNamed, exact: "named", day: 1 });
		const slug = await createReadlist(agent, "Research");
		await agent.post(`/queue/${inNamedId.value}/assign`).type("form").send({ queue: slug, returnTo: "/queue" }).expect(303);
		await fixture.articleStore.deleteArticle(inNamedId, userId);

		const both = doc((await agent.get("/highlights")).text);

		expect(titleHrefsOf(both)).toEqual([
			`/queue/${inAllId.value}/view?${utm}`,
			`/queue/${inNamedId.value}/view?queue=${slug}&${utm}`,
		]);
	});

	it("leaves out an article no longer saved", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const kept = "https://example.com/kept";
		const removed = "https://example.com/removed";
		await save(fixture, { userId, url: kept, title: "Kept" });
		const removedId = await save(fixture, { userId, url: removed, title: "Removed" });
		await highlight(fixture, { userId, url: kept, exact: "kept words", day: 1 });
		await highlight(fixture, { userId, url: removed, exact: "removed words", day: 2 });
		await fixture.articleStore.deleteArticle(removedId, userId);

		const page = doc((await agent.get("/highlights")).text);

		expect(runsOf(page)).toEqual([{ title: "Kept", site: "example.com", quotes: ["kept words"] }]);
		expect(textOf(page, "[data-test-highlights-count]")).toBe("1 Highlight");
	});

	it("names an issue by subject and sender, and the reader's own upload by its title", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const issue = emailIssueArticleUrl({ userId, receivedAtMessageId: "2026-11-24T09:00:00.000Z#<issue@manager.dev>" });
		await save(fixture, { userId, url: issue, title: "Nobody asked", siteName: "The Manager" });
		await save(fixture, { userId, url: PRIVATE_UPLOAD_URL, title: "My own book", siteName: "" });
		await fixture.articleStore.recordItemOwner({ url: PRIVATE_UPLOAD_URL, ownerUserId: userId });
		await highlight(fixture, { userId, url: issue, exact: "issue words", day: 2 });
		await highlight(fixture, { userId, url: PRIVATE_UPLOAD_URL, exact: "book words", day: 1 });

		const page = doc((await agent.get("/highlights")).text);

		expect(runsOf(page)).toEqual([
			{ title: "Nobody asked", site: "The Manager", quotes: ["issue words"] },
			{ title: "My own book", site: "", quotes: ["book words"] },
		]);
	});

	it("skips the highlights of an article whose details cannot be found", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const missing = new Set<string>();
		const { findArticleByUrl } = fixture.articleStore;
		fixture.articleStore.findArticleByUrl = async (url, viewer) => (missing.has(url) ? null : findArticleByUrl(url, viewer));
		const { agent, userId } = await signedIn(fixture);
		const known = "https://example.com/known";
		const gone = "https://example.com/gone";
		for (const url of [known, gone]) {
			await save(fixture, { userId, url, title: url });
			await highlight(fixture, { userId, url, exact: url });
		}
		missing.add(gone);

		const page = doc((await agent.get("/highlights")).text);

		expect(runsOf(page).map((run) => run.title)).toEqual([known]);
	});

	it("opens for free and locked readers", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let offsetMs = 0;
		fixture.shared.now = () => new Date(Date.now() + offsetMs);
		const { harness, agent, userId } = await signedIn(fixture);
		const url = "https://example.com/every-plan";
		await save(fixture, { userId, url, title: "Every plan" });
		await highlight(fixture, { userId, url, exact: "my words" });
		await harness.subscriptionProviders.upsertTrialing({
			userId,
			trialEndsAt: new Date(Date.now() - 86_400_000).toISOString(),
		});

		const free = await agent.get("/highlights");
		offsetMs = 8 * 86_400_000;
		const refusedSave = await agent.post("/queue/save").type("form").send({ url: "https://example.com/refused" });
		const locked = await agent.get("/highlights");

		for (const response of [free, locked]) {
			expect(response.status).toBe(200);
			expect(runsOf(doc(response.text))).toEqual([{ title: "Every plan", site: "example.com", quotes: ["my words"] }]);
		}
		expect(doc(refusedSave.text).body.classList.contains("page-account-locked")).toBe(true);
	});

	it("shows the empty state", async () => {
		const { agent } = await signedIn(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await agent.get("/highlights");

		expect(response.status).toBe(200);
		const page = doc(response.text);
		expect(cardStateOf(page)).toBe("empty");
		expect(textOf(page, "[data-test-highlights-empty-title]")).toBe("No highlights yet");
		const action = page.querySelector("[data-test-highlights-empty-action]");
		expect(action?.textContent).toBe("Go to your readlist");
		expect(action?.getAttribute("href")).toBe("/queue?utm_source=highlights-page&utm_medium=internal&utm_content=empty");
	});
});
