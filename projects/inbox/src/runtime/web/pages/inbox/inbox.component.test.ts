import { WEB_SURFACE } from "@packages/web-shell";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
	AliasNameSchema,
	INBOX_ADDRESS_MAX_PER_USER,
	type InboxAddressEntry,
	InboxAddressSchema,
	InboxTokenSchema,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { InboxPage } from "./inbox.component";

function entry(overrides: Partial<InboxAddressEntry> = {}): InboxAddressEntry {
	return {
		address: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		userId: UserIdSchema.parse("user-1"),
		name: AliasNameSchema.parse("in"),
		token: InboxTokenSchema.parse("3f9a2c"),
		createdAt: "2026-06-23T00:00:00.000Z",
		disabledAt: undefined,
		purpose: "user-alias",
		readlist: undefined,
		deliveryMode: undefined,
		...overrides,
	};
}

function parse(html: string): Document {
	return new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`).window.document;
}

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

function shape(el: Element): string {
	return `${el.tagName.toLowerCase()}.${el.classList[0]}`;
}

describe("InboxPage", () => {
	it("noindexes the page and ships the copy-enhancement script", () => {
		const page = InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" });
		assert.equal(page.seo.robots, "noindex, nofollow");
		assert.equal(page.bodyClass, "page-inbox");
		assert.match(page.scripts ?? "", /clipboard-copy\.client\.js/);
	});

	it("shows an empty state with a create CTA when the user has no addresses", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		assert.ok(doc.querySelector("[data-test-inbox-empty]"), "empty state must render");
		assert.ok(doc.querySelector("[data-test-inbox-create]"), "create CTA must render");
		const list = doc.querySelector("[data-test-inbox-list]");
		assert.ok(list, "the list renders in both states");
		assert.equal(list.getAttribute("data-test-inbox-addresses-state"), "empty");
	});

	it("fills the list card with a titled empty state when the user has no addresses", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		const listing = doc.querySelector(".inbox__listing");
		assert.ok(listing, "the list card must render");
		assert.equal(listing.classList.contains("inbox__listing--visible"), true);
		const empty = doc.querySelector("[data-test-inbox-empty]");
		assert.ok(empty, "empty state must render");
		assert.equal(empty.closest(".inbox__listing"), listing, "the empty state sits inside the list card");
		assert.equal(empty.classList.contains("inbox__empty--visible"), true);
		assert.ok(empty.querySelector('.inbox__empty-illustration [data-test-illustration="book-lightbulb"]'), "the empty state leads with its illustration");
		assert.equal(
			empty.querySelector(".inbox__empty-title")?.textContent,
			"You don't have a custom email yet",
		);
		assert.equal(empty.querySelector(".inbox__empty-text")?.textContent, "Create one to get started.");
	});

	it("hides the empty state once an active address fills the list card", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		const listing = doc.querySelector(".inbox__listing");
		assert.ok(listing, "the list card must render");
		assert.equal(listing.classList.contains("inbox__listing--visible"), true);
		const empty = doc.querySelector("[data-test-inbox-empty]");
		assert.ok(empty, "empty state must render");
		assert.equal(empty.classList.contains("inbox__empty--hidden"), true);
	});

	it("hides the list card when every address is disabled, leaving only the disabled group", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [entry({ disabledAt: "2026-06-22T00:00:00.000Z" })],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);
		const listing = doc.querySelector(".inbox__listing");
		assert.ok(listing, "the list card must render");
		assert.equal(listing.classList.contains("inbox__listing--hidden"), true);
	});

	it("switches the same list element to its populated state once an address exists", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		const list = doc.querySelector("[data-test-inbox-list]");
		assert.ok(list, "the address list must render");
		assert.equal(list.getAttribute("data-test-inbox-addresses-state"), "list");
	});

	it("renders each address into a selectable read-only field with a copy button", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		const field = doc.querySelector("input[data-inbox-address]");
		assert.equal(field?.getAttribute("value"), "in-3f9a2c@read.place");
		assert.equal(field?.getAttribute("readonly"), "");
		assert.equal(field?.hasAttribute("disabled"), false);
		const copy = doc.querySelector("[data-clipboard-copy]");
		assert.equal(copy?.getAttribute("data-clipboard-text"), "in-3f9a2c@read.place");
		assert.equal(copy?.hasAttribute("hidden"), true);
		const box = doc.querySelector(".inbox-copyable");
		assert.ok(box, "the address renders inside one copyable box");
		assert.equal(
			box.querySelector("[data-clipboard-copy]"),
			copy,
			"the copy button is a child of the box, not a sibling beside it",
		);
	});

	it("renders a disabled address as a disabled field and drops its copy button, leaving the copy affordance only on the active one", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry(),
					entry({
						address: InboxAddressSchema.parse("in-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const fieldValues = Array.from(
			doc.querySelectorAll("input[data-inbox-address], .inbox__address-field"),
		).map((el) => el.getAttribute("value"));
		assert.deepEqual(
			fieldValues,
			["in-3f9a2c@read.place", "in-abc123@read.place"],
			"both addresses still render a field",
		);

		const active = doc.querySelector("input[data-inbox-address]");
		assert.ok(active, "the active address renders inside the copyable box");
		assert.equal(active.hasAttribute("readonly"), true);
		assert.equal(active.hasAttribute("disabled"), false);

		const disabled = doc.querySelector(".inbox__address-field");
		assert.ok(disabled, "the disabled address renders as its own field");
		assert.equal(disabled.hasAttribute("disabled"), true);
		assert.equal(disabled.hasAttribute("readonly"), false);

		const copyableAddresses = Array.from(doc.querySelectorAll("[data-clipboard-copy]")).map((el) =>
			el.getAttribute("data-clipboard-text"),
		);
		assert.deepEqual(
			copyableAddresses,
			["in-3f9a2c@read.place"],
			"only the active address keeps a copy button",
		);
	});

	it("gives each control in a row a per-row accessible name so screen-reader users can tell rows apart", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry({
						name: AliasNameSchema.parse("my-newsletter"),
						address: InboxAddressSchema.parse("my-newsletter-def456@read.place"),
						token: InboxTokenSchema.parse("def456"),
					}),
					entry({
						name: AliasNameSchema.parse("stratechery"),
						address: InboxAddressSchema.parse("stratechery-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		assert.equal(
			doc.querySelector("[data-clipboard-copy]")?.getAttribute("aria-label"),
			"Copy custom email: my-newsletter",
		);
		assert.equal(
			doc.querySelector("[data-test-inbox-disable]")?.getAttribute("aria-label"),
			"Disable custom email: my-newsletter",
		);

		const active = doc.querySelector("input[data-inbox-address]");
		const disabled = doc.querySelector(".inbox__address-field");
		assert.ok(active, "the active address field must render");
		assert.ok(disabled, "the disabled address field must render");
		assert.equal(active.getAttribute("aria-label"), "Custom email: my-newsletter");
		assert.equal(disabled.getAttribute("aria-label"), "Custom email: stratechery");
		assert.notEqual(
			active.getAttribute("aria-label"),
			disabled.getAttribute("aria-label"),
			"each row's field carries a distinct accessible name",
		);
	});

	it("shows a Disable action for enabled addresses and a Disabled marker (no action) for disabled ones", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry(),
					entry({
						address: InboxAddressSchema.parse("in-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);
		assert.equal(doc.querySelectorAll("[data-test-inbox-item]").length, 2);
		const statuses = Array.from(doc.querySelectorAll("[data-test-inbox-status]")).map((el) =>
			el.getAttribute("data-test-inbox-status"),
		);
		assert.deepEqual(statuses, ["enabled", "disabled"]);
		assert.equal(doc.querySelectorAll("[data-test-inbox-disable]").length, 1);
	});

	it("points the create and disable forms at their routes", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		assert.equal(
			doc.querySelector(".inbox__create")?.getAttribute("action"),
			"/newsletters/custom-emails/create?utm_source=inbox-addresses&utm_medium=internal&utm_content=create-address",
		);
		assert.equal(
			doc.querySelector(".inbox__disable")?.getAttribute("action"),
			"/newsletters/custom-emails/disable?utm_source=inbox-addresses&utm_medium=internal&utm_content=disable-address",
		);
	});

	it("renders the chosen alias name as a per-row label", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [entry({ name: AliasNameSchema.parse("my-newsletter") })],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);
		const label = doc.querySelector("[data-test-inbox-name]");
		assert.equal(label?.textContent, "my-newsletter");
	});

	it("offers a required, length-capped name input on the create form", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		const input = doc.querySelector("[data-test-inbox-name-input]");
		assert.ok(input, "name input must render");
		assert.equal(input.getAttribute("name"), "name");
		assert.equal(input.hasAttribute("required"), true);
		assert.equal(input.getAttribute("maxlength"), "24");
	});

	it("shows exactly the alerts and field errors its inputs call for, and none otherwise", () => {
		const plain = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		assert.deepEqual(alertKeys(plain), []);
		assert.deepEqual(fieldErrorKeys(plain), []);

		const nameInvalid = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, nameInvalid: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content
				.html,
		);
		assert.deepEqual(alertKeys(nameInvalid), []);
		assert.deepEqual(fieldErrorKeys(nameInvalid), ["name-invalid"]);

		const nameTaken = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, nameTaken: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content
				.html,
		);
		assert.deepEqual(alertKeys(nameTaken), []);
		assert.deepEqual(fieldErrorKeys(nameTaken), ["name-taken"]);

		const createFailed = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, createFailed: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content
				.html,
		);
		assert.deepEqual(alertKeys(createFailed), ["create-failed"]);
		assert.deepEqual(fieldErrorKeys(createFailed), []);
	});

	it("keeps a rejected name on its field while the standing cap notice stays a page alert", () => {
		const doc = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: true, nameTaken: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" })
				.content.html,
		);

		assert.deepEqual(alertKeys(doc), ["limit"]);
		assert.deepEqual(fieldErrorKeys(doc), ["name-taken"]);
	});

	it("sets a rejected name's message directly under the name field, as the field's described-by target", () => {
		const doc = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, nameInvalid: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content
				.html,
		);

		const form = doc.querySelector(".inbox__create");
		assert.ok(form, "create form must render");
		assert.deepEqual(Array.from(form.children).map(shape), [
			"label.form-field__label",
			"input.form-input",
			"p.form-field__error",
			"div.inbox__create-delivery",
			"button.btn",
		]);
		const error = doc.querySelector('[data-test-inbox-field-error="name-invalid"]');
		assert.ok(error, "the name-invalid field error must render");
		assert.equal(error.id, "inbox-name-error");
		assert.equal(
			error.textContent,
			"Give the custom email a name using letters, numbers, and hyphens — for example, my-newsletter.",
		);
		const input = doc.querySelector("[data-test-inbox-name-input]");
		assert.ok(input, "name input must render");
		assert.equal(input.getAttribute("aria-invalid"), "true");
		assert.equal(input.getAttribute("aria-describedby"), "inbox-name-error");
	});

	it("draws the name field, its label and error, and both address fields with the shared form controls", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry(),
					entry({
						address: InboxAddressSchema.parse("in-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				nameInvalid: true,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const classesOf = (el: Element | null) => Array.from(el?.classList ?? []);
		assert.deepEqual(classesOf(doc.querySelector('label[for="inbox-name"]')), [
			"form-field__label",
			"inbox__create-label",
		]);
		assert.deepEqual(classesOf(doc.querySelector("[data-test-inbox-name-input]")), [
			"form-input",
			"inbox__name-input",
		]);
		assert.deepEqual(classesOf(doc.querySelector('[data-test-inbox-field-error="name-invalid"]')), [
			"form-field__error",
			"inbox__field-error",
		]);

		const copyable = doc.querySelector("input[data-inbox-address]");
		assert.ok(copyable, "the active address must render");
		assert.deepEqual(classesOf(copyable), ["form-input__control"]);
		assert.deepEqual(classesOf(copyable.parentElement), [
			"form-input",
			"form-input--within",
			"inbox-copyable",
		]);

		const disabled = doc.querySelector("[data-test-inbox-disabled-group] input[disabled]");
		assert.ok(disabled, "the disabled address must render");
		assert.deepEqual(classesOf(disabled), ["form-input", "inbox__address-field"]);
	});

	it("titles each page alert with what happened and puts what to do next in its body", () => {
		const doc = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: true, createFailed: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" })
				.content.html,
		);

		const alerts = Array.from(doc.querySelectorAll("[data-test-alert]")).map((el) => ({
			key: el.getAttribute("data-test-alert"),
			variant: el.getAttribute("data-test-alert-variant"),
			visible: el.classList.contains("alert--visible"),
			role: el.getAttribute("role"),
			title: el.querySelector("[data-test-alert-title]")?.textContent,
			body: el.querySelector("[data-test-alert-message]")?.textContent,
		}));
		assert.deepEqual(alerts, [
			{
				key: "create-failed",
				variant: "error",
				visible: true,
				role: "alert",
				title: "Couldn't create a custom email",
				body: "Try again in a moment.",
			},
			{
				key: "limit",
				variant: "error",
				visible: true,
				role: "alert",
				title: "Custom email limit reached",
				body: `You've reached the maximum of ${INBOX_ADDRESS_MAX_PER_USER} custom emails. Disable any you no longer need before enabling or creating more.`,
			},
		]);
	});

	it("names the cap in the limit message so the reader knows the number", () => {
		const doc = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html,
		);

		const message = doc.querySelector('[data-test-alert="limit"]');
		assert.ok(message, "limit message must render when the cap is reached");
		assert.equal(message.getAttribute("data-test-alert-variant"), "error");
		assert.equal(message.classList.contains("alert--visible"), true);
		assert.equal(message.getAttribute("role"), "alert");
		assert.match(message.textContent ?? "", new RegExp(String(INBOX_ADDRESS_MAX_PER_USER)));
	});

	it("orders active addresses before disabled ones regardless of creation order", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry({
						name: AliasNameSchema.parse("gmail"),
						address: InboxAddressSchema.parse("gmail-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
					entry({
						name: AliasNameSchema.parse("my-newsletter"),
						address: InboxAddressSchema.parse("my-newsletter-def456@read.place"),
						token: InboxTokenSchema.parse("def456"),
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const statuses = Array.from(doc.querySelectorAll("[data-test-inbox-status]")).map((el) =>
			el.getAttribute("data-test-inbox-status"),
		);
		assert.deepEqual(statuses, ["enabled", "disabled"]);
		const names = Array.from(doc.querySelectorAll("[data-test-inbox-name]")).map(
			(el) => el.textContent,
		);
		assert.deepEqual(names, ["my-newsletter", "gmail"]);
	});

	it("collapses every disabled address into a closed details group holding the disabled rows", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry(),
					entry({
						name: AliasNameSchema.parse("gmail"),
						address: InboxAddressSchema.parse("gmail-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-21T00:00:00.000Z",
					}),
					entry({
						name: AliasNameSchema.parse("substack"),
						address: InboxAddressSchema.parse("substack-def456@read.place"),
						token: InboxTokenSchema.parse("def456"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const group = doc.querySelector("[data-test-inbox-disabled-group]");
		assert.ok(group, "disabled group must render");
		assert.equal(group.tagName, "DETAILS");
		assert.equal(group.hasAttribute("open"), false);
		assert.equal(
			group.querySelector(".inbox__disabled-summary")?.textContent,
			"Disabled custom emails (2)",
		);
		const namesInside = Array.from(group.querySelectorAll("[data-test-inbox-name]")).map(
			(el) => el.textContent,
		);
		assert.deepEqual(namesInside, ["gmail", "substack"]);
	});

	it("keeps the details group rendered but hidden when no address is disabled", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);

		const group = doc.querySelector("[data-test-inbox-disabled-group]");
		assert.ok(group, "disabled group must render");
		assert.equal(group.classList.contains("inbox__disabled-group--hidden"), true);
		assert.equal(
			group.querySelector(".inbox__disabled-summary")?.textContent,
			"Disabled custom emails (0)",
		);
	});

	it("marks the details group visible when a disabled address exists", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [
					entry({
						address: InboxAddressSchema.parse("in-abc123@read.place"),
						token: InboxTokenSchema.parse("abc123"),
						disabledAt: "2026-06-22T00:00:00.000Z",
					}),
				],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const group = doc.querySelector("[data-test-inbox-disabled-group]");
		assert.ok(group, "disabled group must render");
		assert.equal(group.classList.contains("inbox__disabled-group--visible"), true);
	});

	it("lays out the page as create, then active, then disabled sections", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);

		const sections = Array.from(doc.querySelectorAll("[data-test-inbox-section]")).map((el) =>
			el.getAttribute("data-test-inbox-section"),
		);
		assert.deepEqual(sections, ["create", "active", "disabled"]);
	});

	it("orders an active row as the name and status line, the one-box copyable address, then the row toggle", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [entry()], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);

		const lastClass = (el: Element) => el.classList[el.classList.length - 1];
		const row = doc.querySelector('[data-test-inbox-section="active"] [data-test-inbox-item]');
		assert.ok(row, "active row must render");
		assert.deepEqual(Array.from(row.children).map(lastClass), [
			"inbox__item-head",
			"inbox-copyable",
			"inbox__delivery",
			"inbox__item-actions",
		]);
		const head = row.querySelector(".inbox__item-head");
		assert.ok(head, "the row's title line must render");
		assert.deepEqual(Array.from(head.children).map(lastClass), [
			"inbox__name",
			"inbox__status--enabled",
		]);
	});

	it("orders a disabled row as the name and status line, the disabled address field, then the row toggle", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: false,
				addresses: [entry({ disabledAt: "2026-06-22T00:00:00.000Z" })],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		const lastClass = (el: Element) => el.classList[el.classList.length - 1];
		const row = doc.querySelector("[data-test-inbox-disabled-group] [data-test-inbox-item]");
		assert.ok(row, "disabled row must render");
		assert.deepEqual(Array.from(row.children).map(lastClass), [
			"inbox__item-head",
			"inbox__address-field",
			"inbox__enable",
		]);
		const head = row.querySelector(".inbox__item-head");
		assert.ok(head, "the row's title line must render");
		assert.deepEqual(Array.from(head.children).map(lastClass), [
			"inbox__name",
			"inbox__status--disabled",
		]);
	});

	it("keeps the create card to the explainer then the form, with page alerts stacked above the card", () => {
		const withLimit = parse(
			InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: true, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html,
		);
		const section = withLimit.querySelector('[data-test-inbox-section="create"]');
		assert.ok(section, "create section must render");
		assert.deepEqual(Array.from(section.children).map(shape), [
			"section.inbox__instructions",
			"form.inbox__create",
		]);
		const alert = withLimit.querySelector('[data-test-alert="limit"]');
		assert.ok(alert, "limit alert must render");
		assert.equal(alert.getAttribute("data-test-alert-variant"), "error");
		assert.equal(alert.classList.contains("alert--visible"), true);
		assert.equal(alert.getAttribute("role"), "alert");
		assert.equal(
			alert.compareDocumentPosition(section) & alert.DOCUMENT_POSITION_FOLLOWING,
			alert.DOCUMENT_POSITION_FOLLOWING,
			"the page alert comes before the create card",
		);
	});

	it("says what a custom email does and walks through setting one up", () => {
		const doc = parse(InboxPage({ surface: WEB_SURFACE, paidFeaturesLocked: false, addresses: [], limitReached: false, submittedName: "", submittedDelivery: "issue", origin: "inbox" }).content.html);
		assert.equal(
			doc.querySelector(".inbox__subtitle")?.textContent,
			"Subscribe with one of these custom emails or forward an issue to it. The issue stays in Inbox. Your choice for each custom email controls whether Readplace saves the issue itself, every article link or both to All. It checks what it saves against your saved readlist preferences.",
		);
		assert.deepEqual(
			Array.from(doc.querySelectorAll(".inbox__steps > li"), (step) => step.textContent),
			[
				"Create a custom email and copy it.",
				"In your email app, forward a newsletter (or set up forwarding) to it.",
				"If a newsletter sends a confirmation email, open it in Inbox and click its confirm link on the View tab.",
				"New issues show up in your Inbox automatically.",
			],
		);
	});

	it("locks the create form and Enable buttons for a free account and links the plans", () => {
		const doc = parse(
			InboxPage({
				surface: WEB_SURFACE,
				paidFeaturesLocked: true,
				addresses: [entry({ disabledAt: "2026-06-24T00:00:00.000Z" })],
				limitReached: false,
				submittedName: "", submittedDelivery: "issue",
				origin: "inbox",
			}).content.html,
		);

		expect(doc.querySelector("[data-test-inbox-create]")).toBeNull();
		expect(doc.querySelector("[data-test-inbox-enable]")).toBeNull();
		expect(doc.querySelector(".inbox__subtitle")).toBeNull();
		expect(doc.querySelector("[data-test-inbox-plans-link]")?.getAttribute("href")).toContain("/account/plans");
		expect(doc.body.textContent).toContain("Custom emails are part of a paid plan");
	});

	describe("editing what a custom email saves", () => {
		function renderAddresses(input: { addresses: InboxAddressEntry[]; paidFeaturesLocked: boolean }): Document {
			return parse(
				InboxPage({
					surface: WEB_SURFACE,
					paidFeaturesLocked: input.paidFeaturesLocked,
					addresses: input.addresses,
					limitReached: false,
					submittedName: "",
					submittedDelivery: "issue",
					origin: "inbox",
				}).content.html,
			);
		}

		it("says what each custom email saves, the links for one that stored no choice", () => {
			const doc = renderAddresses({
				paidFeaturesLocked: false,
				addresses: [entry({ deliveryMode: "issue" }), entry({ deliveryMode: "both" }), entry()],
			});

			assert.deepEqual(
				Array.from(doc.querySelectorAll("[data-test-inbox-delivery]"), (line) => line.textContent),
				["Saves each issue", "Saves each issue and its linked articles", "Saves the linked articles"],
			);
		});

		it("opens the choice in a dialog named for the custom email, on its stored answer", () => {
			const doc = renderAddresses({
				paidFeaturesLocked: false,
				addresses: [entry({ name: AliasNameSchema.parse("news"), deliveryMode: "both" })],
			});

			const trigger = doc.querySelector("[data-test-inbox-edit]");
			assert(trigger, "the Edit button must render");
			assert.equal(trigger.getAttribute("aria-label"), "Edit custom email: news");
			const dialog = doc.getElementById(trigger.getAttribute("popovertarget") ?? "");
			assert(dialog, "the Edit button opens a dialog on the page");
			assert.equal(dialog.querySelector(".confirm-popover__title")?.textContent?.trim(), "Edit news");
			const form = dialog.querySelector('[data-test-inbox-delivery-form="popover"]');
			assert(form, "the dialog holds the form");
			assert.equal(
				form.getAttribute("action"),
				"/newsletters/custom-emails/delivery?utm_source=inbox-addresses&utm_medium=internal&utm_content=edit-delivery",
			);
			assert.equal(form.querySelector('input[name="address"]')?.getAttribute("value"), "in-3f9a2c@read.place");
			assert.equal(form.querySelector('input[name="delivery"][checked]')?.getAttribute("value"), "both");
			assert.deepEqual(
				Array.from(dialog.querySelectorAll("[autofocus]"), (control) => control.textContent),
				["Save"],
			);
		});

		it("holds the same form in the page for a browser with no popover support, with ids of its own", () => {
			const doc = renderAddresses({ paidFeaturesLocked: false, addresses: [entry()] });

			const fallback = doc.querySelector("[data-test-inbox-edit-fallback]");
			assert(fallback, "the fallback must render");
			const form = fallback.querySelector('[data-test-inbox-delivery-form="fallback"]');
			assert(form, "the fallback holds the form");
			assert.equal(form.querySelectorAll("[autofocus]").length, 0);
			assert.equal(form.querySelector('input[name="delivery"][checked]')?.getAttribute("value"), "links");
			const ids = Array.from(doc.querySelectorAll("[id]"), (element) => element.id);
			assert.deepEqual(ids, [...new Set(ids)]);
		});

		it("offers no edit to an account whose plan does not save from custom emails", () => {
			const doc = renderAddresses({ paidFeaturesLocked: true, addresses: [entry({ deliveryMode: "issue" })] });

			const controls = doc.querySelector(".inbox__item-actions");
			assert(controls, "the row's controls must render");
			assert.deepEqual(
				Array.from(controls.querySelectorAll("button"), (button) => button.textContent),
				["Disable"],
			);
			assert.equal(doc.querySelector("[data-test-inbox-delivery]")?.textContent, "Saves each issue");
		});
	});
});
