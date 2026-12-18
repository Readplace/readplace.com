import assert from "node:assert";
import request from "supertest";
import type { Token, Client } from "@node-oauth/oauth2-server";
import type {
	PublishSaveLinkRawHtmlCommand,
	PublishSaveLinkRawPdfCommand,
} from "@packages/test-fixtures/providers/events";
import type { UserId } from "@packages/domain/user";
import { useTestServer, loginAgent, type TestAppHarness, type TestAppResult } from "../../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import type { CountEarlyIntentionalSave } from "@packages/provider-contracts/auth";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import { MAX_PAGES_PER_BULK_SAVE, MAX_UPLOAD_CONTENT_BYTES, MAX_BULK_PAGE_CONTENT_BYTES, MAX_UPLOAD_REQUEST_BYTES, MinutesSchema } from "@packages/domain/article";

const TEST_USER_ID = "test-user-bulk" as UserId;

function createTestToken(): Token {
	return {
		accessToken: "test-access-token-bulk",
		accessTokenExpiresAt: new Date(Date.now() + 3600000),
		refreshToken: "test-refresh-token-bulk",
		refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600000),
		client: {
			id: "hutch-firefox-extension",
			grants: ["authorization_code", "refresh_token"],
			redirectUris: ["http://127.0.0.1:3000/oauth/callback"],
		} as Client,
		user: { id: TEST_USER_ID },
	};
}

async function createAccessToken(testApp: TestAppResult): Promise<string> {
	const client = await testApp.oauthModel.getClient("hutch-firefox-extension", "");
	assert(client, "Test client must exist");
	const testToken = createTestToken();
	const token = await testApp.oauthModel.saveToken(testToken, client, { id: TEST_USER_ID });
	assert(token, "Token should be saved");
	return token.accessToken;
}

const VALID_PDF = Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(64, 0x20)]);
const VALID_HTML = Buffer.from("<html><body>Hello world</body></html>");

const manifest = (entries: { url: string; title?: string; mediaType?: string }[]): string =>
	JSON.stringify(entries);

const useApp = useTestServer();

const ALIAS_URL = "https://example.com/alias-of-saved";
const CANONICAL_URL = "https://example.com/canonical-saved";
function setup(): {
	testApp: TestAppHarness;
	publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][];
	publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][];
} {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
	const publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][] = [];
	const testApp = useApp({
		...fixture,
		events: {
			...fixture.events,
			publishSaveLinkRawHtmlCommand: async (params) => { publishedSaveHtml.push(params); },
			publishSaveLinkRawPdfCommand: async (params) => { publishedSavePdf.push(params); },
		},
	});
	return { testApp, publishedSaveHtml, publishedSavePdf };
}

describe("POST /queue/save-articles", () => {
	it("leaves activation untouched for two new pages in one Save All Tabs POST", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const counted: Parameters<CountEarlyIntentionalSave>[0][] = [];
		const testApp = useApp({
			...fixture,
			auth: {
				...fixture.auth,
				countEarlyIntentionalSave: async (params) => {
					counted.push(params);
					return fixture.auth.countEarlyIntentionalSave(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/tab-one" }, { url: "https://example.com/tab-two" }]));

		expect(response.status).toBeLessThan(300);
		expect(testApp.funnelEvents.events).toEqual([]);
		expect(counted).toEqual([]);
	});

	it("tags each saved row with the extension whose token sent the batch", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const provenances: unknown[] = [];
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				saveArticle: async (params) => {
					provenances.push(params.provenance);
					return fixture.articleStore.saveArticle(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/bulk-provenance" }]));

		expect(provenances).toEqual([{ kind: "client", clientName: "firefox" }]);
	});

	it("a Save all tabs page joins Hand Picked and stays a bulk save", async () => {
		const testApp = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/bulk-hand-picked";

		await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url }]))
			.expect(200);

		for (const query of [{ scope: "hand-picked" }, { source: "bulk" }]) {
			const listing = await request(testApp.server)
				.get("/queue")
				.query(query)
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.expect(200);
			expect(listing.body.entities.map((entity: { properties: { url: string } }) => entity.properties.url)).toEqual([url]);
		}
	});

	it.each([
		{ pages: MAX_PAGES_PER_BULK_SAVE, saving: "works", recorded: ["personal-save"] },
		{ pages: 2, saving: "fails", recorded: [] },
	])("records one personal save per request for $pages pages when saving $saving", async ({ pages, saving, recorded }) => {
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
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field(
				"manifest",
				manifest(Array.from({ length: pages }, (_, index) => ({ url: `https://example.com/bulk-${index}` }))),
			);

		expect(response.body.properties).toMatchObject(
			saving === "works" ? { saved: pages, failed: 0 } : { saved: 0, failed: pages },
		);
		expect(activity.map((input) => ({ userId: input.userId, kind: input.kind }))).toEqual(
			recorded.map((kind) => ({ userId: TEST_USER_ID, kind })),
		);
	});

	it("stamps the pages of one request with consecutive allocator instants in manifest order, minted only after every freshness check resolved", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const allocatorBase = new Date("2031-04-05T06:07:08.090Z");
		let sequenceClaims = 0;
		const events: string[] = [];
		const savedAtByUrl = new Map<string, Date>();
		const testApp = useApp({
			...fixture,
			freshness: {
				refreshArticleIfStale: async ({ url }) => {
					if (url.endsWith("/slow")) {
						await new Promise((resolve) => setTimeout(resolve, 20));
					}
					events.push(`refresh ${url}`);
					return { action: "new" };
				},
			},
			articleStore: {
				...fixture.articleStore,
				allocateSavedAtSequence: async ({ count }) => {
					sequenceClaims += 1;
					return Array.from({ length: count }, (_, i) => new Date(allocatorBase.getTime() + i));
				},
				saveArticle: async (params) => {
					events.push(`save ${params.url}`);
					savedAtByUrl.set(params.url, params.savedAt);
					return fixture.articleStore.saveArticle(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/slow" },
				{ url: "https://example.com/fast-1" },
				{ url: "https://example.com/fast-2" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 3, skipped: 0, failed: 0 }),
		);
		expect(events.slice(0, 3).sort()).toEqual([
			"refresh https://example.com/fast-1",
			"refresh https://example.com/fast-2",
			"refresh https://example.com/slow",
		]);
		expect(events[2]).toBe("refresh https://example.com/slow");
		expect(events.slice(3).map((e) => e.split(" ")[0])).toEqual(["save", "save", "save"]);
		expect(sequenceClaims).toBe(1);
		expect(savedAtByUrl.get("https://example.com/slow")).toEqual(allocatorBase);
		expect(savedAtByUrl.get("https://example.com/fast-1")).toEqual(new Date(allocatorBase.getTime() + 1));
		expect(savedAtByUrl.get("https://example.com/fast-2")).toEqual(new Date(allocatorBase.getTime() + 2));
	});

	it("saves the whole press in manifest order when the ranking lookup fails, since ranking only decides position", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				findSavedUrls: async () => {
					throw new Error("user-articles batch get throttled");
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/rank-a" },
				{ url: "https://example.com/rank-b" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, skipped: 0, failed: 0 }),
		);
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((a) => a.url)).toEqual([
			"https://example.com/rank-b",
			"https://example.com/rank-a",
		]);
	});

	it("ranks a tab whose URL only aliases an already-saved article as a re-save, not as a new link", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);

		const first = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: CANONICAL_URL }, { url: "https://example.com/companion" }]));
		expect(first.status).toBe(200);
		await fixture.articleStore.claimAlias({ aliasUrl: ALIAS_URL, targetOriginalUrl: CANONICAL_URL, now: new Date() });

		const second = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: ALIAS_URL }, { url: "https://example.com/companion" }]));
		expect(second.status).toBe(200);

		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((a) => a.url)).toEqual([
			"https://example.com/companion",
			CANONICAL_URL,
		]);
	});

	it("saves a newsletter tracker without resolving it over the network", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const tracker = "https://javascriptweekly.com/link/100000/rss";
		fixture.wrapperTarget.targets.set(tracker, "https://sqlite.org/lang_with.html");
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: tracker }]));

		expect(response.status).toBe(200);
		expect(fixture.wrapperTarget.calls).toEqual([]);
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((article) => article.url)).toEqual([tracker]);
		expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({ url: tracker, saveAttemptId: expect.any(String) })]);
	});

	it("re-saving a window bumps every tab onto fresh consecutive instants and ranks the article deleted from its middle above them", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);
		const URL_A = "https://example.com/window-tab-a";
		const URL_B = "https://example.com/window-tab-b";
		const URL_C = "https://example.com/window-tab-c";
		const windowManifest = manifest([{ url: URL_A }, { url: URL_B }, { url: URL_C }]);
		const savedAtOf = async (url: string): Promise<Date> => {
			const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
			const row = articles.find((a) => a.url === url);
			assert(row, `${url} must be in the readlist`);
			return row.savedAt;
		};
		const bulkSave = () =>
			request(testApp.server)
				.post("/queue/save-articles")
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.field("manifest", windowManifest);

		const first = await bulkSave();
		expect(first.status).toBe(200);
		const firstBatchNewest = await savedAtOf(URL_C);

		const articleB = await testApp.articleStore.findArticleByUrl(URL_B);
		assert(articleB, "B must exist globally after the first save");
		const deletion = await request(testApp.server)
			.post(`/queue/${articleB.id.value}/delete`)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);
		expect(deletion.status).toBe(303);

		const second = await bulkSave();
		expect(second.status).toBe(200);
		expect(second.body.properties).toEqual(
			expect.objectContaining({ saved: 3, skipped: 0, failed: 0 }),
		);

		const [savedA, savedB, savedC] = await Promise.all([
			savedAtOf(URL_A),
			savedAtOf(URL_B),
			savedAtOf(URL_C),
		]);
		expect(savedA.getTime()).toBeGreaterThan(firstBatchNewest.getTime());
		expect(savedC.getTime()).toBe(savedA.getTime() + 1);
		expect(savedB.getTime()).toBe(savedC.getTime() + 1);
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((a) => a.url)).toEqual([URL_B, URL_C, URL_A]);
	});

	it("counts a page whose store write throws as failed and still saves the rest of the request", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				saveArticle: async (params) => {
					if (params.url.endsWith("/broken")) throw new Error("write exploded");
					return fixture.articleStore.saveArticle(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/broken" },
				{ url: "https://example.com/healthy" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 1 }),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toEqual(["https://example.com/healthy"]);
	});

	it("counts a page whose freshness check throws as failed, saving the rest on a span sized to the surviving pages", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const allocatorBase = new Date("2031-04-05T06:07:08.090Z");
		const claimedCounts: number[] = [];
		const testApp = useApp({
			...fixture,
			freshness: {
				refreshArticleIfStale: async ({ url }) => {
					if (url.endsWith("/broken")) throw new Error("crawl exploded");
					return { action: "new" };
				},
			},
			articleStore: {
				...fixture.articleStore,
				allocateSavedAtSequence: async ({ count }) => {
					claimedCounts.push(count);
					return Array.from({ length: count }, (_, i) => new Date(allocatorBase.getTime() + i));
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/broken" },
				{ url: "https://example.com/healthy" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 1 }),
		);
		expect(claimedCounts).toEqual([1]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => [a.url, a.savedAt.toISOString()])).toEqual([
			["https://example.com/healthy", allocatorBase.toISOString()],
		]);
	});

	it("stamps a single Siren save with the allocator's instant, not the wall clock", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const allocatedSavedAt = new Date("2031-04-05T06:07:08.090Z");
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				allocateSavedAt: async () => allocatedSavedAt,
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.send({ url: "https://example.com/single-allocator" });

		expect(response.status).toBe(201);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => [a.url, a.savedAt.toISOString()])).toEqual([
			["https://example.com/single-allocator", allocatedSavedAt.toISOString()],
		]);
	});

	it("ranks the whole press above a save that landed while the press's freshness checks were still running", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let enterPrepare: () => void = () => {};
		const prepareEntered = new Promise<void>((resolve) => {
			enterPrepare = resolve;
		});
		let releasePrepare: () => void = () => {};
		const prepareGate = new Promise<void>((resolve) => {
			releasePrepare = resolve;
		});
		const testApp = useApp({
			...fixture,
			freshness: {
				refreshArticleIfStale: async ({ url }) => {
					if (url.endsWith("/gated")) {
						enterPrepare();
						await prepareGate;
					}
					return { action: "new" };
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const press = request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/gated" },
				{ url: "https://example.com/companion" },
			]))
			.then((response) => response);
		await prepareEntered;

		await request(testApp.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.send({ url: "https://example.com/competitor" });
		releasePrepare();
		const response = await press;

		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, failed: 0 }),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toEqual([
			"https://example.com/companion",
			"https://example.com/gated",
			"https://example.com/competitor",
		]);
	});

	it("accepts allocation order over completion order: a save landing during the press's row writes ranks above it, with the press contiguous below", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let enterWrite: () => void = () => {};
		const writeEntered = new Promise<void>((resolve) => {
			enterWrite = resolve;
		});
		let releaseWrite: () => void = () => {};
		const writeGate = new Promise<void>((resolve) => {
			releaseWrite = resolve;
		});
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				saveArticle: async (params) => {
					if (params.url.endsWith("/gated")) {
						enterWrite();
						await writeGate;
					}
					return fixture.articleStore.saveArticle(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const press = request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/gated" },
				{ url: "https://example.com/companion" },
			]))
			.then((response) => response);
		await writeEntered;

		await request(testApp.server)
			.post("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.send({ url: "https://example.com/competitor" });
		releaseWrite();
		const response = await press;

		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, failed: 0 }),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toEqual([
			"https://example.com/competitor",
			"https://example.com/companion",
			"https://example.com/gated",
		]);
	});

	it("counts every ready page as failed when the position allocator itself fails, still answering with the Siren summary", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				allocateSavedAtSequence: async () => {
					throw new Error("cursor write throttled");
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/a" },
				{ url: "https://example.com/b" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 0, skipped: 0, failed: 2 }),
		);
	});

	it("reads page bytes only from a content-<index> part, saving a page sent under a plain content part as a link", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/a", title: "A", mediaType: "text/html" }]))
			.attach("content", VALID_HTML, "content");

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(expect.objectContaining({ saved: 1, skipped: 0, failed: 0 }));
		expect(publishedSaveHtml).toEqual([]);
	});

	it("saves a content page, a url-only page, skips an unsaveable scheme, and returns the summary", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/a", title: "A", mediaType: "text/html" },
				{ url: "https://example.com/b" },
				{ url: "chrome://settings" },
			]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body.class).toContain("save-articles-result");
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, skipped: 1, failed: 0, tooBig: [] }),
		);
		expect(response.body.properties.skippedUrls).toEqual([
			{
				url: "chrome://settings",
				code: "unsupported_scheme",
				message: "Only http and https URLs can be saved",
			},
		]);

		expect(publishedSaveHtml).toEqual([
			expect.objectContaining({ url: "https://example.com/a", title: "A" }),
		]);
		expect(testApp.pendingHtml.readPendingHtml("https://example.com/a", { saveAttemptId: publishedSaveHtml[0].saveAttemptId })).toBe(
			"<html><body>Hello world</body></html>",
		);

		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		const urls = stored.articles.map((a) => a.url);
		expect(urls).toContain("https://example.com/a");
		expect(urls).toContain("https://example.com/b");
	});

	it("a bulk page save is a tap", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/open-tab", title: "Open tab", mediaType: "text/html" }]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(200);
		expect(publishedSaveHtml).toEqual([
			expect.objectContaining({ url: "https://example.com/open-tab", captureTrigger: "manual" }),
		]);
	});

	it("unwraps a Readplace /view self-URL and saves the underlying original article", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: `${TEST_APP_ORIGIN}/view/fagnerbrack.com/business-success` },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 0 }),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		const urls = stored.articles.map((a) => a.url);
		expect(urls).toEqual(["https://fagnerbrack.com/business-success"]);
	});

	it("dispatches a pdf content page through the pdf pipeline", async () => {
		const { testApp, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/a.pdf", mediaType: "application/pdf" }]))
			.attach("content-0", VALID_PDF, "content-0");

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 0 }),
		);
		expect(publishedSavePdf).toEqual([
			expect.objectContaining({ url: "https://example.com/a.pdf" }),
		]);
		expect(testApp.pendingPdf.readPendingPdfSync("https://example.com/a.pdf", { saveAttemptId: publishedSavePdf[0].saveAttemptId })).toEqual(VALID_PDF);
	});

	it("saves a content page with an unsupported media type as url-only, staging nothing", async () => {
		const { testApp, publishedSaveHtml, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/img", mediaType: "image/png" }]))
			.attach("content-0", Buffer.from("PNG data"), "content-0");

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 0, tooBig: [] }),
		);
		expect(publishedSaveHtml).toHaveLength(0);
		expect(publishedSavePdf).toHaveLength(0);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toContain("https://example.com/img");
	});

	it("stages a page's capture above the single-save direct budget — only the parser cap bounds a part", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const overDirectBudget = Buffer.alloc(MAX_UPLOAD_CONTENT_BYTES + 1, 0x61);
		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/big", mediaType: "text/html" }]))
			.attach("content-0", overDirectBudget, "content-0");

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 0, tooBig: [] }),
		);
		expect(publishedSaveHtml).toEqual([
			expect.objectContaining({ url: "https://example.com/big" }),
		]);
		expect(testApp.pendingHtml.readPendingHtml("https://example.com/big", { saveAttemptId: publishedSaveHtml[0].saveAttemptId })).toBe(
			overDirectBudget.toString("utf8"),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toContain("https://example.com/big");
	});

	it("saves a page declared with a mediaType but missing its content part as url-only", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/a", mediaType: "text/html" }]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 1, skipped: 0, failed: 0 }),
		);
		expect(publishedSaveHtml).toHaveLength(0);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => a.url)).toContain("https://example.com/a");
	});

	it("returns saved 0 (and marks nothing) when every page is an unsaveable scheme", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "chrome://settings" }, { url: "file:///etc/hosts" }]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 0, skipped: 2, failed: 0 }),
		);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles).toHaveLength(0);
	});

	it("counts a save that throws as failed, never saving it, and logs the error", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: Error[] = [];
		const testApp = useApp({
			...fixture,
			freshness: { refreshArticleIfStale: async () => { throw new Error("boom"); } },
			shared: { ...fixture.shared, logError: (_msg, err) => { if (err) errors.push(err); } },
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/a" }]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 0, skipped: 0, failed: 1 }),
		);
		expect(errors).toHaveLength(1);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles).toHaveLength(0);
	});

	it("logs without an Error value when the underlying save throws a non-Error", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errorArgs: unknown[] = [];
		const testApp = useApp({
			...fixture,
			// biome-ignore lint/suspicious/noExplicitAny: deliberately throws a non-Error to exercise the instanceof Error ? ... : undefined branch
			freshness: { refreshArticleIfStale: async () => { throw "raw string" as any; } },
			shared: { ...fixture.shared, logError: (msg, err) => { errorArgs.push([msg, err]); } },
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: "https://example.com/a" }]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 0, failed: 1 }),
		);
		expect(errorArgs).toHaveLength(1);
		expect(errorArgs[0]).toEqual(["Failed to save a tab", undefined]);
	});

	it("returns 422 (save-articles-too-many-pages) when more than MAX_PAGES_PER_BULK_SAVE pages are submitted", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const entries = Array.from(
			{ length: MAX_PAGES_PER_BULK_SAVE + 1 },
			(_v, i) => ({ url: `https://example.com/${i}` }),
		);
		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest(entries));

		expect(response.status).toBe(422);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body.properties.code).toBe("save-articles-too-many-pages");
	});

	it("emits save_refused (unauthenticated) when a bulk save arrives without a bearer", async () => {
		const { testApp } = setup();

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.field("manifest", manifest([{ url: "https://example.com/x" }]));

		expect(response.status).toBe(401);
		const refused = testApp.analytics.events.filter((e) => e.event === "save_refused");
		expect(refused).toHaveLength(1);
		expect(refused[0]).toMatchObject({
			event: "save_refused",
			path: "/queue/save-articles",
			code: "unauthenticated",
			status: 401,
			is_authenticated: 0,
		});
	});

	it("emits save_refused (too_many_pages) tagged from the handler for an over-cap batch", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const entries = Array.from(
			{ length: MAX_PAGES_PER_BULK_SAVE + 1 },
			(_v, i) => ({ url: `https://example.com/${i}` }),
		);
		await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest(entries));

		const refused = testApp.analytics.events.filter((e) => e.event === "save_refused");
		expect(refused).toHaveLength(1);
		expect(refused[0]).toMatchObject({
			event: "save_refused",
			path: "/queue/save-articles",
			code: "too_many_pages",
			status: 422,
			client: "firefox_extension",
			is_authenticated: 1,
		});
	});

	it("returns 422 (invalid-save-articles) when the body is not multipart/form-data", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ manifest: "x" });

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-articles");
	});

	it("returns 422 when the manifest part is missing", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-articles");
	});

	it("returns 422 when the manifest is not valid JSON", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", "not json{");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-articles");
	});

	it("returns 422 when a manifest entry has no url", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", JSON.stringify([{ title: "no url" }]));

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-articles");
	});

	it("returns 422 when the manifest is an empty array", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", "[]");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-articles");
	});

	it("returns 406 when an authenticated cookie session requests text/html", async () => {
		const { testApp } = setup();
		const agent = await loginAgent(testApp.server, testApp.auth);

		const response = await agent
			.post("/queue/save-articles")
			.set("Accept", "text/html")
			.field("manifest", manifest([{ url: "https://example.com/a" }]));

		expect(response.status).toBe(406);
	});
});

describe("Collection-Siren advertises save-articles action", () => {
	it("advertises save-articles as a multipart content action on the readlist collection", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		const saveArticlesAction = response.body.actions.find(
			(a: { name: string }) => a.name === "save-articles",
		);
		expect(saveArticlesAction).toEqual(
			expect.objectContaining({
				href: "/queue/save-articles",
				method: "POST",
				type: "multipart/form-data",
			}),
		);
		const fieldNames = saveArticlesAction.fields.map((f: { name: string }) => f.name);
		expect(fieldNames).toEqual(["manifest", "content"]);
	});

	it("advertises the whole-request byte budget on the content field", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const saveArticlesAction = response.body.actions.find(
			(a: { name: string }) => a.name === "save-articles",
		);
		const contentField = saveArticlesAction.fields.find((f: { name: string }) => f.name === "content");
		expect(contentField).toEqual(
			expect.objectContaining({ maxBytes: MAX_BULK_PAGE_CONTENT_BYTES, maxRequestBytes: MAX_UPLOAD_REQUEST_BYTES }),
		);
	});
});

describe("POST /queue/save-articles per-entry results", () => {
	it("reports one outcome per manifest entry keyed by the submitted url when variants collapse into one row", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/story#one" },
				{ url: "https://example.com/story?utm_source=a" },
			]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, skipped: 0, failed: 0 }),
		);
		expect(response.body.properties.results.map((r: { url: string }) => r.url)).toEqual([
			"https://example.com/story#one",
			"https://example.com/story?utm_source=a",
		]);
		expect(
			response.body.properties.results.map((r: { outcome: string }) => r.outcome).sort(),
		).toEqual(["created", "merged"]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles).toHaveLength(1);
	});

	it("keeps duplicate manifest entries as distinct results over one stored row", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/dup" },
				{ url: "https://example.com/dup" },
			]));

		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, skipped: 0, failed: 0 }),
		);
		expect(response.body.properties.results.map((r: { url: string }) => r.url)).toEqual([
			"https://example.com/dup",
			"https://example.com/dup",
		]);
		expect(
			response.body.properties.results.map((r: { outcome: string }) => r.outcome).sort(),
		).toEqual(["created", "merged"]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles).toHaveLength(1);
	});

	it("places a skipped entry at its manifest position with its reason code", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/first" },
				{ url: "chrome://settings" },
				{ url: "https://example.com/second" },
			]));

		expect(response.body.properties.results).toEqual([
			{ url: "https://example.com/first", outcome: "created" },
			{ url: "chrome://settings", outcome: "skipped", code: "unsupported_scheme" },
			{ url: "https://example.com/second", outcome: "created" },
		]);
		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 2, skipped: 1, failed: 0 }),
		);
	});

	it("reports every ready page as failed by its submitted url when the savedAt allocator dies", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				allocateSavedAtSequence: async () => {
					throw new Error("allocator down");
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([
				{ url: "https://example.com/a" },
				{ url: "https://example.com/b" },
			]));

		expect(response.body.properties).toEqual(
			expect.objectContaining({ saved: 0, skipped: 0, failed: 2 }),
		);
		expect(response.body.properties.results).toEqual([
			{ url: "https://example.com/a", outcome: "failed" },
			{ url: "https://example.com/b", outcome: "failed" },
		]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles).toHaveLength(0);
	});
});

describe("POST /queue/save-articles with an archive capture tab", () => {
	const ORIGINAL = "http://www.onscreenasia.com/article-106.html";
	const WAYBACK = `https://web.archive.org/web/20081203185222/${ORIGINAL}`;

	it("stages the captured page under the original the save is keyed on", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
		const testApp = useApp({
			...fixture,
			events: {
				...fixture.events,
				publishSaveLinkRawHtmlCommand: async (params) => {
					publishedSaveHtml.push(params);
				},
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: WAYBACK, title: "Archived", mediaType: "text/html" }]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(200);
		expect(publishedSaveHtml.map((params) => params.url)).toEqual([ORIGINAL]);
		expect(await testApp.articleStore.findArticleByUrl(ORIGINAL)).not.toBeNull();
	});
});

describe("POST /queue/save-articles with an archive.today short id", () => {
	const SHORT_ID = "https://archive.ph/Ab1cD";
	it.each([{ mediaType: "text/html", bytes: VALID_HTML }, { mediaType: "application/pdf", bytes: VALID_PDF }])("saves the wrapper and stages the $mediaType capture for resolution under one attempt", async ({ mediaType, bytes }) => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const putPendingHtml = jest.fn(fixture.pendingHtml.putPendingHtml);
		const putPendingPdf = jest.fn(fixture.pendingPdf.putPendingPdf);
		const publishSaveLinkRawHtmlCommand = jest.fn(fixture.events.publishSaveLinkRawHtmlCommand);
		const publishSaveLinkRawPdfCommand = jest.fn(fixture.events.publishSaveLinkRawPdfCommand);
		const testApp = useApp({ ...fixture, pendingHtml: { ...fixture.pendingHtml, putPendingHtml }, pendingPdf: { ...fixture.pendingPdf, putPendingPdf }, events: { ...fixture.events, publishSaveLinkRawHtmlCommand, publishSaveLinkRawPdfCommand } });
		const accessToken = await createAccessToken(testApp);
		const response = await request(testApp.server).post("/queue/save-articles").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: SHORT_ID, mediaType }])).attach("content-0", bytes, "content-0");
		expect(response.status).toBe(200);
		expect(response.body.properties).toMatchObject({ saved: 1, queued: 0, skipped: 0, failed: 0, results: [{ url: SHORT_ID, outcome: "created" }] });
		expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({
			url: SHORT_ID,
			readlist: "default",
			pendingCapture: expect.objectContaining({ mediaType, captureTrigger: "manual" }),
		})]);
		const store = mediaType === "text/html" ? putPendingHtml : putPendingPdf;
		expect(store).toHaveBeenCalledWith(expect.objectContaining({ url: SHORT_ID, saveAttemptId: fixture.submitLink.submitLinks[0].saveAttemptId }));
		expect(publishSaveLinkRawHtmlCommand).not.toHaveBeenCalled();
		expect(publishSaveLinkRawPdfCommand).not.toHaveBeenCalled();
		expect(await testApp.articleStore.findArticleByUrl(SHORT_ID)).toBeNull();
	});

	it("counts a private bookmark alongside a direct link after both writes succeed", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: SHORT_ID }, { url: "https://example.com/inline" }]));

		expect(response.status).toBe(200);
		expect(response.body.properties).toEqual(expect.objectContaining({
			saved: 2,
			queued: 0,
			skipped: 0,
			failed: 0,
			results: [
				{ url: SHORT_ID, outcome: "created" },
				{ url: "https://example.com/inline", outcome: "created" },
			],
		}));
		expect(fixture.submitLink.submitLinks).toEqual([
			{ bookmarkCommitted: true, url: SHORT_ID, userId: TEST_USER_ID, provenance: { kind: "client", clientName: "firefox" }, bulkSave: true, requestedAt: expect.any(String), personalPickAt: expect.any(String), saveTrigger: "manual", readlist: "default", saveAttemptId: expect.any(String) },
		]);
		const [submitted] = fixture.submitLink.submitLinks;
		assert(submitted);
		expect(submitted.personalPickAt).toBe(submitted.requestedAt);
		expect(await testApp.articleStore.findArticleByUrl(SHORT_ID)).toBeNull();
		expect(await testApp.articleStore.findArticleByUrl("https://example.com/inline")).not.toBeNull();
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((article) => article.url).sort()).toEqual([SHORT_ID, "https://example.com/inline"]);
	});

	it("records the reader's save when every destination still needs resolution", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const activity: Parameters<RecordEngagementActivity>[0][] = [];
		fixture.engagementStarter.recordEngagementActivity = async (input) => {
			activity.push(input);
		};
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);

		await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("manifest", manifest([{ url: SHORT_ID }]));

		expect(activity.map((input) => ({ userId: input.userId, kind: input.kind }))).toEqual([
			{ userId: TEST_USER_ID, kind: "personal-save" },
		]);
	});
});

describe("POST /queue/save-articles with keepPosition", () => {
	const keepPositionManifest = (entries: { url: string; title?: string; mediaType?: string; keepPosition?: boolean }[]): string =>
		JSON.stringify(entries);

	const bulkSave = (testApp: TestAppHarness, accessToken: string) =>
		request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

	it("keeps the position and read state of a pending tracker while attaching a captured page", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp(fixture);
		const token = await createAccessToken(testApp);
		const url = "https://link.mail.beehiiv.com/ss/c/u001.signed-tracker";
		await bulkSave(testApp, token).field("manifest", keepPositionManifest([{ url }])).expect(200);
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		const saved = articles[0];
		await testApp.articleStore.updateArticleStatus(saved.id, TEST_USER_ID, "read");

		const response = await bulkSave(testApp, token)
			.field("manifest", keepPositionManifest([{ url, mediaType: "text/html", keepPosition: true }]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(200);
		expect(response.body.properties.results).toEqual([{ url, outcome: "merged" }]);
		const current = await testApp.articleStore.findArticleById(saved.id, TEST_USER_ID);
		expect(current).toMatchObject({ savedAt: saved.savedAt, status: "read", url });
		expect(fixture.wrapperTarget.calls).toEqual([]);
		expect(fixture.submitLink.submitLinks).toContainEqual(expect.objectContaining({
			url, pendingCapture: expect.objectContaining({ mediaType: "text/html", captureTrigger: "manual" }),
		}));
	});

	it("adds a page to a saved link without moving it, marking it unread or changing where it came from, and stages the page as a tapped capture", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/kept-in-place";
		const savedAt = new Date("2026-01-01T00:00:00.000Z");
		const seeded = await testApp.articleStore.saveArticle({
			userId: TEST_USER_ID,
			url,
			metadata: { title: url, siteName: "example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "web" },
			savedAt,
			saveTrigger: "manual",
		});
		await testApp.articleStore.updateArticleStatus(seeded.saved.id, TEST_USER_ID, "read");

		const response = await bulkSave(testApp, accessToken)
			.field("manifest", keepPositionManifest([{ url, title: "Kept", mediaType: "text/html", keepPosition: true }]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.status).toBe(200);
		expect(response.body.properties.results).toEqual([{ url, outcome: "merged" }]);
		const row = await testApp.articleStore.findArticleById(seeded.saved.id, TEST_USER_ID);
		assert(row, "the saved link must still be in the readlist");
		expect({ savedAt: row.savedAt, status: row.status, provenance: row.provenance }).toEqual({
			savedAt,
			status: "read",
			provenance: { kind: "web" },
		});
		expect(publishedSaveHtml).toEqual([expect.objectContaining({ url, captureTrigger: "manual" })]);
		expect(testApp.pendingHtml.readPendingHtml(url, { saveAttemptId: publishedSaveHtml[0].saveAttemptId })).toBe(VALID_HTML.toString("utf8"));
	});

	it("leaves a Save all tabs link's Hand Picked pick time and order alone when its page follows", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);
		const first = "https://example.com/hand-picked-first";
		const second = "https://example.com/hand-picked-second";
		await bulkSave(testApp, accessToken).field("manifest", keepPositionManifest([{ url: first }, { url: second }])).expect(200);
		const pickedBefore = testApp.articleStore.readHandPickedAt({ userId: TEST_USER_ID, url: first });
		const decision = await testApp.articleStore.readPersonalDecision({ userId: TEST_USER_ID, url: first });
		const listHandPicked = async () => {
			const listing = await request(testApp.server)
				.get("/queue")
				.query({ scope: "hand-picked" })
				.set("Accept", SIREN_MEDIA_TYPE)
				.set("Authorization", `Bearer ${accessToken}`)
				.expect(200);
			return listing.body.entities.map((entity: { properties: { url: string } }) => entity.properties.url);
		};
		const orderBefore = await listHandPicked();

		await bulkSave(testApp, accessToken)
			.field("manifest", keepPositionManifest([{ url: first, mediaType: "text/html", keepPosition: true }]))
			.attach("content-0", VALID_HTML, "content-0")
			.expect(200);

		expect(testApp.articleStore.readHandPickedAt({ userId: TEST_USER_ID, url: first })).toEqual(pickedBefore);
		expect(await listHandPicked()).toEqual(orderBefore);
		expect(await testApp.articleStore.readPersonalDecision({ userId: TEST_USER_ID, url: first })).toBe(decision);
		await bulkSave(testApp, accessToken).field("manifest", keepPositionManifest([{ url: first }])).expect(200);
		expect(await testApp.articleStore.readPersonalDecision({ userId: TEST_USER_ID, url: first })).toBe(decision);
	});

	it("creates the link when a keep-position page arrives for a link with no row yet", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/first-landed-as-page";

		const response = await bulkSave(testApp, accessToken)
			.field("manifest", keepPositionManifest([{ url, mediaType: "text/html", keepPosition: true }]))
			.attach("content-0", VALID_HTML, "content-0");

		expect(response.body.properties.results).toEqual([{ url, outcome: "created" }]);
		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((article) => article.url)).toEqual([url]);
		expect(publishedSaveHtml).toEqual([expect.objectContaining({ url, captureTrigger: "manual" })]);
	});

	it("ranks a request's new links above the saved ones and leaves its keep-position pages where they were", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);
		const tabA = "https://example.com/window-a";
		const tabB = "https://example.com/window-b";
		const newTab = "https://example.com/window-new";
		await bulkSave(testApp, accessToken).field("manifest", keepPositionManifest([{ url: tabA }, { url: tabB }])).expect(200);

		await bulkSave(testApp, accessToken)
			.field("manifest", keepPositionManifest([
				{ url: tabA, mediaType: "text/html", keepPosition: true },
				{ url: newTab },
			]))
			.attach("content-0", VALID_HTML, "content-0")
			.expect(200);

		const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(articles.map((article) => article.url)).toEqual([newTab, tabB, tabA]);
	});
});
