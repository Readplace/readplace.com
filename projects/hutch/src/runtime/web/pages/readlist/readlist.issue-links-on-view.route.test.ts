import assert from "node:assert/strict";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, MinutesSchema, shownSummary } from "@packages/domain/article";
import { EmailLinkOrdinalSchema, InboxAddressSchema, MessageIdSchema } from "@packages/domain/inbox";
import { TEST_APP_ORIGIN, type TestAppFixture, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { ARTICLE_VERSION_HEADER } from "../../shared/offline-reader/offline-cache";
import { saveAccessTokenForClient } from "../../test-helpers/oauth-token";
import { READER_MAX_AGE_SECONDS } from "./reader-cache-policy";

const useApp = useTestServer();

const RECEIVED_AT_MESSAGE_ID = "2026-11-28T09:00:00.000Z#<issue-7@news.test>";
const GOOGLEBOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

function parse(html: string) {
	return new JSDOM(html).window.document;
}

async function issueHarness(fixture: TestAppFixture = createDefaultTestAppFixture(TEST_APP_ORIGIN)) {
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "loginAgent creates the user it signs in as");
	const { userId } = user;
	const issueUrl = `email://inbox/${encodeURIComponent(userId)}/${encodeURIComponent(RECEIVED_AT_MESSAGE_ID)}`;
	await fixture.inboxEmail.inboxEmailStore.putEmail({
		userId,
		senderEmail: "news@news.test",
		receivedAt: "2026-11-28T09:00:00.000Z",
		messageId: MessageIdSchema.parse("<issue-7@news.test>"),
		receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
		recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		subject: "Weekly",
		status: "received",
		rawEmailS3Key: "raw",
		bodyS3Key: "body",
		linkCounts: undefined,
	});
	await fixture.articleStore.saveArticle({
		userId,
		url: issueUrl,
		metadata: { title: "Weekly", siteName: "News", excerpt: "This week's links", wordCount: 480 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "email", senderEmail: "news@news.test" },
		savedAt: new Date("2026-11-28T09:01:00.000Z"),
		saveTrigger: "manual",
	});
	await fixture.articleStore.writeContent({ url: issueUrl, content: "<p>This week's links.</p>" });
	await fixture.articleCrawl.markCrawlReady({ url: issueUrl });
	const issue = await fixture.articleStore.findArticleByUrl(issueUrl);
	assert(issue, "the seeded issue is saved");
	const ordinal = EmailLinkOrdinalSchema.parse("0000");
	await fixture.inboxEmail.inboxEmailLinkStore.putLink({
		userId,
		receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
		ordinal,
		url: "https://tracker.news.test/c/abc",
		resolvedUrl: undefined,
		status: "failed",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: "blocked",
		skipReason: undefined,
		anchorText: "The story",
	});
	const putLink = (resolvedUrl: string) =>
		fixture.inboxEmail.inboxEmailLinkStore.setLinkOutcome({
			userId,
			receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
			ordinal,
			outcome: { status: "failed", failureReason: "blocked", resolvedUrl },
		});
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		userId,
		receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
		meta: { truncated: false, extractionFailed: false },
	});
	const published = () => fixture.recrawlEmailIssueLinks.publishedRecrawlEmailIssueLinks;
	const readerPath = `/queue/${issue.id.value}/view`;
	const panelPath = (poll: number) => `/queue/${issue.id.value}/issue-links?poll=${poll}&returnTo=${encodeURIComponent(readerPath)}`;
	const bearer = async () => `Bearer ${await saveAccessTokenForClient(harness, { userId, clientId: "hutch-firefox-extension" })}`;
	return { fixture, harness, agent, userId, issueUrl, published, readerPath, panelPath, putLink, bearer };
}

function panelOf(html: string) {
	const panel = parse(html).querySelector("[data-test-reader-issue-links]");
	assert(panel, "the issue links panel renders");
	return panel;
}

describe("newsletter issue links are recrawled when the issue is shown", () => {
	it("admits the issue once from the readlist page and holds it through reloads within the lease", async () => {
		const { agent, userId, published } = await issueHarness();

		await agent.get("/queue").expect(200);
		await agent.get("/queue").expect(200);

		expect(published()).toEqual([expect.objectContaining({ userId, receivedAtMessageId: RECEIVED_AT_MESSAGE_ID, surface: "readlist-html" })]);
	});

	it("admits the issue from a deliberate reader open, and not from its polls", async () => {
		const { agent, readerPath, published } = await issueHarness();

		await agent.get(`${readerPath}?poll=1`);
		expect(published()).toEqual([]);

		await agent.get(readerPath).expect(200);
		await agent.get(readerPath).expect(200);
		expect(published()).toEqual([expect.objectContaining({ surface: "reader" })]);
	});

	it("admits the issue from a Siren listing, and not from its single-url lookup", async () => {
		const { harness, issueUrl, published, bearer } = await issueHarness();
		const authorization = await bearer();
		const siren = (query: Record<string, string>) =>
			request(harness.server).get("/queue").query(query).set("Accept", SIREN_MEDIA_TYPE).set("Authorization", authorization).set("User-Agent", BROWSER_USER_AGENT);

		await siren({ url: issueUrl });
		expect(published()).toEqual([]);

		await siren({});
		expect(published()).toEqual([expect.objectContaining({ surface: "readlist-siren" })]);
	});

	it("admits nothing for a prefetch, a bot, a bearer reader request or an anonymous permalink", async () => {
		const { harness, agent, readerPath, published, bearer } = await issueHarness();

		await agent.get("/queue").set("Sec-Purpose", "prefetch");
		await agent.get("/queue").set("User-Agent", GOOGLEBOT_UA);
		await agent.get(readerPath).set("User-Agent", GOOGLEBOT_UA);
		await request(harness.server).get(readerPath).set("Authorization", await bearer()).set("User-Agent", BROWSER_USER_AGENT);
		await request(harness.server).get(readerPath).set("User-Agent", BROWSER_USER_AGENT);

		expect(published()).toEqual([]);
	});

	it("admits nothing for a readlist page of ordinary articles", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await agent.post("/queue/save").type("form").send({ url: "https://example.com/ordinary" });

		await agent.get("/queue").expect(200);

		expect(fixture.recrawlEmailIssueLinks.publishedRecrawlEmailIssueLinks).toEqual([]);
	});
});

describe("the issue links panel fragment", () => {
	it("polls while the sweep is outstanding, renders the updated destination, and admits nothing itself", async () => {
		const { agent, readerPath, panelPath, published, putLink } = await issueHarness();
		await agent.get(readerPath).expect(200);

		const outstanding = panelOf((await agent.get(panelPath(1)).expect(200)).text);
		expect(outstanding.getAttribute("hx-get")).toBe(panelPath(2));
		expect(outstanding.getAttribute("hx-trigger")).toBe("every 3s");

		await putLink("https://publisher.test/the-story");
		const updated = panelOf((await agent.get(panelPath(2)).expect(200)).text);
		expect(updated.querySelector("[data-test-issue-link='0000'] a")?.getAttribute("href")).toBe("https://publisher.test/the-story");
		expect(updated.querySelector("input[name='returnTo']")?.getAttribute("value")).toBe(readerPath);

		expect(published()).toHaveLength(1);
	});

	it("stops polling once the budget is spent", async () => {
		const { agent, readerPath, panelPath } = await issueHarness();
		await agent.get(readerPath).expect(200);

		const spent = panelOf((await agent.get(panelPath(40)).expect(200)).text);

		expect(spent.getAttribute("data-issue-links-state")).toBe("ready");
		expect(spent.hasAttribute("hx-get")).toBe(false);
	});

	it("carries no poll while nothing is outstanding", async () => {
		const { agent, panelPath, published } = await issueHarness();

		const idle = panelOf((await agent.get(panelPath(1)).expect(200)).text);

		expect(idle.getAttribute("data-issue-links-state")).toBe("ready");
		expect(idle.hasAttribute("hx-get")).toBe(false);
		expect(published()).toEqual([]);
	});

	it("stops polling for an article that is not the reader's", async () => {
		const { agent } = await issueHarness();

		const missing = await agent.get("/queue/0000000000000000000000000000000000000000/issue-links?poll=1");

		expect(missing.status).toBe(286);
	});
});

describe("the reader's cache follows the issue links", () => {
	it("is not settled while the sweep is outstanding and changes its version when a link changes", async () => {
		const { agent, readerPath, putLink } = await issueHarness();
		const first = await agent.get(readerPath).expect(200);
		const version = first.headers[ARTICLE_VERSION_HEADER.toLowerCase()];
		assert(typeof version === "string", "the reader reports its content version");

		const outstanding = await agent.get(`${readerPath}?v=${version}`).expect(200);
		expect(outstanding.headers["cache-control"]).toBe("private, no-cache");

		await putLink("https://publisher.test/the-story");
		const changed = await agent.get(readerPath).expect(200);
		expect(changed.headers[ARTICLE_VERSION_HEADER.toLowerCase()]).not.toBe(version);
	});
});

describe("the reader's cache for an owner no sweep can be admitted for", () => {
	it("settles an issue with an unresolved link once the owner is on the free plan", async () => {
		const base = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const { fixture, agent, userId, issueUrl, readerPath, published } = await issueHarness({
			...base,
			summary: {
				...base.summary,
				findGeneratedSummary: async ({ url, viewer }) =>
					shownSummary({
						generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
						url,
						viewer,
						ownerUserId: undefined,
						summary: { status: "ready", summary: "This week's links.", excerpt: "This week's links." },
					}),
			},
		});
		await fixture.relatedArticles.markRelatedArticlesSkipped({ userId, url: issueUrl, at: new Date() });
		await fixture.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_lapsed", customerId: "cus_lapsed" });
		await fixture.subscriptionProviders.markCancelledByUserId({ userId });
		const first = await agent.get(readerPath).expect(200);
		const version = first.headers[ARTICLE_VERSION_HEADER.toLowerCase()];
		assert(typeof version === "string", "the reader reports its content version");

		const repeat = await agent.get(`${readerPath}?v=${version}`).expect(200);

		expect(repeat.headers["cache-control"]).toBe(`private, max-age=${READER_MAX_AGE_SECONDS}`);
		expect(published()).toEqual([]);
	});
});
