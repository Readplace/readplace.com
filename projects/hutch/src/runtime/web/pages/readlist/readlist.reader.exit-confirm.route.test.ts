import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { useTestServer, loginAgent } from "../../../test-app";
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

const useApp = useTestServer();

const EXIT_CONFIRM = "[data-test-confirm-popover='exit-confirm']";
const EXIT_CONFIRM_SCRIPT = "/client-dist/reader-exit-confirm.client.js";
const ARTICLE_BODY_SCOPE = ".article-body__content";
const CARD_SCOPE = ".next-read__card";

function scopesOf(doc: Document): string {
	const panel = doc.querySelector(EXIT_CONFIRM);
	assert(panel, "the exit confirmation must be rendered before its scopes can be read");
	const form = panel.querySelector("[data-exit-confirm-form]");
	assert(form, "the exit confirmation carries its scopes on its own form");
	return form.getAttribute("data-exit-confirm-scopes") ?? "";
}

const ARTICLE_HTML = `
<html><head><title>Reader Exit Post</title></head>
<body><article>
	<h1>Reader Exit Post</h1>
	<p>Archived body copy with an <a href="https://elsewhere.example/deep">outbound link</a> a reader can leave through.</p>
	<p>A second paragraph with enough words for the readability parser to work with properly.</p>
</article></body></html>`;

function buildHarness(): ReturnType<typeof useApp> {
	const crawlArticle = async () => ({
		status: "fetched" as const,
		html: ARTICLE_HTML,
		bodyHash: "a".repeat(64),
	});
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const parseArticle = initCrawlThenParse({ crawlArticle, parseHtml: initReadabilityParser({
		logWarn: jest.fn(),
		coverageRules: { inspect: () => [] },
		siteRules: [],
		readabilityAdditions,
		logError: createNoopLogError(),
	}).parseHtml });
	const applyParseResult = createFakeApplyParseResult({
		articleStore: fixture.articleStore,
		articleCrawl: fixture.articleCrawl,
		parseArticle,
	});
	return useApp({
		...fixture,
		parser: { parseArticle, crawlArticle },
		events: {
			...fixture.events,
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
	});
}

async function saveAndGetArticleId(
	agent: Awaited<ReturnType<typeof loginAgent>>,
	url: string,
): Promise<string> {
	await agent.post("/queue/save").type("form").send({ url });
	const readlistDoc = new JSDOM((await agent.get("/queue")).text).window.document;
	const articleId = readlistDoc
		.querySelector("[data-test-article-list] .readlist-article")
		?.getAttribute("data-test-article");
	assert(articleId, "saved article must appear in the readlist listing");
	return articleId;
}

describe("Reader exit confirmation (GET /queue/:id/view)", () => {
	it("renders one panel as a child of <main>, describing the exit with the article's own title", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-panel");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		const panels = doc.querySelectorAll(EXIT_CONFIRM);
		expect(panels.length).toBe(1);
		const panel = panels[0];
		// Page level, not inside the article body: the reader re-swaps its slots
		// every ~3s and would rip an open confirmation out mid-decision.
		expect(panel.parentElement?.tagName).toBe("MAIN");
		expect(panel.closest("[data-article-body]")).toBeNull();
		expect(panel.getAttribute("popover")).toBe("auto");
		expect(panel.getAttribute("role")).toBe("dialog");
		// popover=auto traps nothing and leaves the page live, so claiming
		// modality to a screen reader would be a lie.
		expect(panel.hasAttribute("aria-modal")).toBe(false);

		const title = doc.getElementById(panel.getAttribute("aria-labelledby") ?? "");
		assert(title, "aria-labelledby must resolve");
		expect(title.tagName).toBe("H2");
		expect(title.textContent).toBe("Before you leave");
		expect(panel.classList.contains("confirm-popover--illustrated")).toBe(true);

		const described = (panel.getAttribute("aria-describedby") ?? "")
			.split(" ")
			.map((id) => doc.getElementById(id)?.textContent);
		const articleTitle = doc.querySelector("[data-test-reader-title]")?.textContent;
		expect(described).toEqual([articleTitle, "Did you finish reading it? You can mark it as read now, or keep it unread and come back to it later."]);
	});

	it("posts the mark-read status from inside the panel, tagged apart from the toolbar's", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-post");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		const yes = doc.querySelector('[data-test-action="exit-confirm-yes"]');
		assert(yes, "the confirm call to action must be rendered");
		expect(yes.textContent).toBe("Yes, mark as read");
		expect(yes.getAttribute("type")).toBe("submit");
		expect(yes.classList.contains("btn")).toBe(true);
		expect(yes.classList.contains("btn--primary")).toBe(true);

		const form = yes.closest("form");
		assert(form, "the confirm call to action must submit a real form");
		// The attribute is the client script's submit-interception hook: rename it
		// on either side and Yes silently degrades to a native POST that strands
		// the reader on /queue instead of following the clicked link.
		expect(form.hasAttribute("data-exit-confirm-form")).toBe(true);
		expect(form.getAttribute("method")).toBe("POST");
		expect(form.querySelector('input[name="status"]')?.getAttribute("value")).toBe("read");

		const action = new URL(form.getAttribute("action") ?? "", TEST_APP_ORIGIN);
		expect(action.pathname).toBe(`/queue/${articleId}/status`);
		expect(action.searchParams.get("utm_content")).toBe("mark-read-exit");

		const toolbarForm = doc.querySelector("[data-test-mark-read-form]");
		assert(toolbarForm, "the sticky toolbar keeps its own mark-read form");
		const toolbarAction = new URL(toolbarForm.getAttribute("action") ?? "", TEST_APP_ORIGIN);
		expect(toolbarAction.searchParams.get("utm_content")).toBe("mark-read-top");
	});

	it("offers a decline that never posts and no close control", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-decline");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		const no = doc.querySelector('[data-test-action="exit-confirm-no"]');
		assert(no, "the decline control must be rendered");
		expect(no.textContent).toBe("No, keep unread");
		// type=button, not submit: declining must never post the mark-read form
		// it shares a <form> with.
		expect(no.getAttribute("type")).toBe("button");
		expect(no.classList.contains("btn--neutral")).toBe(true);
		expect(no.hasAttribute("data-exit-confirm-decline")).toBe(true);
		const panel = doc.querySelector(EXIT_CONFIRM);
		assert(panel, "the panel must be rendered");
		expect([...panel.querySelectorAll(".confirm-popover__header [data-test-action]")].map((action) => action.getAttribute("data-test-action"))).toEqual([]);
		expect([...panel.querySelectorAll(".confirm-popover__buttons button")].map((button) => button.getAttribute("data-test-action"))).toEqual(["exit-confirm-no", "exit-confirm-yes"]);
	});

	it("ships the script whatever the read status, and drops the panel once the article is read", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-read");

		const unreadText = (await agent.get(`/queue/${articleId}/view`)).text;
		expect(new JSDOM(unreadText).window.document.querySelectorAll(EXIT_CONFIRM).length).toBe(1);
		expect(unreadText).toContain(EXIT_CONFIRM_SCRIPT);

		await agent.post(`/queue/${articleId}/status`).type("form").send({ status: "read" });

		// Panel presence is the client's only gate, so a read article renders
		// none — while the script stays, because an hx-boost swap replaces
		// <main> alone and would never load a conditionally-omitted <script>.
		const readText = (await agent.get(`/queue/${articleId}/view`)).text;
		expect(new JSDOM(readText).window.document.querySelectorAll(EXIT_CONFIRM).length).toBe(0);
		expect(readText).toContain(EXIT_CONFIRM_SCRIPT);
	});

	it("guards both the article body and the Next Read card on the web reader", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-web-scopes");

		const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

		expect(scopesOf(doc)).toBe(`${ARTICLE_BODY_SCOPE}, ${CARD_SCOPE}`);
	});

	it("co-renders the exit and mark-status confirmations beside the share and create dialogs on the app surface without an id collision", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-two-panels");
		await agent.post("/queue/queues").type("form").send({ label: "New Readlist" });

		const doc = new JSDOM(
			(await agent.get(`/queue/${articleId}/view?platform=ios`)).text,
		).window.document;

		const ids = Array.from(doc.querySelectorAll("[data-test-confirm-popover]")).map(
			(panel) => panel.getAttribute("data-test-confirm-popover"),
		);
		expect(ids).toEqual(["report-article", "highlight-note", "exit-confirm", "mark-status", "delete", "share", "readlist-create"]);
		expect(new Set(Array.from(doc.querySelectorAll("[popover]")).map((p) => p.id)).size).toBe(
			ids.length,
		);
	});
});

describe.each(["ios", "android"])(
	"Reader exit confirmation in the %s app reader (GET /queue/:id/view?platform=)",
	(platform) => {
		it("asks before the Next Read card moves the reader on", async () => {
			const harness = buildHarness();
			const agent = await loginAgent(harness.server, harness.auth);
			const articleId = await saveAndGetArticleId(
				agent,
				`https://example.com/exit-${platform}-panel`,
			);

			const text = (await agent.get(`/queue/${articleId}/view?platform=${platform}`)).text;

			const doc = new JSDOM(text).window.document;
			expect(doc.querySelectorAll(EXIT_CONFIRM).length).toBe(1);
			expect(text).toContain(EXIT_CONFIRM_SCRIPT);
		});

		it("guards the Next Read card alone, leaving article-body links to the external browser", async () => {
			const harness = buildHarness();
			const agent = await loginAgent(harness.server, harness.auth);
			const articleId = await saveAndGetArticleId(
				agent,
				`https://example.com/exit-${platform}-scopes`,
			);

			const doc = new JSDOM(
				(await agent.get(`/queue/${articleId}/view?platform=${platform}`)).text,
			).window.document;

			expect(doc.querySelectorAll(EXIT_CONFIRM).length).toBe(1);
			expect(scopesOf(doc)).toBe(CARD_SCOPE);
		});

		it("drops the panel once the article is read, and still ships the script the next swap needs", async () => {
			const harness = buildHarness();
			const agent = await loginAgent(harness.server, harness.auth);
			const articleId = await saveAndGetArticleId(
				agent,
				`https://example.com/exit-${platform}-read`,
			);
			await agent.post(`/queue/${articleId}/status`).type("form").send({ status: "read" });

			const text = (await agent.get(`/queue/${articleId}/view?platform=${platform}`)).text;

			expect(new JSDOM(text).window.document.querySelectorAll(EXIT_CONFIRM).length).toBe(0);
			expect(text).toContain(EXIT_CONFIRM_SCRIPT);
		});
	},
);

describe("Reader exit confirmation on the app shell (GET /queue/:id/view?shell=app)", () => {
	it("guards the Next Read card alone, the same as a platform-marked request", async () => {
		const harness = buildHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const articleId = await saveAndGetArticleId(agent, "https://example.com/exit-shell");

		const doc = new JSDOM(
			(await agent.get(`/queue/${articleId}/view?shell=app`)).text,
		).window.document;

		expect(doc.querySelectorAll(EXIT_CONFIRM).length).toBe(1);
		expect(scopesOf(doc)).toBe(CARD_SCOPE);
	});
});
