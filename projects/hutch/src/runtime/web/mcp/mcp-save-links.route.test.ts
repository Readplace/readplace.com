import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { bookmarkId } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { type TestAppHarness, loginAgent, useTestServer } from "../../test-app";
import { createAccessToken, saveAccessTokenForUser } from "../test-helpers/oauth-token";

const useApp = useTestServer();

type SavedResult = { status: string; id: string };

async function saveLinks(harness: TestAppHarness, token: string, urls: readonly string[]): Promise<SavedResult[]> {
	const response = await request(harness.server)
		.post("/mcp")
		.set("Authorization", `Bearer ${token}`)
		.set("Content-Type", "application/json")
		.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_links", arguments: { urls } } }))
		.expect(200);
	return response.body.result.structuredContent.results;
}

it("lists every link while the worker is stopped and after retries end", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	fixture.events.publishLinkSaved = async () => {};
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user);
	const { userId } = user;
	const cards = async () => {
		const page = await agent.get("/queue").expect(200);
		return Array.from(new JSDOM(page.text).window.document.querySelectorAll("[data-test-article-list] [data-test-article]"), (card) => ({
			id: card.getAttribute("data-test-article"),
			state: card.getAttribute("data-content-state"),
		}));
	};
	const paper = "https://example.com/paper";
	const shortLink = "https://archive.ph/abc";

	const saved = await saveLinks(harness, await saveAccessTokenForUser(harness, userId), [paper, shortLink]);

	expect(saved.map(({ status }) => status)).toEqual(["saved", "saved"]);
	expect(await cards()).toEqual(saved.map(({ id }) => ({ id, state: "processing" })));

	await harness.articleCrawl.markCrawlFailed({ url: paper, reason: JSON.stringify({ kind: "not-found", httpStatus: 404 }) });
	const bookmarked = await fixture.articleStore.findArticleById(bookmarkId(userId, shortLink), userId);
	assert(bookmarked?.bookmark);
	await fixture.articleStore.saveArticleAsRequested({
		userId,
		url: shortLink,
		metadata: bookmarked.metadata,
		estimatedReadTime: bookmarked.estimatedReadTime,
		provenance: { kind: "web" },
		savedAt: bookmarked.savedAt,
		requestedAt: bookmarked.savedAt,
		saveTrigger: "manual",
		bookmark: { ...bookmarked.bookmark, status: "exhausted" },
	});

	expect(await cards()).toEqual(saved.map(({ id }) => ({ id, state: "unavailable" })));
});

it.each([
	{ saving: "works", status: "saved", recorded: ["personal-save"] },
	{ saving: "fails", status: "failed", recorded: [] },
])("records one personal save per call when saving $saving", async ({ saving, status, recorded }) => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const activity: Parameters<RecordEngagementActivity>[0][] = [];
	fixture.engagementStarter.recordEngagementActivity = async (input) => {
		activity.push(input);
	};
	if (saving === "fails") {
		fixture.articleStore.saveArticle = async () => {
			throw new Error("store down");
		};
	}
	const harness = useApp(fixture);

	const saved = await saveLinks(harness, await createAccessToken(harness), ["https://example.com/a", "https://example.com/b"]);

	expect(saved.map((result) => result.status)).toEqual([status, status]);
	expect(activity.map(({ userId, kind }) => ({ userId, kind }))).toEqual(
		recorded.map((kind) => ({ userId: UserIdSchema.parse("test-user-123"), kind })),
	);
});
