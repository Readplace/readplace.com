import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import { MinutesSchema } from "@packages/domain/article";
import { initResolveSaveIdentity, initSubmitFreshness } from "@packages/save-article";
import type { PublishLinkQueued, PublishLinkSaved, RequestStaleCheck } from "@packages/provider-contracts/events";
import { useTestServer, loginAgent } from "../../../test-app";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture, type TestAppFixture } from "@packages/test-fixtures";

const useApp = useTestServer();

const TRACKER = "https://javascriptweekly.com/link/100000/rss";
const PUBLISHER = "https://sqlite.org/lang_with.html";

function createHarness() {
	const fixture: TestAppFixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const staleChecks: Parameters<RequestStaleCheck>[0][] = [];
	const linkSaves: Parameters<PublishLinkSaved>[0][] = [];
	const linkQueued: Parameters<PublishLinkQueued>[0][] = [];
	const { refreshArticleIfStale } = initSubmitFreshness({
		findArticleByUrl: fixture.articleStore.findArticleByUrl,
		findArticleCrawlStatus: fixture.articleCrawl.findArticleCrawlStatus,
		resolveSaveIdentity: initResolveSaveIdentity({
			validateUrl: fixture.shared.validateSaveableUrl,
			findIdentityRow: fixture.articleStore.findIdentityRow,
			claimAlias: fixture.articleStore.claimAlias,
			resolveWrapperTarget: fixture.wrapperTarget.resolveWrapperTarget,
			now: () => new Date(),
		}),
		requestStaleCheck: async (params) => {
			staleChecks.push(params);
		},
	});
	const harness = useApp({
		...fixture,
		events: {
			...fixture.events,
			publishLinkSaved: (async (params) => {
				linkSaves.push(params);
			}) satisfies PublishLinkSaved,
			publishLinkQueued: (async (params) => {
				linkQueued.push(params);
			}) satisfies PublishLinkQueued,
		},
		freshness: { refreshArticleIfStale },
	});
	return { fixture, harness, staleChecks, linkSaves, linkQueued };
}


describe("Saving a newsletter click-tracker", () => {
	it.each([true, false])("keeps two memberships after manual Substack saves (tracker first: %s)", async (trackerFirst) => {
		const { fixture, harness } = createHarness();
		const tracker = "https://substack.com/redirect/2/synthetic-redirect";
		const headline = "https://newsletter.pragmaticengineer.com/p/example?token=synthetic-subscriber";
		const audio = `${headline}&play_audio=true`;
		await fixture.articleStore.claimAlias({ aliasUrl: tracker, targetOriginalUrl: headline, sourceBinding: { contentSourceUrl: tracker, sourceOriginalUrl: headline }, now: new Date() });
		const agent = await loginAgent(harness.server, harness.auth);
		const order = trackerFirst ? [tracker, audio, headline] : [headline, audio, tracker];
		for (const url of [...order, tracker]) {
			expect((await agent.post("/queue/save").type("form").send({ url })).status).toBe(303);
		}
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user);
		expect((await fixture.articleStore.findArticlesByUser({ userId: user.userId })).articles.map(({ url }) => url).sort())
			.toEqual([headline, audio].sort());
		expect(fixture.wrapperTarget.calls).toEqual([]);
	});

	it("uses a verified tracker binding and keys the save on the publisher", async () => {
		const { fixture, harness, linkSaves, linkQueued } = createHarness();
		await fixture.articleStore.claimAlias({ aliasUrl: TRACKER, targetOriginalUrl: PUBLISHER, sourceBinding: { contentSourceUrl: TRACKER, sourceOriginalUrl: PUBLISHER }, now: new Date() });
		const agent = await loginAgent(harness.server, harness.auth);
		const response = await agent.post("/queue/save").type("form").send({ url: TRACKER });
		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue?queue=default#latest-saved");
		expect(fixture.wrapperTarget.calls).toEqual([]);
		expect(await fixture.articleStore.findArticleByUrl(TRACKER)).toBeNull();
		expect(await fixture.articleStore.findArticleByUrl(PUBLISHER)).not.toBeNull();
		expect(await fixture.articleCrawl.findArticleCrawlStatus(PUBLISHER)).toEqual({ status: "pending", startedAt: expect.any(String) });
		expect(linkSaves).toEqual([expect.objectContaining({ url: PUBLISHER, userId: expect.any(String) })]);
		expect(linkQueued).toEqual([{ url: TRACKER, userId: expect.any(String) }]);
		expect(fixture.submitLink.submitLinks).toEqual([]);
	});
	it("saves one private card even if the remote resolver could supply a target", async () => {
		const { fixture, harness } = createHarness();
		fixture.wrapperTarget.targets.set(TRACKER, PUBLISHER);
		const agent = await loginAgent(harness.server, harness.auth);
		await agent.post("/queue/save").type("form").send({ url: TRACKER });
		await agent.post("/queue/save").type("form").send({ url: TRACKER });
		expect(fixture.wrapperTarget.calls).toEqual([]);
		expect(await fixture.articleStore.findArticleByUrl(TRACKER)).toBeNull();
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user);
		const queue = await fixture.articleStore.findArticlesByUser({ userId: user.userId });
		expect(queue.articles.map((article) => article.url)).toEqual([TRACKER]);
	});
	it("saves a private bookmark that opens in a fresh session before the tracker resolves", async () => {
		const { fixture, harness, linkSaves, linkQueued } = createHarness();
		const agent = await loginAgent(harness.server, harness.auth);
		const response = await agent.post("/queue/save").type("form").send({ url: TRACKER });
		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue?queue=default#latest-saved");
		expect(fixture.wrapperTarget.calls).toEqual([]);
		expect(await fixture.articleStore.findArticleByUrl(TRACKER)).toBeNull();
		expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({ url: TRACKER, saveAttemptId: expect.any(String) })]);
		expect(linkSaves).toEqual([]);
		expect(linkQueued).toEqual([{ url: TRACKER, userId: expect.any(String) }]);
		const returningReader = request.agent(harness.server).set("User-Agent", BROWSER_USER_AGENT);
		await returningReader.post("/login").type("form").send({ email: "test@example.com", password: "password123" });
		const queue = await returningReader.get("/queue");
		expect(queue.status).toBe(200);
		const document = new JSDOM(queue.text).window.document;
		expect(document.querySelector(`a[href="${TRACKER}"]`)).not.toBeNull();
	});
	it("reuses a verified tracker mapping and retries its body on every save", async () => {
		const { fixture, harness, linkSaves, linkQueued } = createHarness();
		await fixture.articleStore.claimAlias({ aliasUrl: TRACKER, targetOriginalUrl: PUBLISHER, sourceBinding: { contentSourceUrl: TRACKER, sourceOriginalUrl: PUBLISHER }, now: new Date() });
		const agent = await loginAgent(harness.server, harness.auth);
		for (let count = 0; count < 2; count += 1) await agent.post("/queue/save").type("form").send({ url: TRACKER });
		expect(fixture.wrapperTarget.calls).toEqual([]);
		expect(await fixture.articleStore.findArticleByUrl(TRACKER)).toBeNull();
		expect((await fixture.articleStore.findArticleByUrl(PUBLISHER))?.metadata.siteName).toBe("sqlite.org");
		expect(linkSaves).toHaveLength(2);
		expect(linkSaves).toEqual([expect.objectContaining({ url: PUBLISHER, captureUrl: TRACKER, sourceOriginalUrl: PUBLISHER }), expect.objectContaining({ url: PUBLISHER, captureUrl: TRACKER, sourceOriginalUrl: PUBLISHER })]);
		expect(linkQueued).toEqual([{ url: TRACKER, userId: expect.any(String) }, { url: TRACKER, userId: expect.any(String) }]);
	});
	it("keeps the stable key of a previously adopted article and verifies the tracker against its original", async () => {
		const { fixture, harness, linkSaves } = createHarness();
		const owner = "https://leadershipintech.com/links/1/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11/email";
		await fixture.articleStore.saveArticleGlobally({ url: owner, metadata: { title: "T", siteName: "sqlite.org", excerpt: "", wordCount: 0 }, estimatedReadTime: MinutesSchema.parse(1), savedAt: new Date() });
		await fixture.articleStore.setDisplayUrl({ url: owner, displayUrl: PUBLISHER });
		await fixture.articleCrawl.markCrawlReady({ url: owner });
		await fixture.articleStore.claimAlias({ aliasUrl: PUBLISHER, targetOriginalUrl: owner, now: new Date() });
		await fixture.articleStore.claimAlias({ aliasUrl: TRACKER, targetOriginalUrl: owner, sourceBinding: { contentSourceUrl: TRACKER, sourceOriginalUrl: PUBLISHER }, now: new Date() });
		const agent = await loginAgent(harness.server, harness.auth);
		const response = await agent.post("/queue/save").type("form").send({ url: TRACKER });
		expect(response.status).toBe(303);
		expect(await fixture.articleStore.findArticleByUrl(PUBLISHER)).toBeNull();
		expect(linkSaves).toEqual([expect.objectContaining({ url: owner, captureUrl: TRACKER, sourceOriginalUrl: PUBLISHER })]);
	});
});
