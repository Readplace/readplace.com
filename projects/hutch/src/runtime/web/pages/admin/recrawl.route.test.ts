import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { JSDOM } from "jsdom";
import request from "supertest";
import { FEED_LINKS_OPENING_TAG } from "@packages/crawl-article";
import { ANONYMOUS_VIEWER, MinutesSchema } from "@packages/domain/article";
import { mintPrivateItemUrl, UploadIdSchema } from "@packages/media-contracts";
import type { UserId } from "@packages/domain/user";
import type { ParseArticleResult } from "@packages/article-parser";
import type { ParseArticle } from "@packages/web-test-harness";
import { signInPassingAdminChallenge, useTestServer, type TestAppHarness } from "../../../test-app";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "../../shared/article-body/reader-slot/section-pages";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	createFakeSummaryProvider,
} from "@packages/test-fixtures";

const ADMIN_EMAIL = "ops@readplace.com";
const ADMIN_PASSWORD = "password123";
const ADMIN_TOTP_SECRET = Buffer.alloc(20, 7);
const OTHER_EMAIL = "other@readplace.com";
const OTHER_PASSWORD = "password456";
const ARTICLE_URL = "https://example.com/post";
const ENCODED = encodeURIComponent(ARTICLE_URL);

function buildParseResult(): ParseArticleResult {
	return {
		ok: true, coverage: [],
		article: {
			title: "Hello World",
			siteName: "example.com",
			excerpt: "A lovely article.",
			wordCount: 500,
			content: "<p>Body copy.</p>",
			imageUrl: "https://cdn.example.com/hero.jpg",
		},
	};
}

interface RecrawlHarness {
	server: Server;
	auth: TestAppHarness["auth"];
	articleStore: TestAppHarness["articleStore"];
	articleCrawl: TestAppHarness["articleCrawl"];
	wrapperTarget: TestAppHarness["wrapperTarget"];
	summary: ReturnType<typeof createFakeSummaryProvider>;
	recrawlPublishedCalls: { url: string }[];
	recrawlAttemptIds: string[];
	publishedQueueEntryCreated: { url: string; userId: UserId }[];
	signInAsAdmin: () => ReturnType<typeof signInPassingAdminChallenge>;
}

const useApp = useTestServer();
const ADOPTED_TERMINAL_URL = "https://destination.example/article";
const useAppWithAliasFold = useTestServer({
	resolveCanonicalIdentity: async (url) => (url === ADOPTED_TERMINAL_URL ? ARTICLE_URL : url),
});

function buildHarness(
	options: { adminEmails: readonly string[] },
	mountApp: typeof useApp = useApp,
): RecrawlHarness {
	const parseArticle: ParseArticle = async () => buildParseResult();
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	// Locally-constructed summary so the harness carries the test-only
	// `markSummaryReady` helper alongside the production-shaped bundle.
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });

	const recrawlPublishedCalls: { url: string }[] = [];
	const recrawlAttemptIds: string[] = [];
	const publishRecrawlLinkInitiated = async (params: { url: string; saveAttemptId: string }) => {
		recrawlPublishedCalls.push({ url: params.url });
		recrawlAttemptIds.push(params.saveAttemptId);
	};

	const harness = mountApp({
		...fixture,
		parser:{
	parseArticle: parseArticle,
	crawlArticle: fixture.parser.crawlArticle,
	},
		events: {
			publishLinkSaved: fixture.events.publishLinkSaved,
			publishLinkQueued: fixture.events.publishLinkQueued,
			publishLinkDequeued: fixture.events.publishLinkDequeued,
			publishQueueEntryCreated: fixture.events.publishQueueEntryCreated,
			publishComputeRelatedPastReads: fixture.events.publishComputeRelatedPastReads,
			publishComputeRelatedPasses: fixture.events.publishComputeRelatedPasses,
			publishRecrawlLinkInitiated: publishRecrawlLinkInitiated,
			publishSaveAnonymousLink: fixture.events.publishSaveAnonymousLink,
			publishSaveLinkRawHtmlCommand: fixture.events.publishSaveLinkRawHtmlCommand,
			publishSaveLinkRawPdfCommand: fixture.events.publishSaveLinkRawPdfCommand,
			publishStaleCheckRequested: fixture.events.publishStaleCheckRequested,
			publishRemoveMyContent: fixture.events.publishRemoveMyContent,
			publishUpdateFetchTimestamp: fixture.events.publishUpdateFetchTimestamp,
			publishExportUserDataCommand: fixture.events.publishExportUserDataCommand,
			publishDeleteAccountCommand: fixture.events.publishDeleteAccountCommand,
					publishCancelSubscriptionCommand: fixture.events.publishCancelSubscriptionCommand,
		},
		summary,
		admin: {
			...fixture.admin,
			adminEmails: options.adminEmails,
			totpSecrets: new Map([[ADMIN_EMAIL, ADMIN_TOTP_SECRET]]),
		},
	});

	return {
		server: harness.server,
		auth: harness.auth,
		articleStore: harness.articleStore,
		articleCrawl: harness.articleCrawl,
		wrapperTarget: harness.wrapperTarget,
		summary,
		recrawlPublishedCalls,
		recrawlAttemptIds,
		publishedQueueEntryCreated: fixture.publishedQueueEntryCreated,
		signInAsAdmin: () =>
			signInPassingAdminChallenge({
				server: harness.server,
				email: ADMIN_EMAIL,
				password: ADMIN_PASSWORD,
				secret: ADMIN_TOTP_SECRET,
				atMs: fixture.shared.now().getTime(),
			}),
	};
}

async function loginAs(
	server: Server,
	email: string,
	password: string,
) {
	const agent = request.agent(server);
	await agent.post("/login").type("form").send({ email, password });
	return agent;
}

describe("Admin recrawl routes", () => {
	describe("authorization", () => {
		it("redirects unauthenticated visitors to /login (303)", async () => {
			const { server } = buildHarness({ adminEmails: [ADMIN_EMAIL] });

			const response = await request(server).get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/login");
		});

		it("returns 403 when the logged-in user's email is not in the allowlist", async () => {
			const { server, auth } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: OTHER_EMAIL, password: OTHER_PASSWORD });
			const agent = await loginAs(server, OTHER_EMAIL, OTHER_PASSWORD);

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(403);
			expect(response.text).toContain("Admin access required");
		});

		it("returns 403 when the allowlist is empty (fail-closed)", async () => {
			const { server, auth } = buildHarness({ adminEmails: [] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await loginAs(server, ADMIN_EMAIL, ADMIN_PASSWORD);

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(403);
		});
	});

	describe("GET /admin/recrawl (landing)", () => {
		it("renders the landing form for an admin with no ?url query", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.get("/admin/recrawl");

			expect(response.status).toBe(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector("[data-test-admin-recrawl-form]");
			assert(form);
			expect(form.getAttribute("action")).toBe("/admin/recrawl");
			expect(form.getAttribute("method")).toBe("GET");
			const input = doc.querySelector("[data-test-admin-recrawl-input]");
			assert(input);
			expect(input.getAttribute("name")).toBe("url");
			expect(input.getAttribute("type")).toBe("url");
			expect(input.classList.contains("form-input")).toBe(true);
			const label = doc.querySelector(`label[for="${input.id}"]`);
			assert(label);
			expect(label.classList.contains("form-field__label")).toBe(true);
		});

		it("renders the recrawl page in place for a submitted ?url — redirecting into the path form would collapse an embedded scheme back out of the address", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			assert(doc.querySelector("[data-test-admin-recrawl]"));
		});

		it("submits the landing form as a tracked click that still renders the recrawl page", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			const agent = await harness.signInAsAdmin();
			const landing = new JSDOM((await agent.get("/admin/recrawl")).text).window.document;
			const form = landing.querySelector("[data-test-admin-recrawl-form]");
			assert(form);
			const hidden = Array.from(form.querySelectorAll('input[type="hidden"]'), (input) => [
				input.getAttribute("name") ?? "",
				input.getAttribute("value") ?? "",
			]);
			expect(hidden).toEqual([
				["utm_source", "admin-recrawl"],
				["utm_medium", "internal"],
				["utm_content", "recrawl"],
			]);
			const query = new URLSearchParams([...hidden, ["url", ARTICLE_URL]]);

			const response = await agent.get(`/admin/recrawl?${query.toString()}`);

			expect(response.status).toBe(200);
			assert(new JSDOM(response.text).window.document.querySelector("[data-test-admin-recrawl]"));
		});

		it("returns 404 when the submitted ?url is not a valid URL", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.get("/admin/recrawl?url=not-a-url");

			expect(response.status).toBe(404);
		});
	});

	describe("GET /admin/recrawl?url=", () => {
		it("returns 404 when the URL is not already in the articles DB", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(404);
		});

		it("renders the Tier 0 badge when the row's contentSourceTier is tier-0 (extension capture)", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.setContentSourceTier({ url: ARTICLE_URL, tier: "tier-0" });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const badge = doc.querySelector("[data-test-tier-badge]");
			expect(badge?.getAttribute("data-test-tier-badge")).toBe("tier-0");
			expect(badge?.textContent).toContain("Tier 0");
			expect(badge?.textContent).toContain("extension capture");
		});

		it("points the Original link at the adopted redirect destination", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.setDisplayUrl({
				url: ARTICLE_URL,
				displayUrl: "https://destination.example/article",
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe(
				"https://destination.example/article",
			);
		});

		it("keeps the Original link on the saved URL when no redirect was ever resolved", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe(
				ARTICLE_URL,
			);
		});

		it("reads the header facts the public /view reads: no saved time or provenance for an article no admin saved", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			expect(
				Array.from(doc.querySelectorAll("[data-test-reader-fact]"), (fact) => fact.getAttribute("data-test-reader-fact")),
			).toEqual(["site", "read-time", "original"]);
		});

		it("shows the article's publish date with the public facts", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0, publishedOn: "2025-10-08" },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			expect(
				Array.from(doc.querySelectorAll("[data-test-reader-fact]"), (fact) => [
					fact.getAttribute("data-test-reader-fact"),
					fact.textContent?.trim(),
				]),
			).toEqual([
				["site", "example.com"],
				["published", "Published Oct 8, 2025"],
				["read-time", ""],
				["original", "Original article"],
			]);
		});

		it("renders the Tier 1 badge when contentSourceTier is tier-1 (HTTP crawl)", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.setContentSourceTier({ url: ARTICLE_URL, tier: "tier-1" });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			const badge = doc.querySelector("[data-test-tier-badge]");
			expect(badge?.getAttribute("data-test-tier-badge")).toBe("tier-1");
			expect(badge?.textContent).toContain("Tier 1");
			expect(badge?.textContent).toContain("HTTP crawl");
		});

		it("renders the Tier 2 badge when an archive capture won the content judgement", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.setContentSourceTier({ url: ARTICLE_URL, tier: "tier-2" });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			const badge = doc.querySelector("[data-test-tier-badge]");
			expect(badge?.getAttribute("data-test-tier-badge")).toBe("tier-2");
			expect(badge?.textContent).toContain("archive capture");
		});

		it("renders the legacy badge when contentSourceTier is unset (rows written before the selector existed)", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();
			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			const doc = new JSDOM(response.text).window.document;
			const badge = doc.querySelector("[data-test-tier-badge]");
			expect(badge?.getAttribute("data-test-tier-badge")).toBe("legacy");
			expect(badge?.textContent).toContain("legacy");
		});

		it("renders the page read-only with an auto-submitting POST form (no mutation on GET)", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "Stale excerpt",
					wordCount: 10,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			// GET is read-only: the recrawl must not have been triggered.
			expect(harness.recrawlPublishedCalls).toEqual([]);
			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector("[data-test-admin-recrawl-trigger]");
			expect(form?.getAttribute("method")).toBe("POST");
			// The form must POST to the lossless `?url=` carrier: a path action
			// would collapse an embedded scheme the moment the browser submits.
			expect(form?.getAttribute("action")).toBe(`/admin/recrawl?url=${ENCODED}`);
			expect(form?.hasAttribute("data-auto-submit")).toBe(true);
			expect(response.text).toContain("requestSubmit");
			const recrawlMain = doc.querySelector("[data-test-admin-recrawl]");
			assert(recrawlMain);
			assert(recrawlMain.querySelector(".admin-recrawl__body [data-test-reader-slot]"));
			const recrawlBody = recrawlMain.querySelector(".admin-recrawl__body[data-article-body]");
			assert(recrawlBody);
			expect(recrawlBody.tagName).toBe("DIV");
			expect(Array.from(doc.querySelectorAll("article"), (article) => article.className)).toEqual([
				"article-body__card article-body__card--article",
			]);
			expect(response.text).not.toContain("/client-dist/reader-nav.client.js");
			expect(response.text).not.toContain("/client-dist/reader-top.client.js");
			expect(doc.body.className).toBe("page-admin-recrawl page-distraction-free");
			expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
				"noindex, nofollow",
			);
		});

		async function openRecrawlOf(versions: { crawledAtMinute: string }[]): Promise<Element> {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Versioned Title",
					siteName: "example.com",
					excerpt: "Versioned excerpt",
					wordCount: 10,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			await harness.articleStore.setCrawlVersions({ url: ARTICLE_URL, versions });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const recrawlMain = new JSDOM(response.text).window.document.querySelector("[data-test-admin-recrawl]");
			assert(recrawlMain, "the recrawl page must render");
			return recrawlMain;
		}

		it("stacks Article history in a rail wrapper after the article body, with no way to remove a version", async () => {
			const recrawlMain = await openRecrawlOf([
				{ crawledAtMinute: "2026-07-10T09:14Z" },
				{ crawledAtMinute: "2026-06-28T22:01Z" },
			]);

			const body = recrawlMain.querySelector(":scope > [data-article-body]");
			assert(body, "the article body must render");
			const rail = recrawlMain.lastElementChild;
			assert(rail, "the recrawl page must have a last child");
			expect([rail.className, rail.previousElementSibling === body]).toEqual(["admin-recrawl__rail", true]);
			const card = rail.querySelector(":scope > details[data-test-article-history]");
			assert(card, "Article history must render in the rail wrapper");
			expect(
				Array.from(card.querySelectorAll("[data-test-article-history-version]"), (row) =>
					row.getAttribute("data-test-article-history-version"),
				),
			).toEqual(["canonical", "2026-06-28T22:01Z"]);
			expect(Array.from(card.querySelectorAll("summary, form, button, [popover]"), (control) => control.tagName)).toEqual([
				"SUMMARY",
			]);
			expect(body.querySelectorAll("[data-test-article-history]").length).toBe(0);
		});

		it("renders the rail wrapper holding only the hidden table of contents when the article has no version", async () => {
			const recrawlMain = await openRecrawlOf([]);

			const body = recrawlMain.querySelector(":scope > [data-article-body]");
			assert(body, "the article body must render");
			const rail = recrawlMain.lastElementChild;
			assert(rail, "the recrawl page must have a last child");
			expect([
				rail.className,
				rail.previousElementSibling === body,
				Array.from(rail.children, (child) => child.getAttribute("data-test-table-of-contents")),
			]).toEqual(["admin-recrawl__rail", true, ["hidden"]]);
			expect(recrawlMain.querySelectorAll("[data-test-article-history]").length).toBe(0);
		});

		it("lists a ready recrawl's sections first in the rail wrapper, and loads the script that marks the current one", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Sectioned article", siteName: "example.com", excerpt: "", wordCount: 4 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.writeContent({
				url: ARTICLE_URL,
				content: "<h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p>",
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			await harness.articleStore.setCrawlVersions({ url: ARTICLE_URL, versions: [{ crawledAtMinute: "2026-07-10T09:14Z" }] });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const rail = doc.querySelector("[data-test-admin-recrawl] > .admin-recrawl__rail");
			assert(rail, "the recrawl page must render its rail wrapper");
			const tableOfContents = rail.firstElementChild;
			assert(tableOfContents, "the rail wrapper must hold the table of contents first");
			expect([
				tableOfContents.id,
				tableOfContents.getAttribute("data-test-table-of-contents"),
				Array.from(tableOfContents.querySelectorAll("[data-test-toc-section]"), (row) => row.getAttribute("href")),
				Array.from(rail.children, (child) => child.tagName),
			]).toEqual([
				"table-of-contents",
				"listed",
				["#section-why-it-matters", "#section-how-to-start"],
				["DIV", "DETAILS"],
			]);
			expect(
				Array.from(doc.querySelectorAll('script[src="/client-dist/table-of-contents.client.js"]'), (script) =>
					script.hasAttribute("defer"),
				),
			).toEqual([true]);
		});

		it("leaves the article's own title out of a ready recrawl's table of contents", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "Sectioned article", siteName: "example.com", excerpt: "", wordCount: 4 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.writeContent({
				url: ARTICLE_URL,
				content: "<h2>Sectioned article</h2><h2>Why it matters</h2><p>One</p><h3>How to start</h3><p>Two</p>",
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			await harness.articleStore.setCrawlVersions({ url: ARTICLE_URL, versions: [{ crawledAtMinute: "2026-07-10T09:14Z" }] });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const rail = doc.querySelector("[data-test-admin-recrawl] > .admin-recrawl__rail");
			assert(rail, "the recrawl page must render its rail wrapper");
			const tableOfContents = rail.firstElementChild;
			assert(tableOfContents, "the rail wrapper must hold the table of contents first");
			expect([
				tableOfContents.id,
				tableOfContents.getAttribute("data-test-table-of-contents"),
				Array.from(tableOfContents.querySelectorAll("[data-test-toc-section]"), (row) => row.getAttribute("href")),
				Array.from(rail.children, (child) => child.tagName),
			]).toEqual([
				"table-of-contents",
				"listed",
				["#section-why-it-matters", "#section-how-to-start"],
				["DIV", "DETAILS"],
			]);
			expect(
				Array.from(doc.querySelectorAll('script[src="/client-dist/table-of-contents.client.js"]'), (script) =>
					script.hasAttribute("defer"),
				),
			).toEqual([true]);
		});

		it("triggers a fresh recrawl on POST and redirects (303) to the started result view, which still serves the ready article", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			// Seed an article so the admin path has something to recrawl.
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "Stale excerpt",
					wordCount: 10,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>The saved body.</p>" });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

			const agent = await harness.signInAsAdmin();

			const postResponse = await agent.post(`/admin/recrawl?url=${ENCODED}`);

			expect(postResponse.status).toBe(303);
			expect(harness.recrawlAttemptIds).toHaveLength(1);
			expect(postResponse.headers.location).toBe(
				`/admin/recrawl?url=${ENCODED}&started=1&attempt=${harness.recrawlAttemptIds[0]}`,
			);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: ARTICLE_URL }]);
			expect(harness.publishedQueueEntryCreated).toEqual([]);

			const response = await agent.get(postResponse.headers.location);

			expect(response.status).toBe(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			const doc = new JSDOM(response.text).window.document;
			const readerSlot = doc.querySelector("[data-test-reader-slot]");
			expect(readerSlot?.getAttribute("data-reader-status")).toBe("ready");
			expect(doc.querySelector("[data-test-recrawl-attempt]")?.getAttribute("data-recrawl-attempt-status")).toBe("pending");
			// The result view must not re-emit the auto-submit form.
			expect(doc.querySelector("[data-test-admin-recrawl-trigger]")).toBeNull();
		});

		it("returns 404 on POST when the URL is not already in the articles DB", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(404);
		});

		it("preserves the existing ready summary on the admin recrawl trigger — summary regeneration is decided downstream by the canonicalContentHash gate, not by wiping state up front", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "Stale excerpt",
					wordCount: 10,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			harness.summary.markSummaryReady({
				url: ARTICLE_URL,
				summary: "Existing summary",
				excerpt: "Existing summary blurb",
			});

			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${ENCODED}`);

			expect(response.status).toBe(303);
			const summaryAfter = await harness.summary.findGeneratedSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url: ARTICLE_URL, viewer: ANONYMOUS_VIEWER });
			expect(summaryAfter).toEqual({
				status: "ready",
				summary: "Existing summary",
				excerpt: "Existing summary blurb",
			});
		});
	});

	describe("crawl-adopted terminal URLs (alias rows pointing back at the saved URL)", () => {
		const TERMINAL_ENCODED = encodeURIComponent(ADOPTED_TERMINAL_URL);

		async function seedAdoptedArticle() {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] }, useAppWithAliasFold);
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleStore.setDisplayUrl({ url: ARTICLE_URL, displayUrl: ADOPTED_TERMINAL_URL });
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
			return harness;
		}

		it("renders the aliased article when ?url= names its adopted destination instead of 404ing on the alias row", async () => {
			const harness = await seedAdoptedArticle();
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${TERMINAL_ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			assert(doc.querySelector("[data-test-admin-recrawl]"));
			expect(doc.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe(
				ADOPTED_TERMINAL_URL,
			);
		});

		it("recrawls the aliased article when the trigger names its adopted destination", async () => {
			const harness = await seedAdoptedArticle();
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TERMINAL_ENCODED}`);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe(`/admin/recrawl?url=${ENCODED}&started=1&attempt=${harness.recrawlAttemptIds[0]}`);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: ARTICLE_URL }]);
		});

		it("polls the aliased article's reader state through its adopted destination", async () => {
			const harness = await seedAdoptedArticle();
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl/reader?url=${TERMINAL_ENCODED}&poll=0`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector("[data-test-original-link]")?.getAttribute("href")).toBe(
				ADOPTED_TERMINAL_URL,
			);
			expect(doc.querySelector("[data-test-reader-slot]")?.getAttribute("hx-get")).toBe(
				`/admin/recrawl/reader?url=${ENCODED}&poll=1`,
			);
		});
	});

	// A wayback capture keys the row on a URL that embeds a second scheme. The
	// path carrier cannot express it: the edge decodes `%2F` and collapses `//`
	// before Express sees the path, and only a leading scheme is recoverable, so
	// `…im_/https://site/x` resolves to the `https:/site/x` row instead — a
	// different article, silently healed in place of the one that failed.
	describe("embedded-scheme URLs (wayback captures)", () => {
		const EMBEDDED_URL =
			"https://web.archive.org/web/20260707152150im_/https://www.tampabay.com/a.jpg?auth=abc";
		const EMBEDDED_ENCODED = encodeURIComponent(EMBEDDED_URL);

		async function seedEmbeddedArticle() {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: EMBEDDED_URL,
				metadata: { title: "T", siteName: "web.archive.org", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: EMBEDDED_URL });
			return harness;
		}

		it("triggers the recrawl against the exact stored URL when addressed via ?url=", async () => {
			const harness = await seedEmbeddedArticle();
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${EMBEDDED_ENCODED}`);

			expect(response.status).toBe(303);
			// The published URL must keep BOTH slashes of the embedded scheme —
			// one lost slash addresses a different DynamoDB row.
			expect(harness.recrawlPublishedCalls).toEqual([{ url: EMBEDDED_URL }]);
		});

		it("renders the page for the exact stored URL via ?url=, with a form and canonical link that round-trip it unchanged", async () => {
			const harness = await seedEmbeddedArticle();
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(`/admin/recrawl?url=${EMBEDDED_ENCODED}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector("[data-test-admin-recrawl-trigger]");
			expect(form?.getAttribute("action")).toBe(`/admin/recrawl?url=${EMBEDDED_ENCODED}`);
			// The canonical link is an address too: the path form would point at
			// the collapsed twin of this row.
			expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toContain(
				`/admin/recrawl?url=${EMBEDDED_ENCODED}`,
			);
		});

		it("404s the same URL carried in the path — the collapse makes it a different row, which must not be silently recrawled", async () => {
			const harness = await seedEmbeddedArticle();
			const agent = await harness.signInAsAdmin();

			// supertest sends the path verbatim; the collapsed form is what the
			// edge would deliver in production.
			const response = await agent.post(
				"/admin/recrawl/https://web.archive.org/web/20260707152150im_/https:/www.tampabay.com/a.jpg?auth=abc",
			);

			expect(response.status).toBe(404);
			expect(harness.recrawlPublishedCalls).toEqual([]);
		});
	});

	it.each([
		{ poll: "reader", settledSiblingOob: ["article-body-summary-slot", "table-of-contents"] },
		{ poll: "summary", settledSiblingOob: [] },
	])("keeps ready admin $poll polls scoped to the admin reader", async ({ poll, settledSiblingOob }) => {
		const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
		await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
		await harness.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Ready article", siteName: "example.com", excerpt: "", wordCount: 2 },
			estimatedReadTime: MinutesSchema.parse(1),
			savedAt: new Date(),
		});
		await harness.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Ready content.</p>" });
		await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		const agent = await harness.signInAsAdmin();

		const response = await agent.get(`/admin/recrawl/${poll}?url=${ENCODED}`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(Array.from(doc.querySelectorAll("[hx-swap-oob]"), (element) => element.id)).toEqual([
			...settledSiblingOob,
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"article-body-reader-notice",
		]);
	});

	it.each(["", "/reader"])("offers no feed links on /admin/recrawl%s", async (path) => {
		const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
		await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
		await harness.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "Paper Boats", siteName: "example.com", excerpt: "", wordCount: 2 },
			estimatedReadTime: MinutesSchema.parse(1),
			savedAt: new Date(),
		});
		await harness.articleStore.writeContent({
			url: ARTICLE_URL,
			content: `${FEED_LINKS_OPENING_TAG}<ol><li><a href="https://example.com/folding">Folding a boat</a></li></ol></div>`,
		});
		await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		const agent = await harness.signInAsAdmin();

		const response = await agent.get(`/admin/recrawl${path}?url=${ENCODED}`).expect(200);

		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-reader-content]")?.textContent).toContain("Folding a boat");
		expect(doc.querySelectorAll("[data-test-feed-links]")).toHaveLength(0);
	});

	describe("GET /admin/recrawl/reader (poll) — validation", () => {
		it("returns 400 when the ?url query is missing", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.get("/admin/recrawl/reader");

			expect(response.status).toBe(400);
		});
	});

	describe("GET /admin/recrawl/summary (poll) — validation", () => {
		it("returns 400 when the ?url query is missing", async () => {
			const { auth, signInAsAdmin } = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			const agent = await signInAsAdmin();

			const response = await agent.get("/admin/recrawl/summary");

			expect(response.status).toBe(400);
		});
	});

	describe("GET /admin/recrawl/summary (poll)", () => {
		it("renders the summary slot fragment when the crawl is still pending", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlPending({ url: ARTICLE_URL, measured: false, meteredLegs: "run" });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(
				`/admin/recrawl/summary?url=${encodeURIComponent(ARTICLE_URL)}`,
			);

			expect(response.status).toBe(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			expect(response.text).toContain("data-test-reader-summary");
		});
	});

	describe("GET /admin/recrawl/reader (poll)", () => {
		it("defaults pollCount to 0 when the ?poll query is absent", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlPending({ url: ARTICLE_URL, measured: false, meteredLegs: "run" });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(
				`/admin/recrawl/reader?url=${encodeURIComponent(ARTICLE_URL)}`,
			);

			expect(response.status).toBe(200);
			// First poll URL must reference poll=1 (pollCount defaulted to 0, then +1)
			const doc = new JSDOM(response.text).window.document;
			const pollUrl = doc.querySelector("[hx-get]")?.getAttribute("hx-get");
			expect(pollUrl).toContain("poll");
		});

		it("renders the reader slot fragment and targets /admin/recrawl/reader for the next poll", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlPending({ url: ARTICLE_URL, measured: false, meteredLegs: "run" });

			const agent = await harness.signInAsAdmin();

			const response = await agent.get(
				`/admin/recrawl/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`,
			);

			expect(response.status).toBe(200);
			expect(response.headers["cache-control"]).toBe("no-store");
			const doc = new JSDOM(response.text).window.document;
			const pollUrl = doc.querySelector("[hx-get]")?.getAttribute("hx-get");
			expect(pollUrl).toContain("/admin/recrawl/reader");
			expect(pollUrl).toContain(encodeURIComponent(ARTICLE_URL));
		});

		it("never reveals a reader-view-failed banner or Save CTA on a settled failed admin poll", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE_URL,
				metadata: {
					title: "Stale Title",
					siteName: "example.com",
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlFailed({ url: ARTICLE_URL, reason: "blocked" });
			const agent = await harness.signInAsAdmin();

			const response = await agent.get(
				`/admin/recrawl/reader?url=${encodeURIComponent(ARTICLE_URL)}&poll=1`,
			);

			expect(response.status).toBe(200);
			const ids = Array.from(
				new JSDOM(response.text).window.document.querySelectorAll("[hx-swap-oob]"),
			).map((el) => el.id);
			expect(ids).toEqual([
				"article-body-summary-slot",
				"table-of-contents",
				"reader-article-title",
				"reader-article-meta",
				"document-title",
				"article-body-reader-notice",
			]);
		});
	});

	describe("wrapper URLs aliased at save time", () => {
		const TRACKER = "https://javascriptweekly.com/link/100000/rss";
		const TRACKER_ENCODED = encodeURIComponent(TRACKER);
		const PUBLISHER = "https://sqlite.org/lang_with.html";

		async function seedResolvedWrapper(wrapperUrl = TRACKER) {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: PUBLISHER,
				metadata: { title: "T", siteName: "sqlite.org", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: PUBLISHER });
			await harness.articleStore.claimAlias({ aliasUrl: wrapperUrl, targetOriginalUrl: PUBLISHER, now: new Date() });
			return harness;
		}

		it("re-resolves the wrapper and recrawls the article it still points at", async () => {
			const harness = await seedResolvedWrapper();
			harness.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe(`/admin/recrawl?url=${encodeURIComponent(PUBLISHER)}&started=1&attempt=${harness.recrawlAttemptIds[0]}`);
			expect(harness.wrapperTarget.calls).toEqual([TRACKER]);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: PUBLISHER }]);
		});

		it("accepts a fresh target that differs from the saved article only by tracking params", async () => {
			const harness = await seedResolvedWrapper();
			harness.wrapperTarget.targets.set(TRACKER, `${PUBLISHER}?utm_source=newsletter`);
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(303);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: PUBLISHER }]);
		});

		it("answers 502 and recrawls nothing when the wrapper no longer resolves", async () => {
			const harness = await seedResolvedWrapper();
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(502);
			expect(harness.recrawlPublishedCalls).toEqual([]);
		});

		it("answers 502 and recrawls nothing when the wrapper now stands as its own original", async () => {
			const APPLE_NEWS = "https://apple.news/AbxPgQQdpQSy-ERx2g-kQZA";
			const harness = await seedResolvedWrapper(APPLE_NEWS);
			harness.wrapperTarget.ownOriginals.add(APPLE_NEWS);
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${encodeURIComponent(APPLE_NEWS)}`);

			expect(response.status).toBe(502);
			expect(response.text).toBe("The wrapper could not be resolved to an article.");
			expect(harness.wrapperTarget.calls).toEqual([APPLE_NEWS]);
			expect(harness.recrawlPublishedCalls).toEqual([]);
		});

		it("answers 502 when the wrapper resolves to a URL that cannot be saved", async () => {
			const harness = await seedResolvedWrapper();
			harness.wrapperTarget.targets.set(TRACKER, "ftp://files.example/a");
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(502);
			expect(harness.recrawlPublishedCalls).toEqual([]);
		});

		it("answers 409 when the wrapper now resolves to a different article than it was saved as", async () => {
			const harness = await seedResolvedWrapper();
			harness.wrapperTarget.targets.set(TRACKER, "https://sqlite.org/other-page.html");
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(409);
			expect(harness.recrawlPublishedCalls).toEqual([]);
		});

		it("recrawls a row keyed by the wrapper itself without resolving it", async () => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: TRACKER,
				metadata: { title: "T", siteName: "javascriptweekly.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: TRACKER });
			harness.wrapperTarget.targets.set(TRACKER, PUBLISHER);
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${TRACKER_ENCODED}`);

			expect(response.status).toBe(303);
			expect(harness.wrapperTarget.calls).toEqual([]);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: TRACKER }]);
		});
	});

	describe("archive URLs whose path names the article", () => {
		const ARTICLE = "https://mamund.substack.com/p/the-hypermedia-commons-we-missed";

		it.each([
			`https://web.archive.org/web/20260000000000*/${ARTICLE}`,
			`https://archive.li/20261002094222/${ARTICLE}`,
		])("recrawls the article %s points at without touching the network", async (archiveUrl) => {
			const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
			await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
			await harness.articleStore.saveArticleGlobally({
				url: ARTICLE,
				metadata: { title: "T", siteName: "mamund.substack.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date(),
			});
			await harness.articleCrawl.markCrawlReady({ url: ARTICLE });
			const agent = await harness.signInAsAdmin();

			const response = await agent.post(`/admin/recrawl?url=${encodeURIComponent(archiveUrl)}`);

			expect(response.status).toBe(303);
			expect(harness.wrapperTarget.calls).toEqual([]);
			expect(harness.recrawlPublishedCalls).toEqual([{ url: ARTICLE }]);
		});
	});
});

describe("Admin recrawl of a private item", () => {
	const PRIVATE_URL = mintPrivateItemUrl(UploadIdSchema.parse("0123456789abcdef0123456789abcdef"));
	const PRIVATE_ENCODED = encodeURIComponent(PRIVATE_URL);

	async function seededAdmin() {
		const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
		await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
		await harness.articleStore.saveArticleGlobally({
			url: PRIVATE_URL,
			metadata: { title: "A Book", siteName: "uploads.readplace.invalid", excerpt: "", wordCount: 100 },
			estimatedReadTime: MinutesSchema.parse(1),
			savedAt: new Date(),
		});
		await harness.articleCrawl.markCrawlReady({ url: PRIVATE_URL });
		const agent = await harness.signInAsAdmin();
		return { harness, agent };
	}

	it.each([
		["POST with the URL in ?url=", `/admin/recrawl?url=${PRIVATE_ENCODED}`],
	])("refuses a %s and publishes no recrawl", async (_label, path) => {
		const { harness, agent } = await seededAdmin();

		const response = await agent.post(path);

		expect(response.status).toBe(409);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-recrawl-refused]")).not.toBeNull();
		expect(harness.recrawlPublishedCalls).toEqual([]);
		expect(harness.publishedQueueEntryCreated).toEqual([]);
	});

	it.each([
		["the landing page's ?url=", `/admin/recrawl?url=${PRIVATE_ENCODED}`],
		["the reader poll", `/admin/recrawl/reader?url=${PRIVATE_ENCODED}&poll=1`],
		["the summary poll", `/admin/recrawl/summary?url=${PRIVATE_ENCODED}&poll=1`],
	])("refuses to render a private item through %s", async (_label, path) => {
		const { harness, agent } = await seededAdmin();

		const response = await agent.get(path);

		expect(response.status).toBe(409);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("[data-test-recrawl-refused]")).not.toBeNull();
		expect(harness.recrawlPublishedCalls).toEqual([]);
	});
});

describe("Admin recrawl of a saved email issue", () => {
	const issue = "email://inbox/owner/message";
	const encoded = encodeURIComponent(issue);
	const schemeLessKey = encodeURIComponent("https://inbox/owner/message");

	it("refuses the issue and its equivalent storage key before reading or publishing", async () => {
		const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
		await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
		await harness.articleStore.saveArticleGlobally({
			url: issue,
			metadata: { title: "Private newsletter subject", siteName: "Inbox", excerpt: "", wordCount: 3 },
			estimatedReadTime: MinutesSchema.parse(1),
			savedAt: new Date(),
		});
		await harness.articleStore.writeContent({ url: issue, content: "<p>Private newsletter body</p>" });
		await harness.articleCrawl.markCrawlReady({ url: issue });
		const agent = await harness.signInAsAdmin();
		for (const url of [encoded, schemeLessKey]) {
			const path = `/admin/recrawl?url=${url}`;
			expect((await agent.get(path)).status).toBe(404);
			expect((await agent.post(path)).status).toBe(404);
			for (const slot of ["reader", "summary"]) {
				const response = await agent.get(`/admin/recrawl/${slot}?url=${url}`);
				expect(response.status).toBe(400);
				expect(response.text).toBe("");
			}
		}
		expect(harness.recrawlPublishedCalls).toEqual([]);
	});
});

describe("Admin recrawl of a long body", () => {
	it("pages the body with the section pager", async () => {
		const harness = buildHarness({ adminEmails: [ADMIN_EMAIL] });
		await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
		await harness.articleStore.saveArticleGlobally({
			url: ARTICLE_URL,
			metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(1),
			savedAt: new Date(),
		});
		await harness.articleStore.writeContent({
			url: ARTICLE_URL,
			content: [1, 2]
				.map((n) => `<h2>Chapter ${n}</h2><p>${"word ".repeat(Math.ceil(READER_SECTION_PAGE_THRESHOLD_BYTES / 10))}</p>`)
				.join(""),
		});
		await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });

		const agent = await harness.signInAsAdmin();
		const response = await agent.get(`/admin/recrawl?url=${ENCODED}`);

		expect(response.status).toBe(200);
		const pager = new JSDOM(response.text).window.document.querySelector("[data-test-section-pager]");
		expect(pager?.getAttribute("data-section-total")).toBe("2");
	});
});
