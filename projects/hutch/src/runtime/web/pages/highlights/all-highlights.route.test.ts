import assert from "node:assert/strict";
import { initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type Highlight, HighlightIdSchema, MinutesSchema, type ReaderArticleHashId } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import {
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createFakePublishRecrawlLinkInitiated,
	createFakePublishSaveAnonymousLink,
	createNoopLogError,
	initCrawlThenParse,
	type TestAppFixture,
} from "@packages/test-fixtures";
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

const ARTICLE_HTML = `
<html><head><title>Highlight Post</title></head>
<body><article>
	<h1>Highlight Post</h1>
	<p>Long enough body text for the readability parser to extract a clean article from.</p>
	<p>A second paragraph so the parser has more than the minimum word count to work with.</p>
</article></body></html>`;

function parsedFixture(html = ARTICLE_HTML): TestAppFixture {
	const crawlArticle = async () => ({
		status: "fetched" as const,
		html,
		bodyHash: "sha256-stub",
	});
	const base = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({
		logWarn: jest.fn(),
		coverageRules: { inspect: () => [] },
		siteRules: [],
		readabilityAdditions,
		logError: createNoopLogError(),
	}).parseHtml });
	const applyParseResult = createFakeApplyParseResult({
		articleStore: base.articleStore,
		articleCrawl: base.articleCrawl,
		parseArticle,
	});
	return {
		...base,
		parser: { parseArticle, crawlArticle },
		events: {
			...base.events,
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			publishRecrawlLinkInitiated:
				createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink:
				createFakePublishSaveAnonymousLink(applyParseResult),
		},
	};
}

type Harness = ReturnType<typeof useApp>;
type Agent = Awaited<ReturnType<typeof loginAgent>>;

async function saveArticle(
	harness: Harness,
	url: string,
): Promise<{ agent: Agent; articleId: string }> {
	const agent = await loginAgent(harness.server, harness.auth);
	await agent.post("/queue/save").type("form").send({ url });
	const card = doc((await agent.get("/queue")).text).querySelector(
		"[data-test-article-list] .readlist-article",
	);
	const articleId = card?.getAttribute("data-test-article");
	assert(articleId, "the saved article must show up in the listing");
	return { agent, articleId };
}

async function rangeOf(
	agent: Agent,
	{ articleId, exact }: { articleId: string; exact: string },
) {
	const page = doc((await agent.get(`/queue/${articleId}/view`)).text);
	const content = page.querySelector(".article-body__content");
	assert(content, "the reader must render its content");
	const { text } = normaliseText(collectTextChunks<Node>(content));
	const start = text.indexOf(exact);
	assert(start >= 0, `the served text must hold "${exact}"`);
	return {
		exact,
		start: String(start),
		end: String(start + exact.length),
		origin: "mouse",
	};
}

async function createReadlist(agent: Agent, label: string): Promise<string> {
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

function quotesOf(page: Document): string[] {
	return runsOf(page).flatMap((run) => run.quotes);
}

function pagerOf(page: Document) {
	const pager = page.querySelector("[data-test-pagination]");
	assert(pager, "the pager must be rendered");
	return {
		visible: pager.classList.contains("pagination--visible"),
		hidden: pager.classList.contains("pagination--hidden"),
		info: textOf(pager, "[data-test-pagination-info]"),
	};
}

const numbered = (from: number, to: number): string[] =>
	Array.from({ length: to - from + 1 }, (_, index) => `highlight ${from + index}`);

async function highlightEachOf(
	fixture: TestAppFixture,
	input: { userId: UserId; count: number },
): Promise<void> {
	for (let position = input.count; position >= 1; position -= 1) {
		const url = `https://example.com/article-${position}`;
		await save(fixture, { userId: input.userId, url, title: `Article ${position}` });
		await highlight(fixture, { userId: input.userId, url, exact: `highlight ${position}`, day: -position });
	}
}

function jumpOf(page: Document) {
	const jump = page.querySelector("[data-test-action='highlight-jump']");
	assert(jump, "the highlight must have a Jump");
	const href = jump.getAttribute("href");
	assert(href, "the Jump must lead somewhere");
	return { href, name: jump.textContent?.replace(/\s+/g, " ").trim() };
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

	it("lists the newest 20 first and the oldest 5 on page 3", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		await highlightEachOf(fixture, { userId, count: 45 });

		const pages: Document[] = [];
		for (const path of ["/highlights", "/highlights?page=2", "/highlights?page=3"]) {
			pages.push(doc((await agent.get(path).expect(200)).text));
		}

		expect(pages.map(quotesOf)).toEqual([numbered(1, 20), numbered(21, 40), numbered(41, 45)]);
		expect(pages.map((page) => pagerOf(page).info)).toEqual([
			"Showing 20 of 45",
			"Showing 20 of 45",
			"Showing 5 of 45",
		]);
		expect(pages.map((page) => textOf(page, "[data-test-highlights-count]"))).toEqual([
			"45 Highlights",
			"45 Highlights",
			"45 Highlights",
		]);
	});

	it("reads the titles of this page's articles only", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const read: string[] = [];
		const { findArticleByUrl } = fixture.articleStore;
		fixture.articleStore.findArticleByUrl = async (url, viewer) => {
			read.push(url);
			return findArticleByUrl(url, viewer);
		};
		const { agent, userId } = await signedIn(fixture);
		await highlightEachOf(fixture, { userId, count: 45 });
		read.length = 0;

		await agent.get("/highlights?page=2").expect(200);

		expect(read).toEqual(numbered(21, 40).map((quote) => `https://example.com/${quote.replace("highlight ", "article-")}`));
	});

	it("prints the heading again when a page cuts an article's highlights", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const url = "https://example.com/long-read";
		await save(fixture, { userId, url, title: "Long read" });
		for (let position = 21; position >= 1; position -= 1) {
			await highlight(fixture, { userId, url, exact: `highlight ${position}`, day: -position });
		}

		const first = doc((await agent.get("/highlights")).text);
		const second = doc((await agent.get("/highlights?page=2")).text);

		expect(runsOf(first)).toEqual([{ title: "Long read", site: "example.com", quotes: numbered(1, 20) }]);
		expect(runsOf(second)).toEqual([{ title: "Long read", site: "example.com", quotes: numbered(21, 21) }]);
	});

	it.each([
		{ count: 45, path: "/highlights?page=9", location: "/highlights?page=3" },
		{ count: 20, path: "/highlights?page=2", location: "/highlights" },
		{ count: 0, path: "/highlights?page=2", location: "/highlights" },
	])("sends a page past the end to the last page: $count highlights, $path", async ({ count, path, location }) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		await highlightEachOf(fixture, { userId, count });

		const response = await agent.get(path);

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(location);
	});

	it.each(["abc", "0", "1.5"])("shows page 1 for a malformed page: %s", async (page) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		await highlightEachOf(fixture, { userId, count: 21 });

		const response = await agent.get(`/highlights?page=${page}`);

		expect(response.status).toBe(200);
		expect(quotesOf(doc(response.text))).toEqual(numbered(1, 20));
	});

	it("shows the pager only over 20", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		await highlightEachOf(fixture, { userId, count: 20 });

		const twenty = doc((await agent.get("/highlights")).text);
		const url = "https://example.com/one-more";
		await save(fixture, { userId, url, title: "One more" });
		await highlight(fixture, { userId, url, exact: "one more" });
		const twentyOne = doc((await agent.get("/highlights")).text);

		expect(pagerOf(twenty)).toEqual({ visible: false, hidden: true, info: "Showing 20 of 20" });
		expect(pagerOf(twentyOne)).toEqual({ visible: true, hidden: false, info: "Showing 20 of 21" });
	});

	it("Jump opens the reader at the passage", async () => {
		const harness = useApp(parsedFixture());
		const { agent, articleId } = await saveArticle(harness, "https://example.com/jump-to-passage");
		await agent
			.post(`/queue/${articleId}/highlights`)
			.type("form")
			.send(await rangeOf(agent, { articleId, exact: "readability parser" }))
			.expect(303);

		const { href } = jumpOf(doc((await agent.get("/highlights")).text));
		const reader = await agent.get(href);

		expect(reader.status).toBe(200);
		const passage = doc(reader.text).getElementById(new URL(href, TEST_APP_ORIGIN).hash.slice(1));
		expect(passage?.textContent).toBe("readability parser");
	});

	it("Jump from an article held only in a named readlist opens the reader", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const url = "https://example.com/named-only";
		const articleId = await save(fixture, { userId, url, title: "Named only" });
		await highlight(fixture, { userId, url, exact: "named" });
		const slug = await createReadlist(agent, "Research");
		await agent.post(`/queue/${articleId.value}/assign`).type("form").send({ queue: slug, returnTo: "/queue" }).expect(303);
		await fixture.articleStore.deleteArticle(articleId, userId);

		const { href } = jumpOf(doc((await agent.get("/highlights")).text));

		expect((await agent.get(href)).status).toBe(200);
	});

	it("Jump carries the article's title in its name", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { agent, userId } = await signedIn(fixture);
		const url = "https://example.com/named-jump";
		await save(fixture, { userId, url, title: "The keeper's log" });
		await highlight(fixture, { userId, url, exact: "words" });

		expect(jumpOf(doc((await agent.get("/highlights")).text)).name).toBe("Jump The keeper's log");
	});
});
