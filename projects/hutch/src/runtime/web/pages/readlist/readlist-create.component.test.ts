import assert from "node:assert/strict";
import { READLIST_LABEL_MAX_LENGTH } from "@packages/domain/readlist";
import { JSDOM } from "jsdom";
import {
	READLIST_CREATE_POPOVER_ID,
	readlistCreateAction,
	renderReadlistCreate,
	renderReadlistCreateForm,
} from "./readlist-create.component";

function dialog(): Document {
	return new JSDOM(
		`<div>${renderReadlistCreate({
			popoverId: READLIST_CREATE_POPOVER_ID,
			key: "readlist-create",
			action: readlistCreateAction("/queue/queues?queue=work"),
			hiddenFields: [],
		})}</div>`,
	).window.document;
}

describe("renderReadlistCreate", () => {
	it("opens on the popover id the rail's create row targets, keyed for its own test hooks", () => {
		const doc = dialog();

		const popover = doc.querySelector(".confirm-popover");
		assert(popover, "the create dialog must render");
		expect(popover.getAttribute("id")).toBe("readlist-create");
		expect(popover.getAttribute("data-test-confirm-popover")).toBe("readlist-create");
	});

	it("titles the dialog and offers Cancel then Create readlist, with no close control", () => {
		const doc = dialog();

		const title = doc.getElementById("readlist-create-title");
		assert(title, "the dialog must carry its title");
		expect(title.textContent).toBe("Create a new readlist");
		expect(
			[...doc.querySelectorAll(".confirm-popover [data-test-action]")].map((action) =>
				action.getAttribute("data-test-action"),
			),
		).toEqual(["readlist-create-cancel", "readlist-create-save"]);
		const commit = doc.querySelector('[data-test-action="readlist-create-save"]');
		assert(commit, "the dialog must offer its commit");
		expect(commit.querySelector(".readlist-name-form__commit-label")?.textContent).toBe("Create readlist");
	});

	it("opens on an empty name field the reader types into", () => {
		const doc = dialog();

		const input = doc.querySelector("[data-test-readlist-create-input]");
		assert(input, "the dialog must carry its name input");
		expect(input.id).toBe("readlist-create-name");
		expect(input.getAttribute("value")).toBe("");
		expect(input.getAttribute("placeholder")).toBe("Enter readlist name");
		expect(input.getAttribute("name")).toBe("label");
		expect(input.getAttribute("maxlength")).toBe(String(READLIST_LABEL_MAX_LENGTH));
		expect(input.hasAttribute("required")).toBe(true);
	});

	it("holds the same form the create route re-renders when it refuses a name", () => {
		const action = readlistCreateAction("/queue/queues?queue=work");

		const html = renderReadlistCreate({
			popoverId: READLIST_CREATE_POPOVER_ID,
			key: "readlist-create",
			action,
			hiddenFields: [],
		});

		expect(html).toContain(
			renderReadlistCreateForm({
				popoverId: READLIST_CREATE_POPOVER_ID,
				key: "readlist-create",
				action,
				value: "",
				hiddenFields: [],
			}),
		);
	});

	it("posts the caller's hidden fields from the dialog and from the form the route re-renders", () => {
		const hiddenFields = [{ name: "from", value: "work" }];
		const hiddenOf = (html: string) => {
			const form = new JSDOM(`<div>${html}</div>`).window.document.querySelector("form");
			assert(form, "the create form must render");
			return [...form.querySelectorAll('input[type="hidden"]')].map((input) => [
				input.getAttribute("name"),
				input.getAttribute("value"),
			]);
		};

		const dialogFields = hiddenOf(
			renderReadlistCreate({ popoverId: "readlist-create-move-abc", key: "readlist-create-move", action: "/queue/abc/move", hiddenFields }),
		);
		const refusedFields = hiddenOf(
			renderReadlistCreateForm({
				popoverId: "readlist-create-move-abc",
				key: "readlist-create-move",
				action: "/queue/abc/move",
				value: "All",
				error: "That name is reserved.",
				hiddenFields,
			}),
		);

		expect(dialogFields).toEqual([["from", "work"]]);
		expect(refusedFields).toEqual([["from", "work"]]);
	});

	it("labels the smart purpose field Purpose, a form field after the toggle, with the question as its placeholder", () => {
		const doc = new JSDOM(
			`<div>${renderReadlistCreate({
				popoverId: READLIST_CREATE_POPOVER_ID,
				key: "readlist-create",
				action: "/queue/queues",
				hiddenFields: [],
				smart: { checked: false, purpose: "" },
			})}</div>`,
		).window.document;

		const purpose = doc.querySelector<HTMLTextAreaElement>('[data-test-field="smart-purpose"]');
		assert(purpose, "the dialog must carry the smart purpose field");
		expect(purpose.labels[0]?.textContent).toBe("Purpose");
		expect(purpose.getAttribute("placeholder")).toBe("What should this readlist collect?");
		expect(purpose.classList.contains("form-input--multiline")).toBe(true);
		const field = purpose.parentElement;
		assert(field, "the purpose field must sit in its wrapper");
		expect(field.classList.contains("form-field")).toBe(true);
		const helper = field.previousElementSibling;
		assert(helper, "the smart option must describe what it does");
		expect(helper.tagName).toBe("P");
		const checkbox = helper.previousElementSibling?.querySelector('[data-test-field="smart"]');
		expect(checkbox?.getAttribute("aria-describedby")).toBe(helper.id);
	});

	it("keeps the purpose the reader typed when the route re-renders a refused form", () => {
		const doc = new JSDOM(
			`<div>${renderReadlistCreateForm({
				popoverId: READLIST_CREATE_POPOVER_ID,
				key: "readlist-create",
				action: "/queue/queues",
				value: "All",
				error: "That name is reserved.",
				hiddenFields: [],
				smart: { checked: false, purpose: "Papers on distributed systems." },
			})}</div>`,
		).window.document;

		expect(doc.querySelector<HTMLTextAreaElement>('[data-test-field="smart-purpose"]')?.value).toBe(
			"Papers on distributed systems.",
		);
	});

	it("posts to the create route, tagged for funnel attribution, and carries its own failure text", () => {
		const doc = dialog();

		const form = doc.querySelector("form");
		assert(form, "the dialog must post through a form");
		expect(form.getAttribute("action")).toBe(
			"/queue/queues?queue=work&utm_source=queue-nav&utm_medium=internal&utm_content=new-readlist",
		);
		expect(form.getAttribute("data-dialog-form-failure")).toBe("Couldn't create the readlist.");
	});
});
