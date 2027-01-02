import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { AliasNameSchema, INBOX_ADDRESS_MAX_PER_USER, type NewInboxAddressKind } from "@packages/domain/inbox";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import { loginAgent, useTestServer } from "../../../test-app";

import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
	type TestAppFixture,
} from "@packages/test-fixtures";

const useApp = useTestServer();
const ONE_DAY_MS = 86_400_000;

function alertKeys(doc: Document): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-alert]")).map((el) => {
		assert.equal(el.getAttribute("data-test-alert-variant"), "error");
		assert.equal(el.classList.contains("alert--visible"), true);
		assert.equal(el.getAttribute("role"), "alert");
		return el.getAttribute("data-test-alert");
	});
}

function fieldErrorKeys(doc: Document): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-inbox-field-error]")).map((el) =>
		el.getAttribute("data-test-inbox-field-error"),
	);
}

function toastMessages(doc: Document): (string | undefined)[] {
	return Array.from(doc.querySelectorAll("[data-test-toast-message]")).map((el) =>
		el.textContent?.trim(),
	);
}

const CREATED_MY_NEWSLETTER = `Created the custom email "my-newsletter" — it's live in the list below`;

/** A fixture whose server clock runs `days` ahead of real time, so a freshly
 * created user lands past the 7-day verification window — i.e. locked — with no
 * way to backdate `registeredAt` directly. */
function fixtureClockedDaysAhead(days: number) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	fixture.shared.now = () => new Date(Date.now() + days * ONE_DAY_MS);
	return fixture;
}

function addressFieldValue(html: string): string | null | undefined {
	return new JSDOM(html).window.document
		.querySelector("input[data-inbox-address]")
		?.getAttribute("value");
}

const SEED_NAME = AliasNameSchema.parse("inbox");

/** Mints live addresses through the real store until the user sits exactly at the
 * per-user cap, so the next create is rejected the way production rejects it (the
 * in-memory fixture faithfully throws at the limit) instead of by stubbing the
 * throw. */
async function seedAddressesToCap(fixture: TestAppFixture, userId: UserId): Promise<void> {
	for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
		await fixture.inboxAddress.inboxAddressStore.createAddress({
			userId,
			domain: "read.place",
			name: SEED_NAME,
			purpose: "user-alias",
			deliveryMode: "links",
		});
	}
}

describe("Custom emails routes", () => {
	describe("GET /newsletters/custom-emails (gating)", () => {
		it("redirects an unauthenticated visitor to /login", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/newsletters/custom-emails");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/login");
		});

		it("renders the empty state with a create CTA when the user has no addresses", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const list = doc.querySelector("[data-test-inbox-list]");
			assert(list, "the address list must always render");
			expect(list.getAttribute("data-test-inbox-addresses-state")).toBe("empty");
			assert(doc.querySelector("[data-test-inbox-empty]"), "the empty line must render");
			assert(doc.querySelector("[data-test-inbox-create]"), "the create form must render");
			const back = doc.querySelector("[data-test-inbox-back]");
			assert(back, "the header back link must render");
			expect(back.getAttribute("href")).toBe(
				"/inbox?utm_source=inbox-addresses&utm_medium=internal&utm_content=back-to-inbox",
			);
			expect(back.textContent?.trim()).toBe("Inbox");
		});

		it("sends the back link to Connectors when the reader came from Connectors", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails?from=newsletters");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const back = doc.querySelector("[data-test-inbox-back]");
			assert(back, "the header back link must render");
			expect(back.getAttribute("href")).toBe(
				"/newsletters?utm_source=inbox-addresses&utm_medium=internal&utm_content=back-to-newsletters",
			);
			expect(back.textContent?.trim()).toBe("Connectors");
			const create = doc.querySelector("[data-test-inbox-create]")?.closest("form");
			assert(create, "the create form must render");
			expect(create.getAttribute("action")).toBe(
				"/newsletters/custom-emails/create?from=newsletters&utm_source=inbox-addresses&utm_medium=internal&utm_content=create-address",
			);
		});

		it("keeps the Connectors back link after creating a custom email", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const created = await agent
				.post("/newsletters/custom-emails/create?from=newsletters")
				.type("form")
				.send({ name: "my-newsletter" });

			expect(created.status).toBe(303);
			expect(created.headers.location).toBe("/newsletters/custom-emails?created=my-newsletter&from=newsletters");
			const doc = new JSDOM((await agent.get(created.headers.location)).text).window.document;
			const back = doc.querySelector("[data-test-inbox-back]");
			assert(back, "the header back link must render");
			expect(back.textContent?.trim()).toBe("Connectors");
		});

		it("shows the limit banner proactively at the cap without the &error=limit param", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await seedAddressesToCap(fixture, userId);

			const response = await agent.get("/newsletters/custom-emails");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(alertKeys(doc)).toEqual(["limit"]);
		});

		it("shows the limit banner from the &error=limit flag even when the live count is below the cap", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails?error=limit");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(alertKeys(doc)).toEqual(["limit"]);
		});

		it("echoes the submitted name after a limit rejection without flagging the field", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails?error=limit&name=my-newsletter");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(alertKeys(doc)).toEqual(["limit"]);
			expect(fieldErrorKeys(doc)).toEqual([]);
			const input = doc.querySelector("[data-test-inbox-name-input]");
			expect(input?.getAttribute("value")).toBe("my-newsletter");
			expect(input?.getAttribute("aria-invalid")).toBe("false");
			expect(input?.hasAttribute("aria-describedby")).toBe(false);
			expect(input?.hasAttribute("autofocus")).toBe(false);
			expect(doc.querySelectorAll("#inbox-name-error")).toHaveLength(0);
		});
	});

	describe("POST /newsletters/custom-emails/create", () => {
		it("creates a named address and surfaces it on the next visit to the addresses page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const created = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "My-Newsletter" });
			expect(created.status).toBe(303);
			expect(created.headers.location).toBe("/newsletters/custom-emails?created=my-newsletter");

			const listed = await agent.get(created.headers.location);
			expect(addressFieldValue(listed.text)).toMatch(/^my-newsletter-[0-9a-z]{6}@read\.place$/);
			const doc = new JSDOM(listed.text).window.document;
			expect(doc.querySelector("[data-test-inbox-name]")?.textContent).toBe("my-newsletter");
			expect(toastMessages(doc)).toEqual([CREATED_MY_NEWSLETTER]);
		});

		it("redirects with error=name when the submitted name has no valid characters", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "🎉🎉" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=name&delivery=issue");
			const listed = await agent.get("/newsletters/custom-emails");
			expect(addressFieldValue(listed.text)).toBeUndefined();
		});

		it("redirects with error=name when the name field is missing entirely", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.post("/newsletters/custom-emails/create");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=name&delivery=issue");
		});

		it("surfaces the invalid-name alert on the redirect target, wired to the focused input", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const landing = await agent.get("/newsletters/custom-emails?error=name");

			const doc = new JSDOM(landing.text).window.document;
			expect(alertKeys(doc)).toEqual([]);
			expect(fieldErrorKeys(doc)).toEqual(["name-invalid"]);
			const input = doc.querySelector("[data-test-inbox-name-input]");
			expect(input?.getAttribute("aria-invalid")).toBe("true");
			expect(input?.getAttribute("aria-describedby")).toBe("inbox-name-error");
			expect(input?.hasAttribute("autofocus")).toBe(true);
			expect(doc.getElementById("inbox-name-error")).toBe(
				doc.querySelector('[data-test-inbox-field-error="name-invalid"]'),
			);
			expect(input?.getAttribute("value")).toBe("");
		});

		it("rejects a name the user already holds on a live address with error=name-taken", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const dup = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "My-Newsletter" });

			expect(dup.status).toBe(303);
			expect(dup.headers.location).toBe("/newsletters/custom-emails?error=name-taken&name=my-newsletter&delivery=issue");
			const doc = new JSDOM((await agent.get(dup.headers.location)).text).window.document;
			expect(alertKeys(doc)).toEqual([]);
			expect(fieldErrorKeys(doc)).toEqual(["name-taken"]);
			const input = doc.querySelector("[data-test-inbox-name-input]");
			expect(input?.getAttribute("value")).toBe("my-newsletter");
			expect(input?.getAttribute("aria-invalid")).toBe("true");
			expect(input?.getAttribute("aria-describedby")).toBe("inbox-name-error");
			expect(input?.hasAttribute("autofocus")).toBe(true);
			expect(doc.getElementById("inbox-name-error")?.textContent).toContain(
				"already have an active custom email",
			);
			// Only the first address was minted — the duplicate did not create a second.
			expect(doc.querySelectorAll("[data-test-inbox-item]")).toHaveLength(1);
		});

		it("allows a second live address under a different name", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const second = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "gmail" });

			expect(second.status).toBe(303);
			expect(second.headers.location).toBe("/newsletters/custom-emails?created=gmail");
			const names = Array.from(
				new JSDOM(
					(await agent.get("/newsletters/custom-emails")).text,
				).window.document.querySelectorAll("[data-test-inbox-name]"),
			).map((el) => el.textContent);
			expect(names).toEqual(["my-newsletter", "gmail"]);
		});

		it("allows reusing the name of a disabled address, since the guard only blocks live ones", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const first = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: first ?? "" });

			const recreated = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "my-newsletter" });

			expect(recreated.status).toBe(303);
			expect(recreated.headers.location).toBe("/newsletters/custom-emails?created=my-newsletter");
		});

		it("lets the reader name an inbox gmail even though the hidden Gmail gateway carries that alias", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await fixture.inboxAddress.inboxAddressStore.createAddress({
				userId,
				domain: "read.place",
				name: AliasNameSchema.parse("gmail"),
				purpose: "gmail-forwarding",
			});

			const created = await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "gmail" });

			expect(created.status).toBe(303);
			expect(created.headers.location).toBe("/newsletters/custom-emails?created=gmail");
			const names = Array.from(
				new JSDOM(
					(await agent.get("/newsletters/custom-emails")).text,
				).window.document.querySelectorAll("[data-test-inbox-name]"),
			).map((el) => el.textContent);
			expect(names).toEqual(["gmail"]);
		});

		it("redirects a free account to /account/plans and mints nothing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await harness.subscriptionProviders.upsertTrialing({
				userId,
				trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
			});

			const response = await agent.post("/newsletters/custom-emails/create").set("Accept", "text/html");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/account/plans");
			const listed = await agent.get("/newsletters/custom-emails");
			expect(addressFieldValue(listed.text)).toBeUndefined();
		});

		it("blocks a locked user with the account-locked screen and mints nothing", async () => {
			const harness = useApp(fixtureClockedDaysAhead(8));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.post("/newsletters/custom-emails/create").set("Accept", "text/html");

			expect(response.status).toBe(403);
			expect(
				new JSDOM(response.text).window.document.querySelector("h1")?.textContent,
			).toBe("Your account is locked");
			const listed = await agent.get("/newsletters/custom-emails");
			expect(addressFieldValue(listed.text)).toBeUndefined();
		});

		it("surfaces the per-user limit message without logging an error when the cap is reached", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const errors: string[] = [];
			fixture.shared.logError = (message) => {
				errors.push(message);
			};
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await seedAddressesToCap(fixture, userId);

			// A fresh name (the seeded rows are all "inbox") so the cap — not the
			// duplicate-name guard — is what rejects this create.
			const response = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "overflow" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=limit&name=overflow&delivery=issue");
			expect(errors.some((m) => m.includes("[Inbox] Failed to create"))).toBe(false);

			const listed = await agent.get(response.headers.location);
			const doc = new JSDOM(listed.text).window.document;
			expect(alertKeys(doc)).toEqual(["limit"]);
			expect(doc.querySelector("[data-test-inbox-name-input]")?.getAttribute("value")).toBe(
				"overflow",
			);
		});

		it("keeps a single describedby target when the limit banner co-renders with the duplicate-name error", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await seedAddressesToCap(fixture, userId);

			const dup = await agent.post("/newsletters/custom-emails/create").type("form").send({ name: SEED_NAME });

			expect(dup.headers.location).toBe(`/newsletters/custom-emails?error=name-taken&name=${SEED_NAME}&delivery=issue`);
			const doc = new JSDOM((await agent.get(dup.headers.location)).text).window.document;
			expect(alertKeys(doc)).toEqual(["limit"]);
			expect(fieldErrorKeys(doc)).toEqual(["name-taken"]);
			expect(doc.querySelectorAll("#inbox-name-error")).toHaveLength(1);
			expect(
				doc.querySelector("[data-test-inbox-name-input]")?.getAttribute("aria-describedby"),
			).toBe("inbox-name-error");
		});

		it("redirects gracefully and logs when address creation fails", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const errors: string[] = [];
			fixture.shared.logError = (message) => {
				errors.push(message);
			};
			fixture.inboxAddress.inboxAddressStore.createAddress = async () => {
				throw new Error("dynamo down");
			};
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "my-newsletter" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=create&name=my-newsletter&delivery=issue");
			expect(errors.some((m) => m.includes("[Inbox] Failed to create"))).toBe(true);
		});

		it("wraps a non-Error throw from the store so the log always carries an Error", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const loggedErrors: (Error | undefined)[] = [];
			fixture.shared.logError = (_message, error) => {
				loggedErrors.push(error);
			};
			fixture.inboxAddress.inboxAddressStore.createAddress = async () => {
				throw "dynamo down";
			};
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "my-newsletter" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=create&name=my-newsletter&delivery=issue");
			expect(loggedErrors[0]).toBeInstanceOf(Error);
			expect(loggedErrors[0]?.message).toBe("dynamo down");
		});

		it("renders a graceful error indicator on the redirect target after a failed create", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.shared.logError = () => {};
			fixture.inboxAddress.inboxAddressStore.createAddress = async () => {
				throw new Error("dynamo down");
			};
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);

			const created = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "my-newsletter" });
			const landing = await agent.get(created.headers.location);

			expect(landing.status).toBe(200);
			const doc = new JSDOM(landing.text).window.document;
			expect(alertKeys(doc)).toEqual(["create-failed"]);
			const input = doc.querySelector("[data-test-inbox-name-input]");
			expect(input?.getAttribute("value")).toBe("my-newsletter");
			expect(input?.getAttribute("aria-invalid")).toBe("false");
			expect(input?.hasAttribute("aria-describedby")).toBe(false);
		});

		it("renders no alert at all on a normal visit and leaves the field empty and unflagged", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails");

			const doc = new JSDOM(response.text).window.document;
			expect(alertKeys(doc)).toEqual([]);
			expect(fieldErrorKeys(doc)).toEqual([]);
			const input = doc.querySelector("[data-test-inbox-name-input]");
			expect(input?.getAttribute("value")).toBe("");
			expect(input?.getAttribute("aria-invalid")).toBe("false");
			expect(input?.hasAttribute("aria-describedby")).toBe(false);
			expect(input?.hasAttribute("autofocus")).toBe(false);
		});
		it("confirms the create with the shared self-dismissing toast on the redirect target", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails?created=my-newsletter");

			const doc = new JSDOM(response.text).window.document;
			expect(toastMessages(doc)).toEqual([CREATED_MY_NEWSLETTER]);
			expect(doc.querySelector("[data-test-toast]")?.getAttribute("data-dismiss")).toBe("6000");
		});

		it("shows no create confirmation on a normal visit", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails");

			expect(toastMessages(new JSDOM(response.text).window.document)).toEqual([]);
		});

		it("shows no create confirmation when the created param is not a valid name", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/newsletters/custom-emails?created=NOT%20a%20name!");

			expect(toastMessages(new JSDOM(response.text).window.document)).toEqual([]);
		});
	});

	describe("what a custom email saves", () => {
		const shownDeliveries = (html: string) =>
			Array.from(new JSDOM(html).window.document.querySelectorAll("[data-test-inbox-delivery]"), (line) =>
				line.getAttribute("data-test-inbox-delivery"),
			);
		const createChoice = (html: string) =>
			new JSDOM(html).window.document
				.querySelector(".inbox__create input[name=delivery]:checked")
				?.getAttribute("value");

		async function readerWithStoredEmail(input: { kind: NewInboxAddressKind }) {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			const entry = await store.createAddress({ userId, domain: "read.place", name: SEED_NAME, ...input.kind });
			const storedChoice = async () => (await store.findByAddress(entry.address))?.deliveryMode;
			return { harness, agent, userId, address: entry.address, storedChoice };
		}

		it.each(["issue", "links", "both"] as const)("creates a custom email that saves %s", async (delivery) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const created = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "my-newsletter", delivery });

			expect(shownDeliveries((await agent.get(created.headers.location)).text)).toEqual([delivery]);
		});

		it("saves the issue for a create that names no choice or an unknown one", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "no-choice" });
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "unknown", delivery: "everything" });

			expect(shownDeliveries((await agent.get("/newsletters/custom-emails")).text)).toEqual(["issue", "issue"]);
		});

		it("starts the create form on the issue, and keeps the reader's choice when the name is refused", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const fresh = await agent.get("/newsletters/custom-emails");
			const refused = await agent
				.post("/newsletters/custom-emails/create")
				.type("form")
				.send({ name: "🎉", delivery: "both" });

			expect(createChoice(fresh.text)).toBe("issue");
			expect(refused.headers.location).toBe("/newsletters/custom-emails?error=name&delivery=both");
			expect(createChoice((await agent.get(refused.headers.location)).text)).toBe("both");
		});

		it("changes what an owned custom email saves and confirms it", async () => {
			const { agent, address, storedChoice } = await readerWithStoredEmail({
				kind: { purpose: "user-alias", deliveryMode: "links" },
			});

			const response = await agent
				.post("/newsletters/custom-emails/delivery")
				.type("form")
				.send({ address, delivery: "both" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?updated=inbox");
			expect(await storedChoice()).toBe("both");
			const page = (await agent.get(response.headers.location)).text;
			expect(shownDeliveries(page)).toEqual(["both"]);
			expect(toastMessages(new JSDOM(page).window.document)).toEqual(['Updated what "inbox" saves']);
		});

		it("changes nothing for a choice that does not exist", async () => {
			const { agent, address, storedChoice } = await readerWithStoredEmail({
				kind: { purpose: "user-alias", deliveryMode: "links" },
			});

			const response = await agent
				.post("/newsletters/custom-emails/delivery")
				.type("form")
				.send({ address, delivery: "everything" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			expect(await storedChoice()).toBe("links");
		});

		it("changes nothing on an address Readplace made for Gmail", async () => {
			const { agent, address, storedChoice } = await readerWithStoredEmail({ kind: { purpose: "gmail-mapped" } });

			const response = await agent
				.post("/newsletters/custom-emails/delivery")
				.type("form")
				.send({ address, delivery: "both" });

			expect(response.headers.location).toBe("/newsletters/custom-emails");
			expect(await storedChoice()).toBeUndefined();
			const page = (await agent.get("/newsletters/custom-emails")).text;
			expect(addressFieldValue(page)).toBe(address);
			expect(shownDeliveries(page)).toEqual([]);
		});

		it("changes nothing on another reader's custom email", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const store = fixture.inboxAddress.inboxAddressStore;
			const theirs = await store.createAddress({
				userId: UserIdSchema.parse("someone-else"),
				domain: "read.place",
				name: SEED_NAME,
				purpose: "user-alias",
				deliveryMode: "links",
			});

			const response = await agent
				.post("/newsletters/custom-emails/delivery")
				.type("form")
				.send({ address: theirs.address, delivery: "issue" });

			expect(response.headers.location).toBe("/newsletters/custom-emails");
			expect((await store.findByAddress(theirs.address))?.deliveryMode).toBe("links");
		});

		it("sends a free account to the plans page and changes nothing", async () => {
			const { harness, agent, userId, address, storedChoice } = await readerWithStoredEmail({
				kind: { purpose: "user-alias", deliveryMode: "links" },
			});
			await harness.subscriptionProviders.upsertTrialing({
				userId,
				trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
			});

			const response = await agent
				.post("/newsletters/custom-emails/delivery")
				.type("form")
				.send({ address, delivery: "issue" })
				.set("Accept", "text/html");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/account/plans");
			expect(await storedChoice()).toBe("links");
		});
	});

	describe("POST /newsletters/custom-emails/disable", () => {
		it("leaves the Gmail gateway address live — disabling it would break the integration", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const gateway = await fixture.inboxAddress.inboxAddressStore.createAddress({
				userId,
				domain: "read.place",
				name: SEED_NAME,
				purpose: "gmail-forwarding",
			});

			const response = await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: gateway.address });

			expect(response.status).toBe(303);
			const after = await fixture.inboxAddress.inboxAddressStore.findByAddress(gateway.address);
			assert(after, "the gateway address must still resolve");
			expect(after.disabledAt).toBeUndefined();
		});

		it("lists named Gmail inboxes alongside user aliases and keeps the gateway protected", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			await store.createAddress({
				userId,
				domain: "read.place",
				name: SEED_NAME,
				purpose: "gmail-forwarding",
			});
			const mapped = await store.createAddress({
				userId,
				domain: "read.place",
				name: AliasNameSchema.parse("tech"),
				purpose: "gmail-mapped",
			});
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const newsletter = (await store.listAddressesByUserId(userId)).find(
				(entry) => entry.purpose === "user-alias",
			);
			assert(newsletter, "the created newsletter alias must exist");

			const page = new JSDOM((await agent.get("/newsletters/custom-emails")).text).window.document;

			const listed = Array.from(
				page.querySelectorAll('form.inbox__disable input[name="address"]'),
			).map((el) => el.getAttribute("value"));
			expect(listed).toEqual([mapped.address, newsletter.address]);
		});

		it("frees a slot by disabling a named Gmail inbox and enforces the cap when enabling it again", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			for (let index = 0; index < INBOX_ADDRESS_MAX_PER_USER; index++) {
				await store.createAddress({
					userId,
					domain: "read.place",
					name: SEED_NAME,
					purpose: "gmail-mapped",
				});
			}
			const [mapped] = await store.listAddressesByUserId(userId);

			const disabled = await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: mapped.address });
			expect(disabled.status).toBe(303);
			const created = await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "replacement" });
			expect(created.headers.location).toBe("/newsletters/custom-emails?created=replacement");
			const blocked = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: mapped.address });
			expect(blocked.headers.location).toBe("/newsletters/custom-emails?error=limit");

			const replacement = (await store.listAddressesByUserId(userId)).find(
				(entry) => entry.name === "replacement",
			);
			assert(replacement, "the freed slot must hold the newly created address");
			await agent.post("/newsletters/custom-emails/disable").type("form").send({ address: replacement.address });
			const enabled = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: mapped.address });
			expect(enabled.headers.location).toBe("/newsletters/custom-emails");
			const restored = await store.findByAddress(mapped.address);
			assert(restored, "the named Gmail inbox must still resolve");
			expect(restored.disabledAt).toBeUndefined();
			const page = new JSDOM((await agent.get("/newsletters/custom-emails")).text).window.document;
			const listed = Array.from(
				page.querySelectorAll('form.inbox__disable input[name="address"]'),
			).map((element) => element.getAttribute("value"));
			expect(listed).toContain(mapped.address);
		});

		it("disables an address the user owns", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue(
				(await agent.get("/newsletters/custom-emails")).text,
			);
			expect(address).not.toBeNull();

			const response = await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: address ?? "" });

			expect(response.status).toBe(303);
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const statuses = Array.from(after.querySelectorAll("[data-test-inbox-status]")).map(
				(el) => el.getAttribute("data-test-inbox-status"),
			);
			expect(statuses).toEqual(["disabled"]);
			expect(after.querySelector(".inbox__disabled-summary")?.textContent).toBe(
				"Disabled custom emails (1)",
			);
		});

		it("moves a disabled address into the collapsed group behind the remaining active ones", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "gmail" });
			const newsletterAddress = addressFieldValue(
				(await agent.get("/newsletters/custom-emails")).text,
			);
			assert(newsletterAddress, "the created my-newsletter address must render");
			expect(newsletterAddress).toMatch(/^my-newsletter-/);

			await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: newsletterAddress });

			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const names = Array.from(after.querySelectorAll("[data-test-inbox-name]")).map(
				(el) => el.textContent,
			);
			expect(names).toEqual(["gmail", "my-newsletter"]);
			expect(
				after.querySelector("[data-test-inbox-disabled-group] [data-test-inbox-name]")
					?.textContent,
			).toBe("my-newsletter");
		});

		it("ignores a request whose body is not a valid address", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const response = await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: "not-an-address" });

			expect(response.status).toBe(303);
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			expect(after.querySelector('[data-test-inbox-status="enabled"]')).not.toBeNull();
		});

		it("does not disable an address the user does not own", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const response = await agent
				.post("/newsletters/custom-emails/disable")
				.type("form")
				.send({ address: "in-zzzzzz@read.place" });

			expect(response.status).toBe(303);
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			expect(after.querySelector('[data-test-inbox-status="enabled"]')).not.toBeNull();
		});
	});

	describe("POST /newsletters/custom-emails/enable", () => {
		it("re-enables a disabled address and returns it to the active list", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			assert(address, "the created address must render");
			await agent.post("/newsletters/custom-emails/disable").type("form").send({ address });

			const response = await agent.post("/newsletters/custom-emails/enable").type("form").send({ address });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const statuses = Array.from(after.querySelectorAll("[data-test-inbox-status]")).map(
				(el) => el.getAttribute("data-test-inbox-status"),
			);
			expect(statuses).toEqual(["enabled"]);
			expect(after.querySelector(".inbox__disabled-summary")?.textContent).toBe(
				"Disabled custom emails (0)",
			);
			expect(
				after
					.querySelector("[data-test-inbox-disabled-group]")
					?.classList.contains("inbox__disabled-group--hidden"),
			).toBe(true);
		});

		it("renders an enable control on each disabled row pointing at the enable route", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			assert(address, "the created address must render");
			await agent.post("/newsletters/custom-emails/disable").type("form").send({ address });

			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const enable = after.querySelector(
				"[data-test-inbox-disabled-group] [data-test-inbox-enable]",
			);
			assert(enable, "the disabled row must render an enable control");
			expect(enable.closest("form")?.getAttribute("action")).toBe(
				"/newsletters/custom-emails/enable?utm_source=inbox-addresses&utm_medium=internal&utm_content=enable-address",
			);
		});

		it("leaves an already-live address unchanged and issues no error param", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			assert(address, "the created address must render");

			const response = await agent.post("/newsletters/custom-emails/enable").type("form").send({ address });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const statuses = Array.from(after.querySelectorAll("[data-test-inbox-status]")).map(
				(el) => el.getAttribute("data-test-inbox-status"),
			);
			expect(statuses).toEqual(["enabled"]);
		});

		it("ignores a request whose body is not a valid address", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: "not-an-address" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			expect(after.querySelector('[data-test-inbox-status="enabled"]')).not.toBeNull();
		});

		it("does not enable an address the user does not own", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: "in-zzzzzz@read.place" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const statuses = Array.from(after.querySelectorAll("[data-test-inbox-status]")).map(
				(el) => el.getAttribute("data-test-inbox-status"),
			);
			expect(statuses).toEqual(["enabled"]);
		});

		it("leaves a Gmail gateway disabled because only the integration owns it", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			const gateway = await store.createAddress({
				userId,
				domain: "read.place",
				name: SEED_NAME,
				purpose: "gmail-forwarding",
			});
			await store.disableAddress({ userId, address: gateway.address });
			const disabled = await store.findByAddress(gateway.address);
			assert(disabled?.disabledAt, "the gateway address must start out disabled");

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: gateway.address });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails");
			const after = await store.findByAddress(gateway.address);
			assert(after, "the gateway address must still resolve");
			expect(after.disabledAt).toBe(disabled.disabledAt);
		});

		it("refuses to enable when it would exceed the cap, leaving the row disabled", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER - 1; i++) {
				await store.createAddress({ userId, domain: "read.place", name: SEED_NAME, purpose: "user-alias", deliveryMode: "links" });
			}
			const target = await store.createAddress({
				userId,
				domain: "read.place",
				name: SEED_NAME,
				purpose: "user-alias",
				deliveryMode: "links",
			});
			await store.disableAddress({ userId, address: target.address });
			await store.createAddress({ userId, domain: "read.place", name: SEED_NAME, purpose: "user-alias", deliveryMode: "links" });

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: target.address });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/newsletters/custom-emails?error=limit");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			const disabledField = after.querySelector(
				"[data-test-inbox-disabled-group] .inbox__address-field",
			);
			expect(disabledField?.getAttribute("value")).toBe(target.address);
		});

		it("redirects a free account to /account/plans and re-enables nothing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			assert(address, "the created address must render");
			await agent.post("/newsletters/custom-emails/disable").type("form").send({ address });
			await harness.subscriptionProviders.upsertTrialing({
				userId,
				trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
			});

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address })
				.set("Accept", "text/html");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/account/plans");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			expect(after.querySelector('[data-test-inbox-status="disabled"]')).not.toBeNull();
			expect(after.querySelector('[data-test-inbox-status="enabled"]')).toBeNull();
		});

		it("blocks a locked user with the account-locked screen and re-enables nothing", async () => {
			const fixture = fixtureClockedDaysAhead(8);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			const store = fixture.inboxAddress.inboxAddressStore;
			const entry = await store.createAddress({
				userId,
				domain: "read.place",
				name: SEED_NAME,
				purpose: "user-alias",
				deliveryMode: "links",
			});
			await store.disableAddress({ userId, address: entry.address });

			const response = await agent
				.post("/newsletters/custom-emails/enable")
				.type("form")
				.send({ address: entry.address })
				.set("Accept", "text/html");

			expect(response.status).toBe(403);
			expect(
				new JSDOM(response.text).window.document.querySelector("h1")?.textContent,
			).toBe("Your account is locked");
			const after = new JSDOM(
				(await agent.get("/newsletters/custom-emails")).text,
			).window.document;
			expect(after.querySelector('[data-test-inbox-status="disabled"]')).not.toBeNull();
		});
	});

	describe("in the apps", () => {
		const APP = "platform=ios&shell=app";

		it("renders the page without the site chrome, its back link going to Connectors and its forms keeping the app marker", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "my-newsletter" });

			const response = await agent.get(`/newsletters/custom-emails?${APP}`);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.body.querySelectorAll(":scope > header, :scope > nav, :scope > footer")).toHaveLength(0);
			expect(doc.querySelector("[data-test-inbox-back]")?.getAttribute("href")).toBe(
				`/newsletters?utm_source=inbox-addresses&utm_medium=internal&utm_content=back-to-newsletters&${APP}`,
			);
			expect(doc.querySelector("[data-test-inbox-create]")?.closest("form")?.getAttribute("action")).toBe(
				`/newsletters/custom-emails/create?utm_source=inbox-addresses&utm_medium=internal&utm_content=create-address&${APP}`,
			);
			expect(doc.querySelector("[data-test-inbox-disable]")?.closest("form")?.getAttribute("action")).toBe(
				`/newsletters/custom-emails/disable?utm_source=inbox-addresses&utm_medium=internal&utm_content=disable-address&${APP}`,
			);
		});

		it("returns a create and a taken name to the page in the app", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const created = await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "my-newsletter" });
			const taken = await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "my-newsletter" });

			expect(created.headers.location).toBe(`/newsletters/custom-emails?created=my-newsletter&${APP}`);
			expect(taken.headers.location).toBe(`/newsletters/custom-emails?error=name-taken&name=my-newsletter&delivery=issue&${APP}`);
		});

		it("returns a create refused at the limit to the page in the app", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await seedAddressesToCap(fixture, userId);

			const limited = await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "one-more" });

			expect(limited.headers.location).toBe(`/newsletters/custom-emails?error=limit&name=one-more&delivery=issue&${APP}`);
		});

		it("returns a disable and an enable to the page in the app", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			await agent.post("/newsletters/custom-emails/create").type("form").send({ name: "my-newsletter" });
			const address = addressFieldValue((await agent.get("/newsletters/custom-emails")).text);
			assert(address, "the created address must render");

			const disabled = await agent.post(`/newsletters/custom-emails/disable?${APP}`).type("form").send({ address });
			const enabled = await agent.post(`/newsletters/custom-emails/enable?${APP}`).type("form").send({ address });

			expect(disabled.headers.location).toBe(`/newsletters/custom-emails?${APP}`);
			expect(enabled.headers.location).toBe(`/newsletters/custom-emails?${APP}`);
		});

		it("tells a free reader in the app that custom emails aren't in their plan, with no plans link, and refuses a create without commerce", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await harness.subscriptionProviders.upsertTrialing({
				userId,
				trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
			});

			const page = new JSDOM((await agent.get(`/newsletters/custom-emails?${APP}`)).text).window.document;
			const refused = await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "my-newsletter" });

			const alert = page.querySelector('[data-test-alert="paid-plan-locked"]');
			assert(alert, "the paid-plan alert must render");
			expect(alert.textContent?.trim().startsWith("Custom emails aren't included in your plan")).toBe(true);
			expect(Array.from(page.querySelectorAll("a[href]"), (link) => link.getAttribute("href")).filter((href) => href?.startsWith("/account/plans"))).toEqual([]);
			expect(refused.status).toBe(303);
			expect(refused.headers.location).toBe(`/account/not-included?${APP}`);
		});

		it("sends a locked reader in the app to the not-included page instead of the locked screen", async () => {
			const harness = useApp(fixtureClockedDaysAhead(8));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.post(`/newsletters/custom-emails/create?${APP}`).type("form").send({ name: "my-newsletter" });
			const fragment = await agent.post(`/newsletters/custom-emails/create?${APP}`).set("HX-Request", "true").type("form").send({ name: "my-newsletter" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe(`/account/not-included?reason=locked&${APP}`);
			expect(fragment.status).toBe(200);
			expect(fragment.headers["hx-redirect"]).toBe(`/account/not-included?reason=locked&${APP}`);
		});
	});
});
