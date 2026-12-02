import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { useTestServer, loginAgent } from "../../../test-app";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { PRICE_STATEMENT, RENEWAL_PRICES, SAVES_STAY_STATEMENT } from "../../price-statement";
import { SUBSCRIBE_PLANS_POPOVER_ID } from "../../shared/subscribe-plans/subscribe-plans.component";

const useApp = useTestServer();
const ONE_DAY_MS = 86_400_000;

function confirmPopoverKeys(doc: Document): string[] {
	return Array.from(doc.querySelectorAll("[data-test-confirm-popover]")).map(
		(panel) => panel.getAttribute("data-test-confirm-popover") ?? "",
	);
}

function subscribePlanKeys(doc: Document): string[] {
	return Array.from(
		doc.querySelectorAll(
			`[data-test-confirm-popover="subscribe-plans"] [data-test-plan]`,
		),
	).map((panel) => panel.getAttribute("data-test-plan") ?? "");
}

function checkedSubscribePlanKeys(doc: Document): string[] {
	return Array.from(
		doc.querySelectorAll<HTMLInputElement>(
			`[data-test-confirm-popover="subscribe-plans"] input[name="plan"]`,
		),
	)
		.filter((radio) => radio.checked)
		.map((radio) => radio.value);
}

function pricingLines(banner: Element): { price: (string | null)[]; savesStay: (string | null)[] } {
	const textOf = (selector: string) => Array.from(banner.querySelectorAll(selector)).map((el) => el.textContent);
	return { price: textOf("[data-test-price-statement]"), savesStay: textOf("[data-test-saves-stay]") };
}

function subscribeCtaPair(banner: Element, fallbackKey: "subscribe" | "resubscribe") {
	const trigger = banner.querySelector('[data-test-action="subscribe-plans-open"]');
	const fallback = banner.querySelector(`[data-test-action="${fallbackKey}"]`);
	assert(trigger, "the banner must offer the plan-chooser trigger");
	assert(fallback, "the banner must keep its plain /account link for a legacy engine");
	return { trigger, fallback };
}

async function loginUser(harness: ReturnType<ReturnType<typeof useTestServer>>, email: string) {
	const { auth } = harness;
	await auth.createUser({ email, password: "password123" });
	const lookup = await auth.findUserByEmail(email);
	assert(lookup, "test user should exist");
	const agent = request.agent(harness.server);
	await agent.post("/login").type("form").send({ email, password: "password123" });
	return { agent, userId: lookup.userId };
}

describe("Readlist page banner state", () => {
	it("renders the aside with state class `readlist-subscription--none` and an enabled save form for a founding member (no row)", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { auth } = harness;
		const agent = await loginAgent(harness.server, auth);

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner aside must always be rendered");
		expect(banner.classList.contains("readlist-subscription--none")).toBe(true);
		const saveForm = doc.querySelector('[data-test-form="save-article"]');
		assert(saveForm, "save form must be rendered with full access for a founding member");
		const saveInput = saveForm.querySelector<HTMLInputElement>("input[name='url']");
		assert(saveInput, "save input must be rendered inside the save form");
		expect(saveInput.disabled).toBe(false);
		expect(confirmPopoverKeys(doc)).toEqual(["readlist-create", "add-link", "save-tip"]);
	});

	it("renders only the quiet status line, with no plan-chooser action, for a trial with 12 days left", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "fresh-trial@example.com");
		await subscriptionProviders.upsertTrialing({
			userId,
			trialEndsAt: new Date(Date.now() + 12 * ONE_DAY_MS).toISOString(),
		});

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner aside must be rendered");
		expect(banner.classList.contains("readlist-subscription--trial-status")).toBe(true);
		expect(banner.textContent?.trim()).toBe(
			`Trial · 12 days left · then the free plan unless you upgrade`,
		);
		assert(doc.querySelector("[data-test-trial-status]"), "the status line must carry its test hook");
		expect(banner.querySelector('[data-test-action="subscribe-plans-open"]')).toBeNull();
	});

	it("renders the readlist aside trial-countdown banner for a trialing user", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "trialing@example.com");
		await subscriptionProviders.upsertTrialing({
			userId,
			trialEndsAt: new Date(Date.now() + 2 * ONE_DAY_MS).toISOString(),
		});

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner aside must be rendered");
		expect(banner.classList.contains("readlist-subscription--trial-countdown")).toBe(true);
		assert(banner.querySelector("[data-test-trial-tiles]"), "the countdown must show its tiles with 2 days left");

		const { trigger, fallback } = subscribeCtaPair(banner, "subscribe");
		expect(trigger.textContent).toBe("Upgrade");
		expect(trigger.getAttribute("popovertarget")).toBe(SUBSCRIBE_PLANS_POPOVER_ID);
		expect(trigger.classList.contains("subscribe-plans__trigger")).toBe(true);
		expect(fallback.textContent).toBe("Upgrade");
		expect(fallback.classList.contains("subscribe-plans__fallback")).toBe(true);
		expect(fallback.getAttribute("href")).toContain("utm_content=subscribe");
		expect(pricingLines(banner)).toEqual({
			price: [`${PRICE_STATEMENT} Cancel anytime.`],
			savesStay: [SAVES_STAY_STATEMENT],
		});
		expect(subscribePlanKeys(doc)).toEqual(["yearly", "monthly"]);
	});

	it("keeps Add link open and shows the free-plan banner after the trial window ends", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "expired-trial@example.com");
		await subscriptionProviders.upsertTrialing({
			userId,
			trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
		});

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const addLinkTrigger = doc.querySelector('[data-test-add-link] [data-test-action="add-link"]');
		assert(addLinkTrigger, "the Add link slot must hold the real trigger");
		expect(addLinkTrigger.getAttribute("popovertarget")).toBe("add-link");
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner aside must be rendered");
		expect(banner.classList.contains("readlist-subscription--free")).toBe(true);
		const { trigger, fallback } = subscribeCtaPair(banner, "resubscribe");
		expect(trigger.textContent).toBe("Upgrade");
		expect(trigger.getAttribute("popovertarget")).toBe(SUBSCRIBE_PLANS_POPOVER_ID);
		expect(trigger.classList.contains("subscribe-plans__trigger")).toBe(true);
		expect(fallback.textContent).toBe("Upgrade");
		expect(fallback.classList.contains("subscribe-plans__fallback")).toBe(true);
		const ctaHref = fallback.getAttribute("href");
		assert(ctaHref, "resubscribe CTA must have an href");
		expect(ctaHref).toContain("/account");
		expect(ctaHref).toContain("utm_content=resubscribe");
		expect(pricingLines(banner)).toEqual({ price: [RENEWAL_PRICES], savesStay: [SAVES_STAY_STATEMENT] });
		expect(subscribePlanKeys(doc)).toEqual(["yearly", "monthly"]);
	});

	it("shows cancellation-scheduled banner with full access when pending_cancellation is before effectiveAt", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "pending-cancel@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_pc",
			customerId: "cus_pc",
		});
		const effectiveAt = new Date(Date.now() + 5 * ONE_DAY_MS).toISOString();
		await subscriptionProviders.markPendingCancellation({
			userId,
			cancellationEffectiveAt: effectiveAt,
		});

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner must always be rendered");
		expect(banner.classList.contains("readlist-subscription--cancellation-scheduled")).toBe(true);
		const message = banner.querySelector("[data-test-banner-message]");
		assert(message, "cancellation-scheduled banner must render its message");
		const time = message.querySelector("time[data-local-time='date']");
		assert(time, "cancellation-scheduled banner must render the end date as a <time> element");
		expect(time.getAttribute("datetime")).toBe(effectiveAt);
		expect(message.textContent?.replace(/\s+/g, " ").trim()).toMatch(
			/^Renewal cancelled\. You have full access until [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/,
		);
		const saveForm = doc.querySelector('[data-test-form="save-article"]');
		assert(saveForm, "save form must be rendered with full access");
		const saveInput = saveForm.querySelector<HTMLInputElement>("input[name='url']");
		assert(saveInput, "save input must be rendered inside the save form");
		expect(saveInput.disabled).toBe(false);
		const reactivate = banner.querySelector('[data-test-action="reactivate"]');
		assert(reactivate, "cancellation-scheduled banner must offer Reactivate");
		expect(reactivate.textContent).toBe("Reactivate subscription");
		expect(confirmPopoverKeys(doc)).toEqual(["readlist-create", "add-link", "save-tip"]);
	});

	it("keeps an annual subscription cancelled just after paying silent on both readlist surfaces, with paid access", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "annual-early-cancel@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_annual",
			customerId: "cus_annual",
			plan: "yearly",
		});
		await subscriptionProviders.markPendingCancellation({
			userId,
			cancellationEffectiveAt: new Date(Date.now() + 364 * ONE_DAY_MS).toISOString(),
		});
		const created = await agent.post("/queue/queues").type("form").send({ label: "Work" });
		const slug = new URL(created.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
		assert(slug, "creating a readlist must land the reader on it");

		for (const path of ["/queue", `/queue/queues/${slug}/preferences`]) {
			const doc = new JSDOM((await agent.get(path)).text).window.document;
			const banner = doc.querySelector("[data-test-subscription-banner]");
			assert(banner, `${path} must render the banner aside`);
			expect(banner.classList.contains("readlist-subscription--none")).toBe(true);
			expect(banner.querySelector("[data-test-subscription-chip]")).toBeNull();
			expect(doc.querySelectorAll("[data-test-needs-upgrade]")).toHaveLength(0);
		}
	});

	it("flips banner to the free plan after the cancellation window elapses", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "past-pending-cancel@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_pc_past",
			customerId: "cus_pc_past",
		});
		const effectiveAt = new Date(Date.now() - ONE_DAY_MS).toISOString();
		await subscriptionProviders.markPendingCancellation({
			userId,
			cancellationEffectiveAt: effectiveAt,
		});

		const response = await agent.get("/queue");
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner must always be rendered");
		expect(banner.classList.contains("readlist-subscription--free")).toBe(true);
		const message = banner.querySelector("[data-test-banner-message]");
		assert(message, "free-plan banner must render its message");
		expect(message.textContent?.replace(/\s+/g, " ").trim()).toBe(
			"Your saved articles are all here, and you can keep saving new links within a daily limit. Upgrade for the Inbox, Next read, Past reads, Gmail and no daily limits.",
		);
		// An expired/cancelled user must be able to re-subscribe from the readlist
		// itself, not be dead-ended into hunting for /account.
		const { trigger, fallback } = subscribeCtaPair(banner, "resubscribe");
		expect(trigger.textContent).toBe("Upgrade");
		expect(fallback.textContent).toBe("Upgrade");
		const ctaHref = fallback.getAttribute("href");
		assert(ctaHref, "free-plan banner CTA must have an href");
		expect(ctaHref).toContain("/account");
		expect(ctaHref).toContain("utm_content=resubscribe");
		expect(pricingLines(banner)).toEqual({ price: [RENEWAL_PRICES], savesStay: [SAVES_STAY_STATEMENT] });
		expect(subscribePlanKeys(doc)).toEqual(["yearly", "monthly"]);
	});

	it("starts a returning reader's plan chooser on the plan their cancelled subscription carried", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "cancelled-monthly@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_was_monthly",
			customerId: "cus_was_monthly",
			plan: "monthly",
		});
		await subscriptionProviders.markCancelledByUserId({ userId });

		const response = await agent.get("/queue");

		expect(checkedSubscribePlanKeys(new JSDOM(response.text).window.document)).toEqual(["monthly"]);
	});

	it("attributes a plan chosen on the readlist page to the queue banner", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent, userId } = await loginUser(harness, "cancelled-attribution@example.com");
		await harness.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_c", customerId: "cus_c" });
		await harness.subscriptionProviders.markCancelledByUserId({ userId });

		const response = await agent.get("/queue");
		const form = new JSDOM(response.text).window.document.querySelector(
			`#${SUBSCRIBE_PLANS_POPOVER_ID} [data-test-form="subscribe-plans"]`,
		);

		assert(form, "the page must carry the plan chooser");
		expect(form.getAttribute("action")).toContain("utm_source=queue-banner");
	});

	it.each(["/queue?platform=ios", "/queue?shell=app"])(
		"shows a free-plan reader at %s no plan chooser and no action that opens one",
		async (path) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { agent, userId } = await loginUser(harness, "cancelled-native@example.com");
			await harness.subscriptionProviders.upsertActive({ userId, subscriptionId: "sub_n", customerId: "cus_n" });
			await harness.subscriptionProviders.markCancelledByUserId({ userId });

			const response = await agent.get(path);
			const doc = new JSDOM(response.text).window.document;
			const banner = doc.querySelector("[data-test-subscription-banner]");

			assert(banner, "readlist banner aside must be rendered");
			expect(banner.classList.contains("readlist-subscription--free")).toBe(true);
			expect(doc.querySelector(`#${SUBSCRIBE_PLANS_POPOVER_ID}`)).toBeNull();
			expect(doc.querySelector(".subscribe-plans__trigger")).toBeNull();
			expect(doc.querySelector(".subscribe-plans__fallback")).toBeNull();
		},
	);
});

describe("Dismissing the free-plan banner", () => {
	async function freeReader(harness: ReturnType<ReturnType<typeof useTestServer>>, email: string) {
		const reader = await loginUser(harness, email);
		await harness.subscriptionProviders.upsertTrialing({
			userId: reader.userId,
			trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
		});
		return reader;
	}

	function bannerOf(html: string): Element {
		const banner = new JSDOM(html).window.document.querySelector("[data-test-subscription-banner]");
		assert(banner, "readlist banner aside must always be rendered");
		return banner;
	}

	it("offers a close button that posts to the dismiss route", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent } = await freeReader(harness, "free-dismiss-offer@example.com");

		const banner = bannerOf((await agent.get("/queue")).text);

		const button = banner.querySelector('[data-test-action="dismiss-free-plan-banner"]');
		assert(button, "the free-plan banner must offer a close button");
		expect(button.getAttribute("aria-label")).toBe("Dismiss the free plan banner");
		expect(button.closest("form")?.getAttribute("action")).toContain("/queue/free-plan-banner/dismiss");
	});

	it("hides the banner on the readlist and on a readlist's Preferences tab once dismissed", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { agent } = await freeReader(harness, "free-dismiss@example.com");
		const created = await agent.post("/queue/queues").type("form").send({ label: "Work" });
		const slug = new URL(created.headers.location, TEST_APP_ORIGIN).searchParams.get("queue");
		assert(slug, "creating a readlist must land the reader on it");

		const dismissed = await agent.post("/queue/free-plan-banner/dismiss");

		expect(dismissed.status).toBe(303);
		expect(dismissed.headers.location).toBe("/queue?queue=default");
		expect(String(dismissed.headers["set-cookie"])).toContain("hutch_free_plan_banner_dismissed=1");
		const listing = bannerOf((await agent.get("/queue")).text);
		expect(listing.classList.contains("readlist-subscription--none")).toBe(true);
		expect(listing.querySelector('[data-test-subscription-chip="free"]')).toBeNull();
		const preferences = bannerOf((await agent.get(`/queue/queues/${slug}/preferences`)).text);
		expect(preferences.classList.contains("readlist-subscription--none")).toBe(true);
	});
});

describe("POST /queue/save on the free plan", () => {
	it("saves for a cancelled subscriber, since saving is core on the free plan", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "noaccess-html@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_locked",
			customerId: "cus_locked",
		});
		await subscriptionProviders.markCancelledByUserId({ userId });

		const response = await agent
			.post("/queue/save")
			.set("Accept", "text/html")
			.type("form")
			.send({ url: "https://example.com/article" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue?queue=default#latest-saved");
		const listing = await agent.get("/queue");
		expect(listing.text).toContain("https://example.com/article");
	});

	it("allows a paid-active user to keep saving", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { subscriptionProviders } = harness;
		const { agent, userId } = await loginUser(harness, "paid-saves@example.com");
		await subscriptionProviders.upsertActive({
			userId,
			subscriptionId: "sub_paying",
			customerId: "cus_paying",
		});

		const response = await agent
			.post("/queue/save")
			.set("Accept", "text/html")
			.type("form")
			.send({ url: "https://example.com/paid-article" });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/queue?queue=default#latest-saved");
	});
});
