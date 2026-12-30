import assert from "node:assert/strict";
import { FEED_LINKS_OPENING_TAG } from "@packages/crawl-article";
import { MinutesSchema, ReaderArticleHashId } from "@packages/domain/article";
import { createDefaultTestAppFixture, TEST_APP_ORIGIN } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

const FEED_URL = "https://paperboats.example/feed?a=1&b=2";
const FEED_BODY = `${FEED_LINKS_OPENING_TAG}<ol><li><a href="https://paperboats.example/folding">Folding a boat</a></li></ol></div>`;

async function ownerWith(input: { body: string }) {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	await harness.articleStore.saveArticle({
		userId: user.userId,
		url: FEED_URL,
		metadata: { title: "Paper Boats", siteName: "paperboats.example", excerpt: "Blurb.", wordCount: 3 },
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" },
		savedAt: new Date("2026-12-27T01:02:03.000Z"),
		saveTrigger: "manual",
	});
	await harness.articleStore.writeContent({ url: FEED_URL, content: input.body });
	await harness.articleCrawl.markCrawlReady({ url: FEED_URL });
	return { agent, id: ReaderArticleHashId.from(FEED_URL).value };
}

function panelsAndContent(html: string): { doc: Document; order: string[] } {
	const doc = new JSDOM(html).window.document;
	const order = Array.from(doc.querySelectorAll("[data-test-feed-links], [data-test-reader-content]"), (element) =>
		element.hasAttribute("data-test-feed-links") ? "panel" : "content",
	);
	return { doc, order };
}

const SURFACES = [
	{ surface: "page", path: (id: string) => `/queue/${id}/view?` },
	{ surface: "reader poll", path: (id: string) => `/queue/${id}/reader?poll=1&` },
] as const;

describe("Links in this feed, in the owner's reader", () => {
	it.each(SURFACES)("offers the feed's links for review on the $surface", async ({ path }) => {
		const { agent, id } = await ownerWith({ body: FEED_BODY });
		const { doc, order } = panelsAndContent((await agent.get(path(id)).expect(200)).text);
		expect(order).toEqual(["panel", "content"]);
		const form = doc.querySelector("[data-test-feed-links] form");
		assert(form, "the panel must hold the review form");
		expect(form.getAttribute("method")).toBe("POST");
		const action = new URL(String(form.getAttribute("action")), TEST_APP_ORIGIN);
		expect(action.pathname).toBe("/import/from-url");
		expect(action.searchParams.get("utm_source")).toBe("reader");
		expect(action.searchParams.get("utm_content")).toBe("review-feed-links");
		expect(form.querySelector('input[name="url"]')?.getAttribute("value")).toBe(FEED_URL);
	});

	it.each(
		SURFACES.flatMap((where) => (["ios", "android"] as const).map((platform) => ({ ...where, platform }))),
	)("offers nothing inside the $platform app on the $surface", async ({ path, platform }) => {
		const { agent, id } = await ownerWith({ body: FEED_BODY });
		const response = await agent.get(`${path(id)}platform=${platform}`).expect(200);
		expect(panelsAndContent(response.text).order).toEqual(["content"]);
	});

	it.each(SURFACES)("offers nothing on an ordinary article on the $surface", async ({ path }) => {
		const { agent, id } = await ownerWith({ body: "<p>One</p>" });
		expect(panelsAndContent((await agent.get(path(id)).expect(200)).text).order).toEqual(["content"]);
	});
});
