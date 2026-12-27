import assert from "node:assert/strict";
import { MinutesSchema, newSaveAttemptId } from "@packages/domain/article";
import { InboxAddressSchema, MessageIdSchema, EmailLinkOrdinalSchema, type InboxEmailLinkEntry } from "@packages/domain/inbox";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import request from "supertest";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();
const useMeteredApp = useTestServer({ isDailyLimited: () => true });

const RECEIVED_AT_MESSAGE_ID = "2026-06-24T09:00:00.000Z#<issue-42@tldr.tech>";
const ENCODED_ID = encodeURIComponent(RECEIVED_AT_MESSAGE_ID);
const INBOX_PAGE = `${TEST_APP_ORIGIN}/inbox/${ENCODED_ID}`;

function issueUrlFor(userId: UserId): string {
	return `email://inbox/${encodeURIComponent(userId)}/${ENCODED_ID}`;
}

function parse(html: string) {
	return new JSDOM(html).window.document;
}

async function buildHarness(options: { extraction?: "finished" | "failed" | "pending"; dailySaveLimit?: number; concurrentSave?: true; thirdUrl?: string } = {}) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const { dailySaveLimit } = options;
	if (dailySaveLimit !== undefined) {
		fixture.rateLimit = {
			...fixture.rateLimit,
			rules: { ...fixture.rateLimit.rules, dailySaves: { limit: dailySaveLimit, windowSeconds: 86_400 } },
		};
	}
	if (options.concurrentSave) {
		const save = fixture.articleStore.saveArticle;
		fixture.articleStore.saveArticle = async input => {
			if (input.dailySaveCharge) throw new DailySaveLimitExceeded(input.dailySaveCharge.retryAfterSeconds);
			return save(input);
		};
	}
	const harness = dailySaveLimit === undefined ? useApp(fixture) : useMeteredApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const signedInUser = await fixture.auth.findUserByEmail("test@example.com");
	assert(signedInUser, "loginAgent creates the user it signs in as");
	const { userId } = signedInUser;
	const issueUrl = issueUrlFor(userId);
	const links = fixture.inboxEmail.inboxEmailLinkStore;

	await fixture.articleStore.saveArticle({
		userId,
		url: issueUrl,
		metadata: { title: "TLDR 2026-06-24", siteName: "TLDR", excerpt: "Today's links", wordCount: 480 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "email", senderEmail: "dan@tldr.tech" },
		savedAt: new Date("2026-06-24T09:01:00.000Z"),
		saveTrigger: "manual",
	});
	await fixture.articleStore.setDisplayUrl({ url: issueUrl, displayUrl: INBOX_PAGE });
	await fixture.articleStore.writeContent({ url: issueUrl, content: "<p>Today's links, with commentary.</p>" });
	await fixture.articleCrawl.markCrawlReady({ url: issueUrl });
	const issue = await fixture.articleStore.findArticleByUrl(issueUrl);
	assert(issue, "the seeded issue is saved");

	const putLink = async (entry: Omit<Partial<InboxEmailLinkEntry>, "ordinal"> & { ordinal: string; url: string }) =>
		links.putLink({
			userId,
			receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
			resolvedUrl: undefined,
			status: "pending",
			title: undefined,
			excerpt: undefined,
			siteName: undefined,
			imageUrl: undefined,
			failureReason: undefined,
			skipReason: undefined,
			anchorText: undefined,
			...entry,
			ordinal: EmailLinkOrdinalSchema.parse(entry.ordinal),
		});
	await putLink({ ordinal: "0000", url: "https://a.test/first", status: "crawled", title: "The first story" });
	await putLink({ ordinal: "0001", url: "https://b.test/second" });
	await putLink({ ordinal: "0002", url: options.thirdUrl ?? "https://localhost/admin" });
	if (options.extraction === "failed") {
		await links.markLinksExtractionFailed({ userId, receivedAtMessageId: RECEIVED_AT_MESSAGE_ID });
	} else if (options.extraction !== "pending") {
		await links.putLinksMeta({
			userId,
			receivedAtMessageId: RECEIVED_AT_MESSAGE_ID,
			meta: { truncated: false, extractionFailed: false },
		});
	}

	return { fixture, harness, agent, userId, putLink, issueId: issue.id.value };
}

function panelOf(html: string) {
	const panel = parse(html).querySelector("[data-test-reader-issue-links]");
	assert(panel, "the reader always renders the issue links panel");
	return {
		state: panel.getAttribute("data-issue-links-state"),
		rows: Array.from(panel.querySelectorAll("[data-test-issue-link]")).map((row) => [
			row.getAttribute("data-test-issue-link"),
			row.querySelector("[data-test-issue-link-save-state]")?.getAttribute("data-test-issue-link-save-state"),
		]),
	};
}

it("filters All by source within the current tab and counts shared newsletter links once", async () => {
	const { fixture, agent, userId } = await buildHarness();
	const store = fixture.articleStore;
	const url = "https://a.test/first";
	const params = { userId, url, savedAt: new Date("2026-04-04"), provenance: { kind: "web" } as const,
		metadata: { title: "Shared story", siteName: "News", excerpt: "", wordCount: 80 },
		estimatedReadTime: MinutesSchema.parse(1), saveTrigger: "manual" as const };
	const { saved } = await store.saveArticle(params);
	await store.saveArticle({ ...params, url: "https://b.test/import", bulkSave: true });
	await store.saveArticle({ ...params, url: "https://b.test/uncertain" });
	store.seedUncertainSave({ userId, url: "https://b.test/uncertain" });
	const olderUrl = "https://a.test/older";
	const { saved: older } = await store.saveArticle({ ...params, url: olderUrl, savedAt: new Date("2026-04-03") });
	await store.updateArticleStatus(older.id, userId, "read");
	await store.updateArticleStatus(saved.id, userId, "read");
	for (const sender of ["first@example.org", "second@example.org"]) {
		for (const linkedUrl of [url, url, olderUrl]) {
			await store.recordEmailSender({ userId, url: linkedUrl, readlist: DEFAULT_READLIST_SLUG, senderEmail: sender });
		}
		const result = await agent.get("/queue").query({ source: "sender", sender, tab: "done" }).expect(200);
		expect([...parse(result.text).querySelectorAll("[data-test-article]")].map(card => card.getAttribute("data-test-article")).sort())
			.toEqual([saved.id.value, older.id.value].sort());
		const redirect = await agent.get("/queue").query({ source: "sender", sender, tab: "done", page: "2" }).expect(302);
		const back = new URL(redirect.headers.location, TEST_APP_ORIGIN);
		expect(back.searchParams.get("sender")).toBe(sender);
		const unread = await agent.get("/queue").query({ source: "sender", sender }).expect(200);
		expect(parse(unread.text).querySelectorAll("[data-test-article]")).toHaveLength(0);
	}
	for (const source of ["bulk", "unknown"]) {
		const listing = parse((await agent.get("/queue").query({ source }).expect(200)).text);
		expect(listing.querySelectorAll("[data-test-article]")).toHaveLength(1);
		expect(listing.querySelector("details.readlist__manage:not([open]) details.menu")).toBeTruthy();
		const stalePage = await agent.get("/queue").query({ source, page: 2 }).expect(302);
		expect(new URL(stalePage.headers.location, TEST_APP_ORIGIN).searchParams.get("source")).toBe(source);
	}
});

it("lists the union of the ticked senders, or every sender, and runs a Bulk Action over it", async () => {
	const { fixture, agent, userId, issueId } = await buildHarness();
	const store = fixture.articleStore;
	const senders = ["a@example.org", "b@example.org", "c@example.org"];
	const saved = new Map<string, string>();
	for (const [index, sender] of senders.entries()) {
		const url = `https://union.test/${index}`;
		const { saved: article } = await store.saveArticle({ userId, url, savedAt: new Date(`2026-04-0${index + 5}T00:00:00.000Z`), provenance: { kind: "email", senderEmail: sender },
			metadata: { title: `Story ${index}`, siteName: "News", excerpt: "", wordCount: 80 }, estimatedReadTime: MinutesSchema.parse(1), saveTrigger: "manual" });
		saved.set(sender, article.id.value);
	}
	await store.saveArticle({ userId, url: "https://union.test/web", savedAt: new Date("2026-04-09T00:00:00.000Z"), provenance: { kind: "web" },
		metadata: { title: "Not from a newsletter", siteName: "News", excerpt: "", wordCount: 80 }, estimatedReadTime: MinutesSchema.parse(1), saveTrigger: "manual" });
	const listed = async (query: string) => [...parse((await agent.get(`/queue?${query}`).expect(200)).text).querySelectorAll("[data-test-article]")]
		.map(card => card.getAttribute("data-test-article")).sort();
	expect(await listed("source=sender&sender=a%40example.org&sender=b%40example.org"))
		.toEqual([saved.get("a@example.org"), saved.get("b@example.org")].sort());
	expect(await listed("source=sender&senders=all")).toEqual([...saved.values(), issueId].sort());
	const doc = parse((await agent.get("/queue?source=sender&senders=all").expect(200)).text);
	const form = doc.querySelector("form[action*='/manage/preview']");
	assert(form);
	const action = form.getAttribute("action");
	assert(action);
	const visible = [...form.querySelectorAll<HTMLInputElement>('input[name="visible"]')].map(field => field.value);
	const preview = await agent.post(action).type("form").send({ extent: "all", visible, action: "read" }).expect(303);
	const job = parse((await agent.get(preview.headers.location).expect(200)).text);
	expect(job.querySelector("dd")?.textContent).toBe("4");
	expect(job.querySelector("main")?.textContent).toContain("All newsletter senders");
	await agent.post(`${preview.headers.location}/confirm`).expect(303);
	expect(await listed("source=sender&senders=all&tab=done")).toEqual([...saved.values(), issueId].sort());
});

it("lists only the ticked sender’s saves inside a named readlist and inside Hand Picked", async () => {
	const { fixture, agent, userId } = await buildHarness();
	const store = fixture.articleStore;
	await agent.post("/queue/queues").type("form").send({ label: "Research" }).expect(303);
	const [research] = await store.listReadlistDefinitions(userId);
	const sender = "a@example.org";
	const ids = new Map<string, string>();
	for (const [name, provenance] of [["from-sender", { kind: "email", senderEmail: sender }], ["from-other", { kind: "email", senderEmail: "b@example.org" }], ["from-web", { kind: "web" }]] as const) {
		const save = { userId, url: `https://scoped.test/${name}`, savedAt: new Date("2026-04-05T00:00:00.000Z"), provenance,
			metadata: { title: name, siteName: "News", excerpt: "", wordCount: 80 }, estimatedReadTime: MinutesSchema.parse(1), saveTrigger: "manual" as const };
		const { saved } = await store.saveArticle(save);
		await store.saveReadlistArticle({ ...save, readlist: research.slug });
		await agent.post(`/queue/${saved.id.value}/move`).type("form").send({ from: "default", to: "~hand-picked" }).expect(303);
		ids.set(name, saved.id.value);
	}
	await store.saveArticle({ userId, url: "https://scoped.test/unfiled", savedAt: new Date("2026-04-05T00:00:00.000Z"), provenance: { kind: "email", senderEmail: sender },
		metadata: { title: "unfiled", siteName: "News", excerpt: "", wordCount: 80 }, estimatedReadTime: MinutesSchema.parse(1), saveTrigger: "manual" });
	const listed = async (query: string) => [...parse((await agent.get(`/queue?${query}`).expect(200)).text).querySelectorAll("[data-test-article]")]
		.map(card => card.getAttribute("data-test-article"));
	for (const scope of [`queue=${research.slug}`, "scope=hand-picked"]) {
		expect((await listed(scope)).sort()).toEqual([...ids.values()].sort());
		expect(await listed(`${scope}&source=sender&sender=${encodeURIComponent(sender)}`)).toEqual([ids.get("from-sender")]);
		expect((await listed(`${scope}&source=sender&senders=all`)).sort()).toEqual([ids.get("from-sender"), ids.get("from-other")].sort());
	}
});

it("loads the senders inside the open Filters drawer, keeping the ticks and focusing Select all", async () => {
	const { fixture, agent, userId } = await buildHarness();
	for (const [index, sender] of ["first@example.org", "second@example.org"].entries()) {
		const messageId = MessageIdSchema.parse(`<drawer-${index}>`);
		const receivedAt = `2026-04-0${index + 5}T00:00:00.000Z`;
		await fixture.inboxEmail.inboxEmailStore.putEmail({ userId, senderEmail: sender, receivedAt, messageId, receivedAtMessageId: `${receivedAt}#${messageId}`,
			recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"), subject: "Weekly", status: "received", rawEmailS3Key: "raw", bodyS3Key: "body", linkCounts: undefined });
	}
	const listing = parse((await agent.get("/queue").expect(200)).text);
	const loaders = ["#readlist-filters", ".readlist-discovery__fallback"].map(scope => {
		const button = listing.querySelector(`${scope} button[name="chooseSenders"]`);
		assert(button, `${scope} must offer the sender load`);
		return [button.getAttribute("hx-post") === button.closest("form")?.getAttribute("action"), button.getAttribute("hx-target")];
	});
	const loaded = await agent.post("/queue/filters").set({ "HX-Request": "true", "HX-Trigger-Name": "chooseSenders" }).type("form")
		.send({ chooseSenders: "1", time: "under-5", source: "bulk" }).expect(200);
	const doc = parse(loaded.text);
	const form = doc.body.firstElementChild;
	assert(form, "the answer must hold the Filters form");
	expect(loaders).toEqual([[true, "closest form"], [false, null]]);
	expect({
		root: form.getAttribute("data-test-discovery-form"),
		senders: [...form.querySelectorAll<HTMLInputElement>('input[name="sender"]')].map(input => input.value),
		ticked: [...form.querySelectorAll<HTMLInputElement>("input:checked")].map(input => `${input.name}:${input.value}`),
		focused: [...form.querySelectorAll("[autofocus]")].map(target => target.hasAttribute("data-test-sender-all")),
		loaders: form.querySelectorAll('button[name="chooseSenders"]').length,
		closes: [...form.querySelectorAll("[data-test-action=close-discovery-filters], footer a")].map(close => close.tagName),
	}).toEqual({
		root: "popover",
		senders: ["first@example.org", "second@example.org"],
		ticked: ["time:under-5", "source:sender"],
		focused: [true],
		loaders: 0,
		closes: ["BUTTON"],
	});
});

it.each(["page", "all"])("captures the sender’s saved issue and shared link once for %s removal from Research", async extent => {
	const { fixture, agent, userId, putLink } = await buildHarness({ thirdUrl: "https://a.test/first" });
	const store = fixture.articleStore;
	await agent.post("/queue/queues").type("form").send({ label: "Research" }).expect(303);
	const [research] = await store.listReadlistDefinitions(userId);
	const sender = "daily@example.org";
	const receivedAt = RECEIVED_AT_MESSAGE_ID.split("#")[0];
	const issue = { userId, receivedAt, receivedAtMessageId: RECEIVED_AT_MESSAGE_ID, senderEmail: sender,
		messageId: MessageIdSchema.parse("<issue-42@tldr.tech>"), recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		subject: "Daily", status: "received" as const, rawEmailS3Key: "raw", bodyS3Key: "body", linkCounts: undefined };
	await fixture.inboxEmail.inboxEmailStore.putEmail(issue);
	await fixture.inboxEmail.inboxEmailStore.putEmail({ ...issue, senderEmail: "second@example.org", messageId: MessageIdSchema.parse("<other>"), receivedAtMessageId: `${receivedAt}#<other>` });
	const shared = "https://a.test/first";
	const save = { userId, readlist: research.slug, savedAt: new Date(receivedAt), metadata: { title: "Research", excerpt: "", siteName: "Daily", wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2), provenance: { kind: "email" as const, senderEmail: sender } };
	const { saved } = await store.saveArticle({ ...save, url: shared, saveTrigger: "manual" });
	await agent.post(`/queue/${saved.id.value}/move`).type("form").send({ from: "default", to: "~hand-picked" }).expect(303);
	for (const url of [shared, issueUrlFor(userId)]) {
		await store.saveReadlistArticle({ ...save, url });
	}
	for (const url of Array.from({ length: 99 }, (_, i) => `https://example.org/research/${i}`)) {
		await store.saveReadlistArticle({ ...save, url, provenance: { kind: "web" } });
	}
	const chooser = await agent.post("/queue/filters").query({ queue: research.slug }).type("form").send({ chooseSenders: "1", time: "under-5", saved: "week" }).expect(303);
	const choices = parse((await agent.get(chooser.headers.location).expect(200)).text);
	expect(choices.querySelector("#readlist-applied")).toBeNull();
	const panel = choices.querySelector("#readlist-sender-choices");
	expect(panel?.querySelector('input[value="week"]:checked')).toBeTruthy();
	expect(panel?.querySelector('input[value="under-5"]:checked')).toBeTruthy();
	expect(Array.from(panel?.querySelectorAll<HTMLInputElement>('input[name="sender"]') ?? [], input => input.value)).toEqual(["daily@example.org", "second@example.org"]);
	expect(panel?.querySelector<HTMLInputElement>('input[name="source"][value="sender"]')?.checked).toBe(true);
	const path = `/queue?${new URLSearchParams({ queue: research.slug, source: "sender", sender })}`;
	const doc = parse((await agent.get(path).expect(200)).text);
	const form = doc.querySelector("form[action*='/manage/preview']");
	assert(form);
	const visible = [...form.querySelectorAll<HTMLInputElement>('input[name="visible"]')].map(field => field.value);
	expect(visible).toHaveLength(2);
	const action = form.getAttribute("action");
	assert(action);
	const pickedPath = `/queue?queue=${research.slug}&source=picked&time=under-5`;
	const picked = parse((await agent.get(pickedPath).expect(200)).text);
	expect([...picked.querySelectorAll("[data-test-article]")].map(card => card.getAttribute("data-test-article"))).toEqual([saved.id.value]);
	await agent.get(`${pickedPath}&page=2`).expect(302);
	const pickedForm = picked.querySelector("form[action*='/manage/preview']")?.getAttribute("action");
	assert(pickedForm);
	const pickedPreview = await agent.post(pickedForm).type("form").send({ extent, visible, action: "read", originCreatedAt: research.createdAt.toISOString() }).expect(303);
	const readPreview = parse((await agent.get(pickedPreview.headers.location).expect(200)).text);
	expect(readPreview.querySelector("dd")?.textContent).toBe("1");
	expect(readPreview.querySelector("main")?.textContent).toContain("Under 5 min");
	const body = { extent, visible, action: "remove", originCreatedAt: research.createdAt.toISOString() };
	await agent.post("/queue/filters").type("form").send({ source: "bulk" }).expect(303);
	const { headers } = await agent.post(action).type("form").send(body).expect(303);
	const preview = parse((await agent.get(headers.location).expect(200)).text);
	expect(preview.querySelector("dd")?.textContent).toBe("2");
	expect(preview.querySelector("main")?.textContent).toContain("Also hand-picked: 1");
	expect(preview.querySelector("main form button")?.textContent).toBe("Remove from “Research”");
	const later = "https://a.test/later";
	await putLink({ ordinal: "0003", url: later });
	await store.saveReadlistArticle({ ...save, url: later });
	await agent.post(`${headers.location}/confirm`).expect(303);
	const after = parse((await agent.get(path).expect(200)).text);
	expect(after.querySelectorAll("[data-test-article]")).toHaveLength(1);
	expect(after.querySelector(".readlist__manage")).toBeNull();
	expect(after.querySelector("#readlist-applied")?.textContent).toContain(sender);
	await agent.post(action).type("form").send(body).expect(409);
	expect(await fixture.inboxEmail.inboxEmailStore.getEmail({ userId, receivedAtMessageId: RECEIVED_AT_MESSAGE_ID })).toEqual(issue);
	expect(await store.countArticlesByUser({ userId })).toBe(2);
	await agent.post(`${headers.location}/restore`).expect(303);
	expect(parse((await agent.get(path).expect(200)).text).querySelectorAll("[data-test-article]")).toHaveLength(3);
	const pending = await agent.post(action).type("form").send(body).expect(303);
	await store.deleteReadlistDefinition({ userId, slug: research.slug });
	await agent.post(action).type("form").send(body).expect(409);
	await store.createReadlistDefinition({ ...research, userId, createdAt: new Date(research.createdAt.getTime() + 1000) });
	await agent.post(action).type("form").send(body).expect(409);
	await agent.post(`${pending.headers.location}/confirm`).expect(303);
	expect(parse((await agent.get(path).expect(200)).text).querySelectorAll("[data-test-article]")).toHaveLength(3);
});

it("preserves a nine-link issue and a read article through pick, redelivery and unpick", async () => {
	const { fixture, agent, userId, putLink, issueId } = await buildHarness({ thirdUrl: "https://news.example/2" });
	for (let index = 3; index < 9; index++) {
		await putLink({ ordinal: String(index).padStart(4, "0"), url: `https://news.example/${index}` });
	}
	const article = {
		userId, url: "https://a.test/first",
		provenance: { kind: "email", senderEmail: "dan@tldr.tech" } as const,
		metadata: { title: "First story", excerpt: "", siteName: "Weekly", wordCount: 480 },
		estimatedReadTime: MinutesSchema.parse(2), saveTrigger: "automatic" as const,
	};
	const store = fixture.articleStore;
	const { saved } = await store.saveArticle({ ...article, savedAt: new Date("2026-06-24") });
	const read = await store.updateArticleStatus(saved.id, userId, "read");
	const picked = { userId, personalScope: "picked", status: "read" } as const;
	await agent.post(`/queue/${saved.id.value}/move`).type("form").send({ from: "default", to: "~hand-picked" }).expect(303);
	const firstPick = (await store.findArticleById(saved.id, userId))?.personalPickedAt;
	expect(firstPick).toBeDefined();
	await store.saveArticle({ ...article, savedAt: new Date("2026-06-25") });
	expect(await store.findArticleById(saved.id, userId)).toMatchObject({ status: "read", personalPickedAt: firstPick, readAt: read?.readAt });
	expect(await store.countArticlesByUser(picked)).toBe(1);
	await agent.post(`/queue/${saved.id.value}/delete?scope=hand-picked`).expect(303);
	await store.saveArticle({ ...article, savedAt: new Date("2026-06-26") });
	expect(await store.countArticlesByUser(picked)).toBe(0);
	expect(await store.countArticlesByUser({ userId, status: "read" })).toBe(1);
	expect(panelOf((await agent.get(`/queue/${issueId}/view`)).text).rows).toHaveLength(9);
});

describe("Links in this issue (GET /queue/:id/view)", () => {
	it("lists the issue's article links under its body, each ready to save", async () => {
		const { agent, issueId } = await buildHarness();

		const response = await agent.get(`/queue/${issueId}/view`);

		expect(response.status).toBe(200);
		assert.deepEqual(panelOf(response.text), {
			state: "ready",
			rows: [
				["0000", "unsaved"],
				["0001", "unsaved"],
			],
		});
	});

	it("marks a link the reader already saved from the inbox as saved", async () => {
		const { agent, fixture, userId, issueId } = await buildHarness();
		await fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved({ userId, url: "https://b.test/second" });

		const response = await agent.get(`/queue/${issueId}/view`);

		assert.deepEqual(panelOf(response.text).rows, [
			["0000", "unsaved"],
			["0001", "saved"],
		]);
	});

	it("says the links are still being found before the issue's links are read", async () => {
		const { agent, issueId } = await buildHarness({ extraction: "pending" });

		const response = await agent.get(`/queue/${issueId}/view`);

		assert.equal(panelOf(response.text).state, "extracting");
	});

	it("says the issue's links could not be read when reading them gave up", async () => {
		const { agent, issueId } = await buildHarness({ extraction: "failed" });

		const response = await agent.get(`/queue/${issueId}/view`);

		assert.equal(panelOf(response.text).state, "failed");
	});

	it("keeps the panel hidden on an ordinary article", async () => {
		const { agent, fixture } = await buildHarness();
		await agent.post("/queue/save").type("form").send({ url: "https://example.com/ordinary" });
		const ordinary = await fixture.articleStore.findArticleByUrl("https://example.com/ordinary");
		assert(ordinary, "saving creates the article");

		const response = await agent.get(`/queue/${ordinary.id.value}/view`);

		assert.equal(panelOf(response.text).state, "absent");
	});

	function assertSharingOff(doc: Document, expected: { popovers: readonly string[]; panelBlocks: readonly string[] }) {
		assert.deepEqual(
			Array.from(doc.querySelectorAll(".article-body__actions--top > *"), (slot) => {
				const block = slot.classList.item(0);
				return slot.classList.contains(`${block}--hidden`) ? `${block} (hidden)` : block;
			}),
			[
				"article-body__back-slot",
				"article-body__readlists-slot",
				"article-body__mark-read-slot",
				"article-body__share-slot",
				"article-body__downloads-slot",
				"article-body__more-slot",
			],
		);
		assert.deepEqual(
			Array.from(doc.querySelectorAll("[data-test-reader-menu-panel] > *"), (item) => {
				const block = item.classList.item(0);
				return item.classList.contains(`${block}--hidden`) ? `${block} (hidden)` : block;
			}),
			expected.panelBlocks,
		);
		assert.deepEqual(
			Array.from(doc.querySelectorAll("[data-test-confirm-popover]"), (popover) =>
				popover.getAttribute("data-test-confirm-popover"),
			),
			expected.popovers,
		);
		assert.deepEqual(
			Array.from(
				doc.querySelectorAll(
					'[data-test-action="share-withheld"], [data-test-action="download-withheld"], [data-test-action="menu-share-withheld"], [data-test-action="menu-download-withheld"]',
				),
				(trigger) => [
					trigger.getAttribute("data-test-action"),
					trigger.getAttribute("popovertarget"),
					trigger.getAttribute("aria-disabled"),
				],
			),
			[
				["share-withheld", "reader-sharing-off", "true"],
				["download-withheld", "reader-sharing-off", "true"],
				["menu-share-withheld", "reader-sharing-off", "true"],
				["menu-download-withheld", "reader-sharing-off", "true"],
			],
		);
		const html = doc.documentElement.outerHTML;
		assert.deepEqual(
			[html.includes("/view/inbox/"), html.includes("format=epub"), doc.querySelectorAll("[data-share-url]").length],
			[false, false, 0],
		);
	}

	it("dims Share and the EPUB download on a private newsletter issue, both opening the dialog that says why", async () => {
		const { agent, issueId } = await buildHarness();

		const doc = parse((await agent.get(`/queue/${issueId}/view`)).text);

		assertSharingOff(doc, {
			popovers: ["highlight-note", "exit-confirm", "delete", "sharing-off", "readlist-create"],
			panelBlocks: ["form-field", "article-body__menu-slot", "article-body__menu-slot", "menu__item", "menu__item"],
		});
	});

	it("dims Share and the EPUB download on a private newsletter issue in the app's chromeless reader", async () => {
		const { agent, issueId } = await buildHarness();

		const doc = parse((await agent.get(`/queue/${issueId}/view?shell=app`)).text);

		assert.equal(doc.body.classList.contains("page-reader--chromeless"), true);
		assertSharingOff(doc, {
			popovers: ["highlight-note", "exit-confirm", "delete", "sharing-off", "readlist-create"],
			panelBlocks: ["article-body__listen-slot", "form-field", "article-body__menu-slot", "article-body__menu-slot", "menu__item", "menu__item"],
		});
	});

	it("swaps no EPUB download in when a reader poll for an issue settles", async () => {
		const { agent, issueId } = await buildHarness();

		const response = await agent.get(`/queue/${issueId}/reader?poll=1`);

		const ids = Array.from(parse(response.text).querySelectorAll("[hx-swap-oob]")).map((el) => el.id);
		assert.deepEqual(ids, [
			"highlights-rail",
			"article-body-summary-slot",
			"table-of-contents",
			"reader-article-title",
			"reader-article-meta",
			"document-title",
			"article-body-reader-notice",
		]);
	});

	it("answers someone else's request for an issue's reader as not found", async () => {
		const { harness, issueId } = await buildHarness();

		const response = await request(harness.server).get(`/queue/${issueId}/view`);

		expect(response.status).toBe(404);
	});
});

describe("Saving a link from an issue (POST /queue/:id/issue-links)", () => {
	it("returns to the issue with a daily-limit flag and saves nothing once a metered account's new saves are spent", async () => {
		const { agent, fixture, harness, issueId } = await buildHarness({ dailySaveLimit: 0 });

		const response = await agent
			.post(`/queue/${issueId}/issue-links`)
			.type("form")
			.send({ ordinal: "0001", returnTo: `/queue/${issueId}/view` });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/queue/${issueId}/view?issue_link_daily_limit=0001#issue-links`);
		assert.equal(await fixture.articleStore.findArticleByUrl("https://b.test/second"), null);
		expect(harness.analytics.events).toContainEqual(
			expect.objectContaining({ event: "save_refused", code: "daily_save_limit", path: "/queue/:id/issue-links" }),
		);
	});

	it("shows the limit on the issue when another save uses the last slot before commit", async () => {
		const { agent, issueId } = await buildHarness({ dailySaveLimit: 1, concurrentSave: true });
		const response = await agent
			.post(`/queue/${issueId}/issue-links`)
			.type("form")
			.send({ ordinal: "0001", returnTo: `/queue/${issueId}/view` });
		expect(response.headers.location).toBe(`/queue/${issueId}/view?issue_link_daily_limit=0001#issue-links`);
	});

	it("tells the reader the day's new saves are spent when the refused save returns to the issue", async () => {
		const { agent, issueId } = await buildHarness({ dailySaveLimit: 0 });
		const refused = await agent
			.post(`/queue/${issueId}/issue-links`)
			.type("form")
			.send({ ordinal: "0001", returnTo: `/queue/${issueId}/view` });

		const page = await agent.get(refused.headers.location);

		const notice = new JSDOM(page.text).window.document.querySelector("[data-test-issue-links-daily-limit]");
		assert(notice, "the issue-links panel must show the daily-limit notice");
		expect(notice.textContent).toBe("You've reached today's limit for new saves.");
		expect(notice.parentElement?.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
	});

	it("saves a metered account's issue link while the day's allowance lasts", async () => {
		const { agent, fixture, issueId } = await buildHarness({ dailySaveLimit: 1 });

		const response = await agent
			.post(`/queue/${issueId}/issue-links`)
			.type("form")
			.send({ ordinal: "0001", returnTo: `/queue/${issueId}/view` });

		expect(response.headers.location).toBe(`/queue/${issueId}/view?issue_link_saved=0001#issue-links`);
		assert(await fixture.articleStore.findArticleByUrl("https://b.test/second"), "the link is saved");
		const page = await agent.get(response.headers.location);
		expect(new JSDOM(page.text).window.document.querySelector("[data-test-reader-issue-links] [data-test-daily-save-action]")?.textContent).toBe("View plans");
	});

	it("saves the link into All with the newsletter as where it came from, and returns to the issue with the link marked saved", async () => {
		const { agent, fixture, userId, issueId } = await buildHarness();

		const response = await agent
			.post(`/queue/${issueId}/issue-links`)
			.type("form")
			.send({ ordinal: "0001", returnTo: `/queue/${issueId}/view` });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/queue/${issueId}/view?issue_link_saved=0001#issue-links`);
		const saved = await fixture.articleStore.findArticleByUrl("https://b.test/second");
		assert(saved, "the link is saved as an article");
		const owned = await fixture.articleStore.findArticleById(saved.id, userId);
		assert.deepEqual(owned?.provenance, { kind: "email", senderEmail: "dan@tldr.tech" });
		const back = await agent.get(response.headers.location.replace("#issue-links", ""));
		assert.deepEqual(panelOf(back.text).rows, [
			["0000", "unsaved"],
			["0001", "saved"],
		]);
	});

	it("saves a newsletter click-tracker link under its previously verified publisher", async () => {
		const { agent, fixture, userId, putLink, issueId } = await buildHarness();
		const tracker = "https://javascriptweekly.com/link/100000/rss";
		const publisher = "https://sqlite.org/lang_with.html";
		await putLink({ ordinal: "0003", url: tracker });
		await fixture.articleStore.claimAlias({ aliasUrl: tracker, targetOriginalUrl: publisher, sourceBinding: { contentSourceUrl: tracker, sourceOriginalUrl: publisher }, now: new Date() });

		const response = await agent.post(`/queue/${issueId}/issue-links`).type("form").send({ ordinal: "0003" });

		expect(response.status).toBe(303);
		assert.equal(await fixture.articleStore.findArticleByUrl(tracker), null);
		assert.deepEqual(fixture.wrapperTarget.calls, []);
		const saved = await fixture.articleStore.findArticleByUrl(publisher);
		assert.equal(saved?.url, publisher);
		assert.deepEqual(fixture.submitLink.submitLinks, []);
		assert.deepEqual(fixture.publishedQueueEntryCreated, [{ url: publisher, userId }]);
	});

	it("saves an issue link privately even when its publisher cannot be resolved", async () => {
		const { agent, fixture, userId, putLink, issueId } = await buildHarness();
		const tracker = "https://javascriptweekly.com/link/100000/rss";
		await putLink({ ordinal: "0003", url: tracker });

		const response = await agent.post(`/queue/${issueId}/issue-links`).type("form").send({ ordinal: "0003" });

		expect(response.status).toBe(303);
		assert.equal(await fixture.articleStore.findArticleByUrl(tracker), null);
		assert.deepEqual(fixture.wrapperTarget.calls, []);
		const saved = await fixture.articleStore.findArticlesByUser({ userId });
		assert(saved.articles.some((article) => article.url === tracker));
		expect(fixture.submitLink.submitLinks).toEqual([
			{
				bookmarkCommitted: true,
				requestedAt: expect.any(String),
				url: tracker,
				userId,
				provenance: { kind: "email", senderEmail: "dan@tldr.tech" },
				personalPickAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
				saveTrigger: "manual",
				readlist: "default",
				saveAttemptId: expect.stringMatching(/^[0-9a-f-]{36}$/),
			},
		]);
	});

	it.each([
		{ case: "a link that is not in the issue", ordinal: "0009" },
		{ case: "a malformed link number", ordinal: "first" },
		{ case: "a link that cannot be saved as an article", ordinal: "0002" },
	])("refuses $case", async ({ ordinal }) => {
		const { agent, issueId } = await buildHarness();

		const response = await agent.post(`/queue/${issueId}/issue-links`).type("form").send({ ordinal });

		expect(response.status).toBe(404);
	});

	it("refuses an article that is not a newsletter issue", async () => {
		const { agent, fixture } = await buildHarness();
		await agent.post("/queue/save").type("form").send({ url: "https://example.com/ordinary" });
		const ordinary = await fixture.articleStore.findArticleByUrl("https://example.com/ordinary");
		assert(ordinary, "saving creates the article");

		const response = await agent.post(`/queue/${ordinary.id.value}/issue-links`).type("form").send({ ordinal: "0000" });

		expect(response.status).toBe(404);
	});

	it.each([
		{ case: "an article the reader does not have", id: "0123456789abcdef0123456789abcdef" },
		{ case: "a malformed article id", id: "not-an-id" },
	])("refuses $case", async ({ id }) => {
		const { agent } = await buildHarness();

		const response = await agent.post(`/queue/${id}/issue-links`).type("form").send({ ordinal: "0000" });

		expect(response.status).toBe(404);
	});
});

async function seedPickedResearch(input: { total: number; picked: number }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await fixture.auth.findUserByEmail("test@example.com");
	assert(user, "loginAgent creates the user it signs in as");
	const store = fixture.articleStore;
	await agent.post("/queue/queues").type("form").send({ label: "Research" }).expect(303);
	const [research] = await store.listReadlistDefinitions(user.userId);
	const ids: string[] = [];
	for (let position = 1; position <= input.total; position++) {
		const url = `https://example.org/dense/${position}`;
		const save = { userId: user.userId, url, metadata: { title: `Dense ${position}`, excerpt: "", siteName: "Example", wordCount: 400 },
			estimatedReadTime: MinutesSchema.parse(2), provenance: { kind: "web" as const }, savedAt: new Date(Date.UTC(2026, 10, 30) - position * 60_000) };
		const { saved } = await store.saveArticle({ ...save, saveTrigger: "manual" });
		await store.saveReadlistArticle({ ...save, readlist: research.slug });
		if (position <= input.picked) {
			ids.push(saved.id.value);
			await store.changePersonalPick({ userId: user.userId, url, picked: true, request: { requestedAt: "2026-12-01T00:00:00.000Z", attemptId: newSaveAttemptId() } });
		}
	}
	return { agent, research, ids };
}

it("pages a dense Hand Picked filter on a custom readlist with an exact count", async () => {
	const { agent, research, ids } = await seedPickedResearch({ total: 110, picked: 41 });
	const path = `/queue?queue=${research.slug}&source=picked`;

	const first = parse((await agent.get(path).expect(200)).text);
	const third = parse((await agent.get(`${path}&page=3`).expect(200)).text);
	const counts = new JSDOM(`<main>${(await agent.get(`/queue/counts?queue=${research.slug}&source=picked`).expect(200)).text}</main>`).window.document;

	expect([...first.querySelectorAll("[data-test-article]")].map(card => card.getAttribute("data-test-article"))).toEqual(ids.slice(0, 20));
	expect(first.querySelector("[data-test-pagination-next]")?.tagName).toBe("A");
	expect([...third.querySelectorAll("[data-test-article]")].map(card => card.getAttribute("data-test-article"))).toEqual(ids.slice(40));
	expect(third.querySelector("[data-test-pagination-next]")?.getAttribute("aria-disabled")).toBe("true");
	expect(counts.getElementById("readlist-count")?.textContent).toBe("41 Saved Articles");
	await agent.get(`${path}&page=4`).expect(302);
});

it("re-renders a custom readlist's Hand Picked page without Next once reading a card leaves exactly one page", async () => {
	const { agent, research, ids } = await seedPickedResearch({ total: 110, picked: 21 });

	const res = await agent.post(`/queue/${ids[0]}/status?swap=card&queue=${research.slug}&source=picked`).set("HX-Request", "true").type("form").send({ status: "read" }).expect(200);

	const doc = parse(res.text);
	expect(res.headers["hx-retarget"]).toBe("main");
	expect([...doc.querySelectorAll("[data-test-article-list] [data-test-article]")].map(card => card.getAttribute("data-test-article"))).toEqual(ids.slice(1));
	expect(doc.querySelector("[data-test-pagination-next]")?.getAttribute("aria-disabled")).toBe("true");
});
