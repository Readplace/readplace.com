import assert from "node:assert";
import request from "supertest";
import type { Token, Client } from "@node-oauth/oauth2-server";
import type {
	PublishSaveLinkRawPdfCommand,
} from "@packages/test-fixtures/providers/events";
import type {
	PublishSaveLinkRawHtmlCommand,
} from "@packages/test-fixtures/providers/events";
import type { UserId } from "@packages/domain/user";
import { MAX_PAGES_PER_BULK_SAVE, MAX_UPLOAD_CONTENT_BYTES, MAX_BULK_PAGE_CONTENT_BYTES, MAX_UPLOAD_REQUEST_BYTES, MinutesSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { MAX_HTML_BYTES, MAX_PDF_BYTES } from "@packages/crawl-article";
import { useTestServer, type TestAppHarness, type TestAppResult } from "../../../test-app";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { SIREN_MEDIA_TYPE } from "../../api/siren";

const TEST_USER_ID = "test-user-content" as UserId;

function createTestToken(): Token {
	return {
		accessToken: "test-access-token-content",
		accessTokenExpiresAt: new Date(Date.now() + 3600000),
		refreshToken: "test-refresh-token-content",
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
const UPLOAD_ATTEMPT = "a5d68419-dc83-4f6c-84a9-67e6808acb57";
const VALID_HTML = Buffer.from("<html><body>Hello world</body></html>");

const useApp = useTestServer();

describe("POST /queue/save-content with PDF", () => {
	function setup(): {
		testApp: TestAppHarness;
		publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][];
	} {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][] = [];
		const publishSaveLinkRawPdfCommand: PublishSaveLinkRawPdfCommand = async (params) => {
			publishedSavePdf.push(params);
		};

		const testApp = useApp({
			...fixture,
			events: {
				publishLinkSaved: fixture.events.publishLinkSaved,
				publishLinkQueued: fixture.events.publishLinkQueued,
				publishLinkDequeued: fixture.events.publishLinkDequeued,
				publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
				publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
				publishRecrawlLinkInitiated: fixture.events.publishRecrawlLinkInitiated,
				publishSaveAnonymousLink: fixture.events.publishSaveAnonymousLink,
				publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
				publishSaveLinkRawPdfCommand,
				publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
				publishRemoveMyContent: fixture.events.publishRemoveMyContent,
				publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
				publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
				publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
				publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
			},
		});
		return { testApp, publishedSavePdf };
	}

	it("keeps the readlist position, status, and provenance of an already-saved link when its content arrives later", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp(fixture);
		const accessToken = await createAccessToken(testApp);
		const urlSaveInstant = new Date("2026-08-01T10:00:00.000Z");
		const { saved } = await testApp.articleStore.saveArticle({
			userId: TEST_USER_ID,
			url: "https://example.com/url-saved-first",
			metadata: { title: "Saved by the URL leg", siteName: "example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(1),
			provenance: { kind: "web" },
			savedAt: urlSaveInstant,
			saveTrigger: "manual",
		});
		await testApp.articleStore.updateArticleStatus(saved.id, TEST_USER_ID, "read");

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/url-saved-first")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content");

		expect(response.status).toBe(201);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID, status: "read" });
		expect(stored.articles.map((a) => [a.url, a.savedAt.toISOString(), a.status, a.provenance])).toEqual([
			["https://example.com/url-saved-first", urlSaveInstant.toISOString(), "read", { kind: "web" }],
		]);
	});

	it("stamps a content save with the allocator's instant, not the wall clock", async () => {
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
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/allocator-content")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content");

		expect(response.status).toBe(201);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((a) => [a.url, a.savedAt.toISOString()])).toEqual([
			["https://example.com/allocator-content", allocatedSavedAt.toISOString()],
		]);
	});

	it("returns 201 and dispatches to the PDF pipeline when mediaType is application/pdf", async () => {
		const { testApp, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/pdf")
			.attach("content", VALID_PDF, "content");

		expect(response.status).toBe(201);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body.properties).toEqual(expect.objectContaining({
			url: "https://example.com/article.pdf",
		}));
		expect(publishedSavePdf).toEqual([
			expect.objectContaining({ url: "https://example.com/article.pdf" }),
		]);
		expect(testApp.pendingPdf.readPendingPdfSync("https://example.com/article.pdf", { saveAttemptId: publishedSavePdf[0].saveAttemptId })).toEqual(VALID_PDF);
	});

	it("forwards the captured title to the PDF pipeline", async () => {
		const { testApp, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/pdf")
			.field("title", "Captured PDF Title")
			.attach("content", VALID_PDF, "content");

		expect(response.status).toBe(201);
		expect(publishedSavePdf).toEqual([
			expect.objectContaining({
				url: "https://example.com/article.pdf",
				title: "Captured PDF Title",
			}),
		]);
	});

	it("returns 201 and dispatches to the PDF pipeline when mediaType is application/x-pdf", async () => {
		const { testApp, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/x-pdf")
			.attach("content", VALID_PDF, "content");

		expect(response.status).toBe(201);
		expect(publishedSavePdf).toHaveLength(1);
	});

	it("saves the link URL-only when mediaType says PDF but bytes lack the magic header", async () => {
		const { testApp, publishedSavePdf } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/pdf")
			.attach("content", Buffer.from("not a pdf"), "content");

		expect(response.status).toBe(201);
		expect(response.body.properties).toEqual(expect.objectContaining({
			url: "https://example.com/article.pdf",
		}));
		expect(publishedSavePdf).toHaveLength(0);
	});
});

describe("POST /queue/save-content with HTML", () => {
	function setup(): {
		testApp: TestAppHarness;
		publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][];
	} {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
		const publishSaveLinkRawHtmlCommand: PublishSaveLinkRawHtmlCommand = async (params) => {
			publishedSaveHtml.push(params);
		};

		const testApp = useApp({
			...fixture,
			events: {
				publishLinkSaved: fixture.events.publishLinkSaved,
				publishLinkQueued: fixture.events.publishLinkQueued,
				publishLinkDequeued: fixture.events.publishLinkDequeued,
				publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
				publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
				publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
				publishRecrawlLinkInitiated: fixture.events.publishRecrawlLinkInitiated,
				publishSaveAnonymousLink: fixture.events.publishSaveAnonymousLink,
				publishSaveLinkRawHtmlCommand,
				publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
				publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
				publishRemoveMyContent: fixture.events.publishRemoveMyContent,
				publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
				publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
				publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
				publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
			},
		});
		return { testApp, publishedSaveHtml };
	}

	it("returns 201 and dispatches to the HTML pipeline when mediaType is text/html", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html")
			.field("title", "Test Article")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(201);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body.properties).toEqual(expect.objectContaining({
			url: "https://example.com/article",
		}));
		expect(publishedSaveHtml).toEqual([
			expect.objectContaining({
				url: "https://example.com/article",
				title: "Test Article",
			}),
		]);
		expect(testApp.pendingHtml.readPendingHtml("https://example.com/article", { saveAttemptId: publishedSaveHtml[0].saveAttemptId })).toBe(
			"<html><body>Hello world</body></html>",
		);
	});

	it("names the mainline readlist in the confirmation when the capturing reader keeps more than one", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);
		await testApp.articleStore.createReadlistDefinition({
			userId: TEST_USER_ID,
			slug: ReadlistSlugSchema.parse("work"),
			label: "Work",
			createdAt: new Date("2026-03-04T10:00:00.000Z"),
		});

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/captured-into-all")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(201);
		expect(
			response.body.properties.messages.map(
				(message: { content: { body: string } }) => message.content.body,
			),
		).toEqual(["Article saved", "Saved to 'All'"]);
	});

	it("returns 201 and dispatches to the HTML pipeline when mediaType is text/html;charset=utf-8", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html;charset=utf-8")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(201);
		expect(publishedSaveHtml).toHaveLength(1);
	});

	it("saves the link URL-only when the mediaType is unsupported, leaving the crawl to enrich it", async () => {
		const { testApp, publishedSaveHtml } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "image/png")
			.attach("content", Buffer.from("PNG data"), "content.png");

		expect(response.status).toBe(201);
		expect(response.body.properties).toEqual(expect.objectContaining({
			url: "https://example.com/article",
		}));
		expect(publishedSaveHtml).toHaveLength(0);
	});
});

describe("POST /queue/save-content validation", () => {
	function setup(): { testApp: TestAppHarness } {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({ ...fixture });
		return { testApp };
	}

	it("returns 422 when Content-Type is not multipart/form-data", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.set("Content-Type", "application/json")
			.send({ url: "https://example.com/article" });

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
		const fallback = response.body.actions.find(
			(a: { name: string }) => a.name === "save-article",
		);
		expect(fallback).toEqual(
			expect.objectContaining({ title: "Save a link", href: "/queue" }),
		);
	});

	it("returns 422 when the content field is missing", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});

	it("returns 422 when the mediaType field is missing", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});

	it("returns 422 when the url is malformed", async () => {
		const { testApp } = setup();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "not-a-url")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
		const fallback = response.body.actions.find(
			(a: { name: string }) => a.name === "save-article",
		);
		expect(fallback).toBeDefined();
	});

	it("returns 500 when the underlying article save throws", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: Error[] = [];

		const testApp = useApp({
			...fixture,
			freshness: { refreshArticleIfStale: async () => { throw new Error("boom"); } },
			shared: {
				...fixture.shared,
				logError: (_msg, err) => { if (err) errors.push(err); },
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(500);
		expect(response.body.properties.code).toBe("save-failed");
		expect(errors).toHaveLength(1);
	});

	it("returns 500 and skips the Error coercion branch when the downstream throws a non-Error value", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errorArgs: unknown[] = [];

		const testApp = useApp({
			...fixture,
			// biome-ignore lint/suspicious/noExplicitAny: deliberately throws a non-Error to exercise the instanceof Error ? ... : undefined branch
			freshness: { refreshArticleIfStale: async () => { throw "raw string" as any; } },
			shared: {
				...fixture.shared,
				logError: (msg, err) => { errorArgs.push([msg, err]); },
			},
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(500);
		expect(response.body.properties.code).toBe("save-failed");
		expect(errorArgs).toHaveLength(1);
		expect(errorArgs[0]).toEqual([
			"Failed to save article from content",
			undefined,
		]);
	});

	it("returns 406 when an authenticated cookie session requests text/html on a Siren-only route", async () => {
		const { testApp } = setup();
		await testApp.auth.createUser({ email: "contentuser@example.com", password: "password123" });
		const agent = request.agent(testApp.server);
		await agent
			.post("/login")
			.type("form")
			.send({ email: "contentuser@example.com", password: "password123" });

		const response = await agent
			.post("/queue/save-content")
			.set("Accept", "text/html")
			.field("url", "https://example.com/article")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(406);
	});
});

describe("Collection-Siren advertises save-content action", () => {
	it("advertises save-content alongside save-article", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({
			...fixture,
		});
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		expect(response.status).toBe(200);
		const actionNames: string[] = response.body.actions.map((a: { name: string }) => a.name);
		expect(actionNames).toEqual([
			"save-article",
			"save-articles",
			"save-content",
			"stage-upload",
			"search",
			"lookup-article",
			"find-articles",
			"create-session",
			"create-browser-handoff",
			"report-age-range",
			"create-readlist",
		]);

		const saveContentAction = response.body.actions.find((a: { name: string }) => a.name === "save-content");
		expect(saveContentAction).toEqual(expect.objectContaining({
			href: "/queue/save-content",
			method: "POST",
			type: "multipart/form-data",
		}));
		const fieldNames: string[] = saveContentAction.fields.map((f: { name: string }) => f.name);
		expect(fieldNames).toEqual(["url", "content", "mediaType", "title", "size", "captureTrigger", "pickGesture"]);
	});

	it("declares the byte ceiling on save-content's content field", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({ ...fixture });
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const saveContent = response.body.actions.find((a: { name: string }) => a.name === "save-content");
		const contentField = saveContent.fields.find((f: { name: string }) => f.name === "content");
		expect(contentField.maxBytes).toBe(MAX_UPLOAD_CONTENT_BYTES);
	});

	it("declares the page and byte ceilings on save-articles' fields", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({ ...fixture });
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.get("/queue")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);

		const saveArticles = response.body.actions.find((a: { name: string }) => a.name === "save-articles");
		const manifestField = saveArticles.fields.find((f: { name: string }) => f.name === "manifest");
		const contentField = saveArticles.fields.find((f: { name: string }) => f.name === "content");
		expect(manifestField.maxItems).toBe(MAX_PAGES_PER_BULK_SAVE);
		expect(contentField.maxBytes).toBe(MAX_BULK_PAGE_CONTENT_BYTES);
	});
});

describe("POST /queue/save-content over the request limit", () => {
	it("refuses with content-too-large and advertises the save-article fallback", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({ ...fixture });
		const accessToken = await createAccessToken(testApp);
		const oversize = Buffer.concat([
			Buffer.from("%PDF-1.4"),
			Buffer.alloc(MAX_UPLOAD_REQUEST_BYTES, 0x20),
		]);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/pdf")
			.attach("content", oversize, "content");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("content-too-large");
		expect(response.body.actions).toEqual([
			expect.objectContaining({ name: "save-article", method: "POST" }),
		]);
	});

	it("accepts a capture at the advertised content budget", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const testApp = useApp({ ...fixture });
		const accessToken = await createAccessToken(testApp);
		const atBudget = Buffer.concat([
			Buffer.from("%PDF-1.4"),
			Buffer.alloc(MAX_UPLOAD_CONTENT_BYTES - 8, 0x20),
		]);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/article.pdf")
			.field("mediaType", "application/pdf")
			.attach("content", atBudget, "content");

		expect(response.status).toBe(201);
	});
});


describe("POST /queue/save-content upload-slot flow", () => {
	function setupUpload(): {
		testApp: TestAppHarness;
		publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][];
		publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][];
	} {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][] = [];
		const publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
		const testApp = useApp({
			...fixture,
			events: {
				...fixture.events,
				publishSaveLinkRawPdfCommand: async (params) => { publishedSavePdf.push(params); },
				publishSaveLinkRawHtmlCommand: async (params) => { publishedSaveHtml.push(params); },
			},
		});
		return { testApp, publishedSavePdf, publishedSaveHtml };
	}

	const PDF_URL = "https://example.com/big.pdf";

	it("grants an upload slot for a large PDF, advertising the presigned PUT and completion actions", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("title", "Big Doc")
			.field("size", String(50 * 1024 * 1024));

		expect(response.status).toBe(200);
		expect(response.body.class).toEqual(["upload-slot"]);
		expect(typeof response.body.properties.expiresAt).toBe("string");
		const actionNames: string[] = response.body.actions.map((a: { name: string }) => a.name);
		expect(actionNames).toEqual(["upload-content", "save-uploaded-content"]);
		const upload = response.body.actions.find((a: { name: string }) => a.name === "upload-content");
		expect(upload).toEqual(expect.objectContaining({ method: "PUT", type: "application/pdf" }));
		expect(typeof upload.href).toBe("string");
		const complete = response.body.actions.find((a: { name: string }) => a.name === "save-uploaded-content");
		expect(complete).toEqual(expect.objectContaining({ href: "/queue/save-content", method: "POST" }));
		const byName = Object.fromEntries(complete.fields.map((f: { name: string; value?: string }) => [f.name, f.value]));
		expect(byName).toEqual({ url: PDF_URL, mediaType: "application/pdf", title: "Big Doc", uploaded: "true", saveAttemptId: expect.any(String) });
	});

	it("refuses a slot when the declared size exceeds the PDF ceiling", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("size", String(MAX_PDF_BYTES.bytes + 1));

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("content-too-large");
		expect(response.body.actions).toEqual([expect.objectContaining({ name: "save-article" })]);
	});

	it("refuses a slot for an unsupported media type", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "image/png")
			.field("size", "1000");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("unsupported-media-type");
	});

	it("refuses a slot for an unsaveable URL", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "chrome://settings")
			.field("mediaType", "application/pdf")
			.field("size", "1000");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});

	it("refuses a slot request missing the mediaType", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("size", "1000");

		expect(response.status).toBe(422);
		expect(response.body.properties.message).toContain("mediaType");
	});

	it("completes a PDF upload, forwarding the title and publishing the raw-pdf command", async () => {
		const { testApp, publishedSavePdf } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url: PDF_URL, mediaType: "application/pdf", bytes: VALID_PDF });

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("title", "Big Doc")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(201);
		expect(response.body.properties).toEqual(expect.objectContaining({ url: PDF_URL }));
		expect(publishedSavePdf).toEqual([expect.objectContaining({ url: PDF_URL, title: "Big Doc" })]);
	});

	it("completes an HTML upload, publishing the raw-html command", async () => {
		const { testApp, publishedSaveHtml } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/big.html";
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url, mediaType: "text/html", bytes: VALID_HTML });

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", url)
			.field("mediaType", "text/html")
			.field("title", "Big Page")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(201);
		expect(publishedSaveHtml).toEqual([expect.objectContaining({ url, title: "Big Page" })]);
	});

	it("refuses completion when no upload was staged", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("upload-not-found");
	});

	it("refuses completion when the staged bytes are not a PDF", async () => {
		const { testApp, publishedSavePdf } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url: PDF_URL, mediaType: "application/pdf", bytes: Buffer.from("not a pdf at all") });

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("not-a-pdf");
		expect(publishedSavePdf).toHaveLength(0);
	});

	it("refuses completion when the staged object is stale", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT,
			url: PDF_URL,
			mediaType: "application/pdf",
			bytes: VALID_PDF,
			stagedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
		});

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("upload-not-found");
	});

	it("refuses completion when the staged object exceeds the ceiling", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/huge.html";
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT,
			url,
			mediaType: "text/html",
			bytes: Buffer.alloc(MAX_HTML_BYTES.bytes + 1, 0x61),
		});

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", url)
			.field("mediaType", "text/html")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("content-too-large");
	});

	it("refuses a request that is neither a direct save, a slot request, nor a completion", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});

	it("treats uploaded=false and a non-positive size as an invalid request", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("uploaded", "false")
			.field("size", "0");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});

	it("saves an upload as a tapped capture even when the slot request said captureTrigger=automatic", async () => {
		const { testApp, publishedSaveHtml } = setupUpload();
		const accessToken = await createAccessToken(testApp);
		const htmlUrl = "https://example.com/big.html";
		const slot = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", htmlUrl)
			.field("mediaType", "text/html")
			.field("captureTrigger", "automatic")
			.field("size", String(64 * 1024));
		const complete = slot.body.actions.find((a: { name: string }) => a.name === "save-uploaded-content");
		assert(complete, "a slot must advertise save-uploaded-content");
		const values: [string, string][] = complete.fields
			.filter((f: { value?: string }) => typeof f.value === "string")
			.map((f: { name: string; value: string }) => [f.name, f.value]);
		const saveAttemptId = Object.fromEntries(values).saveAttemptId;
		await testApp.pendingUpload.stageUploaded({ saveAttemptId, url: htmlUrl, mediaType: "text/html", bytes: VALID_HTML });

		const submit = request(testApp.server)
			.post(complete.href)
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`);
		for (const [name, value] of values) submit.field(name, value);
		const response = await submit;

		expect(slot.status).toBe(200);
		expect(values.map(([name]) => name)).not.toContain("captureTrigger");
		expect(response.status).toBe(201);
		expect(publishedSaveHtml).toEqual([expect.objectContaining({ url: htmlUrl, captureTrigger: "manual" })]);
	});

	it("refuses a slot request whose captureTrigger is neither automatic nor manual", async () => {
		const { testApp } = setupUpload();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", PDF_URL)
			.field("mediaType", "application/pdf")
			.field("captureTrigger", "background")
			.field("size", String(50 * 1024 * 1024));

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
	});
});

describe("POST /queue/save-content for a host that can never hold an article", () => {
	const GATED_URL = "https://mail.google.com/mail/u/0/";

	function setupGated(): {
		testApp: TestAppHarness;
		publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][];
		publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][];
	} {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const publishedSavePdf: Parameters<PublishSaveLinkRawPdfCommand>[0][] = [];
		const publishedSaveHtml: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
		const testApp = useApp({
			...fixture,
			events: {
				...fixture.events,
				publishSaveLinkRawPdfCommand: async (params) => { publishedSavePdf.push(params); },
				publishSaveLinkRawHtmlCommand: async (params) => { publishedSaveHtml.push(params); },
			},
		});
		return { testApp, publishedSavePdf, publishedSaveHtml };
	}

	it("saves the bookmark URL-only and stages none of the inline capture", async () => {
		const { testApp, publishedSaveHtml } = setupGated();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", GATED_URL)
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content");

		expect(response.status).toBe(201);
		expect(publishedSaveHtml).toEqual([]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((article) => article.url)).toEqual([GATED_URL]);
	});

	it("refuses an upload slot, telling the client to fall back to a plain save", async () => {
		const { testApp } = setupGated();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", GATED_URL)
			.field("mediaType", "text/html")
			.field("size", "1000");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("capture-not-allowed");
		expect(response.body.properties.message).toBe(
			"This link isn't an article, so the page capture wasn't kept",
		);
		expect(response.body.actions).toEqual([expect.objectContaining({ name: "save-article" })]);
	});

	it("refuses the completion of an upload the client claims to have made", async () => {
		const { testApp, publishedSaveHtml } = setupGated();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", GATED_URL)
			.field("mediaType", "text/html")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("capture-not-allowed");
		expect(publishedSaveHtml).toEqual([]);
	});

	it("stages nothing for a gated page inside a bulk save, saving it URL-only alongside the rest", async () => {
		const { testApp, publishedSaveHtml } = setupGated();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-articles")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field(
				"manifest",
				JSON.stringify([
					{ url: GATED_URL, title: "Inbox", mediaType: "text/html" },
					{ url: "https://example.com/real-post", title: "Real post", mediaType: "text/html" },
				]),
			)
			.attach("content-0", VALID_HTML, "content-0")
			.attach("content-1", VALID_HTML, "content-1");

		expect(response.status).toBe(200);
		expect(publishedSaveHtml.map((published) => published.url)).toEqual([
			"https://example.com/real-post",
		]);
		const stored = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
		expect(stored.articles.map((article) => article.url).sort()).toEqual([
			"https://example.com/real-post",
			GATED_URL,
		]);
	});
});

describe("POST /queue/save-content of an archive capture", () => {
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
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", WAYBACK)
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content");

		expect(response.status).toBe(201);
		expect(publishedSaveHtml.map((params) => params.url)).toEqual([ORIGINAL]);
		expect(await testApp.articleStore.findArticleByUrl(ORIGINAL)).not.toBeNull();
		expect(await testApp.articleStore.findArticleByUrl(WAYBACK)).toBeNull();
	});
});


it.each([false, true])("accepts a wrapper upload and uses the same staged bytes when it resolves during upload: %s", async (resolveDuringUpload) => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const url = "https://archive.ph/abc";
	const destination = "https://example.com/article";
	const events: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } } });
	const token = await createAccessToken(testApp);
	const submit = () => request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`)
		.field("url", url).field("mediaType", "text/html");
	const slot = await submit().field("size", String(VALID_HTML.length));
	expect(slot.status).toBe(200);
	const complete = slot.body.actions.find((action: { name: string }) => action.name === "save-uploaded-content");
	const saveAttemptId = complete.fields.find((field: { name: string }) => field.name === "saveAttemptId").value;
	expect((await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID })).articles).toEqual([]);
	await testApp.pendingUpload.stageUploaded({ saveAttemptId, url, mediaType: "text/html", bytes: VALID_HTML });
	if (resolveDuringUpload) await fixture.articleStore.claimAlias({ aliasUrl: url, targetOriginalUrl: destination, sourceBinding: { contentSourceUrl: url, sourceOriginalUrl: destination }, now: new Date() });

	const response = await submit().field("uploaded", "true").field("saveAttemptId", saveAttemptId);

	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe(resolveDuringUpload ? destination : url);
	expect(fixture.wrapperTarget.calls).toEqual([]);
	if (resolveDuringUpload) {
		expect(events).toEqual([expect.objectContaining({ url: destination, pendingUrl: url, sourceUrl: url, saveAttemptId })]);
		expect(fixture.submitLink.submitLinks).toEqual([]);
	} else {
		expect(events).toEqual([]);
		expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({
			url,
			saveAttemptId,
			pendingCapture: expect.objectContaining({ mediaType: "text/html", captureTrigger: "manual" }),
		})]);
	}
	expect(await fixture.articleStore.findArticleByUrl(url)).toBeNull();
});

it("grants an upload slot for an unknown archive short link under its own link", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	fixture.wrapperTarget.targets.set("https://archive.ph/abc", "https://example.com/not-yet-verified");
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", "https://archive.ph/abc").field("mediaType", "text/html").field("size", "100");
	expect(response.status).toBe(200);
	expect(response.body.class).toEqual(["upload-slot"]);
	const complete = response.body.actions.find((action: { name: string }) => action.name === "save-uploaded-content");
	expect(complete.fields).toContainEqual(expect.objectContaining({ name: "url", value: "https://archive.ph/abc" }));
	expect(fixture.wrapperTarget.calls).toEqual([]);
});

it("refuses a missing upload before attempting to resolve an unknown archive link", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	fixture.wrapperTarget.targets.set("https://archive.ph/abc", "https://example.com/not-yet-verified");
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", "https://archive.ph/abc").field("mediaType", "text/html").field("uploaded", "true").field("saveAttemptId", UPLOAD_ATTEMPT);
	expect(response.status).toBe(422);
	expect(response.body.properties.code).toBe("upload-not-found");
	expect(fixture.wrapperTarget.calls).toEqual([]);
});

it("stages an archive capture on its stored destination without calling the resolver", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const source = "https://archive.ph/abc";
	const destination = "https://example.com/story";
	await fixture.articleStore.claimAlias({ aliasUrl: source, targetOriginalUrl: destination, sourceBinding: { contentSourceUrl: source, sourceOriginalUrl: destination }, now: new Date() });
	const events: unknown[] = [];
	const staged: unknown[] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } }, pendingHtml: { ...fixture.pendingHtml, putPendingHtml: async (input) => { staged.push(input); } } });
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", "https://archive.ph/abc").field("mediaType", "text/html").attach("content", VALID_HTML, "page.html");
	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe(destination);
	expect(fixture.wrapperTarget.calls).toEqual([]);
	expect(staged).toEqual([expect.objectContaining({ url: destination })]);
	expect(events).toEqual([expect.objectContaining({ url: destination, sourceUrl: source, sourceOriginalUrl: destination })]);
	expect(fixture.submitLink.submitLinks).toEqual([]);
	expect((await fixture.articleStore.findArticleByUrl(destination))?.metadata.siteName).toBe("example.com");
});

it("saves a wrapper and keeps its captured bytes for resolution", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const events: unknown[] = [];
	const staged: unknown[] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } }, pendingHtml: { ...fixture.pendingHtml, putPendingHtml: async (input) => { staged.push(input); } } });
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", "https://archive.ph/abc").field("mediaType", "text/html").attach("content", VALID_HTML, "page.html");
	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe("https://archive.ph/abc");
	expect(response.headers.location).toEqual(expect.any(String));
	const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
	expect(articles.map((article) => article.url)).toEqual(["https://archive.ph/abc"]);
	expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({ url: "https://archive.ph/abc", readlist: "default", saveTrigger: "manual", saveAttemptId: expect.any(String) })]);
	expect(events).toEqual([]);
	expect(staged).toEqual([expect.objectContaining({ url: "https://archive.ph/abc", saveAttemptId: fixture.submitLink.submitLinks[0].saveAttemptId, html: VALID_HTML.toString("utf8") })]);
	expect(fixture.submitLink.submitLinks[0]).toMatchObject({ pendingCapture: { captureTrigger: "manual", mediaType: "text/html" } });
	expect(await fixture.articleStore.findArticleByUrl("https://archive.ph/abc")).toBeNull();
});

it("tells the background submit that nobody picked an automatic capture of an unresolved wrapper", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", "https://archive.ph/abc").field("mediaType", "text/html").field("captureTrigger", "automatic").attach("content", VALID_HTML, "page.html");
	expect(response.status).toBe(201);
	expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({ url: "https://archive.ph/abc", saveTrigger: "automatic" })]);
});

it("returns the saved article and its location for a URL-only unresolved wrapper", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).send({ url: "https://archive.ph/abc" });
	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe("https://archive.ph/abc");
	expect(response.headers.location).toEqual(expect.any(String));
	const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
	expect(articles.map((article) => article.url)).toEqual(["https://archive.ph/abc"]);
	expect(fixture.submitLink.submitLinks).toEqual([expect.objectContaining({ url: "https://archive.ph/abc", readlist: "default", saveTrigger: "manual", saveAttemptId: expect.any(String) })]);
	expect(await fixture.articleStore.findArticleByUrl("https://archive.ph/abc")).toBeNull();
	expect(testApp.analytics.events.filter((event) => event.event === "view_save_intent")).toEqual([expect.objectContaining({ path: "/queue", outcome: "saved" })]);
});

it("files an unresolved link in All and the requested readlist before returning its location", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const work = ReadlistSlugSchema.parse("work");
	await testApp.articleStore.createReadlistDefinition({ userId: TEST_USER_ID, slug: work, label: "Work", createdAt: new Date() });
	const url = "https://archive.ph/abc";

	const response = await request(testApp.server).post("/queue").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`)
		.send({ url, readlists: ["/queue?readlist=work"] });

	expect(response.status).toBe(201);
	const all = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
	const named = await testApp.articleStore.findReadlistArticles({ userId: TEST_USER_ID, readlist: work });
	expect(all.articles.map((article) => article.url)).toEqual([url]);
	expect(named.articles.map((article) => article.url)).toEqual([url]);
	expect(response.headers.location).toContain(all.articles[0].id.value);
	expect(fixture.submitLink.submitLinks).toHaveLength(1);
});

it("uses a known archive destination for a URL-only save without calling the resolver", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const source = "https://archive.ph/abc";
	const destination = "https://example.com/story";
	await fixture.articleStore.claimAlias({ aliasUrl: source, targetOriginalUrl: destination, sourceBinding: { contentSourceUrl: source, sourceOriginalUrl: destination }, now: new Date() });
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).send({ url: "https://archive.ph/abc" });
	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe(destination);
	expect(fixture.wrapperTarget.calls).toEqual([]);
	expect(fixture.submitLink.submitLinks).toEqual([]);
	expect((await fixture.articleStore.findArticleByUrl(destination))?.metadata.siteName).toBe("example.com");
	expect(testApp.analytics.events.filter((event) => event.event === "view_save_intent")).toEqual([expect.objectContaining({ path: "/queue", outcome: "saved" })]);
});

it("saves a URL-only wrapper under its previously verified original", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const tracker = "https://javascriptweekly.com/link/100000/rss";
	const publisher = "https://sqlite.org/lang_with.html";
	await fixture.articleStore.claimAlias({ aliasUrl: tracker, targetOriginalUrl: publisher, sourceBinding: { contentSourceUrl: tracker, sourceOriginalUrl: publisher }, now: new Date() });
	const testApp = useApp(fixture);
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).send({ url: tracker });
	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe(publisher);
	expect(fixture.submitLink.submitLinks).toEqual([]);
	expect(await fixture.articleStore.findArticleByUrl(tracker)).toBeNull();
	expect(fixture.wrapperTarget.calls).toEqual([]);
});

it("stages an inline capture under a previously verified original", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const tracker = "https://javascriptweekly.com/link/100000/rss";
	const publisher = "https://sqlite.org/lang_with.html";
	await fixture.articleStore.claimAlias({ aliasUrl: tracker, targetOriginalUrl: publisher, sourceBinding: { contentSourceUrl: tracker, sourceOriginalUrl: publisher }, now: new Date() });
	const events: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } } });
	const token = await createAccessToken(testApp);
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", tracker).field("mediaType", "text/html").attach("content", VALID_HTML, "page.html");
	expect(response.status).toBe(201);
	expect(events.map((event) => event.url)).toEqual([publisher]);
	expect(fixture.submitLink.submitLinks).toEqual([]);
	expect(await fixture.articleStore.findArticleByUrl(tracker)).toBeNull();
	expect(fixture.wrapperTarget.calls).toEqual([]);
	expect((await fixture.articleStore.findArticleByUrl(publisher))?.metadata.siteName).toBe("sqlite.org");
});

it("preserves independent staged captures and publishes only after their article exists", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const events: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { expect((await fixture.articleStore.findArticleByUrl(event.url))?.metadata.siteName).toBe("example.com"); events.push(event); } } });
	const token = await createAccessToken(testApp);
	const url = "https://example.com/immutable";
	for (const text of ["first capture", "second capture"]) {
		const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", url).field("mediaType", "text/html").attach("content", Buffer.from(text), "page.html");
		expect(response.status).toBe(201);
	}
	expect(events[0].saveAttemptId).not.toBe(events[1].saveAttemptId);
	expect(events.map((event) => fixture.pendingHtml.readPendingHtml(url, { saveAttemptId: event.saveAttemptId }))).toEqual(["first capture", "second capture"]);
	expect(events).toEqual([expect.objectContaining({ sourceUrl: url, sourceOriginalUrl: url }), expect.objectContaining({ sourceUrl: url, sourceOriginalUrl: url })]);
});

it.each(["inline", "completion"])("records the article a Readplace reader tab wraps as the %s capture's source", async (mode) => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const article = "https://example.com/post";
	const events: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
	const testApp = useApp({ ...fixture, events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } } });
	const token = await createAccessToken(testApp);
	const submit = request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`).field("url", `${TEST_APP_ORIGIN}/view/example.com/post`).field("mediaType", "text/html");
	if (mode === "inline") submit.attach("content", VALID_HTML, "page.html");
	if (mode === "completion") {
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url: article, mediaType: "text/html", bytes: VALID_HTML });
		submit.field("uploaded", "true").field("saveAttemptId", UPLOAD_ATTEMPT);
	}
	const response = await submit;
	expect(response.status).toBe(201);
	expect(events).toEqual([expect.objectContaining({ url: article, sourceUrl: article, sourceOriginalUrl: article })]);
});

describe("POST /queue/save-content capture trigger", () => {
	function setupTrigger(): {
		testApp: TestAppHarness;
		events: Parameters<PublishSaveLinkRawHtmlCommand>[0][];
		staged: unknown[];
	} {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const events: Parameters<PublishSaveLinkRawHtmlCommand>[0][] = [];
		const staged: unknown[] = [];
		const testApp = useApp({
			...fixture,
			events: { ...fixture.events, publishSaveLinkRawHtmlCommand: async (event) => { events.push(event); } },
			pendingHtml: { ...fixture.pendingHtml, putPendingHtml: async (input) => { staged.push(input); } },
		});
		return { testApp, events, staged };
	}

	it("forwards an automatic capture's trigger to the raw-html command", async () => {
		const { testApp, events } = setupTrigger();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/rescued")
			.field("mediaType", "text/html")
			.field("title", "Rescued")
			.field("captureTrigger", "automatic")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(201);
		expect(events).toEqual([expect.objectContaining({ url: "https://example.com/rescued", captureTrigger: "automatic" })]);
	});

	it("treats a capture without a trigger as a tap", async () => {
		const { testApp, events } = setupTrigger();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/tapped")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(201);
		expect(events).toEqual([expect.objectContaining({ url: "https://example.com/tapped", captureTrigger: "manual" })]);
	});

	it("forwards the trigger on an upload-slot completion", async () => {
		const { testApp, events } = setupTrigger();
		const accessToken = await createAccessToken(testApp);
		const url = "https://example.com/big-rescue.html";
		await testApp.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url, mediaType: "text/html", bytes: VALID_HTML });

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", url)
			.field("mediaType", "text/html")
			.field("captureTrigger", "automatic")
			.field("saveAttemptId", UPLOAD_ATTEMPT)
			.field("uploaded", "true");

		expect(response.status).toBe(201);
		expect(events).toEqual([expect.objectContaining({ url, captureTrigger: "automatic" })]);
	});

	it("refuses a malformed captureTrigger part", async () => {
		const { testApp, events, staged } = setupTrigger();
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://example.com/rescued")
			.field("mediaType", "text/html")
			.field("captureTrigger", "later")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(422);
		expect(response.body.properties.code).toBe("invalid-save-content");
		expect(response.body.properties.message).toBe("captureTrigger must be automatic or manual");
		expect(events).toEqual([]);
		expect(staged).toEqual([]);
	});
});

describe("POST /queue/save-content for a private item identity", () => {
	it("refuses with the private_item message and publishes nothing", async () => {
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
		const accessToken = await createAccessToken(testApp);

		const response = await request(testApp.server)
			.post("/queue/save-content")
			.set("Accept", SIREN_MEDIA_TYPE)
			.set("Authorization", `Bearer ${accessToken}`)
			.field("url", "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef")
			.field("mediaType", "text/html")
			.attach("content", VALID_HTML, "content.html");

		expect(response.status).toBe(422);
		expect(response.body.properties.message).toBe("Private upload links can't be saved");
		expect(fixture.submitLink.submitLinks).toEqual([]);
		expect(publishedSaveHtml).toEqual([]);
		expect(publishedSavePdf).toEqual([]);
	});
});

it.each([
	{ stage: "staging", error: new Error("storage unavailable") },
	{ stage: "staging", error: "storage unavailable" },
	{ stage: "dispatch", error: new Error("bus unavailable") },
	{ stage: "dispatch", error: "bus unavailable" },
])("returns the saved URL when capture $stage fails with $error", async ({ stage, error }) => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const failure = async () => { throw error; };
	const testApp = useApp({
		...fixture,
		pendingHtml: { ...fixture.pendingHtml, putPendingHtml: stage === "staging" ? failure : fixture.pendingHtml.putPendingHtml },
		events: { ...fixture.events, publishSaveLinkRawHtmlCommand: failure },
	});
	const token = await createAccessToken(testApp);
	const url = "https://example.com/post";
	const response = await request(testApp.server).post("/queue/save-content").set("Accept", SIREN_MEDIA_TYPE).set("Authorization", `Bearer ${token}`)
		.field("url", url).field("mediaType", "text/html").attach("content", VALID_HTML, "page.html");

	expect(response.status).toBe(201);
	expect(response.body.properties.url).toBe(url);
	const { articles } = await testApp.articleStore.findArticlesByUser({ userId: TEST_USER_ID });
	expect(articles.map((article) => article.url)).toEqual([url]);
});
