import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { GMAIL_SCOPES } from "@packages/provider-contracts/gmail-oauth";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { initInMemoryGmailIntegration } from "@packages/test-fixtures/providers/gmail-integration";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { BROWSER_REQUEST_HEADERS, loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();
const ONE_DAY_MS = 86_400_000;
const APP = "platform=ios&shell=app";

type Agent = Awaited<ReturnType<typeof loginAgent>>;

function load(html: string): Document {
	return new JSDOM(html).window.document;
}

function fixtureWithGmail() {
	const gmail = initInMemoryGmailIntegration({
		grant: { ok: true, grant: { refreshToken: "refresh-value", accessToken: "access-value", grantedScope: GMAIL_SCOPES } },
		addresses: initInMemoryInboxAddress({ now: () => new Date() }),
	});
	return { ...createDefaultTestAppFixture(TEST_APP_ORIGIN), gmailIntegration: gmail.bundle };
}

async function readerOn(plan: "free" | "trial" | "paid") {
	const harness = useApp(fixtureWithGmail());
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the signed-in reader must exist");
	if (plan !== "paid") {
		await harness.subscriptionProviders.upsertTrialing({
			userId: user.userId,
			trialEndsAt: new Date(Date.now() + (plan === "trial" ? ONE_DAY_MS : -ONE_DAY_MS)).toISOString(),
		});
	} else {
		await harness.subscriptionProviders.upsertActive({ userId: user.userId, subscriptionId: "sub_paid", customerId: "cus_paid" });
	}
	return { harness, agent, userId: user.userId };
}

async function createReadlist(agent: Agent, label: string): Promise<string> {
	const response = await agent.post("/queue/queues").type("form").send({ label });
	const slug = new URL(response.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
	assert(slug, "creating a readlist must land the reader on it");
	return slug;
}

function sameOriginDestinations(doc: Document): string[] {
	return Array.from(doc.querySelectorAll("a[href], form[action]"), (element) => element.getAttribute("href") ?? element.getAttribute("action") ?? "")
		.filter((href) => href.startsWith("/"));
}

describe("GET /account/not-included", () => {
	it("tells an app reader the feature isn't in their plan, with the link back to the app and no other way out", async () => {
		const { agent } = await readerOn("free");

		const response = await agent.get(`/account/not-included?${APP}`);

		expect(response.status).toBe(200);
		const doc = load(response.text);
		expect(doc.querySelector("[data-test-not-included]")?.getAttribute("data-test-not-included")).toBe("plan");
		expect(doc.querySelector("h1")?.textContent).toBe("Not included in your plan");
		expect(doc.querySelector(".not-included__lede")?.textContent).toBe(
			"This isn't included in your plan. Your readlists and saved articles haven't changed.",
		);
		expect(doc.querySelector("[data-test-not-included-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
		expect(sameOriginDestinations(doc)).toEqual([]);
		expect(doc.querySelectorAll("header, nav, footer")).toHaveLength(0);
		expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
	});

	it("tells a locked app reader who to email, without the sign-out form that would end only the sheet's session", async () => {
		const { agent } = await readerOn("free");

		const doc = load((await agent.get(`/account/not-included?reason=locked&${APP}`)).text);

		expect(doc.querySelector("[data-test-not-included]")?.getAttribute("data-test-not-included")).toBe("locked");
		expect(doc.querySelector("h1")?.textContent).toBe("Your account is locked");
		expect(doc.querySelector(".not-included__link")?.getAttribute("href")).toBe("mailto:readplace+verification@readplace.com");
		expect(doc.querySelectorAll("form")).toHaveLength(0);
		expect(doc.querySelector("[data-test-not-included-back-link]")?.getAttribute("href")).toBe("readplace://reader/close");
	});

	it.each(["plan", "locked"])("draws no link back when the page is opened with the platform marker alone (%s)", async (reason) => {
		const { agent } = await readerOn("free");

		const doc = load((await agent.get(`/account/not-included?reason=${reason}&platform=ios`)).text);

		expect(doc.querySelector("[data-test-not-included]")?.getAttribute("data-test-not-included")).toBe(reason);
		expect(doc.querySelectorAll("[data-test-not-included-back-link]")).toHaveLength(0);
	});

	it("reads an unknown reason as the plan, in the reader's own appearance", async () => {
		const { agent } = await readerOn("free");
		await agent.post("/account/appearance").type("form").send({ appearance: "dark" });

		const doc = load((await agent.get(`/account/not-included?reason=price&${APP}`)).text);

		expect(doc.querySelector("[data-test-not-included]")?.getAttribute("data-test-not-included")).toBe("plan");
		expect(doc.body.classList.contains("theme-dark")).toBe(true);
	});

	it("sends a signed-out visitor to log in", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/account/not-included").set(BROWSER_REQUEST_HEADERS);

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/login?return=${encodeURIComponent("/account/not-included")}`);
	});
});

describe("a refused form in the app lands on the not-included page", () => {
	const NOT_INCLUDED = `/account/not-included?${APP}`;

	it("refuses a free reader's readlist name, purpose and Load senders posts without commerce", async () => {
		const { agent } = await readerOn("free");
		const slug = await createReadlist(agent, "Design");
		const posts = [
			{ path: `/queue/queues/${slug}/preferences?${APP}`, body: { purpose: "Essays on how teams ship." } },
			{ path: `/queue/queues/${slug}/preferences/smart?${APP}`, body: { purpose: "Essays on how teams ship." } },
			{ path: `/queue/queues/${slug}/preferences/smart/unread?${APP}`, body: {} },
			{ path: `/queue/queues/${slug}/preferences/gmail/discovery?${APP}`, body: {} },
			{ path: `/queue/queues?${APP}`, body: { label: "Work", smart: "1", purpose: "Essays on how teams ship." } },
		];

		for (const post of posts) {
			const plain = await agent.post(post.path).type("form").send(post.body);
			expect([post.path, plain.status, plain.headers.location]).toEqual([post.path, 303, NOT_INCLUDED]);
			const htmx = await agent.post(post.path).type("form").set("HX-Request", "true").send(post.body);
			expect([post.path, htmx.status, htmx.headers["hx-redirect"]]).toEqual([post.path, 200, NOT_INCLUDED]);
		}
	});

	it("refuses the reader's Next read request from a released app build without showing plans", async () => {
		const { agent } = await readerOn("free");

		const response = await agent.post(`/queue/0123456789abcdef0123456789abcdef/topic-reads?${APP}`).set("HX-Request", "true");

		expect(response.status).toBe(200);
		expect(response.headers["hx-redirect"]).toBe(NOT_INCLUDED);
	});

	it("brings a trial reader's in-app Connect Gmail back to Connectors with the not-included message", async () => {
		const { agent } = await readerOn("trial");

		const response = await agent.post(`/newsletters/gmail/connect?${APP}`).type("form").send({});

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/newsletters?error=oauth_not_included&${APP}`);
		const doc = load((await agent.get(response.headers.location)).text);
		const alert = doc.querySelector('[data-test-alert="oauth_not_included"]');
		assert(alert, "Connectors must say why Gmail wasn't connected");
		expect(alert.querySelector("[data-test-alert-message]")?.textContent?.trim()).toBe("Connecting Gmail isn't included in your plan.");
	});

	it("keeps the web's way to the plans for the same refused post outside the app", async () => {
		const { agent } = await readerOn("free");
		const slug = await createReadlist(agent, "Design");

		const response = await agent.post(`/queue/queues/${slug}/preferences/smart`).type("form").send({ purpose: "Essays." });

		expect([response.status, response.headers.location]).toEqual([303, "/account/plans"]);
	});
});

describe("app settings pages for a reader without paid features", () => {
	it.each(["free", "trial"] as const)("never point a %s reader at the plans from Preferences or Connectors", async (plan) => {
		const { agent } = await readerOn(plan);
		const slug = await createReadlist(agent, "Design");
		const pages = [`/queue/queues/${slug}/preferences?${APP}`, `/newsletters?${APP}`];

		for (const path of pages) {
			const response = await agent.get(path);
			expect([path, response.status]).toEqual([path, 200]);
			const destinations = sameOriginDestinations(load(response.text));
			expect(destinations.length).toBeGreaterThan(0);
			expect([path, destinations.filter((href) => href.startsWith("/account/plans"))]).toEqual([path, []]);
			expect([path, load(response.text).querySelectorAll("[data-test-needs-upgrade], #subscribe-plans").length]).toEqual([path, 0]);
		}
	});

	it("says what isn't included on the Connectors rows of a free reader", async () => {
		const { agent } = await readerOn("free");

		const doc = load((await agent.get(`/newsletters?${APP}`)).text);

		expect(doc.querySelector('[data-test-integration="gmail"] .integrations__description')?.textContent).toBe(
			"Connecting Gmail isn't included in your plan.",
		);
		expect(doc.querySelector('[data-test-integration="custom-emails"] .integrations__description')?.textContent).toBe(
			"Creating email addresses isn't included in your plan.",
		);
	});
});
