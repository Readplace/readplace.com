import assert from "node:assert/strict";
import { initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { NEXT_READ_SNOOZE_MS, ReaderArticleHashIdSchema } from "@packages/domain/article";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	createFakeApplyParseResult,
	createFakePublishLinkSaved,
	createNoopLogError,
	initCrawlThenParse,
} from "@packages/test-fixtures";
import { MAX_POLLS } from "@packages/web-shell";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, useTestServer } from "../../../test-app";
import { viewPathFor } from "../view/view-path";

const useApp = useTestServer();

const ARTICLE_URL = "https://example.com/target-post";
const RELATED_URL = "https://example.com/earlier-post";
const FOLLOW_UP_URL = "https://example.com/follow-up-post";
const UNSAVED_ID = ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef");
const COMPUTED_AT = new Date("2026-06-05T12:00:00.000Z");

function articleHtml(title: string): string {
	return `
<html><head><title>${title}</title></head>
<body><article>
	<h1>${title}</h1>
	<p>This is archived content that should survive the original site going down. Enough text for readability.</p>
	<p>A second paragraph with more words for the parser to work with properly.</p>
</article></body></html>`;
}

const TITLES = new Map([
	[ARTICLE_URL, "Target Post"],
	[RELATED_URL, "Earlier read"],
	[FOLLOW_UP_URL, "Still to read"],
]);

async function buildHarness() {
	const crawlArticle = async ({ url }: { url: string }) => {
		const title = TITLES.get(url);
		assert(title, `the test only crawls urls it seeded a title for: ${url}`);
		return {
			status: "fetched" as const,
			html: articleHtml(title),
			bodyHash: "a".repeat(64),
		};
	};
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
	const harness = useApp({
		...fixture,
		parser: { parseArticle, crawlArticle },
		events: {
			...fixture.events,
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
		},
	});
	const agent = await loginAgent(harness.server, harness.auth);

	const signedInUser = await fixture.auth.findUserByEmail("test@example.com");
	assert(signedInUser, "loginAgent creates the user it signs in as");
	const { userId } = signedInUser;

	async function save(url: string) {
		await agent.post("/queue/save").type("form").send({ url });
		const article = await fixture.articleStore.findArticleByUrl(url);
		assert(article, `saving ${url} must create an article row`);
		const saved = await fixture.articleStore.findArticleById(article.id, userId);
		assert(saved, `saving ${url} must attach the article to the signed-in reader`);
		return saved;
	}

	const target = await save(ARTICLE_URL);
	const related = await save(RELATED_URL);
	const followUp = await save(FOLLOW_UP_URL);

	async function seedRelated(): Promise<void> {
		await fixture.relatedArticles.markRelatedArticlesReady({
			userId,
			url: ARTICLE_URL,
			relatedArticles: [
				{ url: RELATED_URL, reason: "Same argument" },
				{ url: FOLLOW_UP_URL, reason: "Follow-up" },
			],
			inputTokens: 0,
			outputTokens: 0,
			at: COMPUTED_AT,
		});
	}

	return {
		fixture,
		harness,
		agent,
		userId,
		articleId: target.id.value,
		related,
		followUp,
		seedRelated,
	};
}

function relatedIdsOf(html: string): (string | null)[] {
	return Array.from(
		new JSDOM(html).window.document.querySelectorAll("[data-test-related-item]"),
	).map((item) => item.getAttribute("data-test-related-item"));
}

function headingOf(html: string): string | undefined {
	const heading = new JSDOM(html).window.document.querySelector(
		".next-read__heading",
	);
	assert(heading, "a suggestion always names why it is offered");
	return heading.textContent ?? undefined;
}

function relatedSlotOf(html: string) {
	const slot = new JSDOM(html).window.document.querySelector(
		"[data-test-reader-related]",
	);
	assert(slot, "the reader always renders the related slot");
	return slot;
}

describe("Reader related-articles slot", () => {
	it("offers the first unread relation", async () => {
		const { agent, articleId, related, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		const doc = new JSDOM(response.text).window.document;
		const slot = doc.querySelector("[data-test-reader-related]");
		assert(slot, "the reader always renders the next-read slot");
		expect(slot.classList.contains("next-read--ready")).toBe(true);
		const card = slot.querySelector(".next-read__card");
		assert(card, "a ready slot must render the card");
		const link = card.querySelector(`[data-test-related-item="${related.id.value}"]`);
		assert(link, "the seeded relation must render a link");
		const href = link.getAttribute("href");
		assert(href, "a relation link must navigate somewhere");
		const [path, query] = href.split("?");
		expect(path).toBe(`/queue/${related.id.value}/view`);
		expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
			utm_source: "reader",
			utm_medium: "internal",
			utm_content: "related",
			utm_term: articleId,
		});
		expect(card.querySelector(".next-read__title")?.textContent).toBe("Earlier read");
		expect(card.querySelector(".next-read__reason")?.textContent).toBe("Same argument");
		const saved = card.querySelector(".next-read__saved time");
		assert(saved, "each relation must say when the reader saved it");
		expect({
			datetime: saved.getAttribute("datetime"),
			mode: saved.getAttribute("data-local-time"),
		}).toEqual({ datetime: related.savedAt.toISOString(), mode: "relative" });

		const status = card.querySelector(".next-read__status");
		assert(status, "the suggestion shows whether the reader has read it");
		expect({
			state: status.getAttribute("data-test-read-status"),
			label: status.textContent,
		}).toEqual({ state: "unread", label: "Unread" });
	});

	it("renders the slot in the main track right after the article column", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		const slot = relatedSlotOf(response.text);
		const main = slot.previousElementSibling;
		assert(main, "the slot must follow the article column");
		expect({
			parent: slot.parentElement?.classList.contains("reading-layout"),
			main: main.classList.contains("reading-layout__main"),
			column: Array.from(main.children, (child) => child.hasAttribute("data-article-body")),
			next: slot.nextElementSibling?.hasAttribute("data-test-reader-rail"),
		}).toEqual({ parent: true, main: true, column: [true], next: true });
	});

	it("suggests only one article, so the reader is offered a single next read", async () => {
		const { agent, articleId, related, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(relatedIdsOf(response.text)).toEqual([related.id.value]);
	});

	it("moves past a relation the reader marks read, and returns to it when they mark it unread", async () => {
		const { agent, articleId, related, followUp, seedRelated } = await buildHarness();
		await seedRelated();

		await agent
			.post(`/queue/${related.id.value}/status`)
			.type("form")
			.send({ status: "read" });
		const afterRead = await agent.get(`/queue/${articleId}/view`);

		await agent
			.post(`/queue/${related.id.value}/status`)
			.type("form")
			.send({ status: "unread" });
		const afterUnread = await agent.get(`/queue/${articleId}/view`);

		expect(relatedIdsOf(afterRead.text)).toEqual([followUp.id.value]);
		expect(headingOf(afterRead.text)).toBe("Next Read");
		expect(relatedIdsOf(afterUnread.text)).toEqual([related.id.value]);
		expect(headingOf(afterUnread.text)).toBe("Next Read");
	});

	it("falls back to the first past read once the reader has read every relation", async () => {
		const { agent, articleId, fixture, related, followUp, seedRelated } = await buildHarness();
		await seedRelated();

		for (const id of [related.id.value, followUp.id.value]) {
			await agent.post(`/queue/${id}/status`).type("form").send({ status: "read" });
		}
		const response = await agent.get(`/queue/${articleId}/view`);

		const finished = await fixture.articleStore.findArticleById(related.id, related.userId);
		assert(finished?.readAt, "marking a save read records when the reader read it");
		const slot = relatedSlotOf(response.text);
		expect(slot.getAttribute("data-related-status")).toBe("ready");
		expect(slot.classList.contains("next-read--ready")).toBe(true);
		expect(relatedIdsOf(response.text)).toEqual([related.id.value]);
		expect(headingOf(response.text)).toBe("Similar past reads");
		const doc = new JSDOM(response.text).window.document;
		const status = doc.querySelector(".next-read__status");
		assert(status, "the fallback suggestion still shows its read state");
		const time = doc.querySelector(".next-read__saved time");
		assert(time, "the fallback suggestion is dated by when the reader read it");
		expect({
			state: status.getAttribute("data-test-read-status"),
			label: status.textContent,
			datetime: time.getAttribute("datetime"),
		}).toEqual({
			state: "read",
			label: "Read",
			datetime: finished.readAt.toISOString(),
		});
	});

	it("drops a relation the reader deletes from their readlist", async () => {
		const { agent, articleId, related, followUp, seedRelated } = await buildHarness();
		await seedRelated();

		await agent.post(`/queue/${related.id.value}/delete`);
		const response = await agent.get(`/queue/${articleId}/view`);

		expect(relatedIdsOf(response.text)).toEqual([followUp.id.value]);
	});

	it("stays hidden while nothing has been computed", async () => {
		const { agent, articleId } = await buildHarness();

		const response = await agent.get(`/queue/${articleId}/view`);

		const slot = relatedSlotOf(response.text);
		expect(slot.getAttribute("data-related-status")).toBe("pending");
		expect(slot.classList.contains("next-read--hidden")).toBe(true);
	});

	it("never renders another reader's relations on the public view", async () => {
		const { harness, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await request(harness.server).get(viewPathFor(ARTICLE_URL));

		const doc = new JSDOM(response.text).window.document;
		assert(
			doc.querySelector("[data-article-body]"),
			"the public view still renders the article it was asked for",
		);
		expect(relatedIdsOf(response.text)).toEqual([]);
	});

	it("ticks the slot while the computation is still running", async () => {
		const { agent, articleId } = await buildHarness();

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(response.text).getAttribute("hx-get")).toBe(
			`/queue/${articleId}/related?poll=1`,
		);
	});

	it("never ticks the slot when the relations are already there", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(response.text).hasAttribute("hx-get")).toBe(false);
	});

	it("degrades to the hidden slot when the relations cannot be read", async () => {
		const crawlArticle = async () => ({
			status: "fetched" as const,
			html: articleHtml("Target Post"),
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
		const harness = useApp({
			...fixture,
			parser: { parseArticle, crawlArticle },
			events: {
				...fixture.events,
				publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			},
			relatedArticles: {
				...fixture.relatedArticles,
				findRelatedArticles: async () => {
					throw new Error("related store unavailable");
				},
			},
		});
		const agent = await loginAgent(harness.server, harness.auth);
		await agent.post("/queue/save").type("form").send({ url: ARTICLE_URL });
		const readlistResponse = await agent.get("/queue");
		const articleId = new JSDOM(readlistResponse.text).window.document
			.querySelector("[data-test-article-list] .readlist-article")
			?.getAttribute("data-test-article");
		assert(articleId, "the saved article must appear in the readlist");

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(response.status).toBe(200);
		const slot = relatedSlotOf(response.text);
		expect(slot.classList.contains("next-read--hidden")).toBe(true);
	});
});

describe("GET /queue/:id/related", () => {
	it("stops the poll for an id that is not an article id at all", async () => {
		const { agent } = await buildHarness();

		const response = await agent.get("/queue/not-an-article-id/related?poll=1");

		expect(response.status).toBe(286);
	});

	it("stops the poll for an article this reader has not saved", async () => {
		const { agent } = await buildHarness();

		const response = await agent.get(
			`/queue/${UNSAVED_ID.value}/related?poll=1`,
		);

		expect(response.status).toBe(286);
	});

	it("answers with the hidden slot and the next tick while still computing", async () => {
		const { agent, articleId } = await buildHarness();

		const response = await agent.get(`/queue/${articleId}/related?poll=1`);

		expect(response.status).toBe(200);
		const slot = relatedSlotOf(response.text);
		expect(slot.getAttribute("data-related-status")).toBe("pending");
		expect(slot.classList.contains("next-read--hidden")).toBe(true);
		expect(slot.getAttribute("hx-get")).toBe(
			`/queue/${articleId}/related?poll=2`,
		);
	});

	it("answers with the relations and stops the chain once they are computed", async () => {
		const { agent, articleId, related, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/related?poll=1`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const slot = relatedSlotOf(response.text);
		expect(slot.getAttribute("data-related-status")).toBe("ready");
		expect(slot.classList.contains("next-read--ready")).toBe(true);
		expect(slot.hasAttribute("hx-get")).toBe(false);
		const link = doc.querySelector(`[data-test-related-item="${related.id.value}"]`);
		assert(link, "a ready poll response must render the relation link");
		expect(link.getAttribute("href")).toBe(
			`/queue/${related.id.value}/view?utm_source=reader&utm_medium=internal&utm_content=related&utm_term=${articleId}`,
		);
		const card = doc.querySelector(".next-read__card");
		assert(card, "a ready poll response must render the card");
		const saved = card.querySelector(".next-read__saved time");
		assert(saved, "a ready poll response must carry the saved time too");
		expect({
			datetime: saved.getAttribute("datetime"),
			mode: saved.getAttribute("data-local-time"),
		}).toEqual({ datetime: related.savedAt.toISOString(), mode: "relative" });
	});

	it("answers a free-plan reader's poll with the Next read lock instead of the stored relations, and stops the chain", async () => {
		const { agent, harness, userId, articleId, seedRelated } = await buildHarness();
		await seedRelated();
		await harness.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_free", customerId: "cus_free" });
		await harness.subscriptionProviders.markCancelledByUserId({ userId });

		const response = await agent.get(`/queue/${articleId}/related?poll=1`);

		expect(response.status).toBe(286);
		expect(relatedIdsOf(response.text)).toEqual([]);
		const slot = relatedSlotOf(response.text);
		expect(slot.hasAttribute("hx-get")).toBe(false);
		expect(slot.querySelectorAll('button[data-test-needs-upgrade="next-read"]')).toHaveLength(1);
	});

	it("stops the chain once the poll budget is spent, even while still computing", async () => {
		const { agent, articleId } = await buildHarness();

		const response = await agent.get(
			`/queue/${articleId}/related?poll=${MAX_POLLS}`,
		);

		expect(response.status).toBe(200);
		const slot = relatedSlotOf(response.text);
		expect(slot.getAttribute("data-related-status")).toBe("pending");
		expect(slot.hasAttribute("hx-get")).toBe(false);
	});
});

describe("the app surface keeps its markers on everything the suggestion touches", () => {
	function markersOf(html: string) {
		const doc = new JSDOM(html).window.document;
		const card = doc.querySelector("[data-test-related-item]");
		assert(card, "a ready slot must render the suggestion link");
		const dismiss = doc.querySelector('.next-read__dismiss-form input[name="returnTo"]');
		assert(dismiss, "a ready slot must carry where the dismissal returns to");
		return {
			card: new URLSearchParams(
				(card.getAttribute("href") ?? "").split("?")[1],
			).get("platform"),
			returnTo: new URLSearchParams(
				(dismiss.getAttribute("value") ?? "").split("?")[1],
			).get("platform"),
		};
	}

	it("stamps the reader render's card and dismissal with the surface it was opened on", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view?platform=ios`);

		expect(markersOf(response.text)).toEqual({ card: "ios", returnTo: "ios" });
	});

	it("keeps the marker on the poll answer, which is how an app reader usually meets the card", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/related?poll=1&platform=android`);

		expect(markersOf(response.text)).toEqual({ card: "android", returnTo: "android" });
	});

	it("keeps the marker on the next tick, so the chain never falls back to the web shell", async () => {
		const { agent, articleId } = await buildHarness();

		const response = await agent.get(`/queue/${articleId}/related?poll=1&platform=ios`);

		expect(relatedSlotOf(response.text).getAttribute("hx-get")).toBe(
			`/queue/${articleId}/related?poll=2&platform=ios`,
		);
	});

	it("keeps a filing flash out of the dismissal's return path, so dismissing never replays the toast", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view?platform=ios&filed_readlist=deep-work`);

		const dismiss = new JSDOM(response.text).window.document.querySelector(
			'.next-read__dismiss-form input[name="returnTo"]',
		);
		assert(dismiss, "a ready slot must carry where the dismissal returns to");
		expect(dismiss.getAttribute("value")).toBe(`/queue/${articleId}/view?platform=ios`);
	});

	it("emits none of them for an unmarked web request", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(markersOf(response.text)).toEqual({ card: null, returnTo: null });
	});
});

describe("POST /queue/:id/related-dismiss", () => {
	function dismissUrlOf(html: string): string {
		const form = new JSDOM(html).window.document.querySelector(
			".next-read__dismiss-form",
		);
		assert(form, "a suggestion must offer a way to dismiss it");
		const action = form.getAttribute("action");
		assert(action, "the dismiss form must post somewhere");
		return action;
	}

	it("counts the dismissal as a reader click, so it reaches the analytics dashboards", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent.get(`/queue/${articleId}/view`);

		const [path, query] = dismissUrlOf(response.text).split("?");
		expect(path).toBe(`/queue/${articleId}/related-dismiss`);
		expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
			utm_source: "reader",
			utm_medium: "internal",
			utm_content: "next-read-dismiss",
			utm_term: articleId,
		});
	});

	it("hides an unread suggestion for the rest of the day once dismissed", async () => {
		const { agent, articleId, related, seedRelated } = await buildHarness();
		await seedRelated();
		const opened = await agent.get(`/queue/${articleId}/view`);

		const dismissal = await agent
			.post(dismissUrlOf(opened.text))
			.type("form")
			.send({ returnTo: `/queue/${articleId}/view`, suggestionId: related.id.value });
		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(dismissal.status).toBe(303);
		expect(dismissal.headers.location).toBe(`/queue/${articleId}/view`);
		const slot = relatedSlotOf(reopened.text);
		expect(slot.classList.contains("next-read--hidden")).toBe(true);
		expect(relatedIdsOf(reopened.text)).toEqual([]);
	});

	it("offers a dismissed unread suggestion again a day later", async () => {
		const { agent, articleId, userId, related, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(Date.now() - NEXT_READ_SNOOZE_MS),
			suggestionId: related.id,
		});

		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(reopened.text).classList.contains("next-read--ready")).toBe(true);
		expect(relatedIdsOf(reopened.text)).toEqual([related.id.value]);
	});

	it("keeps a dismissed past read gone, however long ago it was waved away", async () => {
		const { agent, articleId, userId, related, followUp, fixture, seedRelated } =
			await buildHarness();
		await seedRelated();
		await fixture.articleStore.updateArticleStatus(related.id, userId, "read");
		await fixture.articleStore.updateArticleStatus(followUp.id, userId, "read");
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(Date.now() - NEXT_READ_SNOOZE_MS * 30),
			suggestionId: related.id,
		});

		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(reopened.text).classList.contains("next-read--hidden")).toBe(true);
		expect(relatedIdsOf(reopened.text)).toEqual([]);
	});

	it("keeps a dismissal that names no suggestion permanent, so nothing already waved away comes back", async () => {
		const { agent, articleId, userId, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(Date.now() - NEXT_READ_SNOOZE_MS * 30),
			suggestionId: undefined,
		});

		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(reopened.text).classList.contains("next-read--hidden")).toBe(true);
	});

	it("offers the slot again once the dismissed suggestion is no longer among the relations", async () => {
		const { agent, articleId, userId, related, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(),
			suggestionId: UNSAVED_ID,
		});

		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(reopened.text).classList.contains("next-read--ready")).toBe(true);
		expect(relatedIdsOf(reopened.text)).toEqual([related.id.value]);
	});

	it("starts the day over when the reader dismisses the resurfaced suggestion again", async () => {
		const { agent, articleId, userId, related, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(Date.now() - NEXT_READ_SNOOZE_MS),
			suggestionId: related.id,
		});
		const resurfaced = await agent.get(`/queue/${articleId}/view`);

		await agent
			.post(dismissUrlOf(resurfaced.text))
			.type("form")
			.send({ returnTo: `/queue/${articleId}/view`, suggestionId: related.id.value });
		const reopened = await agent.get(`/queue/${articleId}/view`);

		expect(relatedSlotOf(reopened.text).classList.contains("next-read--hidden")).toBe(true);
		const target = await fixture.articleStore.findArticleById(
			ReaderArticleHashIdSchema.parse(articleId),
			userId,
		);
		assert(target, "the dismissed source article stays saved");
		expect(target.relatedDismissedSuggestionId?.value).toBe(related.id.value);
	});

	it("carries the dismissal through the poll answer, not only the reader render", async () => {
		const { agent, articleId, userId, related, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.articleStore.markRelatedDismissed({
			userId,
			url: ARTICLE_URL,
			at: new Date(Date.now() - NEXT_READ_SNOOZE_MS),
			suggestionId: related.id,
		});

		const response = await agent.get(`/queue/${articleId}/related?poll=1`);

		expect(response.status).toBe(200);
		expect(relatedIdsOf(response.text)).toEqual([related.id.value]);
	});

	it("leaves other articles free to suggest their own next read", async () => {
		const { agent, articleId, related, followUp, fixture, seedRelated } = await buildHarness();
		await seedRelated();
		await fixture.relatedArticles.markRelatedArticlesReady({
			userId: related.userId,
			url: RELATED_URL,
			relatedArticles: [{ url: FOLLOW_UP_URL, reason: "Same thread" }],
			inputTokens: 0,
			outputTokens: 0,
			at: COMPUTED_AT,
		});

		await agent
			.post(`/queue/${articleId}/related-dismiss`)
			.type("form")
			.send({ returnTo: `/queue/${articleId}/view` });
		const otherArticle = await agent.get(`/queue/${related.id.value}/view`);

		expect(relatedIdsOf(otherArticle.text)).toEqual([followUp.id.value]);
	});

	it("answers an in-flight tick for a dismissed article with a hidden slot and no further ticks", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();
		await agent
			.post(`/queue/${articleId}/related-dismiss`)
			.type("form")
			.send({ returnTo: `/queue/${articleId}/view` });

		const response = await agent.get(`/queue/${articleId}/related?poll=1`);

		expect(response.status).toBe(200);
		const slot = relatedSlotOf(response.text);
		expect(slot.classList.contains("next-read--hidden")).toBe(true);
		expect(slot.hasAttribute("hx-get")).toBe(false);
	});

	it("sends the reader home rather than off-site when the return path is not ours", async () => {
		const { agent, articleId, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent
			.post(`/queue/${articleId}/related-dismiss`)
			.type("form")
			.send({ returnTo: "https://evil.example/queue" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/");
	});

	it("never dead-ends on an id that is not an article id at all", async () => {
		const { agent } = await buildHarness();

		const response = await agent
			.post("/queue/not-an-article-id/related-dismiss")
			.type("form")
			.send({ returnTo: "/queue" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue");
	});

	it("does not dismiss on behalf of a reader who never saved the article", async () => {
		const { agent, seedRelated } = await buildHarness();
		await seedRelated();

		const response = await agent
			.post(`/queue/${UNSAVED_ID.value}/related-dismiss`)
			.type("form")
			.send({ returnTo: "/queue" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue");
	});
});
