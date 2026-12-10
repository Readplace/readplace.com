import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initSenderSelectAll } from "./sender-select-all.client";

function checklist(input: { all: boolean; ticked: boolean[] }): string {
	const rows = input.ticked
		.map((ticked, index) => `<label><input type="checkbox" name="sender" value="s${index}@example.com"${ticked ? " checked" : ""} data-sender-choice data-test-choice="${index}"></label>`)
		.join("");
	return `<form data-test-form>
		<input type="checkbox" name="time" value="lt5" data-test-other>
		<label><input type="checkbox" name="senders" value="all"${input.all ? " checked" : ""} data-sender-all data-test-all></label>
		${rows}
	</form>`;
}

function setup(html: string) {
	const dom = new JSDOM(html);
	const { document } = dom.window;
	initSenderSelectAll({ document });
	const input = (selector: string): HTMLInputElement => {
		const found = document.querySelector<HTMLInputElement>(selector);
		assert(found, `${selector} must be rendered`);
		return found;
	};
	const click = (selector: string) => input(selector).click();
	const state = () => ({
		all: input("[data-test-all]").checked,
		indeterminate: input("[data-test-all]").indeterminate,
		ticked: Array.from(document.querySelectorAll<HTMLInputElement>("[data-test-choice]"), (choice) => choice.checked),
	});
	return { dom, document, input, click, state };
}

describe("initSenderSelectAll", () => {
	it("shows a partly ticked list as a mixed Select all when the page loads", () => {
		const { state } = setup(checklist({ all: false, ticked: [true, false, false] }));

		expect(state()).toEqual({ all: false, indeterminate: true, ticked: [true, false, false] });
	});

	it("ticks and clears every sender with Select all", () => {
		const { click, state } = setup(checklist({ all: false, ticked: [true, false, false] }));

		click("[data-test-all]");
		const ticked = state();
		click("[data-test-all]");

		expect([ticked, state()]).toEqual([
			{ all: true, indeterminate: false, ticked: [true, true, true] },
			{ all: false, indeterminate: false, ticked: [false, false, false] },
		]);
	});

	it("clears Select all when one sender is unticked, and leaves it clear when every sender is ticked one by one", () => {
		const { click, state } = setup(checklist({ all: true, ticked: [true, true] }));

		click('[data-test-choice="0"]');
		const unticked = state();
		click('[data-test-choice="0"]');

		expect([unticked, state()]).toEqual([
			{ all: false, indeterminate: true, ticked: [false, true] },
			{ all: false, indeterminate: true, ticked: [true, true] },
		]);
	});

	it("ignores other fields and changes that come from no element", () => {
		const { click, document, dom, state } = setup(checklist({ all: false, ticked: [false, true] }));

		click("[data-test-other]");
		document.dispatchEvent(new dom.window.Event("change"));

		expect(state()).toEqual({ all: false, indeterminate: true, ticked: [false, true] });
	});

	it("re-reads the list after the form resets", async () => {
		const { click, document, state } = setup(checklist({ all: false, ticked: [false, false] }));
		click('[data-test-choice="1"]');
		const ticked = state();

		const form = document.querySelector<HTMLFormElement>("[data-test-form]");
		assert(form, "the form must be rendered");
		form.reset();
		await Promise.resolve();

		expect([ticked, state()]).toEqual([
			{ all: false, indeterminate: true, ticked: [false, true] },
			{ all: false, indeterminate: false, ticked: [false, false] },
		]);
	});

	it("re-reads a checklist htmx swapped in", () => {
		const { document, dom, state } = setup("<div data-test-host></div>");
		const host = document.querySelector("[data-test-host]");
		assert(host, "the host must be rendered");
		host.innerHTML = checklist({ all: false, ticked: [true, false] });

		document.dispatchEvent(new dom.window.Event("htmx:afterSettle"));

		expect(state()).toEqual({ all: false, indeterminate: true, ticked: [true, false] });
	});
});
