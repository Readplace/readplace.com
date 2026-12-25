import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderEpubFormFragments } from "../../view/epub-status/epub-status.component";
import type { EpubStatusForm } from "../../view/epub-status/epub-status.component";
import { EPUB_FORM_STEP_PATH } from "../epub-form-step/epub-form-step-tracking";
import { initEpubForm } from "./epub-form.client";

const LINK = "https://example.com/a-private-link";

function converterForm(input: { form: EpubStatusForm; stepAttribute: string; field: string; label: string }): string {
	const { startingHtml, failedHtml } = renderEpubFormFragments(input.form);
	return `
<form method="GET" action="/view" hx-get="/view/epub-status" hx-target="#lp-epub-status-${input.form}" hx-swap="outerHTML" hx-request='{"timeout":45000}' data-epub-form ${input.stepAttribute}>
	<input type="hidden" name="form" value="${input.form}">
	${input.field}
	<button class="btn" id="lp-epub-action-${input.form}" data-epub-action type="submit">${input.label}</button>
	<template data-epub-fragment="starting">${startingHtml}</template>
	<template data-epub-fragment="failed">${failedHtml}</template>
</form>
<div id="lp-epub-status-${input.form}" class="lp-epub-status" role="status" aria-live="polite" data-test-epub-status="idle"></div>`;
}

function linkForm(form: "hero" | "close"): string {
	return converterForm({
		form,
		stepAttribute: `data-epub-form-step="${EPUB_FORM_STEP_PATH}"`,
		field: `<input type="url" name="url" value="${LINK}" required>`,
		label: "Convert to EPUB",
	});
}

const SAMPLE_FORM = converterForm({
	form: "sample",
	stepAttribute: "",
	field: '<input type="hidden" name="url" value="https://readplace.com/blog/a-guide">',
	label: "Try a sample article",
});

const CONVERTER_PAGE = `${linkForm("hero")}${SAMPLE_FORM}${linkForm("close")}`;

function setup(html: string) {
	const view = new JSDOM(html, { url: "https://readplace.test/article-to-epub" }).window;
	const { document } = view;
	const beacons: string[] = [];
	initEpubForm({ document, sendBeacon: (url) => beacons.push(url) });

	function query<T extends Element>(selector: string): T {
		const element = document.querySelector<T>(selector);
		assert(element, `the page must hold ${selector}`);
		return element;
	}

	function converter(name: EpubStatusForm) {
		const status = () => query<HTMLElement>(`#lp-epub-status-${name}`);
		const action = () => query<HTMLElement>(`#lp-epub-action-${name}`);
		const form = query<HTMLFormElement>(`form[hx-target="#lp-epub-status-${name}"]`);
		return {
			form,
			status,
			action,
			field: () => {
				const field = form.querySelector<HTMLInputElement>('input[type="url"]');
				assert(field, "a link form must hold its field");
				return field;
			},
			fire: (event: string) => form.dispatchEvent(new view.CustomEvent(event, { bubbles: true, detail: {} })),
			state: () => ({ message: status().querySelector("p")?.textContent, action: action().textContent, type: action().getAttribute("type") }),
			markup: () => ({ status: status().outerHTML, action: action().outerHTML }),
		};
	}

	return { document, view, beacons, converter };
}

function edit(page: ReturnType<typeof setup>, field: HTMLInputElement): void {
	field.dispatchEvent(new page.view.Event("input", { bubbles: true }));
}

const STARTING = { message: "Reading the page…", action: "Preparing EPUB…", type: "button" };

describe("a converter form shows where its conversion is", () => {
	it.each(["hero", "sample", "close"] as const)("shows the starting fragment in the status line and on the button when the form sends its request (%s)", (name) => {
		const converter = setup(CONVERTER_PAGE).converter(name);

		converter.fire("htmx:beforeRequest");

		expect(converter.state()).toEqual(STARTING);
		expect(converter.action().getAttribute("aria-disabled")).toBe("true");
		expect(converter.status().getAttribute("data-test-epub-status")).toBe("starting");
	});

	it("fills the status element in place and does not replace it", () => {
		const hero = setup(CONVERTER_PAGE).converter("hero");
		const status = hero.status();

		hero.fire("htmx:beforeRequest");
		hero.fire("htmx:sendError");

		expect(hero.status()).toBe(status);
		expect(status.getAttribute("aria-live")).toBe("polite");
	});

	it("moves focus to the new button when the pressed button is replaced", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		hero.action().focus();

		hero.fire("htmx:beforeRequest");

		expect(page.document.activeElement).toBe(hero.action());
	});

	it("leaves focus in the field when the form was sent from there", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		hero.field().focus();

		hero.fire("htmx:beforeRequest");

		expect(page.document.activeElement).toBe(hero.field());
	});

	it.each(["htmx:responseError", "htmx:sendError", "htmx:timeout"])("shows the failed fragment after %s", (failure) => {
		const hero = setup(CONVERTER_PAGE).converter("hero");
		hero.fire("htmx:beforeRequest");

		hero.fire(failure);

		expect(hero.state()).toEqual({
			message: "Readplace didn't answer. Check your connection and try again.",
			action: "Convert to EPUB",
			type: "submit",
		});
	});

	it("shows the starting fragment again when a failed request is retried", () => {
		const hero = setup(CONVERTER_PAGE).converter("hero");
		hero.fire("htmx:beforeRequest");
		hero.fire("htmx:timeout");

		hero.fire("htmx:beforeRequest");

		expect(hero.state()).toEqual(STARTING);
	});
});

describe("editing the link takes a converter form back to its start", () => {
	it("puts the page's first status line and button back when the field is edited after a conversion, every time", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		const first = hero.markup();

		for (const _conversion of ["first", "second"]) {
			hero.fire("htmx:beforeRequest");
			const converted = hero.status();
			edit(page, hero.field());

			expect(hero.markup()).toEqual(first);
			expect(converted.isConnected).toBe(false);
		}
		expect(hero.field().value).toBe(LINK);
	});

	it("aborts the form's request and the status poll before it resets", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		hero.fire("htmx:beforeRequest");
		const polling = hero.status();
		const aborted: { target: EventTarget | null; detail: unknown; message: string | null | undefined }[] = [];
		page.document.body.addEventListener("htmx:abort", (event) => {
			aborted.push({ target: event.target, detail: Reflect.get(event, "detail"), message: hero.state().message });
		});

		edit(page, hero.field());

		expect(aborted).toEqual([
			{ target: hero.form, detail: {}, message: STARTING.message },
			{ target: polling, detail: {}, message: STARTING.message },
		]);
	});

	it("does nothing on input while the status line is empty", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		const status = hero.status();
		const action = hero.action();
		const aborts: Event[] = [];
		page.document.body.addEventListener("htmx:abort", (event) => aborts.push(event));

		edit(page, hero.field());

		expect(hero.status()).toBe(status);
		expect(hero.action()).toBe(action);
		expect(aborts).toEqual([]);
	});

	it("leaves the sample's state alone when the hero field is edited", () => {
		const page = setup(CONVERTER_PAGE);
		const hero = page.converter("hero");
		const sample = page.converter("sample");
		sample.fire("htmx:beforeRequest");
		hero.fire("htmx:beforeRequest");

		edit(page, hero.field());

		expect(sample.state()).toEqual(STARTING);
	});
});

describe("a converter form counts the steps a visitor reaches", () => {
	function takeEveryStep(page: ReturnType<typeof setup>, name: "hero" | "close"): void {
		const { form, field } = page.converter(name);
		field().dispatchEvent(new page.view.Event("focus"));
		field().dispatchEvent(new page.view.Event("paste", { bubbles: true }));
		field().dispatchEvent(new page.view.Event("invalid"));
		form.dispatchEvent(new page.view.Event("submit", { bubbles: true }));
	}

	it.each([
		["hero", "close"],
		["close", "hero"],
	] as const)("sends each step once per page load, from either form (%s first)", (first, second) => {
		const page = setup(CONVERTER_PAGE);

		takeEveryStep(page, first);
		const sent = [...page.beacons];
		takeEveryStep(page, first);
		takeEveryStep(page, second);

		expect(sent).toHaveLength(4);
		expect(page.beacons).toEqual(sent);
	});

	it("sends an address that holds only the step", () => {
		const page = setup(CONVERTER_PAGE);

		takeEveryStep(page, "hero");

		expect(page.beacons).toEqual([
			"/article-to-epub/form-step?step=focus",
			"/article-to-epub/form-step?step=paste",
			"/article-to-epub/form-step?step=invalid",
			"/article-to-epub/form-step?step=submit",
		]);
	});

	it("sends no focus step after a blocked submit", () => {
		const page = setup(CONVERTER_PAGE);
		const field = page.converter("hero").field();

		field.dispatchEvent(new page.view.Event("invalid"));
		field.dispatchEvent(new page.view.Event("focus"));

		expect(page.beacons).toEqual(["/article-to-epub/form-step?step=invalid"]);
	});

	it("sends no step for a sample press", () => {
		const page = setup(CONVERTER_PAGE);
		const sample = page.converter("sample");

		sample.form.dispatchEvent(new page.view.Event("submit", { bubbles: true }));
		sample.fire("htmx:beforeRequest");

		expect(page.beacons).toEqual([]);
	});
});

describe("where the converter script runs", () => {
	it("attaches nothing on a page without a converter form", () => {
		const page = setup('<form action="/save"><input type="url" name="url"><button>Save</button></form>');
		const form = page.document.forms[0];
		const markup = page.document.body.innerHTML;

		form.dispatchEvent(new page.view.CustomEvent("htmx:beforeRequest", { bubbles: true }));
		form.dispatchEvent(new page.view.Event("submit", { bubbles: true }));

		expect(page.document.body.innerHTML).toBe(markup);
		expect(page.beacons).toEqual([]);
	});

	it("fails loudly when a converter form has lost its status line", () => {
		expect(() => setup(linkForm("hero").replace('id="lp-epub-status-hero" class="lp-epub-status" role="status" aria-live="polite" data-test-epub-status="idle"', ""))).toThrow(
			"the converter form's markup always carries #lp-epub-status-hero",
		);
	});
});
