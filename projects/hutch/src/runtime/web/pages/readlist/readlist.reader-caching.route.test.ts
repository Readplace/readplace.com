import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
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
import type { TestAppFixture } from "@packages/test-fixtures";
import type { UserId } from "@packages/domain/user";
import { initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { loginAgent, useTestServer } from "../../../test-app";
import request from "supertest";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { saveAccessTokenForClient, saveAccessTokenForUser } from "../../test-helpers/oauth-token";
import { ARTICLE_VERSION_HEADER } from "../../shared/offline-reader/offline-cache";
import { HighlightIdSchema, bookmarkId, shownSummary } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";

const useApp = useTestServer();

const FIXED_NOW = new Date("2026-04-25T12:00:00.000Z");

const ARTICLE_HTML = `
<html><head><title>Cache Post</title></head>
<body><article>
	<h1>Cache Post</h1>
	<p>Long enough body text for the readability parser to extract a clean article from.</p>
	<p>A second paragraph so the parser has more than the minimum word count to work with.</p>
</article></body></html>`;

function buildFixture(): TestAppFixture {
	const crawlArticle = async () => ({
		status: "fetched" as const,
		html: ARTICLE_HTML,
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
		shared: { ...base.shared, now: () => FIXED_NOW },
		parser: { parseArticle, crawlArticle },
		summary: {
			...base.summary,
			findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: {
				status: "ready",
				summary: "A concise summary.",
				excerpt: "Lead line.",
			} }),
		},
		events: {
			...base.events,
			publishLinkSaved: createFakePublishLinkSaved(applyParseResult),
			publishRecrawlLinkInitiated: createFakePublishRecrawlLinkInitiated(applyParseResult),
			publishSaveAnonymousLink: createFakePublishSaveAnonymousLink(applyParseResult),
		},
	};
}

function varyFields(header: string | undefined): string[] {
	assert(header, "the reader must carry a Vary header");
	return header.split(",").map((field) => field.trim().toLowerCase());
}

function readerVersionFrom(listingHtml: string): { articleId: string; version: string } {
	const doc = new JSDOM(listingHtml).window.document;
	const card = doc.querySelector("[data-test-article-list] .readlist-article");
	assert(card, "the saved article must show up in the listing");
	const articleId = card.getAttribute("data-test-article");
	assert(articleId, "the card must carry its id");
	const titleLink = doc.querySelector("[data-test-article-title]");
	assert(titleLink, "the card must render a title link into the reader");
	const href = titleLink.getAttribute("href");
	assert(href, "the title link must carry an href");
	const version = new URL(href, TEST_APP_ORIGIN).searchParams.get("v");
	assert(version, "the reader link must carry a content version");
	return { articleId, version };
}

type Harness = ReturnType<typeof useApp>;

async function saveArticle(harness: Harness, url: string) {
	const agent = await loginAgent(harness.server, harness.auth);
	await agent.post("/queue/save").type("form").send({ url });
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	return { agent, userId: user.userId };
}

async function settleRelated(fixture: TestAppFixture, userId: UserId, url: string) {
	await fixture.relatedArticles.markRelatedArticlesSkipped({ userId, url, at: FIXED_NOW });
}

describe("Reader view browser cache (GET /queue/:id/view)", () => {
	it("links the card to a versioned reader URL", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-link";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { version } = readerVersionFrom((await agent.get("/queue")).text);
		assert.match(version, /^[0-9a-f]{16}$/);
	});

	it("asks the server again for a settled reader whose version is current", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-hit";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const response = await agent.get(`/queue/${articleId}/view?v=${version}`);

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
		expect(varyFields(response.headers.vary)).toEqual(["accept", "accept-language", "origin", "cookie", "user-agent"]);
		assert(response.headers.etag?.startsWith('W/"'), "the reader must carry a weak ETag");
	});

	it("shares one nonce-neutral ETag across two identical settled renders", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-stable";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const first = await agent.get(`/queue/${articleId}/view?v=${version}`);
		const second = await agent.get(`/queue/${articleId}/view?v=${version}`);

		expect(first.headers.etag).toBe(second.headers.etag);
	});

	it("answers a revalidation of an unchanged reader with 304 and no body", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-304";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const fresh = await agent.get(`/queue/${articleId}/view?v=${version}`);
		const etag = fresh.headers.etag;
		assert(etag, "the reader must carry an ETag");

		const revalidated = await agent.get(`/queue/${articleId}/view?v=${version}`).set("If-None-Match", etag);

		expect(revalidated.status).toBe(304);
		expect(revalidated.text).toBe("");
		expect(revalidated.headers.etag).toBe(etag);
		expect(revalidated.headers["cache-control"]).toBe("private, no-cache");
	});

	it("revalidates the permalink with no version", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-noversion";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId } = readerVersionFrom((await agent.get("/queue")).text);
		const response = await agent.get(`/queue/${articleId}/view`);

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
	});





	it("applies the same policy to the iOS chromeless render", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-ios";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const response = await agent.get(`/queue/${articleId}/view?platform=ios&v=${version}`);

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
	});

	it("leaves Cookie out of Vary on the iOS chromeless render, so the app's cached copy still matches after it mints a new session cookie", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-ios-vary";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const response = await agent.get(`/queue/${articleId}/view?platform=ios&v=${version}`);

		expect(response.status).toBe(200);
		expect(varyFields(response.headers.vary)).toEqual(["accept", "accept-language", "origin"]);
	});

	it("answers a prefetch with the same policy and ETag as the open that follows it, so the prefetched copy is the one a real open would get", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-prefetch";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const prefetched = await agent.get(`/queue/${articleId}/view?v=${version}`).set("Purpose", "prefetch");
		const opened = await agent.get(`/queue/${articleId}/view?v=${version}`);

		expect(prefetched.status).toBe(200);
		expect(prefetched.headers["cache-control"]).toBe("private, no-cache");
		assert(opened.headers.etag?.startsWith('W/"'), "the opened reader must carry a weak ETag");
		expect(prefetched.headers.etag).toBe(opened.headers.etag);
	});

	it("mints a new ETag when the read/unread label changes even though the version is unchanged", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-status";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const before = await agent.get(`/queue/${articleId}/view?v=${version}`);
		const staleEtag = before.headers.etag;
		assert(staleEtag, "the settled reader must carry an ETag");

		await agent.post(`/queue/${articleId}/status`).type("form").send({ status: "read" });

		const after = await agent.get(`/queue/${articleId}/view?v=${version}`).set("If-None-Match", staleEtag);
		expect(after.status).toBe(200);
		expect(after.headers.etag).not.toBe(staleEtag);
	});

	it("tells the iOS reader which content version it rendered, the same one the card links to", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-ios-version";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const response = await agent.get(`/queue/${articleId}/view?platform=ios`);

		expect(response.status).toBe(200);
		expect(response.headers[ARTICLE_VERSION_HEADER.toLowerCase()]).toBe(version);
	});

	it("advertises each Siren article's content version, the same one the card links to and the iOS reader reports", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-siren-version";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);

		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		const accessToken = await saveAccessTokenForUser(harness, userId);
		const collection = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(collection.status).toBe(200);
		expect(collection.body.entities.map((entity: { properties: { id: string; contentVersion: string } }) => entity.properties)).toEqual([
			expect.objectContaining({ id: articleId, contentVersion: version }),
		]);
	});

	it("re-versions the card link, the iOS reader and the Siren entity when only the served body changes", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-served-body";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);
		const { articleId, version: before } = readerVersionFrom((await agent.get("/queue")).text);

		await fixture.articleStore.writeContent({ url, content: "<p>Another body under the same metadata.</p>" });

		const { version: after } = readerVersionFrom((await agent.get("/queue")).text);
		const iosReader = await agent.get(`/queue/${articleId}/view?platform=ios`);
		const accessToken = await saveAccessTokenForUser(harness, userId);
		const collection = await request(harness.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);
		const staleReader = await agent.get(`/queue/${articleId}/view?v=${before}`);

		expect(after).not.toBe(before);
		expect(iosReader.headers[ARTICLE_VERSION_HEADER.toLowerCase()]).toBe(after);
		expect(collection.body.entities.map((entity: { properties: { id: string; contentVersion: string } }) => entity.properties)).toEqual([
			expect.objectContaining({ id: articleId, contentVersion: after }),
		]);
		expect(staleReader.headers["cache-control"]).toBe("private, no-cache");
	});
});

type Agent = Awaited<ReturnType<typeof loginAgent>>;

const HIGHLIGHTED_PASSAGE = "readability parser";

const readerPath = ({ articleId, version }: { articleId: string; version?: string }) =>
	`/queue/${articleId}/view${version === undefined ? "" : `?v=${version}`}`;

async function highlight(agent: Agent, articleId: string): Promise<string> {
	const exact = HIGHLIGHTED_PASSAGE;
	const content = new JSDOM((await agent.get(readerPath({ articleId }))).text).window.document.querySelector(
		".article-body__content",
	);
	assert(content, "the reader must render its content");
	const start = normaliseText(collectTextChunks<Node>(content)).text.indexOf(exact);
	assert(start >= 0, "the served text must hold the passage");
	const created = await agent
		.post(`/queue/${articleId}/highlights`)
		.type("form")
		.send({ exact, start: String(start), end: String(start + exact.length), origin: "mouse" });
	assert.equal(created.status, 303);
	const match = /#highlight-(.+)$/.exec(created.headers.location);
	assert(match, "the create redirect must name the new highlight");
	return match[1];
}

describe("Reader view browser cache with highlights (GET /queue/:id/view)", () => {
	it("answers private, no-cache on the card's versioned link to a highlighted article", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-highlighted";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);
		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);
		await highlight(agent, articleId);

		const response = await agent.get(readerPath({ articleId, version }));

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-cache");
	});

	it("changes the version header on a create, an anchor revision bump and a delete", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-highlight-version";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);
		const { articleId } = readerVersionFrom((await agent.get("/queue")).text);
		const versionOf = async () =>
			(await agent.get(readerPath({ articleId }))).headers[ARTICLE_VERSION_HEADER.toLowerCase()];

		const initial = await versionOf();
		const id = await highlight(agent, articleId);
		const created = await versionOf();
		fixture.highlights.bumpAnchorRevision({
			userId,
			url: ArticleResourceUniqueId.parse(url).value,
			highlightId: HighlightIdSchema.parse(id),
		});
		const bumped = await versionOf();
		await agent.post(`/queue/${articleId}/highlights/${id}/delete`);
		const deleted = await versionOf();

		expect([created === initial, bumped === created, deleted === bumped]).toEqual([false, false, false]);
	});

	it("answers 304 for an unchanged article without highlights", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const url = "https://example.com/reader-cache-no-highlights";
		const { agent, userId } = await saveArticle(harness, url);
		await settleRelated(fixture, userId, url);
		const { articleId, version } = readerVersionFrom((await agent.get("/queue")).text);

		const fresh = await agent.get(readerPath({ articleId, version }));
		const etag = fresh.headers.etag;
		assert(etag, "the reader must carry an ETag");
		const revalidated = await agent.get(readerPath({ articleId, version })).set("If-None-Match", etag);

		expect(fresh.headers["cache-control"]).toBe("private, no-cache");
		expect(fresh.headers[ARTICLE_VERSION_HEADER.toLowerCase()]).toBe(version);
		expect(revalidated.status).toBe(304);
		expect(revalidated.headers["cache-control"]).toBe("private, no-cache");
	});
});

interface ListedArticle {
	id: string;
	contentVersion: string;
}

async function saveTwoArticles(harness: Harness) {
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in user must exist");
	const idOf = async (url: string): Promise<string> => {
		await agent.post("/queue/save").type("form").send({ url });
		const saved = await harness.articleStore.findArticleByUrl(url);
		assert(saved, "the saved article must be stored");
		return saved.id.value;
	};
	const firstUrl = "https://example.com/synced-first";
	const secondUrl = "https://example.com/synced-second";
	return {
		agent,
		userId: user.userId,
		first: { url: firstUrl, id: await idOf(firstUrl) },
		second: { url: secondUrl, id: await idOf(secondUrl) },
	};
}

async function listedVersions(harness: Harness, accessToken: string): Promise<Record<string, string>> {
	const collection = await request(harness.server)
		.get("/queue")
		.set("Accept", SIREN_MEDIA_TYPE)
		.set("Authorization", `Bearer ${accessToken}`);
	assert.equal(collection.status, 200);
	const articles: ListedArticle[] = collection.body.entities.map((entity: { properties: ListedArticle }) => entity.properties);
	return Object.fromEntries(articles.map((article) => [article.id, article.contentVersion]));
}

function recordHighlightReads(fixture: TestAppFixture): string[] {
	const reads: string[] = [];
	const listArticleHighlights = fixture.highlights.listArticleHighlights;
	fixture.highlights.listArticleHighlights = async (params) => {
		reads.push(params.url);
		return listArticleHighlights(params);
	};
	return reads;
}

describe("Article versions in the Siren listing, by what the client's copy of the article holds", () => {
	it("moves the Obsidian plugin's version when a highlight is added, its note is edited, it is re-anchored and it is removed, and returns to the first version after the last removal", async () => {
		let tick = 0;
		const fixture = buildFixture();
		fixture.shared.now = () => new Date(FIXED_NOW.getTime() + 1000 * tick++);
		const harness = useApp(fixture);
		const { agent, userId, first, second } = await saveTwoArticles(harness);
		const accessToken = await saveAccessTokenForClient(harness, { userId, clientId: "obsidian-plugin" });
		const versions = () => listedVersions(harness, accessToken);

		const initial = await versions();
		const highlightId = await highlight(agent, first.id);
		const added = await versions();
		const markdown = await request(harness.server)
			.get(readerPath({ articleId: first.id }))
			.set("Accept", "text/markdown")
			.set("Authorization", `Bearer ${accessToken}`);
		const unchanged = await versions();
		await agent.post(`/queue/${first.id}/highlights/${highlightId}/note`).type("form").send({ note: "Quote this" });
		const noted = await versions();
		fixture.highlights.bumpAnchorRevision({
			userId,
			url: ArticleResourceUniqueId.parse(first.url).value,
			highlightId: HighlightIdSchema.parse(highlightId),
		});
		const reanchored = await versions();
		await agent.post(`/queue/${first.id}/highlights/${highlightId}/delete`);
		const removed = await versions();

		const moved = [initial, added, noted, reanchored].map((listed) => listed[first.id]);
		expect(new Set(moved).size).toBe(4);
		expect(markdown.text).toContain(`> ${HIGHLIGHTED_PASSAGE}`);
		expect(unchanged).toEqual(added);
		expect(removed).toEqual(initial);
		expect([added, noted, reanchored].map((listed) => listed[second.id])).toEqual(Array(3).fill(initial[second.id]));
	});

	it.each(["ios-app", "android-app", "hutch-chrome-extension", "hutch-firefox-extension"] as const)(
		"keeps %s on the same version when a highlight is added, and reads no highlights for it",
		async (clientId) => {
			const fixture = buildFixture();
			const reads = recordHighlightReads(fixture);
			const harness = useApp(fixture);
			const { agent, userId, first } = await saveTwoArticles(harness);
			const accessToken = await saveAccessTokenForClient(harness, { userId, clientId });
			const before = await listedVersions(harness, accessToken);
			await highlight(agent, first.id);
			reads.length = 0;

			const after = await listedVersions(harness, accessToken);

			expect(after).toEqual(before);
			expect(reads).toEqual([]);
		},
	);

	it("keeps a self-registered client on the same version when a highlight is added, and reads no highlights for it", async () => {
		const fixture = buildFixture();
		const reads = recordHighlightReads(fixture);
		const harness = useApp(fixture);
		const { agent, userId, first } = await saveTwoArticles(harness);
		const registration = await request(harness.server)
			.post("/oauth/register")
			.send({ redirect_uris: ["https://notes.example/callback"], client_name: "Notes" });
		const client = await harness.oauthModel.getClient(registration.body.client_id, "");
		assert(client, "the registered client must be stored");
		const token = await harness.oauthModel.saveToken(
			{ accessToken: "self-registered-token", accessTokenExpiresAt: new Date(Date.now() + 3600000), client, user: { id: userId } },
			client,
			{ id: userId },
		);
		assert(token, "the token must be saved");
		const before = await listedVersions(harness, token.accessToken);
		await highlight(agent, first.id);
		reads.length = 0;

		const after = await listedVersions(harness, token.accessToken);

		expect(after).toEqual(before);
		expect(reads).toEqual([]);
	});

	it("lists an article whose highlights can't be read on its version without them, leaves the other article's version alone and logs the error", async () => {
		const fixture = buildFixture();
		const unreadable = { url: "" };
		const listArticleHighlights = fixture.highlights.listArticleHighlights;
		fixture.highlights.listArticleHighlights = async (params) => {
			if (params.url === unreadable.url) throw new Error("highlights unavailable");
			return listArticleHighlights(params);
		};
		const errors: [string, Error | undefined][] = [];
		fixture.shared.logError = (message, error) => {
			errors.push([message, error]);
		};
		const harness = useApp(fixture);
		const { agent, userId, first, second } = await saveTwoArticles(harness);
		const accessToken = await saveAccessTokenForClient(harness, { userId, clientId: "obsidian-plugin" });
		const initial = await listedVersions(harness, accessToken);
		await highlight(agent, first.id);
		await highlight(agent, second.id);
		const highlighted = await listedVersions(harness, accessToken);
		unreadable.url = ArticleResourceUniqueId.parse(first.url).value;

		const degraded = await listedVersions(harness, accessToken);

		expect(highlighted[second.id]).not.toBe(initial[second.id]);
		expect(degraded).toEqual({ [first.id]: initial[first.id], [second.id]: highlighted[second.id] });
		expect(errors).toEqual([["Failed to load an article's highlights for its listed version", new Error("highlights unavailable")]]);
	});

	it("reads no highlights for a link still being resolved, whose Markdown carries none", async () => {
		const fixture = buildFixture();
		const reads = recordHighlightReads(fixture);
		const harness = useApp(fixture);
		const { agent, userId, first, second } = await saveTwoArticles(harness);
		const tracker = "https://javascriptweekly.com/link/100000/rss?subscriber=private&issue=123";
		await agent.post("/queue/save").type("form").send({ url: tracker });
		const accessToken = await saveAccessTokenForClient(harness, { userId, clientId: "obsidian-plugin" });
		reads.length = 0;

		const listed = await listedVersions(harness, accessToken);

		expect(Object.keys(listed)).toContain(bookmarkId(userId, tracker).value);
		expect([...reads].sort()).toEqual([first.url, second.url].map((url) => ArticleResourceUniqueId.parse(url).value).sort());
	});

	it("gives the plugin the listing's version when it asks for the article on its own", async () => {
		const fixture = buildFixture();
		const harness = useApp(fixture);
		const { agent, userId, first } = await saveTwoArticles(harness);
		const accessToken = await saveAccessTokenForClient(harness, { userId, clientId: "obsidian-plugin" });
		const initial = await listedVersions(harness, accessToken);
		await highlight(agent, first.id);
		const listed = await listedVersions(harness, accessToken);

		const article = await request(harness.server)
			.get(`/queue/${first.id}/card`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(article.body.properties.contentVersion).toBe(listed[first.id]);
		expect(listed[first.id]).not.toBe(initial[first.id]);
	});
});
