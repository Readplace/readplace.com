import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { READLIST_MAX_PER_USER } from "@packages/domain/readlist";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { loginAgent, useTestServer } from "../../../test-app";
import { unmarkedDestinations } from "../../test-helpers/app-surface-links";

const useApp = useTestServer();

const IOS = "platform=ios&shell=app";
const ONE_DAY_MS = 86_400_000;
const CREATE_ACTION = `/queue/queues?utm_source=connectors&utm_medium=internal&utm_content=create-readlist&${IOS}`;

function parse(html: string): Document {
	return new JSDOM(html).window.document;
}

async function signedIn() {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the signed-in reader must exist");
	return { harness, agent, userId: user.userId };
}

function createForm(doc: Document): HTMLFormElement {
	const form = doc.querySelector<HTMLFormElement>("#create-readlist form");
	assert(form, "Connectors in the app must draw the create form");
	return form;
}

function preferencesSlug(location: string): string {
	const match = /^\/queue\/queues\/([^/?]+)\/preferences\?platform=ios&shell=app$/.exec(location);
	assert(match, `expected a Preferences landing in the app, got ${location}`);
	return match[1];
}

describe("Create a readlist from Connectors in the apps", () => {
	it("draws the inline create form, with its purpose control, posting to the readlists with the app marker and next=preferences", async () => {
		const { agent } = await signedIn();

		const doc = parse((await agent.get(`/newsletters?${IOS}`)).text);

		const form = createForm(doc);
		expect(form.getAttribute("action")).toBe(CREATE_ACTION);
		expect(form.getAttribute("hx-post")).toBe(CREATE_ACTION);
		expect(form.hasAttribute("hx-sync")).toBe(false);
		expect(Array.from(form.querySelectorAll<HTMLInputElement>('input[type="hidden"]'), (input) => [input.name, input.value])).toEqual([["next", "preferences"]]);
		expect(form.querySelector<HTMLInputElement>('[data-test-field="smart"]')?.checked).toBe(true);
		expect(Array.from(form.querySelectorAll("button"), (button) => button.getAttribute("type"))).toEqual(["submit"]);
		expect(Array.from(form.querySelectorAll("[autofocus]"))).toEqual([]);
		expect(unmarkedDestinations(doc, IOS)).toEqual([]);
	});

	it("keeps the form after the first readlist exists", async () => {
		const { agent } = await signedIn();
		await agent.post("/queue/queues").type("form").send({ label: "Work" });

		const doc = parse((await agent.get(`/newsletters?${IOS}`)).text);

		expect(createForm(doc).getAttribute("action")).toBe(CREATE_ACTION);
	});

	it("draws no create form on the web, nor for a free account in the app", async () => {
		const web = await signedIn();
		const webDoc = parse((await web.agent.get("/newsletters")).text);
		const free = await signedIn();
		await free.harness.subscriptionProviders.upsertTrialing({ userId: free.userId, trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString() });
		const freeDoc = parse((await free.agent.get(`/newsletters?${IOS}`)).text);

		expect([webDoc.querySelectorAll("#create-readlist").length, freeDoc.querySelectorAll("#create-readlist").length]).toEqual([0, 0]);
		expect(webDoc.querySelectorAll("[data-test-integration]").length).toBe(4);
	});

	it("lands a readlist created with a purpose on its Preferences in the app, keeping the purpose", async () => {
		const { agent } = await signedIn();

		const created = await agent.post(CREATE_ACTION).type("form").send({ label: "Work", smart: "1", purpose: "Engineering leadership", next: "preferences" });

		expect(created.status).toBe(303);
		const slug = preferencesSlug(created.headers.location);
		const preferences = parse((await agent.get(created.headers.location)).text);
		expect(preferences.querySelector("[data-test-app-settings]")?.getAttribute("data-test-app-settings")).toBe("preferences");
		expect(preferences.body.textContent).toContain("Engineering leadership");
		expect(slug.length).toBeGreaterThan(0);
	});

	it("sends an htmx create to its Preferences in the app", async () => {
		const { agent } = await signedIn();

		const created = await agent.post(CREATE_ACTION).set("HX-Request", "true").type("form").send({ label: "Work", smart: "1", purpose: "Engineering leadership", next: "preferences" });

		const location = JSON.parse(created.headers["hx-location"]);
		preferencesSlug(location.path);
		expect(location.target).toBe("main");
	});

	it.each([
		{ code: "invalid-name", body: { label: " " } },
		{ code: "reserved-name", body: { label: "All" } },
		{ code: "invalid-purpose", body: { label: "Work", smart: "1", purpose: " " } },
	])("returns a $code refusal to Connectors in the app, showing its message beside the form", async ({ code, body }) => {
		const { agent } = await signedIn();

		const refused = await agent.post(CREATE_ACTION).type("form").send({ ...body, next: "preferences" });

		expect(refused.status).toBe(303);
		expect(refused.headers.location).toBe(`/newsletters?readlist_error=${code}&${IOS}#create-readlist`);
		const doc = parse((await agent.get(refused.headers.location)).text);
		const error = createForm(doc).querySelector("[data-test-create-readlist-error]");
		expect(error?.textContent?.length).toBeGreaterThan(0);
		expect(createForm(doc).querySelector("input[name=label]")?.getAttribute("aria-invalid")).toBe("true");
	});

	it("returns a name already taken to Connectors in the app", async () => {
		const { agent } = await signedIn();
		await agent.post("/queue/queues").type("form").send({ label: "Work" });

		const refused = await agent.post(CREATE_ACTION).type("form").send({ label: "Work", next: "preferences" });

		expect(refused.headers.location).toBe(`/newsletters?readlist_error=name-taken&${IOS}#create-readlist`);
	});

	it("returns the readlist limit to Connectors in the app, showing the limit beside the form", async () => {
		const { agent } = await signedIn();
		for (let index = 1; index <= READLIST_MAX_PER_USER; index += 1) {
			await agent.post("/queue/queues").type("form").send({ label: `Readlist ${index}` });
		}

		const refused = await agent.post(CREATE_ACTION).type("form").send({ label: "One too many", next: "preferences" });

		expect(refused.headers.location).toBe(`/newsletters?readlist_error=limit-reached&${IOS}#create-readlist`);
		const doc = parse((await agent.get(refused.headers.location)).text);
		expect(createForm(doc).querySelector("[data-test-create-readlist-error]")?.textContent).toContain(String(READLIST_MAX_PER_USER));
	});

	it("gives an htmx refusal back as the form with what was typed and next, and a corrected retry lands on Preferences", async () => {
		const { agent } = await signedIn();

		const refused = await agent.post(CREATE_ACTION).set("HX-Request", "true").type("form").send({ label: "Work", smart: "1", purpose: " ", next: "preferences" });
		const form = parse(refused.text).querySelector("form");
		assert(form, "the refused form must come back");
		const fields = Object.fromEntries([
			...Array.from(form.querySelectorAll<HTMLInputElement>("input"), (field) => [field.name, field.type === "checkbox" ? String(field.checked) : field.value]),
			...Array.from(form.querySelectorAll<HTMLTextAreaElement>("textarea"), (field) => [field.name, field.value]),
		]);
		const corrected = await agent.post(form.getAttribute("action") ?? "").set("HX-Request", "true").type("form").send({ label: "Work", smart: "1", purpose: "Engineering leadership", next: fields.next });

		expect(refused.status).toBe(422);
		expect(form.getAttribute("action")).toBe(CREATE_ACTION);
		expect(form.hasAttribute("hx-sync")).toBe(false);
		expect(fields).toEqual({ next: "preferences", label: "Work", smart: "true", purpose: " " });
		preferencesSlug(JSON.parse(corrected.headers["hx-location"]).path);
	});

	it("keeps the web list landing for a create without next", async () => {
		const { agent } = await signedIn();

		const created = await agent.post("/queue/queues").type("form").send({ label: "Work" });
		const refused = await agent.post("/queue/queues").type("form").send({ label: " " });

		expect(new URL(created.headers.location, TEST_APP_ORIGIN).pathname).toBe("/queue");
		expect(refused.headers.location).toBe("/queue?queue_error=create_invalid-name");
	});
});
