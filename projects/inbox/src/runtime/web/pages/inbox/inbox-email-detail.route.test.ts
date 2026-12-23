import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
	EmailLinkOrdinalSchema,
	type InboxEmailEntry,
	type InboxEmailLinkEntry,
	type InboxEmailLinksMeta,
	type InboxEmailStatus,
	type InboxReadlistOutcome,
	InboxAddressSchema,
	MessageIdSchema,
	formatEmailLinkOrdinal,
	parseEmail,
	sanitizeEmailHtml,
} from "@packages/domain/inbox";
import { MinutesSchema, ReaderArticleHashId, validateSaveableUrl } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { initResolveSaveIdentity } from "@packages/save-article";
import type { UserId } from "@packages/domain/user";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { TEST_IMAGES_CDN_BASE_URL, loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

const SK = "2026-06-24T09:00:00.000Z#<view@x>";

function emailEntry(userId: UserId, status: InboxEmailStatus): InboxEmailEntry {
	const messageId = MessageIdSchema.parse("<view@x>");
	return {
		userId,
		receivedAtMessageId: SK,
		messageId,
		recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		senderEmail: "news@example.com",
		subject: "Weekly digest",
		status,
		receivedAt: "2026-06-24T09:00:00.000Z",
		rawEmailS3Key: "inbound/view",
		bodyS3Key: status === "received" ? "content/view/content.html" : undefined,
		linkCounts: undefined,
	};
}

async function seed(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
	status: InboxEmailStatus,
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding");
	await fixture.inboxEmail.inboxEmailStore.putEmail(emailEntry(user.userId, status));
}

function linkEntry(userId: UserId, overrides: Partial<InboxEmailLinkEntry>): InboxEmailLinkEntry {
	return {
		userId,
		receivedAtMessageId: SK,
		ordinal: EmailLinkOrdinalSchema.parse("0000"),
		url: "https://example.com/post",
		resolvedUrl: undefined,
		status: "pending",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
		...overrides,
	};
}

async function seedLinks(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
	links: Partial<InboxEmailLinkEntry>[],
	options: { truncated?: boolean } = {},
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding");
	const rows = links.map((link) => linkEntry(user.userId, link));
	for (const row of rows) {
		await fixture.inboxEmail.inboxEmailLinkStore.putLink(row);
	}
	const truncated = options.truncated === true;
	await fixture.inboxEmail.inboxEmailStore.setEmailLinkCounts({
		userId: user.userId,
		receivedAtMessageId: SK,
		linkCounts: {
			kept: rows.filter((row) => row.status !== "skipped").length,
			skipped: rows.filter((row) => row.status === "skipped").length,
			truncated,
		},
	});
	// The meta barrier is always written once extraction finishes, so write it here
	// too: seeded link rows then render as the terminal card set rather than the
	// still-extracting state.
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		userId: user.userId,
		receivedAtMessageId: SK,
		meta: { truncated, extractionFailed: false },
	});
}

async function seedExtractionMeta(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding");
	await fixture.inboxEmail.inboxEmailStore.setEmailLinkCounts({
		userId: user.userId,
		receivedAtMessageId: SK,
		linkCounts: { kept: 0, skipped: 0, truncated: false },
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		userId: user.userId,
		receivedAtMessageId: SK,
		meta: { truncated: false, extractionFailed: false },
	});
}

async function seedRoutedSnapshot(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
	input: { eligibleArticleCount: number; outcome?: InboxReadlistOutcome },
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding");
	const email = { userId: user.userId, receivedAtMessageId: SK };
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		...email,
		meta: {
			truncated: false,
			extractionFailed: false,
			selectedReadlists: [{ readlist: WORK, label: "Work" }],
			eligibleArticleCount: input.eligibleArticleCount,
			savesHeld: false,
		},
	});
	if (input.outcome !== undefined) {
		await fixture.inboxEmail.inboxEmailLinkStore.putReadlistOutcome({ ...email, outcome: input.outcome });
	}
}

async function seedIssueSave(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
	issueSave: NonNullable<InboxEmailLinksMeta["issueSave"]>,
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding");
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		userId: user.userId,
		receivedAtMessageId: SK,
		meta: { truncated: false, extractionFailed: false, issueSave },
	});
}

const WORK = ReadlistSlugSchema.parse("work");

const ROUTED_LINKS: Partial<InboxEmailLinkEntry>[] = [
	{
		ordinal: EmailLinkOrdinalSchema.parse("0000"),
		url: "https://example.com/refactoring",
		status: "crawled",
		title: "Refactoring in small steps",
	},
	{
		ordinal: EmailLinkOrdinalSchema.parse("0001"),
		url: "https://example.com/launch",
		status: "crawled",
		title: "Our spring launch",
	},
	{
		ordinal: EmailLinkOrdinalSchema.parse("0002"),
		url: "https://news.example.com/unsub",
		status: "skipped",
		skipReason: "list-unsubscribe",
	},
];

function manyCrawledLinks(count: number): Partial<InboxEmailLinkEntry>[] {
	return Array.from({ length: count }, (_unused, index) => ({
		ordinal: formatEmailLinkOrdinal(index),
		url: `https://example.com/post-${index}`,
		status: "crawled" as const,
		title: `Post ${index}`,
	}));
}

const detailPath = `/inbox/${encodeURIComponent(SK)}`;
const articlesTabPath = `${detailPath}?tab=articles`;
const excludedTabPath = `${detailPath}?tab=excluded`;

function parseDoc(html: string) {
	return new JSDOM(html).window.document;
}

function renderedPanels(doc: ReturnType<typeof parseDoc>): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-tab-panel]")).map((panel) =>
		panel.getAttribute("data-test-tab-panel"),
	);
}

/** Every top-level thing a poll tick ships, named. Asserting the whole set says
 * which fragments ride a tick and which do not — where checking one for absence
 * passes just as happily when the selector is misspelled. */
function fragmentRoots(doc: ReturnType<typeof parseDoc>): string[] {
	return Array.from(doc.querySelectorAll("[data-test-tab-panel], [data-test-inbox-tabs]")).map(
		(el) => {
			const panel = el.getAttribute("data-test-tab-panel");
			return panel !== null ? `panel:${panel}` : "tabs";
		},
	);
}

function panelNotices(doc: ReturnType<typeof parseDoc>): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-panel-notice]")).map((notice) =>
		notice.getAttribute("data-test-panel-notice"),
	);
}

function panelAlerts(doc: ReturnType<typeof parseDoc>): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-alert]")).map((alert) => {
		assert.equal(alert.getAttribute("data-test-alert-variant"), "error");
		assert.equal(alert.classList.contains("alert--visible"), true);
		assert.equal(alert.getAttribute("role"), "alert");
		return alert.getAttribute("data-test-alert");
	});
}

function panelEmptyStates(
	doc: ReturnType<typeof parseDoc>,
): { title: string | null | undefined; body: string | null | undefined }[] {
	return Array.from(doc.querySelectorAll("[data-test-panel-empty]")).map((empty) => ({
		title: empty.querySelector("[data-test-panel-empty-title]")?.textContent,
		body: empty.querySelector("[data-test-panel-empty-body]")?.textContent,
	}));
}

function panelCount(doc: ReturnType<typeof parseDoc>): string | null | undefined {
	return doc.querySelector("[data-test-panel-count]")?.textContent;
}

describe("Inbox email detail View tab", () => {
	it("shows the not-found page for an email the user does not have, so a saved article's link to a removed email never opens blank", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(detailPath);

		expect(response.status).toBe(404);
		expect(new JSDOM(response.text).window.document.querySelector(".not-found__title")?.textContent).toBe("Page not found");
	});

	it("renders a received email in a hardened, script-free sandboxed View tab", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.inboxEmail.readEmailContent = async () => "<p>Sanitized newsletter body</p>";
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(detailPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);

		const viewTab = doc.querySelector('[data-test-inbox-tab="view"]');
		const articlesTab = doc.querySelector('[data-test-inbox-tab="articles"]');
		const excludedTab = doc.querySelector('[data-test-inbox-tab="excluded"]');
		assert(viewTab, "View tab must render");
		assert(articlesTab, "Articles tab must render");
		assert(excludedTab, "Skipped tab must render");
		expect(viewTab.getAttribute("aria-current")).toBe("page");
		expect(articlesTab.getAttribute("aria-current")).toBeNull();
		expect(excludedTab.getAttribute("aria-current")).toBeNull();
		expect(articlesTab.getAttribute("href")).toBe(
			`/inbox/${encodeURIComponent(SK)}?tab=articles&utm_source=inbox-mail-tabs&utm_medium=internal&utm_content=articles`,
		);
		expect(excludedTab.getAttribute("href")).toBe(
			`/inbox/${encodeURIComponent(SK)}?tab=excluded&utm_source=inbox-mail-tabs&utm_medium=internal&utm_content=excluded`,
		);
		expect(articlesTab.querySelector("[data-widest]")?.getAttribute("data-widest")).toBe(
			"Extracted Articles (99+)",
		);
		const tabStrip = doc.querySelector("[data-test-inbox-tabs]");
		assert(tabStrip, "Tab strip must render");
		const underlineTabs = Array.from(tabStrip.querySelectorAll(".underline-tabs__tab")).map((tab) =>
			tab.getAttribute("data-test-inbox-tab"),
		);
		expect(underlineTabs).toEqual(["view", "articles", "excluded"]);
		expect(tabStrip.querySelectorAll(".underline-tabs__label[data-widest]").length).toBe(
			underlineTabs.length,
		);
		expect(renderedPanels(doc)).toEqual(["view"]);
		expect(doc.querySelector("[data-test-inbox-detail-sender]")?.getAttribute("title")).toBe(
			"news@example.com",
		);
		expect(doc.querySelector("[data-test-inbox-detail-recipient]")?.textContent).toBe(
			"to in-3f9a2c@read.place",
		);

		// The iframe sandbox is EXACTLY the safe set — no allow-scripts, no
		// allow-same-origin — so the email document is inert and opaque.
		const iframe = doc.querySelector("[data-test-inbox-email-iframe]");
		assert(iframe, "View tab must render the iframe");
		expect(iframe.getAttribute("sandbox")).toBe(
			"allow-popups allow-popups-to-escape-sandbox",
		);

		// The srcdoc carries the restrictive CSP — images only from data: URIs and
		// our CDN origin, never a sender host — and the sanitized body, and no
		// script survives anywhere in the rendered page.
		const srcdoc = iframe.getAttribute("srcdoc");
		assert(srcdoc, "iframe must carry a srcdoc");
		expect(srcdoc).toContain(`img-src data: ${TEST_IMAGES_CDN_BASE_URL};`);
		expect(srcdoc).toContain("Sanitized newsletter body");
		expect(response.text).not.toContain("<script>alert");

		expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
			"noindex, nofollow",
		);

		// The received instant renders as a localisable <time> baseline: it carries
		// the stored UTC ISO in datetime, the datetime enhancement mode, and an
		// unambiguous UTC-labelled text for the no-JavaScript case.
		const received = doc.querySelector(".inbox-email-detail__received");
		assert(received, "received time element must render");
		expect(received.getAttribute("datetime")).toBe("2026-06-24T09:00:00.000Z");
		expect(received.getAttribute("data-local-time")).toBe("datetime");
		expect(received.textContent).toBe("Jun 24, 2026, 09:00 UTC");
	});

	it("keeps a rehosted CDN image src in the srcdoc so newsletter images render", async () => {
		const cdnSrc = `${TEST_IMAGES_CDN_BASE_URL}/content/email-images/abc123/0011223344556677.png`;
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.inboxEmail.readEmailContent = async () =>
			`<p>Photo issue</p><img src="${cdnSrc}" alt="hero" width="640">`;
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(detailPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const iframe = doc.querySelector("[data-test-inbox-email-iframe]");
		assert(iframe, "View tab must render the iframe");
		const srcdoc = iframe.getAttribute("srcdoc");
		assert(srcdoc, "iframe must carry a srcdoc");
		expect(srcdoc).toContain(`src="${cdnSrc}"`);
	});

	it("renders no article cards on the View tab even when the email has link rows", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.inboxEmail.readEmailContent = async () => "<p>body</p>";
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "One" },
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), status: "pending" },
		]);

		const response = await agent.get(detailPath);

		const doc = parseDoc(response.text);
		expect(renderedPanels(doc)).toEqual(["view"]);
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(0);
	});

	it("derives the View tab counts from the email row without any link rows", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.inboxEmail.readEmailContent = async () => "<p>body</p>";
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding");
		await fixture.inboxEmail.inboxEmailStore.setEmailLinkCounts({
			userId: user.userId,
			receivedAtMessageId: SK,
			linkCounts: { kept: 5, skipped: 2, truncated: false },
		});

		const response = await agent.get(detailPath);

		const doc = parseDoc(response.text);
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (5)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe(
			"Skipped (2)",
		);
	});

	it("falls back to the View tab for a tab that does not exist", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.inboxEmail.readEmailContent = async () => "<p>body</p>";
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(`${detailPath}?tab=nope`);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		expect(renderedPanels(doc)).toEqual(["view"]);
		expect(doc.querySelector('[data-test-inbox-tab="view"]')?.getAttribute("aria-current")).toBe(
			"page",
		);
	});

	it("renders a text-only received email's plain text in the View tab, not a blank frame", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const parsed = await parseEmail({
			raw: Buffer.from(
				[
					"From: news@example.com",
					"Subject: Text digest",
					"Message-ID: <view@x>",
					"Content-Type: text/plain; charset=utf-8",
					"",
					"Plain-text newsletter body",
				].join("\r\n"),
				"utf8",
			),
			receivedAt: "2026-06-24T09:00:00.000Z",
		});
		assert(parsed.ok);
		// Drive the real store pipeline (synthesize → sanitize) so a regression that
		// re-empties a text-only body would resurface here as a blank View tab.
		fixture.inboxEmail.readEmailContent = async () =>
			sanitizeEmailHtml({ html: parsed.email.html, rehostedImages: {} });
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(detailPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const iframe = doc.querySelector("[data-test-inbox-email-iframe]");
		assert(iframe, "a text-only received email must still render the View-tab iframe");
		const srcdoc = iframe.getAttribute("srcdoc");
		assert(srcdoc, "iframe must carry a srcdoc");
		expect(srcdoc).toContain("Plain-text newsletter body");
		expect(srcdoc).toContain("<pre>");
	});

	it("shows the graceful unavailable panel for an unparsed email instead of an empty frame", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "unparsed");

		const response = await agent.get(detailPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const unavailable = doc.querySelector('[data-test-alert="email-unavailable"]');
		assert(unavailable, "an unparsed email must render the unavailable alert");
		expect(unavailable.getAttribute("data-test-alert-variant")).toBe("error");
		expect(unavailable.classList.contains("alert--visible")).toBe(true);
		expect(unavailable.getAttribute("role")).toBe("alert");
		expect(
			unavailable.querySelector("[data-test-alert-title]")?.textContent,
		).toBe("Couldn't display this email");
		expect(unavailable.querySelector("[data-test-alert-message]")?.textContent).toBe(
			"The original email is preserved.",
		);
		expect(doc.querySelector("[data-test-inbox-email-iframe]")).toBeNull();
		expect(renderedPanels(doc)).toEqual(["view"]);
	});
});

describe("Inbox email detail Articles tab", () => {
	it("renders one link row per extracted link, with per-state markup and no email body", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let bodyReads = 0;
		fixture.inboxEmail.readEmailContent = async () => {
			bodyReads += 1;
			return "<p>body</p>";
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				ordinal: EmailLinkOrdinalSchema.parse("0000"),
				status: "crawled",
				title: "Crawled headline",
				excerpt: "An excerpt",
				siteName: "Example",
				imageUrl: "https://cdn.test/x.jpg",
			},
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), status: "pending" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0002"),
				status: "failed",
				failureReason: "crawl-failed",
			},
		]);

		const response = await agent.get(articlesTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const pageStyles = doc.querySelector("main > style");
		assert(pageStyles, "the detail page must carry its styles");
		expect(pageStyles.textContent).toContain(".menu__panel {");
		expect(pageStyles.textContent).toContain(".menu__item {");
		expect(renderedPanels(doc)).toEqual(["articles"]);
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(3);
		// Each tab carries how many items it holds, so a reader can see what's on the
		// other tab without opening it.
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (3)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe(
			"Skipped (0)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="view"]')?.textContent).toBe("View");
		expect(panelCount(doc)).toBe("3 Extracted Articles");
		expect(panelNotices(doc)).toEqual([]);
		expect(doc.querySelector("[data-test-inbox-article-title]")?.textContent).toBe(
			"Crawled headline",
		);
		expect(
			doc.querySelector('[data-test-inbox-article-card="0000"] [data-test-inbox-article-menu-label]')
				?.textContent,
		).toBe("More options for Crawled headline");
		const pendingCard = doc.querySelector('[data-test-inbox-article-card="0001"]');
		assert(pendingCard, "pending card must render");
		expect(pendingCard.getAttribute("data-card-status")).toBe("pending");
		expect(pendingCard.getAttribute("hx-get")).toContain("/links/0001/card");
		const failedCard = doc.querySelector('[data-test-inbox-article-card="0002"]');
		assert(failedCard, "failed card must render");
		expect(failedCard.getAttribute("data-card-status")).toBe("terminal");
		const failedUrl = failedCard.querySelector("[data-test-inbox-article-url]");
		assert(failedUrl, "failed card renders its bare URL");
		expect(failedUrl.tagName).toBe("A");
		expect(failedUrl.getAttribute("href")).toBe("https://example.com/post");

		expect(bodyReads).toBe(0);
		expect(doc.querySelector("[data-test-inbox-email-iframe]")).toBeNull();

		const articlesTab = doc.querySelector('[data-test-inbox-tab="articles"]');
		const viewTab = doc.querySelector('[data-test-inbox-tab="view"]');
		assert(articlesTab, "Articles tab must render");
		assert(viewTab, "View tab must render");
		expect(articlesTab.getAttribute("aria-current")).toBe("page");
		expect(viewTab.getAttribute("aria-current")).toBeNull();
		expect(viewTab.getAttribute("href")).toBe(
			`/inbox/${encodeURIComponent(SK)}?utm_source=inbox-mail-tabs&utm_medium=internal&utm_content=view`,
		);
	});

	it("keeps only the kept links on the Articles tab, with an exclude-feedback form", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept article" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0001"),
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
		]);

		const response = await agent.get(articlesTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const cardOrdinals = Array.from(
			doc.querySelectorAll("[data-test-inbox-article-card]"),
		).map((el) => el.getAttribute("data-test-inbox-article-card"));
		expect(cardOrdinals).toEqual(["0000"]);
		// The tabs split the same way the panels do: the skipped link is counted by
		// the Skipped tab, never by Extracted Articles.
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (1)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe(
			"Skipped (1)",
		);
		expect(panelCount(doc)).toBe("1 Extracted Article");

		// A skipped link belongs to the Skipped tab alone; rendering it here too
		// would show the same row on two tabs.
		expect(doc.querySelector("[data-test-inbox-excluded]")).toBeNull();
		expect(doc.querySelector('[data-test-inbox-excluded-link="0001"]')).toBeNull();

		const keptCard = doc.querySelector('[data-test-inbox-article-card="0000"]');
		assert(keptCard, "kept card must render");
		const excludeButton = keptCard.querySelector('[data-test-card-action="feedback-exclude"]');
		assert(excludeButton, "kept card must offer exclude feedback");
		expect(
			excludeButton.closest("form")?.querySelector('input[name="verdict"]')?.getAttribute("value"),
		).toBe("should-be-excluded");
	});

	it("still discloses the extraction cap when every link was skipped", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(
			fixture,
			[
				{
					ordinal: EmailLinkOrdinalSchema.parse("0000"),
					url: "https://news.example.com/unsub",
					status: "skipped",
					skipReason: "list-unsubscribe",
				},
			],
			{ truncated: true },
		);

		const articles = await agent.get(articlesTabPath);
		const excluded = await agent.get(excludedTabPath);

		// The cap is an email-level fact. This email renders an EMPTY Articles panel, so
		// a notice confined to the non-empty branch would vanish from every tab.
		expect(panelNotices(parseDoc(articles.text))).toEqual(["truncated"]);
		expect(panelNotices(parseDoc(excluded.text))).toEqual(["truncated", "skipped-note"]);
	});

	it("says where the links went when every one of them was skipped", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				ordinal: EmailLinkOrdinalSchema.parse("0000"),
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
		]);

		const response = await agent.get(articlesTabPath);

		const doc = parseDoc(response.text);
		// "No links found in this email." would be false — one was found, then skipped.
		expect(panelEmptyStates(doc)).toEqual([
			{ title: "Every link in this email was skipped", body: "See the Skipped tab." },
		]);
		expect(panelCount(doc)).toBe("0 Extracted Articles");
	});

	it("surfaces a truncated notice when the per-email link cap was hit", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "pending" }], {
			truncated: true,
		});

		const response = await agent.get(articlesTabPath);

		const doc = parseDoc(response.text);
		expect(panelNotices(doc)).toEqual(["truncated"]);
		expect(doc.querySelector('[data-test-panel-notice="truncated"]')?.textContent).toBe(
			"Showing the first 1 links found in this email.",
		);
	});

	it("reveals only the first page of cards, with the control inside the appendable container", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, manyCrawledLinks(25));

		const response = await agent.get(articlesTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		expect(Array.from(doc.querySelectorAll("[data-test-inbox-article-card]"))).toHaveLength(20);
		const control = doc.querySelector("[data-test-articles-show-more]");
		assert(control, "the Show more control must offer the remaining cards");
		expect(control.textContent).toBe("Show 5 more");
		expect(control.getAttribute("href")).toBe(
			`${detailPath}?tab=articles&shown=40&utm_source=inbox-email-detail&utm_medium=internal&utm_content=show-more-articles`,
		);
		expect(control.closest("[data-test-inbox-articles]")).not.toBeNull();
	});

	it("renders the cumulative reveal a no-JS Show more navigation asks for", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, manyCrawledLinks(25));

		const response = await agent.get(`${articlesTabPath}&shown=40`);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		expect(Array.from(doc.querySelectorAll("[data-test-inbox-article-card]"))).toHaveLength(25);
		expect(doc.querySelector("[data-test-articles-show-more]")).toBeNull();
	});

	it("polls the Articles panel while extraction has not yet written its meta barrier", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(articlesTabPath);

		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("data-articles-status")).toBe("extracting");
		expect(panel.getAttribute("hx-get")).toContain("/articles");
		expect(panelNotices(doc)).toEqual(["extracting"]);
		expect(doc.querySelector('[data-test-panel-notice="extracting"]')?.textContent).toBe(
			"Looking for links…",
		);
	});

	it("shows the terminal no-links state once extraction wrote its meta with zero links", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedExtractionMeta(fixture);

		const response = await agent.get(articlesTabPath);

		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("data-articles-status")).toBe("terminal");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(panelNotices(doc)).toEqual([]);
		expect(panelEmptyStates(doc)).toEqual([
			{ title: "No links found in this email", body: undefined },
		]);
	});

	it("is terminally empty for an unparsed email, which never runs extraction", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "unparsed");

		const response = await agent.get(articlesTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		expect(renderedPanels(doc)).toEqual(["articles"]);
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("data-articles-status")).toBe("terminal");
		expect(panelEmptyStates(doc)).toEqual([
			{ title: "No links found in this email", body: undefined },
		]);
	});
	it("shows the destination a save resolved for a failed tracker whose preview stopped on another tracker", async () => {
		const tracker = "https://link.mail.beehiiv.com/ss/c/u001.token-for-the-post/4ab/h1/sig";
		const secondTracker = "https://link.mail.beehiiv.com/ss/c/u001.second-hop/4ab/h1/sig";
		const destination = "https://example.com/the-tracked-post";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				ordinal: EmailLinkOrdinalSchema.parse("0000"),
				url: tracker,
				status: "failed",
				failureReason: "blocked",
				resolvedUrl: secondTracker,
			},
		]);
		const save = initResolveSaveIdentity({
			validateUrl: validateSaveableUrl,
			findIdentityRow: fixture.articleStore.findIdentityRow,
			claimAlias: fixture.articleStore.claimAlias,
			resolveWrapperTarget: async (url) => (url === tracker ? { url: destination, contentSourceUrl: tracker } : undefined),
			now: () => new Date("2026-11-18T10:00:00.000Z"),
		});
		assert.equal((await save(tracker)).status, "resolved", "the save must resolve the tracker");
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist");
		await fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved({ userId: user.userId, url: tracker });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const card = doc.querySelector('[data-test-inbox-article-card="0000"]');
		assert(card, "the failed tracker card must render");
		expect(card.querySelector("[data-test-inbox-article-url]")?.textContent).toBe(destination);
	});

	it("shows a historical Substack link as saved only while one of its memberships exists", async () => {
		const tracker = "https://substack.com/redirect/2/synthetic-redirect";
		const destination = "https://newsletter.pragmaticengineer.com/p/example?token=synthetic-subscriber";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), url: tracker, status: "failed", failureReason: "blocked" },
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), url: "https://substack.com/redirect/2/unresolved", status: "failed", failureReason: "blocked" },
		]);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user);
		const article = (url: string) => ({
			url,
			metadata: { title: "Example", siteName: "Example", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(0),
			savedAt: new Date("2026-11-18T10:00:00.000Z"),
		});
		await fixture.articleStore.saveArticleGlobally(article(tracker));
		await fixture.articleStore.setDisplayUrl({ url: tracker, displayUrl: `${destination}&r=reader` });
		const saveDestination = () => fixture.articleStore.saveArticle({
			...article(destination), userId: user.userId, provenance: { kind: "web" }, saveTrigger: "manual",
		});
		await saveDestination();
		await fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved({ userId: user.userId, url: tracker });
		const card = async () => parseDoc((await agent.get(articlesTabPath)).text).querySelector('[data-test-inbox-article-card="0000"]');
		expect((await card())?.querySelector("[data-test-inbox-article-url]")?.textContent).toBe(destination);
		expect((await card())?.querySelector('[data-test-save-state="saved"]')).not.toBeNull();

		await fixture.articleStore.deleteArticle(ReaderArticleHashId.from(destination), user.userId);
		expect((await card())?.querySelector('[data-test-save-state="saved"]')).toBeNull();

		await saveDestination();
		expect((await card())?.querySelector('[data-test-save-state="saved"]')).not.toBeNull();
		expect(await fixture.articleStore.listUserSavesForUrl({ userId: user.userId, url: tracker })).toEqual([]);
		const unresolved = parseDoc((await agent.get(articlesTabPath)).text).querySelector('[data-test-inbox-article-card="0001"]');
		expect(unresolved?.querySelector('[data-test-save-state="saved"]')).toBeNull();
	});
});

describe("Inbox email detail Skipped tab", () => {
	it("lists every skipped link with its reason and a Save form but no report button, no email body", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let bodyReads = 0;
		fixture.inboxEmail.readEmailContent = async () => {
			bodyReads += 1;
			return "<p>body</p>";
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept article" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0001"),
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
			{
				ordinal: EmailLinkOrdinalSchema.parse("0002"),
				url: "https://sponsor.example.com/deal",
				status: "skipped",
				skipReason: "llm-ad",
			},
		]);

		const response = await agent.get(excludedTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		expect(renderedPanels(doc)).toEqual(["excluded"]);
		const excludedTab = doc.querySelector('[data-test-inbox-tab="excluded"]');
		assert(excludedTab, "Skipped tab must render");
		expect(excludedTab.getAttribute("aria-current")).toBe("page");

		// The kept card belongs to the Articles tab and must not leak onto this one.
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(0);
		expect(panelCount(doc)).toBe("2 Skipped");
		expect(panelNotices(doc)).toEqual(["skipped-note"]);
		expect(doc.querySelector('[data-test-panel-notice="skipped-note"]')?.textContent).toBe(
			"These looked like unsubscribe, ad, or menu links — not articles — so they weren't fetched or added.",
		);

		const excludedRow = doc.querySelector('[data-test-inbox-excluded-link="0001"]');
		assert(excludedRow, "excluded row must render");
		const excludedUrl = excludedRow.querySelector("[data-test-inbox-excluded-url]");
		assert(excludedUrl, "excluded row must show its URL");
		// Never a hyperlink: a skipped link was never fetched, so the reader is not
		// invited to click it.
		expect(excludedUrl.tagName).toBe("SPAN");
		expect(excludedUrl.textContent).toBe("https://news.example.com/unsub");
		expect(excludedRow.querySelector("[data-test-inbox-excluded-reason]")?.textContent).toBe(
			"Unsubscribe link",
		);
		expect(
			doc
				.querySelector('[data-test-inbox-excluded-link="0002"]')
				?.querySelector("[data-test-inbox-excluded-reason]")?.textContent,
		).toBe("Advertisement");

		// The "This is an article (report)" button is gone: saving the row is now the
		// report, so a separate report control would only re-log what the save does.
		expect(excludedRow.querySelector("[data-test-inbox-feedback-include]")).toBeNull();

		const saveButton = excludedRow.querySelector("[data-test-inbox-excluded-save]");
		assert(saveButton, "a saveable skipped row must offer Save to All");
		expect(saveButton.getAttribute("id")).toBe("inbox-skipped-0001-save");
		const saveForm = saveButton.closest("form");
		assert(saveForm, "save must submit as a form");
		expect(saveForm.getAttribute("method")).toBe("POST");
		expect(saveForm.getAttribute("action")).toBe(
			`/inbox/${encodeURIComponent(SK)}/links/0001/save?utm_source=inbox-excluded-link&utm_medium=internal&utm_content=save-link`,
		);

		expect(bodyReads).toBe(0);
		expect(doc.querySelector("[data-test-inbox-email-iframe]")).toBeNull();
	});

	it("shows the destination a save resolved for a skipped tracker the reader saved", async () => {
		const tracker = "https://link.mail.beehiiv.com/ss/c/u001.token-for-the-post/4ab/h1/sig";
		const destination = "https://example.com/the-tracked-post";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), url: tracker, status: "skipped", skipReason: "llm-ad" },
		]);
		const save = initResolveSaveIdentity({
			validateUrl: validateSaveableUrl,
			findIdentityRow: fixture.articleStore.findIdentityRow,
			claimAlias: fixture.articleStore.claimAlias,
			resolveWrapperTarget: async (url) => (url === tracker ? { url: destination, contentSourceUrl: tracker } : undefined),
			now: () => new Date("2026-11-18T10:00:00.000Z"),
		});
		assert.equal((await save(tracker)).status, "resolved", "the save must resolve the tracker");
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist");
		await fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved({ userId: user.userId, url: tracker });

		const doc = parseDoc((await agent.get(excludedTabPath)).text);

		const row = doc.querySelector('[data-test-inbox-excluded-link="0000"]');
		assert(row, "the skipped tracker must stay listed on the Skipped tab");
		expect(row.querySelector("[data-test-inbox-excluded-url]")?.textContent).toBe(destination);
	});

	it("lists a social link byte-exact with its reason, count and Save form, alongside the email's kept article", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept article" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0001"),
				url: "https://www.linkedin.com/posts/someone?utm_source=share",
				status: "skipped",
				skipReason: "social-host",
			},
		]);

		const doc = parseDoc((await agent.get(excludedTabPath)).text);

		expect(panelCount(doc)).toBe("1 Skipped");
		expect(doc.querySelector('[data-test-inbox-tab="view"]')?.textContent).toBe("View");
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (1)",
		);
		const row = doc.querySelector('[data-test-inbox-excluded-link="0001"]');
		assert(row, "the social link must stay listed on the Skipped tab");
		expect(row.querySelector("[data-test-inbox-excluded-url]")?.textContent).toContain(
			"https://www.linkedin.com/posts/someone?utm_source=share",
		);
		expect(row.querySelector("[data-test-inbox-excluded-reason]")?.textContent).toBe(
			"Social link — not saved automatically",
		);
		const saveButton = row.querySelector("[data-test-inbox-excluded-save]");
		assert(saveButton, "the social link must offer its Save action");
		expect(saveButton.getAttribute("data-test-save-state")).toBe("unsaved");
	});

	it("shows the destination a skipped tracker link carries, while its save still submits the stored tracker", async () => {
		const tracker = "https://click.tracker.test/c?id=42&url=https%3A%2F%2Fdestination.test%2Fpost";
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), url: tracker, status: "skipped", skipReason: "llm-ad" },
		]);

		const doc = parseDoc((await agent.get(excludedTabPath)).text);

		const row = doc.querySelector('[data-test-inbox-excluded-link="0000"]');
		assert(row, "the skipped tracker must be listed");
		expect(row.querySelector("[data-test-inbox-excluded-url]")?.textContent).toBe("https://destination.test/post");
		const saveForm = row.querySelector("[data-test-inbox-excluded-save]")?.closest("form");
		assert(saveForm, "the skipped tracker must offer its save form");
		const action = saveForm.getAttribute("action");
		assert(action, "the save form must post somewhere");

		const moved = parseDoc((await agent.post(action).set("HX-Request", "true")).text);

		expect(harness.submittedLinks.map((link) => link.url)).toEqual([tracker]);
		expect(moved.querySelector("[data-test-inbox-excluded-moved] [data-test-inbox-excluded-url]")?.textContent).toBe(
			"https://destination.test/post",
		);
		expect(moved.querySelector("[data-test-inbox-live-status]")?.textContent).toContain("https://destination.test/post");
		expect(moved.querySelector("[data-test-inbox-live-status]")?.textContent).not.toContain("click.tracker.test");
	});

	it("offers a skipped link to save as an article", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				ordinal: EmailLinkOrdinalSchema.parse("0000"),
				url: "https://sponsor.example.com/deal",
				status: "skipped",
				skipReason: "llm-ad",
			},
		]);

		const doc = parseDoc((await agent.get(excludedTabPath)).text);

		const saveButton = doc.querySelector("[data-test-inbox-excluded-save]");
		assert(saveButton, "a saveable skipped row must offer its save button");
		expect(saveButton.getAttribute("data-test-save-state")).toBe("unsaved");
		expect(saveButton.textContent?.trim()).toBe("Save as article");
		expect(saveButton.classList.contains("btn--secondary")).toBe(true);
	});

	it("says nothing was skipped when every link was kept", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept article" },
		]);

		const response = await agent.get(excludedTabPath);

		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the Skipped panel must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("terminal");
		expect(panelEmptyStates(doc)).toEqual([
			{ title: "Nothing was skipped in this email", body: undefined },
		]);
		expect(panelCount(doc)).toBe("0 Skipped");
	});

	it("polls the Skipped panel rather than claiming nothing was skipped mid-extraction", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(excludedTabPath);

		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the Skipped panel must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("extracting");
		// Its own fragment: polling /articles would swap the Articles panel in here.
		expect(panel.getAttribute("hx-get")).toContain("/excluded");
		expect(panelNotices(doc)).toEqual(["extracting"]);
		expect(panelEmptyStates(doc)).toEqual([]);
	});

	it("is terminally empty for an unparsed email, which never runs extraction", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "unparsed");

		const response = await agent.get(excludedTabPath);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the Skipped panel must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("terminal");
		expect(panelEmptyStates(doc)).toEqual([
			{ title: "No links found in this email", body: undefined },
		]);
	});
});

const articlesPath = `/inbox/${encodeURIComponent(SK)}/articles`;

describe("Inbox Articles panel poll route", () => {
	it("returns 404 for an email the user does not have", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(articlesPath);

		expect(response.status).toBe(404);
	});

	it("keeps polling, with an incremented count, while extraction is pending", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(`${articlesPath}?poll=1`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-articles-status")).toBe("extracting");
		expect(panel.getAttribute("hx-get")).toContain("poll=2");
		// The tab strip does NOT ride this tick: it would be byte-identical to the
		// one on screen, and an outerHTML swap replaces the tab links rather than
		// editing them, so a reader keyboarding through the tabs would lose focus
		// every few seconds until extraction finished.
		expect(fragmentRoots(doc)).toEqual(["panel:articles"]);
	});

	it("fills the tab counts in on the poll tick that completes extraction", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0001"),
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
		]);

		const response = await agent.get(`${articlesPath}?poll=1`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		// Without this OOB swap the counts would stay withheld until a full reload,
		// even though the panel it ships with already shows the finished card set.
		const tabs = doc.querySelector("[data-test-inbox-tabs]");
		assert(tabs, "the poll fragment must carry the OOB tab strip");
		expect(tabs.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (1)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe(
			"Skipped (1)",
		);
	});

	it("still ships the tab strip when extraction finishes having found nothing", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedExtractionMeta(fixture);

		const response = await agent.get(`${articlesPath}?poll=1`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		// An email whose extraction kept nothing still wrote its meta barrier, so the
		// tab strip ships and reports "(0)": the swap is gated on extraction having
		// finished, not on the count being nonzero.
		const tabs = doc.querySelector("[data-test-inbox-tabs]");
		assert(tabs, "a finished extraction must ship the tab strip even with no links");
		expect(tabs.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(doc.querySelector('[data-test-inbox-tab="articles"]')?.textContent).toBe(
			"Extracted Articles (0)",
		);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe(
			"Skipped (0)",
		);
	});

	it("gives up to a terminal stale notice once the poll budget is spent without a meta barrier", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(`${articlesPath}?poll=301`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-articles-status")).toBe("stale");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(panelAlerts(doc)).toEqual(["stale"]);
		expect(panelNotices(doc)).toEqual([]);
	});

	it("reports a dead-lettered extraction as failed on its first render, not after the budget", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding");
		await fixture.inboxEmail.inboxEmailLinkStore.markLinksExtractionFailed({
			userId: user.userId,
			receivedAtMessageId: SK,
		});

		const response = await agent.get(articlesPath);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-articles-status")).toBe("failed");
		// Terminal on the first tick: no poll URL, and the reader is told the scan
		// failed rather than that the email had no links.
		expect(panel.getAttribute("hx-get")).toBeNull();
		const failed = doc.querySelector('[data-test-alert="failed"]');
		assert(failed, "the failed alert must render");
		expect(failed.getAttribute("data-test-alert-variant")).toBe("error");
		expect(failed.classList.contains("alert--visible")).toBe(true);
		expect(failed.getAttribute("role")).toBe("alert");
		expect(failed.querySelector("[data-test-alert-title]")?.textContent).toBe(
			"Couldn't scan this email for links",
		);
		expect(failed.querySelector("[data-test-alert-message]")?.textContent).toBe(
			"The original message is still on the View tab.",
		);
		// Counts stay withheld — a scan that never ran has no zero to report — so the
		// tick ships only the panel, and no tab strip to rebuild.
		expect(fragmentRoots(doc)).toEqual(["panel:articles"]);
	});

	it("reports the same give-up on the Skipped panel, which describes the same run", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding");
		await fixture.inboxEmail.inboxEmailLinkStore.markLinksExtractionFailed({
			userId: user.userId,
			receivedAtMessageId: SK,
		});

		const response = await agent.get(excludedPath);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("failed");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(panelAlerts(doc)).toEqual(["failed"]);
	});

	it("swaps in the finished card set once extraction wrote its meta", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				ordinal: EmailLinkOrdinalSchema.parse("0000"),
				status: "crawled",
				title: "Crawled headline",
				excerpt: "An excerpt",
				siteName: "Example",
				imageUrl: "https://cdn.test/x.jpg",
			},
		]);

		const response = await agent.get(articlesPath);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-articles-status")).toBe("terminal");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(1);
		expect(doc.querySelector("[data-test-inbox-article-title]")?.textContent).toBe(
			"Crawled headline",
		);
	});
});

const excludedPath = `/inbox/${encodeURIComponent(SK)}/excluded`;

describe("Inbox Skipped panel poll route", () => {
	it("returns 404 for an email the user does not have", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(excludedPath);

		expect(response.status).toBe(404);
	});

	it("keeps polling, with an incremented count, while extraction is pending", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(`${excludedPath}?poll=1`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("extracting");
		expect(panel.getAttribute("hx-get")).toContain("poll=2");
		// It must keep polling its OWN fragment: a shared URL would swap the Articles
		// panel in over this one on the first tick.
		expect(panel.getAttribute("hx-get")).toContain("/excluded");
	});

	it("gives up to a terminal stale notice once the poll budget is spent without a meta barrier", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent.get(`${excludedPath}?poll=301`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("stale");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(panelAlerts(doc)).toEqual(["stale"]);
		expect(panelNotices(doc)).toEqual([]);
	});

	it("swaps in the finished skipped set once extraction wrote its meta", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), status: "crawled", title: "Kept article" },
			{
				ordinal: EmailLinkOrdinalSchema.parse("0001"),
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
		]);

		const response = await agent.get(excludedPath);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const panel = doc.querySelector('[data-test-tab-panel="excluded"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("data-excluded-status")).toBe("terminal");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(doc.querySelectorAll("[data-test-inbox-excluded-link]")).toHaveLength(1);
	});
});

describe("Inbox email detail for a Gmail newsletter kept as an issue", () => {
	const ISSUE_LINKS: Partial<InboxEmailLinkEntry>[] = [ROUTED_LINKS[0], ROUTED_LINKS[1]];

	it("says where the issue was saved and keeps its articles saveable by hand", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ISSUE_LINKS);
		await seedIssueSave(fixture, { readlists: [{ readlist: WORK, label: "Work" }], held: false });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("data-articles-status")).toBe("terminal");
		expect(panelNotices(doc)).toEqual(["decided"]);
		expect(doc.querySelector('[data-test-panel-notice="decided"]')?.textContent).toBe(
			"Saved this issue to All and Work.",
		);
		expect(panelCount(doc)).toBe("2 Extracted Articles");
		expect(
			Array.from(doc.querySelectorAll('[data-test-card-action="save"]')).map((button) =>
				button.getAttribute("data-test-save-state"),
			),
		).toEqual(["unsaved", "unsaved"]);
	});

	it("says the issue was held for a free account", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ISSUE_LINKS);
		await seedIssueSave(fixture, { readlists: [{ readlist: WORK, label: "Work" }], held: true });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		expect(panelNotices(doc)).toEqual(["decided"]);
		expect(doc.querySelector('[data-test-panel-notice="decided"]')?.textContent).toBe(
			"This issue wasn't saved: saving from the Inbox is part of a paid plan.",
		);
	});
});

describe("Inbox email detail for an inbox routed to a readlist", () => {
	const DECIDED: InboxReadlistOutcome = {
		readlist: WORK,
		readlistLabel: "Work",
		decision: "filtered",
		fit: [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), verdict: "keep", reason: "Engineering practice" },
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), verdict: "drop", reason: "A product launch, not engineering" },
		],
	};

	function noticeTexts(doc: ReturnType<typeof parseDoc>): (string | null)[] {
		return Array.from(doc.querySelectorAll("[data-test-panel-notice]"), (notice) => notice.textContent);
	}

	function readlistLineTexts(doc: ReturnType<typeof parseDoc>): (string | null)[] {
		return Array.from(doc.querySelectorAll("[data-test-readlist-line] p > span"), (line) => line.textContent);
	}

	it("says every article went to All and keeps polling while the readlist chooses", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: 2 });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("hx-get")).toBe(`/inbox/${encodeURIComponent(SK)}/articles?poll=1`);
		expect(noticeTexts(doc)).toEqual(["Saved to All.", "Choosing articles for Work…"]);
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(2);
		expect(doc.querySelector('[data-test-inbox-tab="excluded"]')?.textContent).toBe("Skipped (1)");
	});

	it("ends on the readlist line once the readlist decided, every article still listed", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: 2, outcome: DECIDED });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("data-articles-status")).toBe("terminal");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(noticeTexts(doc)).toEqual(["Saved to All."]);
		expect(readlistLineTexts(doc)).toEqual(["1 of 2 also fit Work."]);
		expect(doc.querySelector("#inbox-readlist-line-work")).not.toBeNull();
		expect(
			Array.from(doc.querySelectorAll("[data-test-inbox-article-card]")).map((card) =>
				card.getAttribute("data-test-inbox-article-card"),
			),
		).toEqual(["0000", "0001"]);
	});

	it("shows the readlist line, not the failed line, once a decision replaces a failed one", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, {
			eligibleArticleCount: 2,
			outcome: { readlist: WORK, readlistLabel: "Work", decision: "failed", fit: [] },
		});
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding");
		await fixture.inboxEmail.inboxEmailLinkStore.putReadlistOutcome({
			userId: user.userId,
			receivedAtMessageId: SK,
			outcome: DECIDED,
		});

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		expect(noticeTexts(doc)).toEqual(["Saved to All."]);
		expect(readlistLineTexts(doc)).toEqual(["1 of 2 also fit Work."]);
	});

	it("renders an unsure link like a drop, with no marker", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, {
			eligibleArticleCount: 2,
			outcome: {
				...DECIDED,
				fit: [
					{ ordinal: EmailLinkOrdinalSchema.parse("0000"), verdict: "keep", reason: "Engineering practice" },
					{ ordinal: EmailLinkOrdinalSchema.parse("0001"), verdict: "unsure", reason: "The page gives too little to tell" },
				],
			},
		});

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(noticeTexts(doc)).toEqual(["Saved to All."]);
		expect(readlistLineTexts(doc)).toEqual(["1 of 2 also fit Work."]);
		expect(panel.outerHTML).not.toMatch(/unsure/i);
		expect(panel.outerHTML).not.toContain("The page gives too little to tell");
		expect(doc.querySelectorAll("[data-test-inbox-article-card]")).toHaveLength(2);
	});

	it("lists only triage rows on the Skipped tab", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: 2, outcome: DECIDED });

		const doc = parseDoc((await agent.get(excludedTabPath)).text);

		expect(panelNotices(doc)).toEqual(["skipped-note"]);
		expect(
			Array.from(doc.querySelectorAll("[data-test-inbox-excluded-link]")).map((row) =>
				row.getAttribute("data-test-inbox-excluded-link"),
			),
		).toEqual(["0002"]);
	});

	it("says the readlist could not choose in place of an alert, keeping every article in All", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		await seedRoutedSnapshot(fixture, {
			eligibleArticleCount: 2,
			outcome: { readlist: WORK, readlistLabel: "Work", decision: "failed", fit: [] },
		});

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the Articles panel must render");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(panelAlerts(doc)).toEqual([]);
		expect(noticeTexts(doc)).toEqual(["Saved to All."]);
		expect(readlistLineTexts(doc)).toEqual([
			"Couldn't choose articles for Work. Its links were saved to All. Use Keep in Work on any article you want there.",
		]);
	});
});

describe("Inbox panel poll routes while a readlist decides", () => {
	it("keeps polling the Articles panel like the Gmail path", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [ROUTED_LINKS[0]]);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: 1 });

		const response = await agent.get(`${articlesPath}?poll=4`);

		expect(response.status).toBe(200);
		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("hx-get")).toBe(`${articlesPath}?poll=5`);
	});

	it("stops polling with a still-choosing notice once the budget is spent", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [ROUTED_LINKS[0]]);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: 1 });

		const response = await agent.get(`${articlesPath}?poll=301`);

		const doc = parseDoc(response.text);
		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("hx-get")).toBeNull();
		expect(doc.querySelector('[data-test-panel-notice="deciding"]')?.textContent).toBe(
			"Still choosing articles for Work. Reload later to see the result.",
		);
	});
});

describe("Inbox link feedback route", () => {
	const feedbackPath = `/inbox/${encodeURIComponent(SK)}/links/0000/feedback`;

	it("logs the feedback as an error and redirects back to the Skipped tab", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: string[] = [];
		fixture.shared.logError = (message) => {
			errors.push(message);
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{
				url: "https://news.example.com/unsub",
				status: "skipped",
				skipReason: "list-unsubscribe",
			},
		]);

		const response = await agent.post(`${feedbackPath}`).type("form").send({
			verdict: "should-be-included",
		});

		expect(response.status).toBe(303);
		// Back to the tab the reported row lives on — a skipped link is on Skipped
		// Links, so a fixed &tab=articles would land the reader on a panel that
		// doesn't hold it.
		expect(response.headers.location).toBe(
			`/inbox/${encodeURIComponent(SK)}?tab=excluded&feedback=sent`,
		);
		const confirmation = await agent.get(response.headers.location);
		const notice = parseDoc(confirmation.text).querySelector("[data-test-toast-message]");
		assert(notice, "the followed redirect must confirm the report");
		expect(notice.textContent?.trim()).toBe("Thanks — your report was logged");
		expect(errors).toHaveLength(1);
		assert(errors[0].startsWith("[inbox-link-feedback] "));
		const feedback = JSON.parse(errors[0].slice("[inbox-link-feedback] ".length));
		expect(feedback).toMatchObject({
			verdict: "should-be-included",
			receivedAtMessageId: SK,
			ordinal: "0000",
			url: "https://news.example.com/unsub",
			status: "skipped",
			skipReason: "list-unsubscribe",
		});
		expect(feedback).not.toHaveProperty("userId");
	});

	it("redirects an exclude verdict on a kept link back to the Articles tab", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: string[] = [];
		fixture.shared.logError = (message) => {
			errors.push(message);
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [{ status: "crawled", title: "Kept article" }]);

		const response = await agent.post(`${feedbackPath}`).type("form").send({
			verdict: "should-be-excluded",
		});

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(
			`/inbox/${encodeURIComponent(SK)}?tab=articles&feedback=sent`,
		);
		const confirmation = await agent.get(response.headers.location);
		const notice = parseDoc(confirmation.text).querySelector("[data-test-toast-message]");
		assert(notice, "the followed redirect must confirm the report on the Articles tab");
		expect(errors).toHaveLength(1);
	});

	it("renders the confirmation toast ahead of the active tab panel, so a no-JS reader meets it before the panel instead of last in the page", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.logError = () => {};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [{ status: "crawled", title: "Kept article" }]);

		const response = await agent.post(`${feedbackPath}`).type("form").send({
			verdict: "should-be-excluded",
		});
		const confirmation = await agent.get(response.headers.location);
		const doc = parseDoc(confirmation.text);

		const toast = doc.querySelector("[data-test-toast]");
		const panel = doc.querySelector("[data-test-tab-panel]");
		assert(toast, "the confirmation toast must render");
		assert(panel, "the active tab panel must render");
		expect(toast.compareDocumentPosition(panel) & toast.DOCUMENT_POSITION_FOLLOWING).toBe(
			toast.DOCUMENT_POSITION_FOLLOWING,
		);
	});

	it("picks the tab from the link's status, not from the verdict", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.logError = () => {};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [
			{ url: "https://news.example.com/unsub", status: "skipped", skipReason: "list-unsubscribe" },
		]);

		// Crossed on purpose: every other case pairs a skipped link with an include
		// verdict, so keying the redirect off the verdict would pass them all. The row
		// is skipped, so it is on the Skipped tab whatever the reader claims.
		const response = await agent.post(`${feedbackPath}`).type("form").send({
			verdict: "should-be-excluded",
		});

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(
			`/inbox/${encodeURIComponent(SK)}?tab=excluded&feedback=sent`,
		);
	});

	it("returns 404 for a link that does not exist", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: string[] = [];
		fixture.shared.logError = (message) => {
			errors.push(message);
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent
			.post(`/inbox/${encodeURIComponent(SK)}/links/0009/feedback`)
			.type("form")
			.send({ verdict: "should-be-included" });

		expect(response.status).toBe(404);
		expect(errors).toHaveLength(0);
	});

	it("returns 404 for an ordinal that is not four digits", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");

		const response = await agent
			.post(`/inbox/${encodeURIComponent(SK)}/links/not-an-ordinal/feedback`)
			.type("form")
			.send({ verdict: "should-be-included" });

		expect(response.status).toBe(404);
	});

	it("redirects without logging when the verdict is malformed", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const errors: string[] = [];
		fixture.shared.logError = (message) => {
			errors.push(message);
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, [{ status: "pending" }]);

		const response = await agent.post(`${feedbackPath}`).type("form").send({
			verdict: "not-a-verdict",
		});

		expect(response.status).toBe(303);
		expect(errors).toHaveLength(0);
	});
});

describe("Inbox email detail filtered by a readlist's call", () => {
	const SCIENCE = ReadlistSlugSchema.parse("science");
	const WORK_CALL: InboxReadlistOutcome = {
		readlist: WORK,
		readlistLabel: "Work",
		decision: "filtered",
		fit: [
			{ ordinal: EmailLinkOrdinalSchema.parse("0000"), verdict: "keep", reason: "Engineering practice" },
			{ ordinal: EmailLinkOrdinalSchema.parse("0001"), verdict: "drop", reason: "A product launch" },
		],
	};

	function cardOrdinals(doc: ReturnType<typeof parseDoc>): (string | null)[] {
		return Array.from(doc.querySelectorAll("[data-test-inbox-article-card]"), (card) =>
			card.getAttribute("data-test-inbox-article-card"),
		);
	}

	async function setUpDecided(input: { links: Partial<InboxEmailLinkEntry>[]; outcome: InboxReadlistOutcome }) {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.logError = () => {};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, input.links);
		await seedRoutedSnapshot(fixture, { eligibleArticleCount: input.links.length, outcome: input.outcome });
		return { agent };
	}

	it.each([
		{ show: "fit", ordinals: ["0000"] },
		{ show: "rest", ordinals: ["0001"] },
	])("lists only the cards that match show=$show", async ({ show, ordinals }) => {
		const { agent } = await setUpDecided({ links: ROUTED_LINKS, outcome: WORK_CALL });

		const doc = parseDoc((await agent.get(`${articlesTabPath}&readlist=work&show=${show}`)).text);

		expect(cardOrdinals(doc)).toEqual(ordinals);
		expect(doc.querySelector(`[data-test-readlist-filter="${show}"]`)?.getAttribute("aria-current")).toBe("true");
	});

	it("pages the filtered cards and keeps the filter on Show more", async () => {
		const links = manyCrawledLinks(25);
		const { agent } = await setUpDecided({
			links,
			outcome: {
				...WORK_CALL,
				fit: links.map((_link, index) => ({
					ordinal: formatEmailLinkOrdinal(index),
					verdict: index < 22 ? ("keep" as const) : ("drop" as const),
					reason: "Engineering practice",
				})),
			},
		});

		const doc = parseDoc((await agent.get(`${articlesTabPath}&readlist=work&show=fit`)).text);

		expect(cardOrdinals(doc)).toHaveLength(20);
		const control = doc.querySelector("[data-test-articles-show-more]");
		assert(control, "the Show more control must offer the remaining fitting cards");
		expect(control.textContent).toBe("Show 2 more");
		const href = new URL(control.getAttribute("href") ?? "", TEST_APP_ORIGIN);
		expect(href.searchParams.get("readlist")).toBe("work");
		expect(href.searchParams.get("show")).toBe("fit");
		const revealed = parseDoc((await agent.get(`${articlesTabPath}&shown=40&readlist=work&show=fit`)).text);
		expect(cardOrdinals(revealed)).toHaveLength(22);
		const rest = parseDoc((await agent.get(`${articlesTabPath}&readlist=work&show=rest`)).text);
		expect(cardOrdinals(rest)).toEqual(["0022", "0023", "0024"]);
	});

	it("keeps the filter on the next poll of the Articles panel while another readlist decides", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seed(fixture, "received");
		await seedLinks(fixture, ROUTED_LINKS);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist");
		await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
			userId: user.userId,
			receivedAtMessageId: SK,
			meta: {
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [
					{ readlist: WORK, label: "Work" },
					{ readlist: SCIENCE, label: "Science" },
				],
				eligibleArticleCount: 2,
				savesHeld: false,
			},
		});
		await fixture.inboxEmail.inboxEmailLinkStore.putReadlistOutcome({
			userId: user.userId,
			receivedAtMessageId: SK,
			outcome: WORK_CALL,
		});

		const doc = parseDoc((await agent.get(`${articlesPath}?poll=1&readlist=work&show=fit`)).text);

		const panel = doc.querySelector('[data-test-tab-panel="articles"]');
		assert(panel, "the panel fragment must render");
		expect(panel.getAttribute("hx-get")).toBe(`${articlesPath}?poll=2&readlist=work&show=fit`);
		expect(cardOrdinals(doc)).toEqual(["0000"]);
	});

	it("mounts an empty status toast when nothing was just chosen", async () => {
		const { agent } = await setUpDecided({ links: ROUTED_LINKS, outcome: WORK_CALL });

		const doc = parseDoc((await agent.get(articlesTabPath)).text);

		const mount = doc.querySelector("#status-toast");
		assert(mount, "the page must carry the status toast mount the fit route swaps");
		expect(mount.textContent?.trim()).toBe("");
	});

	it("confirms a keep with an Undo form that posts the reversal with the page state", async () => {
		const { agent } = await setUpDecided({ links: ROUTED_LINKS, outcome: WORK_CALL });

		const doc = parseDoc(
			(await agent.get(`${articlesTabPath}&readlist=work&show=rest&fit=keep&in=work&link=0001`)).text,
		);

		const toast = doc.querySelector("#status-toast");
		assert(toast, "the page must carry the status toast");
		expect(toast.querySelector("[data-test-toast-message]")?.textContent).toBe("Adding to Work…");
		const undo = toast.querySelector("form");
		assert(undo, "the toast must offer Undo");
		expect(undo.getAttribute("method")?.toUpperCase()).toBe("POST");
		const action = new URL(undo.getAttribute("action") ?? "", TEST_APP_ORIGIN);
		expect(action.pathname).toBe(`/inbox/${encodeURIComponent(SK)}/links/0001/fit`);
		expect(Object.fromEntries(action.searchParams)).toEqual({
			tab: "articles",
			readlist: "work",
			show: "rest",
			utm_source: "inbox-toast",
			utm_medium: "internal",
			utm_content: "undo-fit",
		});
		expect(
			Object.fromEntries(
				Array.from(undo.querySelectorAll('input[type="hidden"]'), (input) => [
					input.getAttribute("name"),
					input.getAttribute("value"),
				]),
			),
		).toEqual({ readlist: "work", verdict: "undo" });
	});

	it("carries the filter back from the feedback form", async () => {
		const { agent } = await setUpDecided({ links: ROUTED_LINKS, outcome: WORK_CALL });

		const response = await agent
			.post(`/inbox/${encodeURIComponent(SK)}/links/0000/feedback`)
			.type("form")
			.send({ verdict: "should-be-excluded", readlist: "work", show: "fit" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`${detailPath}?tab=articles&readlist=work&show=fit&feedback=sent`);
	});
});

describe("Inbox email detail in the apps", () => {
	const APP = "platform=ios&shell=app";
	const detailPath = `/inbox/${encodeURIComponent(SK)}`;
	const BOOST = {
		"hx-boost": "true",
		"hx-target": "main",
		"hx-select": "main",
		"hx-swap": "outerHTML show:none",
	};

	function boostOf(element: Element): Record<string, string | null> {
		return Object.fromEntries(Object.keys(BOOST).map((name) => [name, element.getAttribute(name)]));
	}

	function expectEveryOwnUrlMarked(html: string): void {
		const urls = [...JSDOM.fragment(html).querySelectorAll("*")].flatMap((element) =>
			["href", "action", "hx-get", "hx-post"]
				.map((name) => element.getAttribute(name) ?? "")
				.filter((url) => url.startsWith("/inbox")),
		);
		expect(urls).not.toEqual([]);
		expect(urls.filter((url) => !url.endsWith(APP))).toEqual([]);
	}

	async function openApp() {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		return { fixture, agent };
	}

	it("renders the page without the site chrome, its back link closing the sheet and its tabs swapping in place", async () => {
		const { fixture, agent } = await openApp();
		await seed(fixture, "received");

		const response = await agent.get(`${detailPath}?${APP}`);

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer")).toHaveLength(0);
		const back = doc.querySelector("[data-test-inbox-back]");
		expect(back?.getAttribute("href")).toBe("readplace://reader/close");
		expect(back?.textContent?.trim()).toBe("Back");
		const tabs = [...doc.querySelectorAll("[data-test-inbox-tab]")];
		expect(tabs).toHaveLength(3);
		for (const tab of tabs) expect(boostOf(tab)).toEqual(BOOST);
		expect(doc.querySelectorAll('script[src="/client-dist/menu.client.js"]')).toHaveLength(1);
		expectEveryOwnUrlMarked(response.text);
	});

	it("keeps the site chrome, the Inbox back link and plain tab links on the web, even with a platform marker", async () => {
		const { fixture, agent } = await openApp();
		await seed(fixture, "received");

		const doc = new JSDOM((await agent.get(`${detailPath}?platform=ios`)).text).window.document;

		expect(doc.body.querySelectorAll(":scope > header")).toHaveLength(1);
		const back = doc.querySelector("[data-test-inbox-back]");
		expect(back?.getAttribute("href")).toBe(
			"/inbox?utm_source=inbox-email-detail&utm_medium=internal&utm_content=back-to-inbox",
		);
		expect(back?.textContent?.trim()).toBe("Inbox");
		const articles = doc.querySelector('[data-test-inbox-tab="articles"]');
		assert(articles, "the Articles tab must render");
		expect(articles.outerHTML).not.toContain("hx-");
		expect(articles.getAttribute("href")).toBe(
			`${detailPath}?tab=articles&utm_source=inbox-mail-tabs&utm_medium=internal&utm_content=articles`,
		);
		expect(doc.querySelectorAll('script[src="/client-dist/menu.client.js"]')).toHaveLength(1);
	});

	it("answers a missing email with a chromeless 404 whose only link closes the sheet", async () => {
		const { agent } = await openApp();

		const response = await agent.get(`${detailPath}?${APP}`);

		expect(response.status).toBe(404);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer")).toHaveLength(0);
		expect(doc.querySelector("h1")?.textContent).toBe("Page not found");
		expect([...doc.querySelectorAll("main a")].map((link) => link.getAttribute("href"))).toEqual([
			"readplace://reader/close",
		]);
	});

	it("keeps the marker on every control of a paged Articles tab and leaves article links plain", async () => {
		const { fixture, agent } = await openApp();
		await seed(fixture, "received");
		await seedLinks(
			fixture,
			Array.from({ length: 41 }, (_, index) => ({
				ordinal: formatEmailLinkOrdinal(index),
				url: `https://example.com/post-${index}`,
			})),
		);

		const page = await agent.get(`${detailPath}?tab=articles&${APP}`);
		const more = await agent.get(`${detailPath}/articles/more?shown=40&${APP}`);

		expectEveryOwnUrlMarked(page.text);
		expectEveryOwnUrlMarked(more.text);
		const card = JSDOM.fragment(page.text).querySelector("[data-test-inbox-article-url]");
		expect(card?.getAttribute("href")).toBe("https://example.com/post-0");
		expect(card?.closest("[hx-boost]")).toBeNull();
		expect(JSDOM.fragment(more.text).querySelectorAll("[data-test-articles-show-more]")).toHaveLength(1);
	});

	it.each(["articles", "excluded"])(
		"keeps the marker while the %s panel polls and on the tab strip its last tick ships",
		async (panel) => {
			const { fixture, agent } = await openApp();
			await seed(fixture, "received");

			const page = await agent.get(`${detailPath}?tab=${panel}&${APP}`);
			const section = JSDOM.fragment(page.text).querySelector(`[data-test-tab-panel="${panel}"]`);
			assert(section, "the panel must render");
			expect(section.closest("[hx-boost], [hx-select]")).toBeNull();
			const pollUrl = section.getAttribute("hx-get");
			assert(pollUrl, "the panel polls while extraction runs");
			expectEveryOwnUrlMarked((await agent.get(pollUrl)).text);

			await seedLinks(fixture, [
				{ ordinal: formatEmailLinkOrdinal(0) },
				{ ordinal: formatEmailLinkOrdinal(1), status: "skipped", skipReason: "llm-ad" },
			]);
			const finished = await agent.get(pollUrl);

			expectEveryOwnUrlMarked(finished.text);
			const tabs = [...JSDOM.fragment(finished.text).querySelectorAll("[data-test-inbox-tab]")];
			expect(tabs).toHaveLength(3);
			for (const tab of tabs) expect(boostOf(tab)).toEqual(BOOST);
		},
	);

	it("returns a report to the same tab inside the sheet", async () => {
		const { fixture, agent } = await openApp();
		await seed(fixture, "received");
		await seedLinks(fixture, [{ status: "crawled" }]);

		const response = await agent
			.post(`${detailPath}/links/0000/feedback?${APP}`)
			.type("form")
			.send({ verdict: "should-be-excluded" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`${detailPath}?tab=articles&feedback=sent&${APP}`);
	});
});
