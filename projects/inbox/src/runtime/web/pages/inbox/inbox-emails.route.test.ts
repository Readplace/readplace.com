import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import {
	AliasNameSchema,
	InboxAddressSchema,
	type InboxEmailEntry,
	MessageIdSchema,
	buildInboxHighlightUrl,
} from "@packages/domain/inbox";
import { DisplayNameSchema, type UserId } from "@packages/domain/user";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

function rowStatus(row: Element): string | null | undefined {
	return row.querySelector("[data-test-inbox-email-status]")?.getAttribute("data-test-inbox-email-status");
}

function rowStatusVisible(row: Element): boolean | undefined {
	return row
		.querySelector("[data-test-inbox-email-status]")
		?.classList.contains("inbox-emails__badge--visible");
}

function rowHighlighted(row: Element): string | null {
	return row.getAttribute("data-test-inbox-email-highlighted");
}

function rowLinkCount(row: Element): string | undefined {
	return row.querySelector("[data-test-inbox-email-link-count]")?.textContent ?? undefined;
}

function rowLinkCountRemoved(row: Element): boolean | undefined {
	return row
		.querySelector("[data-test-inbox-email-link-count]")
		?.classList.contains("inbox-emails__link-count--empty");
}

function listCount(doc: Document): string | null | undefined {
	return doc.querySelector("[data-test-inbox-emails-count]")?.textContent;
}

function disabledPaginationKeys(pagination: Element): (string | null)[] {
	return Array.from(pagination.querySelectorAll("[data-test-pagination-disabled]")).map((el) =>
		el.getAttribute("data-test-pagination-disabled"),
	);
}

function navItemKeys(html: string): (string | null)[] {
	const doc = new JSDOM(html).window.document;
	return Array.from(doc.querySelectorAll("[data-test-nav-item]")).map((el) =>
		el.getAttribute("data-test-nav-item"),
	);
}

type EmailEntryInput = { messageId: string; receivedAt: string } & Partial<
	Omit<InboxEmailEntry, "userId" | "messageId" | "receivedAt" | "receivedAtMessageId">
>;

function emailEntry(userId: UserId, input: EmailEntryInput): InboxEmailEntry {
	const messageId = MessageIdSchema.parse(input.messageId);
	const { messageId: _rawMessageId, receivedAt, ...rest } = input;
	return {
		userId,
		recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		senderEmail: "news@example.com",
		subject: "A subject",
		status: "received",
		rawEmailS3Key: `inbound/${messageId}`,
		bodyS3Key: `content/${messageId}/content.html`,
		linkCounts: undefined,
		...rest,
		messageId,
		receivedAt,
		receivedAtMessageId: `${receivedAt}#${messageId}`,
	};
}

async function seedEmails(
	fixture: ReturnType<typeof createDefaultTestAppFixture>,
	entries: (userId: UserId) => InboxEmailEntry[],
): Promise<void> {
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "logged-in user must exist before seeding emails");
	for (const entry of entries(user.userId)) {
		await fixture.inboxEmail.inboxEmailStore.putEmail(entry);
	}
}

describe("Inbox emails list route", () => {
	it("redirects an unauthenticated visitor to /login", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/inbox");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/login");
	});

	it("renders the empty state, noindexed, when the user has no emails", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/inbox");

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const listing = doc.querySelector("[data-test-inbox-emails-listing]");
		assert(listing, "the listing card must stay when the inbox is empty");
		expect(listing.querySelector("[data-test-inbox-emails-empty]")).not.toBeNull();
		expect(doc.querySelector("[data-test-inbox-emails-list]")).toBeNull();
		expect(listCount(doc)).toBe("0 Emails");
		expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
			"noindex, nofollow",
		);
	});

	it("names the reader in the header by the display name set on their account", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before naming it");
		await fixture.auth.setUserDisplayName({
			userId: user.userId,
			displayName: DisplayNameSchema.parse("Inbox Reader"),
		});

		const doc = new JSDOM((await agent.get("/inbox")).text).window.document;

		expect(
			Array.from(doc.querySelectorAll("[data-test-nav-user-name]")).map((name) => name.textContent),
		).toEqual(["Inbox Reader", "Inbox Reader"]);
	});

	it("sends a reader with no forwarding address to Custom Emails to create one", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get("/inbox");

		const doc = new JSDOM(response.text).window.document;
		const empty = doc.querySelector("[data-test-inbox-emails-empty]");
		assert(empty, "empty state must render");
		expect(empty.getAttribute("data-test-inbox-empty-state")).toBe("no-address");
		expect(empty.querySelector("[data-test-inbox-emails-empty-title]")?.textContent).toBe(
			"No emails yet",
		);
		expect(empty.querySelector("[data-test-inbox-emails-empty-body]")?.textContent).toBe(
			"Create a custom email and subscribe to a newsletter with it. Each issue appears here, and Readplace saves the issue, the articles it links to or both to All, whichever you choose.",
		);
		const ctas = Array.from(empty.querySelectorAll("[data-test-inbox-emails-empty-cta]"));
		expect(ctas.map((cta) => cta.getAttribute("data-test-inbox-emails-empty-cta"))).toEqual([
			"create-first-address",
		]);
		expect(ctas[0].getAttribute("href")).toBe(
			"/newsletters/custom-emails?utm_source=inbox-empty&utm_medium=internal&utm_content=create-first-address",
		);
		expect(ctas[0].textContent).toBe("Create my first custom email");
	});

	it("tells a reader who already has a custom email to subscribe with it, offering it to copy in place", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding an address");
		const created = await fixture.inboxAddress.inboxAddressStore.createAddress({
			userId: user.userId,
			domain: "read.place",
			name: AliasNameSchema.parse("inbox"),
			purpose: "user-alias",
			deliveryMode: "links",
		});

		const response = await agent.get("/inbox");

		const doc = new JSDOM(response.text).window.document;
		const empty = doc.querySelector("[data-test-inbox-emails-empty]");
		assert(empty, "empty state must render");
		expect(empty.getAttribute("data-test-inbox-empty-state")).toBe("no-mail");
		expect(empty.querySelector("[data-test-inbox-emails-empty-title]")?.textContent).toBe(
			"No emails yet",
		);
		expect(empty.querySelector("[data-test-inbox-emails-empty-body]")?.textContent).toBe(
			"Subscribe to a newsletter with one of these custom emails, or forward an issue to it. Each issue appears here, and Readplace saves the issue, the articles it links to or both to All, whichever you chose.",
		);
		expect(
			Array.from(empty.querySelectorAll("[data-test-inbox-emails-empty-cta]")).map((cta) =>
				cta.getAttribute("data-test-inbox-emails-empty-cta"),
			),
		).toEqual([]);

		const rows = Array.from(empty.querySelectorAll("[data-test-inbox-empty-address]"));
		expect(rows).toHaveLength(1);
		expect(
			rows[0].querySelector("[data-test-inbox-empty-address-name]")?.textContent,
		).toBe("inbox");
		expect(rows[0].querySelector("input")?.getAttribute("value")).toBe(created.address);
		const copy = rows[0].querySelector("[data-clipboard-copy]");
		assert(copy, "copy button must render alongside the address");
		expect(copy.getAttribute("data-clipboard-text")).toBe(created.address);
		expect(
			doc.querySelector('script[src="/client-dist/clipboard-copy.client.js"]'),
		).not.toBeNull();
	});

	it("lists every active address on the empty state, leaving disabled ones out", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding addresses");
		for (const name of ["inbox", "my-newsletter"]) {
			await fixture.inboxAddress.inboxAddressStore.createAddress({
				userId: user.userId,
				domain: "read.place",
				name: AliasNameSchema.parse(name),
				purpose: "user-alias",
				deliveryMode: "links",
			});
		}
		const retired = await fixture.inboxAddress.inboxAddressStore.createAddress({
			userId: user.userId,
			domain: "read.place",
			name: AliasNameSchema.parse("substack"),
			purpose: "user-alias",
			deliveryMode: "links",
		});
		await fixture.inboxAddress.inboxAddressStore.disableAddress({
			userId: user.userId,
			address: retired.address,
		});

		const response = await agent.get("/inbox");

		const list = new JSDOM(response.text).window.document.querySelector(
			"[data-test-inbox-empty-addresses]",
		);
		assert(list, "address list must render");
		const names = Array.from(
			list.querySelectorAll("[data-test-inbox-empty-address-name]"),
		).map((el) => el.textContent);
		expect(names).toEqual(["inbox", "my-newsletter"]);
	});

	it("lists exactly the reader's own addresses, leaving Gmail forwarding and readlist addresses out", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "logged-in user must exist before seeding addresses");
		const store = fixture.inboxAddress.inboxAddressStore;
		const own = await store.createAddress({ userId: user.userId, domain: "read.place", name: AliasNameSchema.parse("inbox"), purpose: "user-alias", deliveryMode: "links" });
		await store.createAddress({ userId: user.userId, domain: "read.place", name: AliasNameSchema.parse("gmail"), purpose: "gmail-forwarding" });
		await store.createAddress({ userId: user.userId, domain: "read.place", name: AliasNameSchema.parse("gmail"), purpose: "gmail-readlist" });

		const response = await agent.get("/inbox");

		const list = new JSDOM(response.text).window.document.querySelector("[data-test-inbox-empty-addresses]");
		assert(list, "address list must render");
		expect(
			Array.from(list.querySelectorAll("[data-test-inbox-empty-address] input"), (input) => input.getAttribute("value")),
		).toEqual([own.address]);
	});

	it("drops the setup CTA once mail has arrived", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seedEmails(fixture, (userId) => [
			emailEntry(userId, { messageId: "<m1@x>", receivedAt: "2026-06-24T09:00:00.000Z" }),
		]);

		const response = await agent.get("/inbox");

		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelectorAll("[data-test-inbox-emails-row]")).toHaveLength(1);
		expect(doc.querySelector("[data-test-inbox-emails-empty]")).toBeNull();
	});

	it("links the Custom Emails button to the custom emails screen", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const doc = new JSDOM((await agent.get("/inbox")).text).window.document;

		const button = doc.querySelector("[data-test-inbox-manage-addresses]");
		assert(button, "the Custom Emails button must render");
		expect(button.textContent).toBe("My Custom Emails");
		expect(button.getAttribute("href")).toBe(
			"/newsletters/custom-emails?utm_source=inbox-emails&utm_medium=internal&utm_content=manage-addresses",
		);
	});

	it("describes what appears in Inbox and where each source is saved", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const doc = new JSDOM((await agent.get("/inbox")).text).window.document;

		const lede = doc.querySelector("[data-test-inbox-emails-lede]");
		assert(lede, "the Inbox lede must render");
		expect(lede.textContent).toBe(
			"Newsletters sent to your custom emails or forwarded from enabled Gmail senders appear here. Your choice for each custom email or Gmail sender controls whether Readplace saves the issue itself, every article link or both. It checks what it saves against your saved readlist preferences.",
		);
	});

	it("shows the Inbox nav entry on the list page", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		const inbox = await agent.get("/inbox");

		expect(navItemKeys(inbox.text)).toContain("inbox");
		expect(
			new JSDOM(inbox.text).window.document.querySelector("[data-test-inbox-emails]"),
		).not.toBeNull();
	});

	it("renders received, unparsed, and rejected emails newest-first with badges and links", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		// Pin the clock so the relative-mode assertion stays deterministic: under the
		// default real-time clock these fixed receivedAt instants would eventually
		// cross the relative cutoff and render as `date` instead of `relative`.
		fixture.shared.now = () => new Date("2026-06-24T12:00:00.000Z");
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seedEmails(fixture, (userId) => [
			emailEntry(userId, {
				messageId: "<r1@x>",
				receivedAt: "2026-06-24T07:00:00.000Z",
				senderEmail: "a@example.com",
				subject: "",
				status: "rejected",
				bodyS3Key: undefined,
			}),
			emailEntry(userId, {
				messageId: "<r2@x>",
				receivedAt: "2026-06-24T08:00:00.000Z",
				senderEmail: "b@example.com",
				subject: "Could not render me",
				status: "unparsed",
				bodyS3Key: undefined,
			}),
			emailEntry(userId, {
				messageId: "<r3@x>",
				receivedAt: "2026-06-24T09:00:00.000Z",
				senderEmail: "c@example.com",
				subject: "Newest digest",
				status: "received",
				recipientAddress: InboxAddressSchema.parse("gmail-a7b2c9@read.place"),
			}),
		]);

		const response = await agent.get("/inbox");

		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const rows = Array.from(doc.querySelectorAll("[data-test-inbox-emails-row]"));
		expect(rows).toHaveLength(3);

		expect(listCount(doc)).toBe("3 Emails");

		const senders = rows.map(
			(row) => row.querySelector("[data-test-inbox-email-sender]")?.textContent,
		);
		expect(senders).toEqual(["c@example.com", "b@example.com", "a@example.com"]);
		const senderTitles = rows.map((row) =>
			row.querySelector("[data-test-inbox-email-sender]")?.getAttribute("title"),
		);
		expect(senderTitles).toEqual(["c@example.com", "b@example.com", "a@example.com"]);
		const recipients = rows.map(
			(row) => row.querySelector("[data-test-inbox-email-recipient]")?.textContent,
		);
		expect(recipients).toEqual(["gmail-a7b2c9@read.place", "in-3f9a2c@read.place", "in-3f9a2c@read.place"]);

		expect(rows.map((row) => row.querySelectorAll("a").length)).toEqual([1, 1, 1]);
		const newestHref = rows[0]
			.querySelector("[data-test-inbox-email-subject]")
			?.getAttribute("href");
		expect(newestHref).toBe(
			`/inbox/${encodeURIComponent("2026-06-24T09:00:00.000Z#<r3@x>")}?utm_source=inbox-emails&utm_medium=internal&utm_content=open-email`,
		);

		expect(rows[2].querySelector("[data-test-inbox-email-subject]")?.textContent).toBe(
			"(no subject)",
		);

		// The received time renders as a localisable <time> baseline carrying the
		// stored UTC ISO in datetime and an enhancement mode for the client script.
		const time = rows[0].querySelector("[data-test-inbox-email-time]");
		assert(time, "received time element must render");
		expect(time.tagName).toBe("TIME");
		expect(time.getAttribute("datetime")).toBe("2026-06-24T09:00:00.000Z");
		expect(time.getAttribute("data-local-time")).toBe("relative");

		// Every row carries its status; only the two that failed to render show it.
		expect(rows.map(rowStatus)).toEqual(["received", "unparsed", "rejected"]);
		expect(rows.map(rowStatusVisible)).toEqual([false, true, true]);
	});

	it("shows an 'N links' badge only on rows whose links have been extracted", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const withLinks = "2026-06-24T09:00:00.000Z#<with@x>";
		await seedEmails(fixture, (userId) => [
			emailEntry(userId, { messageId: "<with@x>", receivedAt: "2026-06-24T09:00:00.000Z" }),
			emailEntry(userId, { messageId: "<none@x>", receivedAt: "2026-06-24T08:00:00.000Z" }),
		]);
		const user = await fixture.auth.findUserByEmail("test@example.com");
		assert(user, "user must exist");
		await fixture.inboxEmail.inboxEmailStore.setEmailLinkCounts({
			userId: user.userId,
			receivedAtMessageId: withLinks,
			linkCounts: { kept: 2, skipped: 1, truncated: false },
		});

		const response = await agent.get("/inbox");

		const rows = Array.from(
			new JSDOM(response.text).window.document.querySelectorAll("[data-test-inbox-emails-row]"),
		);
		// The count element rides every row and collapses when it has nothing to
		// say, so the assertion is over the labels rather than over an absence.
		expect(rows.map(rowLinkCount)).toEqual(["2 links", ""]);
		expect(rows.map(rowLinkCountRemoved)).toEqual([false, true]);
	});

	describe("Pagination", () => {
		function ascendingEmails(userId: UserId, count: number): InboxEmailEntry[] {
			return Array.from({ length: count }, (_, i) =>
				emailEntry(userId, {
					messageId: `<m-${i}@x>`,
					receivedAt: new Date(Date.UTC(2026, 5, 24, 0, i)).toISOString(),
					senderEmail: `sender-${i}@example.com`,
				}),
			);
		}

		it("filters received issues before pagination and keeps the sender in both directions", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 36).map((entry, index) => ({
				...entry,
				senderEmail: index === 0 ? "archive@news.test" : index % 3 === 1 ? "weekly@news.test" : "daily@news.test",
				status: index === 34 ? "rejected" : "received",
			})));

			const first = new JSDOM((await agent.get("/inbox?sender=weekly%40news.test")).text).window.document;
			const menu = first.querySelector("details.menu[data-test-sender-filter]");
			assert(menu);
			expect(menu.querySelector("select")).toBeNull();
			expect(menu.querySelector("form.menu__panel")?.getAttribute("method")).toBe("get");
			expect(Array.from(menu.querySelectorAll("button[name=sender]"), option => option.textContent)).toEqual([
				"All senders", "archive@news.test", "daily@news.test", "weekly@news.test",
			]);
			expect(first.querySelectorAll("[data-test-inbox-emails-row]")).toHaveLength(10);
			expect(menu.querySelector('button[aria-current="true"]')?.textContent).toBe("weekly@news.test");
			expect(menu.querySelector("summary")?.textContent?.trim()).toBe("Senderweekly@news.test");
			const unfiltered = new JSDOM((await agent.get("/inbox")).text).window.document;
			const unfilteredMenu = unfiltered.querySelector("details.menu[data-test-sender-filter]");
			assert(unfilteredMenu);
			expect(unfilteredMenu.querySelector("summary")?.textContent?.trim()).toBe("Filter senders");
			expect(unfilteredMenu.querySelector('button[name=sender][value=""]')?.hasAttribute("aria-current")).toBe(false);
			const older = first.querySelector('[data-test-pagination-link="older"]')?.getAttribute("href");
			assert(older);
			const last = new JSDOM((await agent.get(older)).text).window.document;
			expect(Array.from(last.querySelectorAll("[data-test-inbox-email-sender]"), el => el.textContent)).toEqual(["weekly@news.test"]);
			const newer = last.querySelector('[data-test-pagination-link="newer"]')?.getAttribute("href");
			assert(newer);
			expect(new URL(newer, TEST_APP_ORIGIN).searchParams.get("sender")).toBe("weekly@news.test");
		});

		it("renders the newest page with a boosted nav and only an older link", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 11));

			const response = await agent.get("/inbox");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelectorAll("[data-test-inbox-emails-row]")).toHaveLength(10);
			const pagination = doc.querySelector("[data-test-pagination]");
			assert(pagination, "pagination nav must render");
			expect(pagination.getAttribute("aria-label")).toBe("Pagination");
			expect(pagination.getAttribute("hx-boost")).toBe("true");
			expect(pagination.getAttribute("hx-target")).toBe("main");
			expect(pagination.getAttribute("hx-select")).toBe("main");
			expect(pagination.getAttribute("hx-swap")).toBe("outerHTML show:none");
			const links = Array.from(pagination.querySelectorAll("[data-test-pagination-link]"));
			expect(links.map((link) => link.getAttribute("data-test-pagination-link"))).toEqual([
				"older",
			]);
			expect(links[0].textContent?.trim()).toBe("Older");
			expect(links[0].getAttribute("href")).toBe(
				`/inbox?older=${encodeURIComponent("2026-06-24T00:01:00.000Z#<m-1@x>")}&utm_source=inbox-pagination&utm_medium=internal&utm_content=older`,
			);
			expect(disabledPaginationKeys(pagination)).toEqual(["newer"]);
			const newerEnd = pagination.querySelector("[data-test-pagination-disabled]");
			assert(newerEnd, "the unavailable newer end must still render");
			expect(newerEnd.tagName).toBe("SPAN");
			expect(newerEnd.getAttribute("aria-disabled")).toBe("true");
			expect(newerEnd.textContent?.trim()).toBe("Newer");
			expect(listCount(doc)).toBe("Emails");
		});

		it("shows the oldest email alone beyond the older link, linking back newer", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 11));
			const first = await agent.get("/inbox");
			const olderHref = new JSDOM(first.text).window.document
				.querySelector('[data-test-pagination-link="older"]')
				?.getAttribute("href");
			assert(olderHref, "older link must render on the newest page");

			const response = await agent.get(olderHref);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const rows = Array.from(doc.querySelectorAll("[data-test-inbox-emails-row]"));
			expect(rows).toHaveLength(1);
			expect(rows[0].querySelector("[data-test-inbox-email-sender]")?.textContent).toBe(
				"sender-0@example.com",
			);
			const pagination = doc.querySelector("[data-test-pagination]");
			assert(pagination, "pagination nav must render");
			const links = Array.from(pagination.querySelectorAll("[data-test-pagination-link]"));
			expect(links.map((link) => link.getAttribute("data-test-pagination-link"))).toEqual([
				"newer",
			]);
			expect(links[0].textContent?.trim()).toBe("Newer");
			expect(disabledPaginationKeys(pagination)).toEqual(["older"]);
			expect(listCount(doc)).toBe("Emails");

			const newerHref = links[0].getAttribute("href");
			assert(newerHref, "newer link must carry an href");
			const back = await agent.get(newerHref);
			expect(back.status).toBe(200);
			const backRows = Array.from(
				new JSDOM(back.text).window.document.querySelectorAll("[data-test-inbox-emails-row]"),
			);
			expect(backRows).toHaveLength(10);
			expect(
				backRows[0].querySelector("[data-test-inbox-email-sender]")?.textContent,
			).toBe("sender-10@example.com");
		});

		it("redirects a cursor past the oldest email back to the newest page", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 11));

			const response = await agent.get(
				`/inbox?older=${encodeURIComponent("2026-06-24T00:00:00.000Z#<m-0@x>")}&utm_source=inbox-pagination&utm_medium=internal&utm_content=older`,
			);

			expect(response.status).toBe(302);
			expect(response.headers.location).toBe("/inbox");
			const followed = await agent.get(response.headers.location);
			expect(followed.status).toBe(200);
		});

		it("renders a full single page without a pagination nav", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 10));

			const response = await agent.get("/inbox");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelectorAll("[data-test-inbox-emails-row]")).toHaveLength(10);
			expect(doc.querySelector("[data-test-pagination]")).toBeNull();
			expect(listCount(doc)).toBe("10 Emails");
		});

		it("redirects a cursor on an empty inbox back to the empty state", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/inbox?older=anything");

			expect(response.status).toBe(302);
			expect(response.headers.location).toBe("/inbox");
			const followed = await agent.get(response.headers.location);
			expect(followed.status).toBe(200);
			const doc = new JSDOM(followed.text).window.document;
			const empty = doc.querySelector("[data-test-inbox-emails-empty]");
			assert(empty, "empty state must render after the clamp");
			expect(empty.textContent).toContain("No emails yet");
		});

		it("renders the newest page for a legacy ?page= URL", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			await seedEmails(fixture, (userId) => ascendingEmails(userId, 11));

			const response = await agent.get("/inbox?page=2");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelectorAll("[data-test-inbox-emails-row]")).toHaveLength(10);
		});
	});
});

describe("GET /inbox?highlight", () => {
	it("marks only the named email, so an emailed link points at the right row", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seedEmails(fixture, (userId) => [
			emailEntry(userId, {
				messageId: "<older@x>",
				receivedAt: "2026-06-24T07:00:00.000Z",
				senderEmail: "a@example.com",
				subject: "Older digest",
				status: "received",
			}),
			emailEntry(userId, {
				messageId: "<newest@x>",
				receivedAt: "2026-06-24T09:00:00.000Z",
				senderEmail: "b@example.com",
				subject: "Newest digest",
				status: "received",
			}),
		]);

		const response = await agent.get(
			buildInboxHighlightUrl({
				receivedAtMessageId: "2026-06-24T09:00:00.000Z#<newest@x>",
			}),
		);

		expect(response.status).toBe(200);
		const rows = Array.from(
			new JSDOM(response.text).window.document.querySelectorAll(
				"[data-test-inbox-emails-row]",
			),
		);
		expect(rows.map(rowHighlighted)).toEqual(["true", "false"]);
		expect(rows[0].classList.contains("inbox-emails__row--highlighted")).toBe(true);
		expect(rows[1].classList.contains("inbox-emails__row--plain")).toBe(true);
	});

	it("marks no row when the highlighted email is not the reader's", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		await seedEmails(fixture, (userId) => [
			emailEntry(userId, {
				messageId: "<mine@x>",
				receivedAt: "2026-06-24T09:00:00.000Z",
				senderEmail: "b@example.com",
				subject: "Newest digest",
				status: "received",
			}),
		]);

		const response = await agent.get(
			buildInboxHighlightUrl({ receivedAtMessageId: "2026-06-24T09:00:00.000Z#<other@x>" }),
		);

		const rows = Array.from(
			new JSDOM(response.text).window.document.querySelectorAll(
				"[data-test-inbox-emails-row]",
			),
		);
		expect(rows.map(rowHighlighted)).toEqual(["false"]);
	});
});
