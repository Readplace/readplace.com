import assert from "node:assert/strict";
import { AliasNameSchema, formatEmailLinkOrdinal } from "@packages/domain/inbox";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { GmailAccountEmailSchema } from "@packages/domain/gmail";
import { GMAIL_SCOPES } from "@packages/provider-contracts/gmail-oauth";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { initInMemoryGmailIntegration } from "@packages/test-fixtures/providers/gmail-integration";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { JSDOM } from "jsdom";
import { z } from "zod";
import { loginAgent, useTestServer } from "../../../test-app";
import { unmarkedDestinations } from "../../test-helpers/app-surface-links";

const useApp = useTestServer();

const IOS = "platform=ios&shell=app";
const ANDROID = "platform=android&shell=app";
const PURPOSE = "Essays on how teams actually ship.";

type TestAgent = Awaited<ReturnType<typeof loginAgent>>;

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

function preferencesPath(slug: string): string {
	return `/queue/queues/${slug}/preferences`;
}

function onSurface(path: string, surface: string): string {
	return `${path}${path.includes("?") ? "&" : "?"}${surface}`;
}

async function createReadlist(agent: TestAgent, label: string): Promise<string> {
	const response = await agent.post("/queue/queues").type("form").send({ label });
	const slug = new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

function fixtureWithGmail() {
	const gmail = initInMemoryGmailIntegration({
		grant: { ok: true, grant: { refreshToken: "refresh", accessToken: "access", grantedScope: GMAIL_SCOPES } },
		addresses: initInMemoryInboxAddress({ now: () => new Date() }),
	});
	return { fixture: { ...createDefaultTestAppFixture(TEST_APP_ORIGIN), gmailIntegration: gmail.bundle }, gmail };
}

async function signedIn() {
	const { fixture, gmail } = fixtureWithGmail();
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the signed-in reader must exist");
	return { harness, agent, fixture, gmail, userId: user.userId };
}

async function connectGmail(input: { gmail: ReturnType<typeof fixtureWithGmail>["gmail"]; userId: UserId }) {
	const { bundle } = input.gmail;
	const gatewayAddress = await bundle.mintGatewayAddress({ userId: input.userId });
	await bundle.gmailConnectionStore.createConnection({ userId: input.userId, gatewayAddress });
	await bundle.gmailConnectionStore.recordAccountEmail({ userId: input.userId, accountEmail: GmailAccountEmailSchema.parse("reader@gmail.com") });
	await bundle.gmailCredentialsStore.saveCredentials({ userId: input.userId, refreshToken: "refresh", grantedScope: GMAIL_SCOPES });
	await bundle.gmailConnectionStore.markForwardingConfirmed({ userId: input.userId });
}

async function routeInbox(input: { fixture: ReturnType<typeof fixtureWithGmail>["fixture"]; userId: UserId; slug: string }) {
	const { inboxAddressStore, inboxAddressDomain } = input.fixture.inboxAddress;
	const inbox = await inboxAddressStore.createAddress({
		userId: input.userId,
		domain: inboxAddressDomain,
		name: AliasNameSchema.parse("news"),
		purpose: "user-alias",
		deliveryMode: "links",
	});
	await inboxAddressStore.setAddressReadlist({ userId: input.userId, address: inbox.address, readlist: ReadlistSlugSchema.parse(input.slug) });
}

async function recordChoice(input: { harness: ReturnType<typeof useApp>; userId: UserId; slug: string }) {
	const createdAt = new Date(Date.UTC(2026, 10, 3, 8, 1));
	return input.harness.articleStore.recordReadlistFitOverride({
		userId: input.userId,
		readlist: ReadlistSlugSchema.parse(input.slug),
		override: {
			url: "https://example.com/post-1",
			anchorText: "Post 1",
			host: "example.com",
			readerVerdict: "keep",
			receivedAtMessageId: `${createdAt.toISOString()}#msg-1`,
			ordinal: formatEmailLinkOrdinal(1),
			createdAt,
		},
	});
}

function surfaceOfUrl(url: string): [string | null, string | null] {
	const params = new URL(url, TEST_APP_ORIGIN).searchParams;
	return [params.get("platform"), params.get("shell")];
}

const HxLocationSchema = z.looseObject({ path: z.string() });

describe("GET /queue/queues/:slug/preferences in the apps", () => {
	it("renders the readlist's preferences alone, with the way back to the app and every link and form keeping the app marker", async () => {
		const { agent, fixture, userId } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		await agent.post(preferencesPath(slug)).type("form").send({ purpose: PURPOSE });
		await agent.post(`${preferencesPath(slug)}/smart/off`).type("form").send({});
		await routeInbox({ fixture, userId, slug });

		const response = await agent.get(onSurface(preferencesPath(slug), IOS));

		expect(response.status).toBe(200);
		const doc = parse(response.text);
		expect(doc.querySelector("[data-test-app-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
		expect(doc.querySelector(".readlist-app__title")?.textContent).toBe("Preferences for Work");
		expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer, .readlist__rail, [data-test-filters]")).toHaveLength(0);
		expect(doc.querySelector("[data-test-smart-filing]")?.getAttribute("data-test-smart-filing")).toBe("regular");
		expect(doc.querySelector("[data-test-readlist-inboxes]")?.getAttribute("data-test-inboxes-state")).toBe("listed");
		expect(doc.querySelector("[data-test-readlist-gmail-senders]")?.getAttribute("data-test-gmail-senders-state")).toBe("connect");
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("leaves the web page's links and forms unmarked", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const doc = parse((await agent.get(preferencesPath(slug))).text);

		expect(doc.querySelector("[data-test-app-back-link]")).toBeNull();
		expect(unmarkedDestinations(doc, IOS)).toContain(`form[action="${preferencesPath(slug)}"]`);
	});

	it("keeps the app marker on the Gmail sender picker's forms, searches and polls", async () => {
		const { agent, gmail, userId } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		await connectGmail({ gmail, userId });

		const doc = parse((await agent.get(onSurface(preferencesPath(slug), ANDROID))).text);

		expect(doc.querySelector("[data-test-readlist-gmail-senders]")?.getAttribute("data-test-gmail-senders-state")).toBe("picker");
		expect(unmarkedDestinations(doc, ANDROID)).toEqual([]);
	});

	it("keeps the app marker on a Smart Readlist's sources and remembered choices", async () => {
		const { agent, harness, userId } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		await agent.post(preferencesPath(slug)).type("form").send({ purpose: PURPOSE });
		await recordChoice({ harness, userId, slug });

		const doc = parse((await agent.get(onSurface(preferencesPath(slug), IOS))).text);

		expect(doc.querySelector("[data-test-smart-filing]")?.getAttribute("data-test-smart-filing")).toBe("smart");
		expect(doc.querySelectorAll("[data-test-readlist-choice]")).toHaveLength(1);
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("keeps the app marker on the purpose form a ticked Smart toggle opens", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const doc = parse((await agent.get(onSurface(`${preferencesPath(slug)}?smart_toggle=1&smart=1`, IOS))).text);

		expect(doc.querySelector("[data-test-smart-filing]")?.getAttribute("data-test-smart-filing")).toBe("draft");
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("tells an app reader a readlist that no longer exists is gone, with only the way back to the app", async () => {
		const { agent } = await signedIn();

		const response = await agent.get(onSurface(preferencesPath("gone-readlist"), IOS));

		expect(response.status).toBe(200);
		const doc = parse(response.text);
		expect(doc.querySelector("[data-test-readlist-gone] h1")?.textContent).toBe("This readlist no longer exists");
		expect(doc.querySelector("[data-test-readlist-gone] .readlist-app__lede")?.textContent).toBe("Go back to see your other readlists.");
		expect(doc.querySelector("[data-test-app-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("tells an app reader a malformed readlist is gone too", async () => {
		const { agent } = await signedIn();

		const doc = parse((await agent.get(onSurface(preferencesPath("NOT%20A%20SLUG"), IOS))).text);

		expect(doc.querySelector("[data-test-readlist-gone] h1")?.textContent).toBe("This readlist no longer exists");
	});

	it("marks the address bar update after a save so a reload stays in the app", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.get(onSurface(`${preferencesPath(slug)}?preferences_saved=1`, IOS)).set("HX-Request", "true");

		expect(surfaceOfUrl(response.headers["hx-replace-url"])).toEqual(["ios", "app"]);
	});
});

describe("Preferences writes in the apps", () => {
	it("lands a saved purpose back on the app page", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.post(onSurface(preferencesPath(slug), IOS)).type("form").send({ purpose: PURPOSE });

		expect(response.status).toBe(303);
		expect(surfaceOfUrl(response.headers.location)).toEqual(["ios", "app"]);
	});

	it("lands a purpose saved from the dialog back on the app page", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.post(onSurface(preferencesPath(slug), IOS)).set("HX-Request", "true").type("form").send({ purpose: PURPOSE });

		expect(surfaceOfUrl(HxLocationSchema.parse(JSON.parse(response.headers["hx-location"])).path)).toEqual(["ios", "app"]);
	});

	it("hands a refused purpose back in a dialog that still posts from the app", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		await agent.post(preferencesPath(slug)).type("form").send({ purpose: PURPOSE });

		const response = await agent.post(onSurface(preferencesPath(slug), IOS)).set("HX-Request", "true").type("form").send({ purpose: " " });

		expect(response.status).toBe(422);
		const form = parse(`<body>${response.text}</body>`);
		expect(form.querySelector("textarea")?.value).toBe(" ");
		expect(unmarkedDestinations(form, IOS)).toEqual([]);
	});

	it("sends a refused purpose posted without the dialog back to the app page with the reason", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.post(onSurface(preferencesPath(slug), IOS)).type("form").send({ purpose: " " });

		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect([location.searchParams.get("preferences_error"), ...surfaceOfUrl(response.headers.location)]).toEqual(["invalid-purpose", "ios", "app"]);
	});

	it("keeps the app marker when a Smart purpose is refused", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.post(onSurface(`${preferencesPath(slug)}/smart`, IOS)).type("form").send({ purpose: "" });

		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect([location.searchParams.get("preferences_error"), ...surfaceOfUrl(response.headers.location)]).toEqual(["invalid-smart-purpose", "ios", "app"]);
	});

	it("keeps the app marker through each way the Smart toggle answers", async () => {
		const { agent } = await signedIn();
		const kept = await createReadlist(agent, "Work");
		await agent.post(preferencesPath(kept)).type("form").send({ purpose: PURPOSE });
		const fresh = await createReadlist(agent, "Later");

		const off = await agent.post(onSurface(`${preferencesPath(kept)}/smart/off`, IOS)).type("form").send({});
		const on = await agent.post(onSurface(`${preferencesPath(kept)}/smart/on`, IOS)).type("form").send({ smart: "1" });
		const unwritten = await agent.post(onSurface(`${preferencesPath(fresh)}/smart/on`, IOS)).type("form").send({ smart: "1" });

		expect([off, on, unwritten].map((response) => new URL(response.headers.location, TEST_APP_ORIGIN).search)).toEqual([
			`?preferences_saved=1&${IOS}`,
			`?preferences_saved=1&${IOS}`,
			`?smart_toggle=1&smart=1&${IOS}`,
		]);
	});

	it("keeps the app marker and the section anchor when an email address is created", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");

		const response = await agent.post(onSurface(`${preferencesPath(slug)}/inboxes/create`, IOS)).type("form").send({ name: "work news" });

		const location = new URL(response.headers.location, TEST_APP_ORIGIN);
		expect([location.searchParams.get("inbox_created"), location.hash, ...surfaceOfUrl(response.headers.location)]).toEqual([
			"work-news",
			"#readlist-inboxes",
			"ios",
			"app",
		]);
	});

	it("keeps the app marker when a remembered choice is removed", async () => {
		const { agent, harness, userId } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		const id = await recordChoice({ harness, userId, slug });

		const response = await agent.post(onSurface(`${preferencesPath(slug)}/overrides/${encodeURIComponent(id)}/delete`, IOS));

		expect(surfaceOfUrl(response.headers.location)).toEqual(["ios", "app"]);
	});

	it("keeps the app marker on the unread check", async () => {
		const { agent } = await signedIn();
		const slug = await createReadlist(agent, "Work");
		await agent.post(preferencesPath(slug)).type("form").send({ purpose: PURPOSE });
		const path = `${preferencesPath(slug)}/smart/unread`;
		const ready = parse((await agent.get(onSurface(preferencesPath(slug), IOS))).text);
		const action = ready.querySelector('[data-test-form="smart-check-unread"]')?.getAttribute("action");
		assert(action, "a ready check must offer its form");
		expect(surfaceOfUrl(action)).toEqual(["ios", "app"]);

		const pressed = await agent.post(action).type("form").send({});

		expect([pressed.status, pressed.headers.location]).toEqual([303, `${preferencesPath(slug)}?${IOS}#readlist-smart-unread`]);
		const running = parse((await agent.get(pressed.headers.location)).text).querySelector("#readlist-smart-unread");
		assert(running, "the running check must render in the app");
		expect(running.getAttribute("hx-get")).toBe(`${path}?${IOS}`);
		const noscript = running.querySelector("noscript");
		assert(noscript, "a running check must offer a refresh without scripts");
		expect(surfaceOfUrl(parse(noscript.innerHTML).querySelector("a")?.getAttribute("href") ?? "")).toEqual(["ios", "app"]);
		const polled = parse((await agent.get(`${path}?${IOS}`)).text).querySelector("#readlist-smart-unread");
		expect(polled?.getAttribute("hx-get")).toBe(`${path}?${IOS}`);
		await agent.post(`${preferencesPath(slug)}/smart/off`).type("form").send({});
		const gone = await agent.get(`${path}?${IOS}`).set("HX-Request", "true");
		expect(gone.headers["hx-redirect"]).toBe(`${preferencesPath(slug)}?${IOS}`);
	});

	it("sends a write to a readlist that no longer exists to the app's gone page", async () => {
		const { agent } = await signedIn();

		const response = await agent.post(onSurface(`${preferencesPath("gone-readlist")}/smart/off`, IOS)).type("form").send({});

		expect(response.headers.location).toBe(`${preferencesPath("gone-readlist")}?${IOS}`);
	});

	it("sends a Gmail sender load for a readlist that no longer exists to the app's gone page", async () => {
		const { agent } = await signedIn();

		const response = await agent.post(onSurface(`${preferencesPath("gone-readlist")}/gmail/discovery`, IOS)).type("form").send({});

		expect(response.headers.location).toBe(`${preferencesPath("gone-readlist")}?${IOS}`);
	});

	it("still sends a web write to a readlist that no longer exists to the readlist with the alert", async () => {
		const { agent } = await signedIn();

		const response = await agent.post(`${preferencesPath("gone-readlist")}/smart/off`).type("form").send({});

		expect(response.headers.location).toBe("/queue?queue_error=unknown_readlist");
	});
});
