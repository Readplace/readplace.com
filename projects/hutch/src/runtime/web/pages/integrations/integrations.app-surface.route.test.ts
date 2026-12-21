import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { type DiscoveredGmailSender, ForwardableSenderSchema, GmailAccountEmailSchema } from "@packages/domain/gmail";
import type { InboxAddress } from "@packages/domain/inbox";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { GMAIL_SCOPES } from "@packages/provider-contracts/gmail-oauth";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { initInMemoryGmailIntegration } from "@packages/test-fixtures/providers/gmail-integration";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { loginAgent, useTestServer } from "../../../test-app";
import { unmarkedDestinations } from "../../test-helpers/app-surface-links";

const useApp = useTestServer();

const IOS = "platform=ios&shell=app";
const ANDROID = "platform=android&shell=app";
const GMAIL = "/newsletters/gmail";
const TLDR = ForwardableSenderSchema.parse("dan@tldr.tech");
const MORNING = ForwardableSenderSchema.parse("crew@morningbrew.com");
const EMAIL = GmailAccountEmailSchema.parse("reader@gmail.com");
const DISCOVERED: DiscoveredGmailSender[] = [
	{ email: TLDR, name: "Dan at TLDR" },
	{ email: MORNING, name: "Brew Crew" },
];

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

function onSurface(path: string, surface: string): string {
	return `${path}${path.includes("?") ? "&" : "?"}${surface}`;
}

function surfaceOfUrl(url: string): [string | null, string | null] {
	const params = new URL(url, TEST_APP_ORIGIN).searchParams;
	return [params.get("platform"), params.get("shell")];
}

function harnessWithGmail() {
	const gmail = initInMemoryGmailIntegration({
		grant: { ok: true, grant: { refreshToken: "refresh", accessToken: "access", grantedScope: GMAIL_SCOPES } },
		addresses: initInMemoryInboxAddress({ now: () => new Date() }),
	});
	const base = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp({ ...base, gmailIntegration: gmail.bundle });
	return { harness, gmail, articleStore: base.articleStore };
}

async function seedDiscovery(input: { gmail: ReturnType<typeof harnessWithGmail>["gmail"]; userId: UserId; gatewayAddress: InboxAddress }) {
	const store = input.gmail.bundle.gmailDiscoveryStore;
	await store.startDiscovery({
		checkedMessageCount: 0,
		userId: input.userId,
		accountEmail: EMAIL,
		gatewayAddress: input.gatewayAddress,
		generation: "initial",
		mode: "full",
		historyId: "100",
	});
	await store.claimPage({ userId: input.userId, generation: "initial", page: 0 });
	const previous = await store.findDiscoveryByUserId(input.userId);
	assert(previous);
	await store.savePage({
		previous,
		senders: DISCOVERED,
		mode: "full",
		pageToken: undefined,
		historyId: "100",
		state: "complete",
		scannedMessages: DISCOVERED.length,
		estimatedTotalMessages: undefined,
		oldestScannedAt: undefined,
	});
}

async function connectedAgent(options: { confirmed?: boolean } = {}) {
	const { harness, gmail, articleStore } = harnessWithGmail();
	const created = await harness.auth.createUser({ email: "reader@example.com", password: "password123" });
	assert(created.ok);
	const userId = created.userId;
	const agent = request.agent(harness.server);
	await agent.post("/login").type("form").send({ email: "reader@example.com", password: "password123" });
	const gatewayAddress = await gmail.bundle.mintGatewayAddress({ userId });
	await gmail.bundle.gmailConnectionStore.createConnection({ userId, gatewayAddress });
	await gmail.bundle.gmailConnectionStore.recordAccountEmail({ userId, accountEmail: EMAIL });
	await gmail.bundle.gmailCredentialsStore.saveCredentials({ userId, refreshToken: "refresh", grantedScope: GMAIL_SCOPES });
	if (options.confirmed !== false) await gmail.bundle.gmailConnectionStore.markForwardingConfirmed({ userId });
	await seedDiscovery({ gmail, userId, gatewayAddress });
	await articleStore.createReadlistDefinition({ userId, slug: ReadlistSlugSchema.parse("tech"), label: "Tech", createdAt: new Date() });
	const mapSender = async () => {
		const entry = await gmail.bundle.getOrCreateReadlistAddress({ userId, readlist: ReadlistSlugSchema.parse("tech") });
		await gmail.bundle.gmailMappingStore.mapSenderToAddress({ userId, accountEmail: EMAIL, senderEmail: TLDR, mappedAddresses: [entry.address], deliveryMode: "links" });
		await gmail.bundle.gmailMappingStore.addSenderToFilter({ userId, accountEmail: EMAIL, senderEmail: TLDR });
		return entry.address;
	};
	const runImport = async (destination: InboxAddress) => {
		const now = new Date().toISOString();
		await gmail.bundle.gmailHistoryImportStore.createJob({
			userId,
			jobId: gmail.bundle.newGmailHistoryImportJobId(),
			senderEmail: TLDR,
			destinationAddresses: [destination],
			connection: { gatewayAddress, accountEmail: EMAIL },
			window: undefined,
			generation: "seeded",
			page: 0,
			pageToken: undefined,
			listingCompletedAt: undefined,
			state: "running",
			counts: { listed: 0, imported: 0, alreadyImported: 0, skippedNoMessageId: 0, skippedSenderMismatch: 0, failed: 0, cancelled: 0 },
			failureReason: undefined,
			cancelReason: undefined,
			createdAt: now,
			updatedAt: now,
			completedAt: undefined,
		});
	};
	return { harness, gmail, agent, userId, mapSender, runImport };
}

describe("GET /newsletters in the apps", () => {
	it("renders Connectors alone, with the way back to the app, no setup guides, and every link and form keeping the app marker", async () => {
		const { harness } = harnessWithGmail();
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(onSurface("/newsletters", IOS));

		expect(response.status).toBe(200);
		const doc = parse(response.text);
		expect(doc.querySelector("[data-test-app-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
		expect(Array.from(doc.querySelectorAll("[data-test-integration]"), (row) => row.getAttribute("data-test-integration"))).toEqual(["gmail", "custom-emails", "kindle"]);
		expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer")).toHaveLength(0);
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("shows a Kindle row in the app, opening Account's Kindle section with the app marker and naming whether an address is set", async () => {
		const { harness } = harnessWithGmail();
		const agent = await loginAgent(harness.server, harness.auth);
		const before = parse((await agent.get(onSurface("/newsletters", IOS))).text);
		await agent.post(`/account/kindle?${IOS}`).type("form").send({ kindleAddress: "reader@kindle.com" });

		const after = parse((await agent.get(onSurface("/newsletters", IOS))).text);

		const row = (doc: Document) => {
			const found = doc.querySelector('[data-test-integration="kindle"]');
			assert(found, "the Kindle row must render in the app");
			return found;
		};
		const form = row(before).querySelector("form");
		expect(form?.getAttribute("action")).toBe(`/account?utm_source=integrations&utm_medium=internal&utm_content=kindle&${IOS}#account-section-kindle`);
		expect(form?.getAttribute("method")).toBe("GET");
		expect([row(before).querySelector(".integrations__name")?.textContent, row(before).querySelector(".integrations__description")?.textContent]).toEqual(["Kindle", "Send saved articles to your Kindle by email."]);
		expect([row(before), row(after)].map((found) => found.querySelector("[data-test-integration-status]")?.textContent)).toEqual(["Not set up", "Connected"]);
	});

	it("keeps the setup guides and leaves the links unmarked on the web", async () => {
		const { harness } = harnessWithGmail();
		const agent = await loginAgent(harness.server, harness.auth);

		const doc = parse((await agent.get("/newsletters")).text);

		expect(doc.querySelector("[data-test-app-back-link]")).toBeNull();
		expect(Array.from(doc.querySelectorAll("[data-test-integration]"), (row) => row.getAttribute("data-test-integration"))).toEqual(["gmail", "custom-emails", "ai-assistant", "api"]);
		expect(unmarkedDestinations(doc, IOS)).toContain('form[action="/newsletters/custom-emails?utm_source=integrations&utm_medium=internal&utm_content=custom-emails"]');
	});
});

describe("GET /newsletters/gmail in the apps", () => {
	it("sends an app reader with no mailbox back to Connectors in the app", async () => {
		const { harness } = harnessWithGmail();
		const agent = await loginAgent(harness.server, harness.auth);

		const response = await agent.get(onSurface(GMAIL, IOS));

		expect([response.status, response.headers.location]).toEqual([303, `/newsletters?${IOS}`]);
	});

	it("renders a connected mailbox alone, with the top link to Connectors in the app and every link and form keeping the app marker", async () => {
		const { agent } = await connectedAgent();

		const doc = parse((await agent.get(onSurface(GMAIL, ANDROID))).text);

		expect(surfaceOfUrl(doc.querySelector("[data-test-gmail-back]")?.getAttribute("href") ?? "")).toEqual(["android", "app"]);
		expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer")).toHaveLength(0);
		expect(unmarkedDestinations(doc, ANDROID)).toEqual([]);
	});

	it("keeps the app marker on a revoked mailbox's reconnect", async () => {
		const { agent, gmail, userId } = await connectedAgent();
		await gmail.bundle.gmailConnectionStore.markRevoked({ userId, reason: "invalid-grant" });

		const doc = parse((await agent.get(onSurface(GMAIL, IOS))).text);

		expect(doc.querySelector("[data-test-gmail-reconnect-button]")).not.toBeNull();
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("keeps the app marker inside the open sender picker", async () => {
		const { agent } = await connectedAgent();

		const doc = parse((await agent.get(onSurface(`${GMAIL}?add=1&sender=${encodeURIComponent(TLDR)}`, IOS))).text);

		expect(doc.querySelector("#gmail-dialog-body")).not.toBeNull();
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("keeps the app marker on a running import's rows and on the poll it follows", async () => {
		const { agent, mapSender, runImport } = await connectedAgent();
		await runImport(await mapSender());

		const doc = parse((await agent.get(onSurface(GMAIL, IOS))).text);
		const poll = doc.querySelector("[data-test-gmail-mappings]")?.getAttribute("hx-get");
		assert(poll, "a running import must poll");
		const polled = await agent.get(poll).set("HX-Request", "true");

		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
		expect(surfaceOfUrl(poll)).toEqual(["ios", "app"]);
		expect(polled.status).toBe(200);
		expect(unmarkedDestinations(parse(polled.text), IOS)).toEqual([]);
	});

	it("keeps the app marker on the forwarding confirmation poll", async () => {
		const { agent } = await connectedAgent({ confirmed: false });

		const doc = parse((await agent.get(onSurface(GMAIL, IOS))).text);
		const poll = doc.querySelector("[data-test-gmail-poll]")?.getAttribute("hx-get");
		assert(poll, "an unconfirmed mailbox must poll for the confirmation");
		const polled = await agent.get(poll).set("HX-Request", "true");

		expect(surfaceOfUrl(poll)).toEqual(["ios", "app"]);
		expect(unmarkedDestinations(parse(`<body>${polled.text}</body>`), IOS)).toEqual([]);
	});

	it("lands a disconnect back on Connectors in the app", async () => {
		const { agent } = await connectedAgent();

		const response = await agent.post(onSurface(`${GMAIL}/disconnect`, IOS)).type("form").send({});

		expect(surfaceOfUrl(response.headers.location)).toEqual(["ios", "app"]);
	});

	it("keeps the app marker when senders are saved", async () => {
		const { agent } = await connectedAgent();

		const response = await agent.post(onSurface(`${GMAIL}/senders/add`, IOS)).type("form").send({ sender: TLDR, readlist: "tech", delivery: "links" });

		expect(surfaceOfUrl(response.headers.location)).toEqual(["ios", "app"]);
	});
});
