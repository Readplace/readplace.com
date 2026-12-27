import assert from "node:assert/strict";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { GMAIL_SCOPES } from "@packages/provider-contracts/gmail-oauth";
import { initInMemoryGmailIntegration } from "@packages/test-fixtures/providers/gmail-integration";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { JSDOM } from "jsdom";
import { loginAgent, useTestServer } from "../../../test-app";
import { seedInto } from "../../test-helpers/readlist-seed";

const useApp = useTestServer();

type TestAgent = Awaited<ReturnType<typeof loginAgent>>;
type TestHarness = ReturnType<typeof useApp>;

const PURPOSE = "Papers and essays on distributed systems.";

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

function purposeSurfaces(doc: Document) {
	const smart = doc.querySelector("[data-test-smart-filing]");
	assert(smart, "the preferences tab must render its Smart section");
	return { filing: smart.getAttribute("data-test-smart-filing"), card: doc.querySelector("[data-test-readlist-purpose]") !== null };
}

function toggleOf(doc: Document) {
	const form = doc.querySelector('[data-test-form="smart-toggle"]');
	assert(form, "the Smart section must lead with its toggle");
	const checkbox = form.querySelector<HTMLInputElement>('[data-test-field="smart-toggle"]');
	assert(checkbox, "the toggle must carry its checkbox");
	return {
		ticked: checkbox.checked,
		action: form.getAttribute("action"),
		label: checkbox.closest("label")?.textContent?.trim(),
	};
}

function toggleFormOf(doc: Document) {
	const form = doc.querySelector('[data-test-form="smart-toggle"]');
	assert(form, "the Smart section must lead with its toggle");
	const action = new URL(form.getAttribute("action") ?? "", TEST_APP_ORIGIN);
	return {
		method: form.getAttribute("method"),
		path: action.pathname,
		source: action.searchParams.get("utm_source"),
		content: action.searchParams.get("utm_content"),
		htmxPost: form.getAttribute("hx-post") === form.getAttribute("action"),
		htmxGet: form.hasAttribute("hx-get"),
		hiddenFields: form.querySelectorAll('input[type="hidden"]').length,
	};
}

function preferencesPath(slug: string): string {
	return `/queue/queues/${slug}/preferences`;
}

function slugFrom(location: string): string {
	const slug = new URL(location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

async function createReadlist(agent: TestAgent, fields: Record<string, string>): Promise<string> {
	const response = await agent.post("/queue/queues").type("form").send(fields);
	assert.equal(response.status, 303);
	return slugFrom(response.headers.location);
}

async function makeFreePlan(harness: TestHarness): Promise<void> {
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in test user must exist");
	await harness.subscriptionProviders.upsertActive({ userId: user.userId, subscriptionId: "sub_smart", customerId: "cus_smart" });
	await harness.subscriptionProviders.markCancelledByUserId({ userId: user.userId });
}

async function definitionOf(harness: TestHarness, slug: string) {
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in test user must exist");
	const definitions = await harness.articleStore.listReadlistDefinitions(user.userId);
	return definitions.find((definition) => definition.slug === ReadlistSlugSchema.parse(slug));
}

async function setUp() {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	return { harness, agent };
}

describe("creating a Smart Readlist", () => {
	it("creates a manual readlist from a name alone", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });

		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "manual" });
	});

	it("creates a smart readlist holding the purpose on a paid plan", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });

		const definition = await definitionOf(harness, slug);
		expect(definition?.filing).toMatchObject({ mode: "smart", purpose: PURPOSE });
		expect(definition?.filing?.mode).toBe("smart");
	});

	it("sends a free-plan reader to the plans page and creates nothing", async () => {
		const { harness, agent } = await setUp();
		await makeFreePlan(harness);
		const response = await agent.post("/queue/queues").type("form").send({ label: "Systems", smart: "1", purpose: PURPOSE });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/plans");
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user, "the logged-in test user must exist");
		const definitions = await harness.articleStore.listReadlistDefinitions(user.userId);
		expect(definitions.some((definition) => definition.label === "Systems")).toBe(false);
	});

	it("refuses a smart readlist with no purpose and creates nothing", async () => {
		const { harness, agent } = await setUp();
		const response = await agent.post("/queue/queues").type("form").send({ label: "Systems", smart: "1", purpose: "  " });

		expect(response.status).toBe(303);
		expect(new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue_error")).toBe("create_invalid-purpose");
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user, "the logged-in test user must exist");
		const definitions = await harness.articleStore.listReadlistDefinitions(user.userId);
		expect(definitions.some((definition) => definition.label === "Systems")).toBe(false);
	});

	it("re-renders the dialog with the smart option still checked when an htmx create is refused", async () => {
		const { agent } = await setUp();
		const response = await agent.post("/queue/queues").set("HX-Request", "true").type("form").send({ label: "Systems", smart: "1", purpose: "" });

		const doc = parse(response.text);
		const toggle = doc.querySelector<HTMLInputElement>('[data-test-field="smart"]');
		assert(toggle, "the refused form must keep the smart option");
		expect(toggle.checked).toBe(true);
		expect(doc.querySelector("[data-dialog-form-error]")?.textContent).toMatch(/Say what this readlist is for/);
	});

	it("offers the smart option in the nav create dialog, with its own commit label", async () => {
		const { agent } = await setUp();
		const doc = parse((await agent.get("/queue")).text);

		const form = doc.querySelector('[data-test-form="readlist-create"]');
		assert(form, "the nav must render the create dialog");
		expect(form.querySelector('[data-test-field="smart"]')).not.toBeNull();
		expect(form.querySelector('[data-test-field="smart-purpose"]')).not.toBeNull();
		expect(Array.from(form.querySelectorAll(".readlist-name-form__commit-label"), (label) => label.textContent)).toEqual([
			"Create readlist",
			"Create Smart Readlist",
		]);
	});
});

describe("Smart Readlist preferences", () => {
	it("offers a regular readlist its destination controls under an unticked Smart Readlist toggle, first after the tabs", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });
		const doc = parse((await agent.get(preferencesPath(slug))).text);

		const tabs = doc.querySelector("[data-test-filters]");
		expect(tabs?.nextElementSibling?.getAttribute("data-test-smart-filing")).toBe("regular");
		expect(toggleOf(doc)).toEqual({ ticked: false, action: preferencesPath(slug), label: "Make this a Smart Readlist" });
		expect(doc.querySelector("[data-test-readlist-inboxes]")).not.toBeNull();
		expect(doc.querySelector('[data-test-form="smart-convert"]')).toBeNull();
		expect(doc.querySelector('[data-test-form="smart-off"]')).toBeNull();
		expect(doc.querySelector("[data-test-filter-beta]")).not.toBeNull();
	});

	it("previews a ticked toggle as the purpose form alone, loading no inboxes, Gmail newsletters or choices, and storing nothing", async () => {
		const gmail = initInMemoryGmailIntegration({
			grant: { ok: true, grant: { refreshToken: "refresh", accessToken: "access", grantedScope: GMAIL_SCOPES } },
			addresses: initInMemoryInboxAddress({ now: () => new Date() }),
		});
		const fixture = { ...createDefaultTestAppFixture(TEST_APP_ORIGIN), gmailIntegration: gmail.bundle };
		const listAddresses = fixture.inboxAddress.inboxAddressStore.listAddressesByUserId;
		const listed: string[] = [];
		fixture.inboxAddress.inboxAddressStore.listAddressesByUserId = async (userId) => {
			listed.push(userId);
			return listAddresses(userId);
		};
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const slug = await createReadlist(agent, { label: "Reading" });
		const before = await definitionOf(harness, slug);
		listed.length = 0;

		const doc = parse((await agent.get(`${preferencesPath(slug)}?smart_toggle=1&smart=1`)).text);

		const section = doc.querySelector('[data-test-smart-filing="draft"]');
		assert(section, "a ticked toggle must preview the purpose form");
		expect(toggleOf(doc).ticked).toBe(true);
		expect(Array.from(section.querySelectorAll("form"), (form) => form.getAttribute("data-test-form"))).toEqual(["smart-toggle", "smart-convert"]);
		expect(doc.querySelectorAll("[data-test-readlist-inboxes], [data-test-readlist-gmail-senders], [data-test-readlist-choices]")).toHaveLength(0);
		expect(listed).toEqual([]);
		expect(await definitionOf(harness, slug)).toEqual(before);
	});

	it("shows a regular readlist its regular tab when the toggle is submitted unticked", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });
		const doc = parse((await agent.get(`${preferencesPath(slug)}?smart_toggle=1`)).text);

		expect(doc.querySelector("[data-test-smart-filing]")?.getAttribute("data-test-smart-filing")).toBe("regular");
		expect(toggleOf(doc).ticked).toBe(false);
		expect(doc.querySelector("[data-test-readlist-inboxes]")).not.toBeNull();
	});

	it("posts a Smart Readlist's toggle straight to turning it off, with no confirmation to press, and keeps its view under a toggle address", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });

		const doc = parse((await agent.get(preferencesPath(slug))).text);
		const unticked = parse((await agent.get(`${preferencesPath(slug)}?smart_toggle=1`)).text);

		expect(toggleFormOf(doc)).toEqual({
			method: "post",
			path: `${preferencesPath(slug)}/smart/off`,
			source: "queue-preferences",
			content: "smart-off",
			htmxPost: true,
			htmxGet: false,
			hiddenFields: 0,
		});
		expect(doc.querySelector('[data-test-form="smart-off"]')).toBeNull();
		expect(purposeSurfaces(unticked)).toEqual({ filing: "smart", card: true });
		expect(toggleOf(unticked).ticked).toBe(true);
	});

	it("previews a regular readlist's toggle with a get that carries its tracking as fields", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });

		const doc = parse((await agent.get(preferencesPath(slug))).text);

		expect(toggleFormOf(doc)).toEqual({
			method: "get",
			path: preferencesPath(slug),
			source: null,
			content: null,
			htmxPost: false,
			htmxGet: true,
			hiddenFields: 4,
		});
	});

	it("makes a Smart Readlist regular when its toggle is unticked, and smart again with the same purpose when it is ticked back", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let now = new Date("2026-12-10T09:00:00.000Z");
		fixture.shared.now = () => now;
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });

		const off = await agent.post(`${preferencesPath(slug)}/smart/off`).type("form").send({});

		expect(off.status).toBe(303);
		expect(off.headers.location).toBe(`${preferencesPath(slug)}?preferences_saved=1`);
		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "manual", keptPurpose: PURPOSE });
		const regular = parse((await agent.get(preferencesPath(slug))).text);
		expect(purposeSurfaces(regular)).toEqual({ filing: "regular", card: false });
		expect(toggleOf(regular).ticked).toBe(false);
		expect(regular.querySelector("[data-test-readlist-inboxes]")).not.toBeNull();
		expect(toggleFormOf(regular)).toEqual({
			method: "post",
			path: `${preferencesPath(slug)}/smart/on`,
			source: "queue-preferences",
			content: "smart-on",
			htmxPost: true,
			htmxGet: false,
			hiddenFields: 0,
		});

		now = new Date("2026-12-11T09:00:00.000Z");
		const on = await agent.post(`${preferencesPath(slug)}/smart/on`).type("form").send({ smart: "1" });

		expect(on.status).toBe(303);
		expect(on.headers.location).toBe(`${preferencesPath(slug)}?preferences_saved=1`);
		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "smart", purpose: PURPOSE, revision: 3, effectiveAt: now });
		const restored = parse((await agent.get(preferencesPath(slug))).text);
		expect(purposeSurfaces(restored)).toEqual({ filing: "smart", card: true });
		expect(restored.querySelector("[data-test-readlist-purpose-text]")?.textContent).toBe(PURPOSE);
	});

	it("changes nothing when the toggle is submitted as it stands, ticked on a Smart Readlist or unticked on a regular one", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		const smart = await definitionOf(harness, slug);

		const stillTicked = await agent.post(`${preferencesPath(slug)}/smart/off`).type("form").send({ smart: "1" });

		expect(stillTicked.status).toBe(303);
		expect(stillTicked.headers.location).toBe(preferencesPath(slug));
		expect(await definitionOf(harness, slug)).toEqual(smart);

		await agent.post(`${preferencesPath(slug)}/smart/off`);
		const regular = await definitionOf(harness, slug);
		const stillUnticked = await agent.post(`${preferencesPath(slug)}/smart/on`);

		expect(stillUnticked.status).toBe(303);
		expect(stillUnticked.headers.location).toBe(preferencesPath(slug));
		expect(await definitionOf(harness, slug)).toEqual(regular);
	});

	it("opens the purpose form when a readlist that kept no purpose is ticked on", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });

		const response = await agent.post(`${preferencesPath(slug)}/smart/on`).type("form").send({ smart: "1" });

		expect(response.headers.location).toBe(`${preferencesPath(slug)}?smart_toggle=1&smart=1`);
		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "manual" });
	});

	it.each([
		["a readlist the reader does not have", "nobody"],
		["a malformed readlist id", "Not A Slug"],
	])("sends a turn-on for %s back to the readlists", async (_case, slug) => {
		const { agent } = await setUp();

		const response = await agent.post(`${preferencesPath(encodeURIComponent(slug))}/smart/on`).type("form").send({ smart: "1" });

		expect(response.headers.location).toBe("/queue?queue_error=unknown_readlist");
	});

	it("sends a free-plan reader who ticks a turned-off Smart Readlist back on to the plans page, leaving it regular", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		await agent.post(`${preferencesPath(slug)}/smart/off`);
		await makeFreePlan(harness);

		const response = await agent.post(`${preferencesPath(slug)}/smart/on`).type("form").send({ smart: "1" });

		expect(response.headers.location).toBe("/account/plans");
		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "manual", keptPurpose: PURPOSE });
		const doc = parse((await agent.get(preferencesPath(slug))).text);
		expect(doc.querySelector('[data-test-form="smart-toggle"]')).toBeNull();
	});

	it("sends the reader back to the readlists when the readlist disappears between the tick and the write", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const setRule = fixture.articleStore.setSmartReadlistRule;
		let gone = false;
		const harness = useApp({
			...fixture,
			articleStore: {
				...fixture.articleStore,
				setSmartReadlistRule: async (params) => (gone ? { kind: "readlist-gone" as const } : setRule(params)),
			},
		});
		const agent = await loginAgent(harness.server, harness.auth);
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		await agent.post(`${preferencesPath(slug)}/smart/off`);
		gone = true;

		const response = await agent.post(`${preferencesPath(slug)}/smart/on`).type("form").send({ smart: "1" });

		expect(response.headers.location).toBe("/queue?queue_error=unknown_readlist");
	});

	it("names the convert form's purpose field Purpose, with the question as its placeholder", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });
		const doc = parse((await agent.get(`${preferencesPath(slug)}?smart_toggle=1&smart=1`)).text);

		const purpose = doc.querySelector<HTMLTextAreaElement>('[data-test-form="smart-convert"] [data-test-field="smart-purpose"]');
		assert(purpose, "the convert form must carry its purpose field");
		expect(purpose.labels[0]?.textContent).toBe("Purpose");
		expect(purpose.getAttribute("placeholder")).toBe("What should this readlist collect?");
	});

	it("converts a readlist to smart with the purpose", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Reading" });
		const response = await agent.post(`${preferencesPath(slug)}/smart`).type("form").send({ purpose: PURPOSE });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`${preferencesPath(slug)}?preferences_saved=1`);
		const definition = await definitionOf(harness, slug);
		expect(definition?.filing?.mode).toBe("smart");
		expect(definition?.filing).toMatchObject({ mode: "smart", purpose: PURPOSE });
	});

	it("shows a Smart Readlist its Purpose card, edit dialog, a ticked toggle and Sources under its tabs, and no inboxes, Gmail senders or instructions box", async () => {
		const gmail = initInMemoryGmailIntegration({
			grant: { ok: true, grant: { refreshToken: "refresh", accessToken: "access", grantedScope: GMAIL_SCOPES } },
			addresses: initInMemoryInboxAddress({ now: () => new Date() }),
		});
		const harness = useApp({ ...createDefaultTestAppFixture(TEST_APP_ORIGIN), gmailIntegration: gmail.bundle });
		const agent = await loginAgent(harness.server, harness.auth);
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		const doc = parse((await agent.get(preferencesPath(slug))).text);

		expect(doc.querySelector("[data-test-readlist-purpose-text]")?.textContent).toBe(PURPOSE);
		const wizard = doc.querySelector("#readlist-preferences-wizard");
		assert(wizard, "a Smart Readlist must carry its purpose edit dialog");
		expect(wizard.querySelector("textarea")?.textContent).toBe(PURPOSE);
		const ordered = ["[data-test-filters]", '[data-test-smart-filing="smart"]'].map((selector) => {
			const element = doc.querySelector(selector);
			assert(element, `the Smart Readlist's preferences must render ${selector}`);
			return element;
		});
		expect(ordered.slice(1).map((element, index) => Boolean(ordered[index].compareDocumentPosition(element) & ordered[index].DOCUMENT_POSITION_FOLLOWING))).toEqual([true]);
		expect(doc.querySelectorAll("[data-test-readlist-inboxes], [data-test-readlist-gmail-senders]")).toHaveLength(0);
		const section = ordered[1];
		const header = section.querySelector(".readlist-smart__header");
		assert(header, "the Smart section must render its header");
		const afterHeader = header.nextElementSibling;
		assert(afterHeader, "the Smart section must render a body after its header");
		expect(afterHeader.classList.contains("readlist-smart__body--divided")).toBe(false);
		expect(toggleOf(doc).ticked).toBe(true);
		expect(new URL(section.querySelector('[data-test-smart-source="newsletters"]')?.getAttribute("href") ?? "", TEST_APP_ORIGIN).pathname).toBe("/inbox");
		expect(new URL(section.querySelector('[data-test-smart-source="gmail"]')?.getAttribute("href") ?? "", TEST_APP_ORIGIN).pathname).toBe("/newsletters/gmail");
		expect(Array.from(section.querySelectorAll("form"), (form) => form.getAttribute("data-test-form"))).toEqual(["smart-toggle", "smart-check-unread"]);
	});

	it("edits a Smart Readlist's purpose from the Purpose card's form", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		const before = (await definitionOf(harness, slug))?.filing;
		assert(before?.mode === "smart", "the readlist must start smart");

		await agent.post(preferencesPath(slug)).type("form").send({ purpose: "Only consensus papers." });

		const after = (await definitionOf(harness, slug))?.filing;
		assert(after?.mode === "smart", "the readlist must stay smart");
		expect(after.purpose).toBe("Only consensus papers.");
		expect(after.revision).toBe(before.revision + 1);
	});

	it("bumps the revision when the instructions change", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		const before = (await definitionOf(harness, slug))?.filing;
		assert(before?.mode === "smart", "the readlist must start smart");

		await agent.post(`${preferencesPath(slug)}/smart`).type("form").send({ purpose: "Only consensus papers." });

		const after = await definitionOf(harness, slug);
		assert(after?.filing?.mode === "smart", "the readlist must stay smart");
		expect(after.filing.revision).toBeGreaterThan(before.revision);
		expect(after.filing).toMatchObject({ mode: "smart", purpose: "Only consensus papers." });
	});

	it("refuses empty instructions and shows the error beside the purpose box, with the toggle still ticked", async () => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems" });
		const response = await agent.post(`${preferencesPath(slug)}/smart`).type("form").send({ purpose: " " });

		expect(response.headers.location).toBe(`${preferencesPath(slug)}?smart_toggle=1&smart=1&preferences_error=invalid-smart-purpose`);
		const doc = parse((await agent.get(response.headers.location)).text);
		expect(doc.querySelector("[data-test-smart-filing]")?.getAttribute("data-test-smart-filing")).toBe("draft");
		expect(toggleOf(doc).ticked).toBe(true);
		expect(doc.querySelector('[data-test-form="smart-convert"] [data-test-smart-purpose-error]')?.textContent).toMatch(/Say what this readlist is for/);
	});

	it("sends a rule change for a readlist the reader does not own back to the readlists", async () => {
		const { agent } = await setUp();
		const response = await agent.post(`${preferencesPath("nobody")}/smart`).type("form").send({ purpose: PURPOSE });

		expect(new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue_error")).not.toBeNull();
	});

	it("turns a Smart Readlist off on a free plan, keeping its articles and its purpose aside", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		await seedInto(harness, { readlist: slug, url: "https://example.com/raft" });
		await makeFreePlan(harness);

		const paused = parse((await agent.get(preferencesPath(slug))).text);
		expect(paused.querySelector("[data-test-smart-paused]")).not.toBeNull();
		const sources = paused.querySelector('[data-test-smart-source="newsletters"]')?.closest(".readlist-smart__body");
		assert(sources, "a paused Smart Readlist must still render its Sources");
		expect(sources.classList.contains("readlist-smart__body--divided")).toBe(true);

		const response = await agent.post(`${preferencesPath(slug)}/smart/off`);
		expect(response.headers.location).toBe(`${preferencesPath(slug)}?preferences_saved=1`);
		expect((await definitionOf(harness, slug))?.filing).toEqual({ mode: "manual", keptPurpose: PURPOSE });
		expect((await agent.get(`/queue?queue=${slug}`)).text).toContain("https://example.com/raft");
		const removed = parse((await agent.get(preferencesPath(slug))).text);
		expect([purposeSurfaces(paused), purposeSurfaces(removed)]).toEqual([
			{ filing: "smart", card: true },
			{ filing: "regular", card: false },
		]);
	});

	it("tells a free reader in the app that smart matching isn't included, and the web that it is part of a paid plan", async () => {
		const { harness, agent } = await setUp();
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		await makeFreePlan(harness);

		const pausedBody = async (query: string) =>
			parse((await agent.get(`${preferencesPath(slug)}${query}`)).text).querySelector("[data-test-smart-paused-body]")?.textContent;

		expect(await pausedBody("?platform=ios&shell=app")).toBe(
			"Smart matching isn't included in your plan. Untick the box above to make this a regular readlist.",
		);
		expect(await pausedBody("")).toBe(
			"Smart Readlists are part of a paid plan. Upgrade to match new saves again, or untick the box above to make this a regular readlist.",
		);
	});

	it("gives a purpose added, turned off and replaced by a new one revision 3 from the second add's time", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		let now = new Date("2026-11-20T09:00:00.000Z");
		fixture.shared.now = () => now;
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const slug = await createReadlist(agent, { label: "Systems" });

		await agent.post(`${preferencesPath(slug)}/smart`).type("form").send({ purpose: PURPOSE });
		await agent.post(`${preferencesPath(slug)}/smart/off`);
		now = new Date("2026-11-21T09:00:00.000Z");
		await agent.post(`${preferencesPath(slug)}/smart`).type("form").send({ purpose: "Only consensus papers." });

		expect((await definitionOf(harness, slug))?.filing).toEqual({
			mode: "smart",
			purpose: "Only consensus papers.",
			revision: 3,
			effectiveAt: now,
		});
	});

	it("sends a turn-off for a readlist the reader does not own back to the readlists", async () => {
		const { agent } = await setUp();
		const response = await agent.post(`${preferencesPath("nobody")}/smart/off`);

		expect(new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue_error")).not.toBeNull();
	});
});

describe("Smart Readlist marks", () => {
	it("marks a smart readlist's folder with the sparkle and names it a Smart Readlist, with no visible badge", async () => {
		const { agent } = await setUp();
		const smart = await createReadlist(agent, { label: "Research", smart: "1", purpose: PURPOSE });
		const manual = await createReadlist(agent, { label: "Work" });
		await agent.post("/queue/save").type("form").send({ url: "https://example.com/paxos" });
		const doc = parse((await agent.get(`/queue?queue=${smart}`)).text);

		const marked = Array.from(doc.querySelectorAll(`[data-test-readlist="${smart}"], [data-test-readlist-more-entry="${smart}"]`));
		expect(marked.length).toBeGreaterThan(0);
		for (const link of marked) {
			expect(link.getAttribute("aria-label")).toBe("Research, Smart Readlist");
			expect(link.querySelectorAll(":scope > .readlist-nav__icon > svg")).toHaveLength(1);
			expect(link.querySelectorAll(":scope > .readlist-nav__icon > .readlist-nav__smart > svg")).toHaveLength(1);
			expect(link.textContent).toBe("Research");
		}
		const toggles = Array.from(doc.querySelectorAll(".readlist-nav__switcher-toggle"));
		expect(toggles.length).toBeGreaterThan(0);
		for (const toggle of toggles) {
			expect(toggle.querySelector(".readlist-nav__icon > .readlist-nav__smart > svg")).not.toBeNull();
			expect(toggle.querySelector(".readlist-row__main")?.textContent).toContain("Smart Readlist");
		}
		const work = Array.from(doc.querySelectorAll(`[data-test-readlist="${manual}"], [data-test-readlist-more-entry="${manual}"]`));
		expect(work.length).toBeGreaterThan(0);
		expect(work.every((link) => link.querySelector(".readlist-nav__smart") === null && !link.hasAttribute("aria-label"))).toBe(true);
		expect(doc.querySelector(`[aria-label="Work, Smart Readlist"]`)).toBeNull();
		expect(manual).not.toBe(smart);

		const all = parse((await agent.get("/queue")).text);
		const destination = all.querySelector(`[data-test-move-destination="${smart}"]`);
		assert(destination, "the move dialog must offer the smart readlist");
		expect(destination.querySelector(".readlist-row__smart svg")).not.toBeNull();
		expect(all.querySelector(`[data-test-move-destination="${manual}"] .readlist-row__smart`)).toBeNull();
	});

	it("keeps the sparkle and announces a Smart Readlist set as Home by its name, its kind and Home", async () => {
		const { agent } = await setUp();
		const smart = await createReadlist(agent, { label: "AI Coding / LLM", smart: "1", purpose: PURPOSE });
		const listing = parse((await agent.get("/queue?queue=default")).text);
		const form = listing.querySelector<HTMLFormElement>(`[data-test-readlist-menu="${smart}"] form:has([data-test-action="readlist-set-home"])`);
		assert(form, "the smart readlist's menu must offer set-home");
		const saved = await agent.post(form.getAttribute("action") ?? "").type("form").send({
			returnTo: form.querySelector<HTMLInputElement>('[name="returnTo"]')?.value,
		});
		expect(saved.status).toBe(303);
		const doc = parse((await agent.get(`/queue?queue=${smart}`)).text);

		const link = doc.querySelector(`[data-test-readlist="${smart}"]`);
		assert(link, "the rail must list the smart readlist");
		expect(link.getAttribute("aria-label")).toBe("AI Coding / LLM, Smart Readlist, Home");
		expect(link.getAttribute("aria-current")).toBe("page");
		expect(link.querySelector(".readlist-nav__icon > .readlist-nav__smart > svg")).not.toBeNull();
		expect(link.nextElementSibling?.classList.contains("readlist-nav__home")).toBe(true);
	});

	it.each([
		["manual", { label: "Empty" }],
		["smart", { label: "Empty", smart: "1", purpose: PURPOSE }],
	])("keeps the empty-list Preferences action's Beta chip and the Preferences tab's Beta chip on a %s readlist", async (_mode, fields) => {
		const { agent } = await setUp();
		const slug = await createReadlist(agent, fields);
		const empty = parse((await agent.get(`/queue?queue=${slug}`)).text);
		const preferences = parse((await agent.get(preferencesPath(slug))).text);

		const betaActions = Array.from(empty.querySelectorAll(`a[href*="/preferences"]`)).filter((link) => link.textContent?.includes("Beta"));
		expect(betaActions).toHaveLength(1);
		expect(preferences.querySelector('[data-test-filter="preferences"] [data-test-filter-beta]')).not.toBeNull();
	});
});

describe("checking a Smart Readlist's unread articles", () => {
	const DAY = 86_400_000;

	async function startedFrom(prepare: (fixture: ReturnType<typeof createDefaultTestAppFixture>) => void = () => {}) {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const clock = { offset: 0 };
		fixture.shared.now = () => new Date(Date.now() + clock.offset);
		const logged: { message: string; error: Error | undefined }[] = [];
		fixture.shared.logError = (message, error) => {
			logged.push({ message, error });
		};
		prepare(fixture);
		const harness = useApp(fixture);
		const agent = await loginAgent(harness.server, harness.auth);
		const user = await harness.auth.findUserByEmail("test@example.com");
		assert(user, "the logged-in test user must exist");
		const slug = await createReadlist(agent, { label: "Systems", smart: "1", purpose: PURPOSE });
		return { harness, agent, slug, clock, logged, userId: user.userId, published: fixture.checkUnreadSaves.publishedCheckUnreadSaves };
	}

	function unreadPath(slug: string): string {
		return `${preferencesPath(slug)}/smart/unread`;
	}

	function sectionPath(slug: string): string {
		return `${preferencesPath(slug)}#readlist-smart-unread`;
	}

	function sectionOf(doc: Document): Element {
		const section = doc.querySelector("#readlist-smart-unread");
		assert(section, "the Smart section must render its unread check");
		return section;
	}

	function stateOf(doc: Document): string | null {
		return sectionOf(doc).getAttribute("data-test-smart-unread");
	}

	async function otherReadersReadlist(harness: TestHarness): Promise<{ userId: UserId; slug: string }> {
		const other = await harness.auth.createUser({ email: "other@example.com", password: "password123" });
		assert(other.ok, "the other reader must be created");
		const slug = ReadlistSlugSchema.parse("others-list");
		await harness.articleStore.createReadlistDefinition({ userId: other.userId, slug, label: "Others", createdAt: new Date() });
		await harness.articleStore.setSmartReadlistRule({ userId: other.userId, slug, purpose: PURPOSE, effectiveAt: new Date() });
		return { userId: other.userId, slug };
	}

	it("starts one check and lands on the section", async () => {
		const { harness, agent, slug, userId, published } = await startedFrom();
		const before = parse((await agent.get(preferencesPath(slug))).text);
		expect(stateOf(before)).toBe("ready");
		const form = before.querySelector('[data-test-form="smart-check-unread"]');
		assert(form, "a ready check must offer its button");

		const first = await agent.post(form.getAttribute("action") ?? "").type("form").send({});
		const second = await agent.post(unreadPath(slug)).type("form").send({});

		expect([first.status, first.headers.location]).toEqual([303, sectionPath(slug)]);
		expect([second.status, second.headers.location]).toEqual([303, sectionPath(slug)]);
		const check = await harness.articleStore.findUnreadCheck({ userId });
		assert(check, "a press must store its check");
		const filing = (await definitionOf(harness, slug))?.filing;
		assert(filing?.mode === "smart", "the readlist must stay smart");
		expect([check.readlist, check.revision, check.state, check.generation]).toEqual([slug, filing.revision, "running", 0]);
		expect(published).toEqual([{ userId, runId: check.runId, generation: 0 }]);
		expect(stateOf(parse((await agent.get(preferencesPath(slug))).text))).toBe("running");
	});

	it.each([
		{ thrown: new Error("event bus unavailable"), recorded: new Error("event bus unavailable") },
		{ thrown: "event bus unavailable", recorded: new Error("event bus unavailable") },
	])("shows Stopped when the command cannot be sent: $thrown", async ({ thrown, recorded }) => {
		const { harness, agent, slug, userId, logged } = await startedFrom((fixture) => {
			fixture.checkUnreadSaves.publishCheckUnreadSaves = async () => {
				throw thrown;
			};
		});

		const response = await agent.post(unreadPath(slug)).type("form").send({});

		expect([response.status, response.headers.location]).toEqual([303, sectionPath(slug)]);
		const check = await harness.articleStore.findUnreadCheck({ userId });
		assert(check, "a press must store its check");
		expect(logged).toEqual([
			{ message: `[ReadlistPreferences] Failed to send unread check ${check.runId} of readlist ${slug} for user ${userId}`, error: recorded },
		]);
		expect(stateOf(parse((await agent.get(preferencesPath(slug))).text))).toBe("stopped");
	});

	it("answers a poll with the section alone, never stored", async () => {
		const { agent, slug } = await startedFrom();
		await agent.post(unreadPath(slug)).type("form").send({});

		const response = await agent.get(unreadPath(slug)).set("HX-Request", "true");

		expect(response.status).toBe(200);
		expect(response.headers["cache-control"]).toBe("private, no-store");
		const doc = parse(response.text);
		expect(Array.from(doc.body.children, (element) => element.id)).toEqual(["readlist-smart-unread"]);
		expect(stateOf(doc)).toBe("running");
		expect(sectionOf(doc).getAttribute("hx-get")).toBe(unreadPath(slug));
	});

	it("sends a poll to the whole page once the section is gone", async () => {
		const { harness, agent, slug } = await startedFrom();
		await agent.post(unreadPath(slug)).type("form").send({});
		const poll = async (path: string) => {
			const response = await agent.get(path).set("HX-Request", "true");
			return [response.status, response.headers["hx-redirect"]];
		};

		await agent.post(`${preferencesPath(slug)}/smart/off`).type("form").send({});
		expect(await poll(unreadPath(slug))).toEqual([200, preferencesPath(slug)]);

		await agent.post(`${preferencesPath(slug)}/smart/on`).type("form").send({ smart: "1" });
		await makeFreePlan(harness);
		expect(await poll(unreadPath(slug))).toEqual([200, preferencesPath(slug)]);
		const paused = parse((await agent.get(preferencesPath(slug))).text);
		expect(paused.querySelectorAll("#readlist-smart-unread")).toHaveLength(0);
		expect(purposeSurfaces(paused).filing).toBe("smart");

		expect(await poll(unreadPath("gone-readlist"))).toEqual([200, preferencesPath("gone-readlist")]);
		expect(await poll(unreadPath("Not%20A%20Slug"))).toEqual([200, "/queue?queue_error=unknown_readlist"]);
		const typed = await agent.get(unreadPath("gone-readlist"));
		expect([typed.status, typed.headers.location]).toEqual([303, preferencesPath("gone-readlist")]);
	});

	it("refreshes without scripts", async () => {
		const { agent, slug } = await startedFrom();
		await agent.post(unreadPath(slug)).type("form").send({});

		const section = sectionOf(parse((await agent.get(preferencesPath(slug))).text));

		const noscript = section.querySelector("noscript");
		assert(noscript, "a running check must offer a refresh without scripts");
		const link = parse(noscript.innerHTML).querySelector("a");
		assert(link, "the refresh must be a link");
		const target = new URL(link.getAttribute("href") ?? "", TEST_APP_ORIGIN);
		expect([target.pathname, target.hash]).toEqual([preferencesPath(slug), ""]);
		expect(link.getAttribute("href")).not.toContain("#");
	});

	it("starts nothing on a readlist that isn't Smart", async () => {
		const { harness, agent, userId, published } = await startedFrom();
		const regular = await createReadlist(agent, { label: "Reading" });

		const response = await agent.post(unreadPath(regular)).type("form").send({});

		expect([response.status, response.headers.location]).toEqual([303, preferencesPath(regular)]);
		expect(published).toEqual([]);
		expect(await harness.articleStore.findUnreadCheck({ userId })).toBeUndefined();
	});

	it("refuses the check to a locked account, and for another reader's readlist", async () => {
		const { harness, agent, slug, clock, userId, published } = await startedFrom();
		const others = await otherReadersReadlist(harness);

		for (const unknown of [others.slug, "Not%20A%20Slug"]) {
			const response = await agent.post(unreadPath(unknown)).type("form").send({});
			expect([response.status, response.headers.location]).toEqual([303, "/queue?queue_error=unknown_readlist"]);
		}
		clock.offset = 8 * DAY;
		const locked = await agent.post(unreadPath(slug)).set("Accept", "text/html").type("form").send({});

		expect(locked.status).toBe(403);
		expect(published).toEqual([]);
		expect(await harness.articleStore.findUnreadCheck({ userId })).toBeUndefined();
		expect(await harness.articleStore.findUnreadCheck({ userId: others.userId })).toBeUndefined();
	});

	function emptyActionKeys(doc: Document): (string | null)[] {
		return Array.from(doc.querySelectorAll("[data-test-empty-action]"), (action) => action.getAttribute("data-test-empty-action"));
	}

	it("starts a check from the empty Smart Readlist and shows it running there", async () => {
		const { agent, slug, published } = await startedFrom();
		const before = parse((await agent.get(`/queue?queue=${slug}`)).text);
		expect(emptyActionKeys(before)).toEqual(["check-unread"]);
		const form = before.querySelector('[data-test-empty-action="check-unread"]')?.closest("form");
		assert(form, "an empty Smart Readlist must offer the check");

		const response = await agent.post(form.getAttribute("action") ?? "").type("form").send({});

		expect([response.status, response.headers.location]).toEqual([303, sectionPath(slug)]);
		expect(published).toHaveLength(1);
		expect(emptyActionKeys(parse((await agent.get(`/queue?queue=${slug}`)).text))).toEqual(["see-progress"]);
	});

	it("offers the check again on the empty Smart Readlist once its purpose is edited", async () => {
		const { agent, harness, slug, userId } = await startedFrom();
		await agent.post(unreadPath(slug)).type("form").send({});
		await harness.articleStore.setSmartReadlistRule({
			userId,
			slug: ReadlistSlugSchema.parse(slug),
			purpose: "Essays on compilers.",
			effectiveAt: new Date(),
		});

		expect(emptyActionKeys(parse((await agent.get(`/queue?queue=${slug}`)).text))).toEqual(["check-unread"]);
	});

	it("keeps the regular empty state on a free plan", async () => {
		const { harness, agent, slug } = await startedFrom((fixture) => {
			fixture.articleStore.findUnreadCheck = async () => {
				throw new Error("a paused Smart Readlist must not read the check");
			};
		});
		await makeFreePlan(harness);

		const response = await agent.get(`/queue?queue=${slug}`);

		expect(response.status).toBe(200);
		expect(emptyActionKeys(parse(response.text))).toEqual(["preferences"]);
	});

	it("does not read the check when the readlist holds an article", async () => {
		const { harness, agent, slug } = await startedFrom((fixture) => {
			fixture.articleStore.findUnreadCheck = async () => {
				throw new Error("a readlist that holds an article must not read the check");
			};
		});
		await seedInto(harness, { readlist: slug, url: "https://example.com/raft" });

		const response = await agent.get(`/queue?queue=${slug}`);

		expect(response.status).toBe(200);
		expect(emptyActionKeys(parse(response.text))).toEqual([]);
	});

	it("keeps the regular empty state on an empty readlist that isn't Smart, without reading the check", async () => {
		const { agent } = await startedFrom((fixture) => {
			fixture.articleStore.findUnreadCheck = async () => {
				throw new Error("a regular readlist must not read the check");
			};
		});
		const regular = await createReadlist(agent, { label: "Reading" });

		const response = await agent.get(`/queue?queue=${regular}`);

		expect(response.status).toBe(200);
		expect(emptyActionKeys(parse(response.text))).toEqual(["preferences"]);
	});
});
