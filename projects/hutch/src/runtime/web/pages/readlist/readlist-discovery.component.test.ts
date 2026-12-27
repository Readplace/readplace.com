import assert from "node:assert/strict";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST, generatedContentAccessFor } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { JSDOM } from "jsdom";
import {
	buildReadlistDiscovery,
	renderReadlistDiscovery,
	renderReadlistFiltersDrawer,
} from "./readlist-discovery.component";
import type { ReadlistUrlState } from "./readlist.url";

const WORK = ReadlistSlugSchema.parse("work");

const UNFILTERED: ReadlistUrlState = { readlist: DEFAULT_READLIST_SLUG, tab: "queue", page: 1 };

function discoveryDoc(input: Partial<Parameters<typeof buildReadlistDiscovery>[0]> = {}): Document {
	const model = buildReadlistDiscovery({
		filters: UNFILTERED,
		tabHoldsRows: true,
		generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		...input,
	});
	return new JSDOM(`<main>${renderReadlistDiscovery(model)}${renderReadlistFiltersDrawer(model)}</main>`).window
		.document;
}

function element(doc: ParentNode, selector: string): Element {
	const found = doc.querySelector(selector);
	assert(found, `${selector} must be rendered`);
	return found;
}

function hiddenFields(form: Element): [string | null, string | null][] {
	return Array.from(form.querySelectorAll(':scope > input[type="hidden"]'), (input) => [
		input.getAttribute("name"),
		input.getAttribute("value"),
	]);
}

function options(doc: Document, { scope, group }: { scope: string; group: string }): (string | null)[] {
	return Array.from(
		doc.querySelectorAll(`[data-test-discovery-form="${scope}"] [data-test-discovery-option^="${group}:"]`),
		(option) => option.getAttribute("data-test-discovery-option"),
	);
}

function checkedOptions(doc: Document, scope: string): (string | null)[] {
	return Array.from(
		doc.querySelectorAll(`[data-test-discovery-form="${scope}"] [data-test-discovery-option]`),
		(option) => option,
	)
		.filter((option) => option.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)
		.map((option) => option.getAttribute("data-test-discovery-option"));
}

function hrefParts(href: string | null): [string, [string, string][]] {
	const url = new URL(href ?? "", "https://internal.invalid");
	return [url.pathname, [...url.searchParams]];
}

describe("buildReadlistDiscovery", () => {
	it("shows the search row on a tab that holds rows", () => {
		const row = element(discoveryDoc({ tabHoldsRows: true }), "[data-test-discovery]");

		expect(row.classList.contains("readlist-discovery--visible")).toBe(true);
	});

	it("hides the search row on a tab that holds nothing", () => {
		const row = element(discoveryDoc({ tabHoldsRows: false }), "[data-test-discovery]");

		expect(row.classList.contains("readlist-discovery--hidden")).toBe(true);
	});

	it("searches through a boosted GET form named as a search landmark that veils only the listing", () => {
		const form = element(discoveryDoc(), '[data-test-form="readlist-search"]');

		expect([
			form.getAttribute("method"),
			form.getAttribute("action"),
			form.getAttribute("role"),
			form.getAttribute("hx-boost"),
			form.getAttribute("hx-target"),
			form.getAttribute("hx-select"),
			form.getAttribute("hx-swap"),
			form.getAttribute("hx-indicator"),
		]).toEqual(["GET", "/queue", "search", "true", "main", "main", "outerHTML show:none", ".readlist-listing"]);
	});

	it("hints the search in a placeholder, names the field with a visually hidden label and shows the query being searched", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, discovery: { q: "São Paulo", time: [], saved: [] } },
		});

		const input = element(doc, "[data-test-discovery-search]");
		expect([
			input.getAttribute("id"),
			input.getAttribute("type"),
			input.getAttribute("name"),
			input.getAttribute("value"),
			input.getAttribute("placeholder"),
			input.getAttribute("aria-describedby"),
			input.getAttribute("enterkeyhint"),
			input.getAttribute("autocomplete"),
		]).toEqual(["readlist-search-input", "search", "q", "São Paulo", "Search titles or notes", null, "search", "off"]);
		const label = element(doc, 'label[for="readlist-search-input"]');
		expect(label.textContent).toBe("Search this readlist tab by title, site, description, summary, highlight or note");
		expect(label.classList.contains("sr-only")).toBe(true);
		expect(doc.querySelectorAll('label[for="readlist-search-input"]').length).toBe(1);
		expect(doc.querySelector("[data-test-discovery-scope]")).toBeNull();
	});

	it("opens the region with the row of search and filter controls, the label hidden", () => {
		const row = element(discoveryDoc(), "[data-test-discovery]");

		expect(Array.from(row.children, (child) => child.className)).toEqual([
			"sr-only",
			"readlist-discovery__controls",
		]);
	});

	it("keeps the search accessible on an empty source", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, managedSource: "bulk" },
			tabHoldsRows: false,
		});

		expect(element(doc, 'label[for="readlist-search-input"]').textContent).toBe(
			"Search this readlist tab by title, site, description, summary, highlight or note",
		);
		expect(doc.querySelector("[data-test-discovery-scope]")).toBeNull();
		expect(element(doc, "[data-test-discovery]").classList.contains("readlist-discovery--visible")).toBe(true);
	});

	it("does not promise a reader in China mainland that search reads the summary", () => {
		const doc = discoveryDoc({
			generatedContent: generatedContentAccessFor({ viewerCountry: "CN", storefront: undefined }),
		});

		expect(element(doc, 'label[for="readlist-search-input"]').textContent).toBe(
			"Search this readlist tab by title, site, description, highlight or note",
		);
	});

	it("names the newsletter sender in the summary and carries it into search", () => {
		const filters = { ...UNFILTERED, managedSource: "sender" as const, senders: ["news@example.com"] };
		const model = buildReadlistDiscovery({ filters, tabHoldsRows: true, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });
		expect(model.applied).toEqual([{ label: "Newsletter from news@example.com" }]);
		expect(model.searchFields).toContainEqual({ name: "sender", value: "news@example.com" });
	});

	it("counts several senders in the summary and carries each into search", () => {
		const filters = { ...UNFILTERED, managedSource: "sender" as const, senders: ["a@example.com", "b@example.com", "c@example.com"] };
		const model = buildReadlistDiscovery({ filters, tabHoldsRows: true, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });
		expect(model.applied).toEqual([{ label: "Newsletters from 3 senders" }]);
		expect(model.searchFields.filter(field => field.name === "sender").map(field => field.value)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
	});

	it("names every sender in the summary when all are selected and carries that into search", () => {
		const filters = { ...UNFILTERED, managedSource: "sender" as const, senders: "all" as const };
		const model = buildReadlistDiscovery({ filters, tabHoldsRows: true, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST });
		expect(model.applied).toEqual([{ label: "All newsletter senders" }]);
		expect(model.searchFields).toContainEqual({ name: "senders", value: "all" });
	});

	it("offers Newsletters with a checklist of the loaded senders, chosen once the reader loads them", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, managedSource: "sender", senders: ["b@example.com", "gone@example.com"] },
			sourcesEligible: true,
			senders: ["a@example.com", "b@example.com", "c@example.com"],
		});
		const drawer = element(doc, '[data-test-discovery-form="popover"]');
		expect(element(drawer, 'input[name="source"]:checked').getAttribute("value")).toBe("sender");
		expect(element(drawer, "input.readlist-filters__newsletters").getAttribute("value")).toBe("sender");
		const checklist = element(drawer, "[data-test-sender-checklist]");
		expect(Array.from(checklist.querySelectorAll("[data-test-sender-choice]"), row => [
			row.getAttribute("data-test-sender-choice"),
			row.querySelector<HTMLInputElement>('input[name="sender"]')?.checked,
		])).toEqual([["a@example.com", false], ["b@example.com", true], ["c@example.com", false], ["gone@example.com", true]]);
		expect(element(checklist, "[data-test-sender-all]").hasAttribute("checked")).toBe(false);
		expect(element(checklist, "[data-test-sender-count]").textContent?.trim()).toBe("of 4 selected");
		expect(checklist.querySelectorAll("input[id]")).toHaveLength(0);
	});

	it("ticks Select all and every loaded sender when all senders are applied", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, managedSource: "sender", senders: "all" },
			sourcesEligible: true,
			senders: ["a@example.com", "b@example.com"],
		});
		const checklist = element(doc, '[data-test-discovery-form="popover"] [data-test-sender-checklist]');
		expect(element(checklist, "[data-test-sender-all]").hasAttribute("checked")).toBe(true);
		expect(Array.from(checklist.querySelectorAll<HTMLInputElement>('input[name="sender"]'), input => input.checked)).toEqual([true, true]);
	});

	it("lists only the applied senders, ticked and without a count, until the reader loads the rest", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, managedSource: "sender", senders: ["b@example.com"] },
			sourcesEligible: true,
		});
		const drawer = element(doc, '[data-test-discovery-form="popover"]');
		expect(element(drawer, 'input[name="source"]:checked').getAttribute("value")).toBe("sender");
		expect(element(drawer, 'button[name="chooseSenders"]').getAttribute("value")).toBe("1");
		const checklist = element(drawer, "[data-test-sender-checklist]");
		expect(Array.from(checklist.querySelectorAll<HTMLInputElement>('input[name="sender"]'), input => [input.value, input.checked])).toEqual([["b@example.com", true]]);
		expect(checklist.querySelectorAll("[data-test-sender-count]")).toHaveLength(0);
	});

	it("leaves Newsletters out until senders are loaded or applied", () => {
		const doc = discoveryDoc({ filters: { ...UNFILTERED, managedSource: "picked" }, sourcesEligible: true });
		const drawer = element(doc, '[data-test-discovery-form="popover"]');
		expect(Array.from(drawer.querySelectorAll<HTMLInputElement>('input[name="source"]'), input => input.value)).toEqual(["all", "picked", "bulk", "unknown"]);
		expect(drawer.querySelectorAll("[data-test-sender-checklist]")).toHaveLength(0);
	});

	it("carries the rest of the page state into a search, starting again at the first page", () => {
		const doc = discoveryDoc({
			filters: {
				readlist: WORK,
				tab: "done",
				order: "asc",
				page: 3,
				discovery: { q: "focus", time: ["5-10", "10-20"], saved: ["month"] },
			},
		});

		expect(hiddenFields(element(doc, '[data-test-form="readlist-search"]'))).toEqual([
			["queue", "work"],
			["tab", "done"],
			["order", "asc"],
			["time", "5-10"],
			["time", "10-20"],
			["saved", "month"],
			["utm_source", "queue-search"],
			["utm_medium", "internal"],
			["utm_content", "search"],
		]);
	});

	it("addresses the default readlist when searching its listing", () => {
		expect(hiddenFields(element(discoveryDoc(), '[data-test-form="readlist-search"]'))).toEqual([
			["queue", "default"],
			["utm_source", "queue-search"],
			["utm_medium", "internal"],
			["utm_content", "search"],
		]);
	});

	it("names the filter button plainly while nothing is ticked", () => {
		const doc = discoveryDoc();

		const trigger = element(doc, '[data-test-action="open-discovery-filters"]');
		expect(trigger.textContent).toBe("Filters");
		expect(trigger.classList.contains("readlist-discovery__filter--idle")).toBe(true);
		const summary = element(doc, "[data-test-discovery-fallback] > summary");
		expect(summary.textContent).toBe("Filters");
		expect(summary.classList.contains("readlist-discovery__filter--idle")).toBe(true);
	});

	it("counts the ticked options into the filter button's name and marks it active", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, discovery: { q: "focus", time: ["5-10"], saved: ["month"] } },
		});

		const trigger = element(doc, '[data-test-action="open-discovery-filters"]');
		expect(trigger.textContent).toBe("Filters (2)");
		expect(trigger.classList.contains("readlist-discovery__filter--active")).toBe(true);
		const summary = element(doc, "[data-test-discovery-fallback] > summary");
		expect(summary.textContent).toBe("Filters (2)");
		expect(summary.classList.contains("readlist-discovery__filter--active")).toBe(true);
	});

	it("opens the drawer as a dialog popover from the filter button", () => {
		const doc = discoveryDoc();

		const trigger = element(doc, '[data-test-action="open-discovery-filters"]');
		expect([trigger.getAttribute("type"), trigger.getAttribute("form"), trigger.getAttribute("popovertarget"), trigger.getAttribute("aria-haspopup")]).toEqual([
			"submit",
			"readlist-open-filters",
			"readlist-filters",
			"dialog",
		]);
		const drawer = element(doc, "[data-test-discovery-drawer]");
		expect([
			drawer.getAttribute("id"),
			drawer.getAttribute("popover"),
			drawer.getAttribute("role"),
			drawer.getAttribute("tabindex"),
			drawer.hasAttribute("autofocus"),
			drawer.getAttribute("aria-labelledby"),
		]).toEqual(["readlist-filters", "auto", "dialog", "-1", false, "readlist-filters-title"]);
		expect(element(doc, "#readlist-filters-title").textContent).toBe("Filters");
	});

	it("opens the drawer on the first chip of the first group, and leaves the page's fallback copy unfocused", () => {
		const doc = discoveryDoc();

		const targetsIn = (scope: string) =>
			Array.from(doc.querySelectorAll(`[data-test-discovery-form="${scope}"] [autofocus]`), (target) =>
				target.closest("[data-test-discovery-option]")?.getAttribute("data-test-discovery-option"),
			);
		expect(targetsIn("popover")).toEqual(["time:under-5"]);
		expect(targetsIn("fallback")).toEqual([]);
	});

	it("groups the options under reading time and saved date", () => {
		const legends = Array.from(
			discoveryDoc().querySelectorAll('[data-test-discovery-form="popover"] .readlist-filters__legend'),
			(legend) => legend.textContent,
		);

		expect(legends).toEqual(["Reading time", "Saved date"]);
	});

	it("offers every reading-time bucket and saved-date window by its label", () => {
		const doc = discoveryDoc();

		expect(options(doc, { scope: "popover", group: "time" })).toEqual(["time:under-5", "time:5-10", "time:10-20", "time:20-plus"]);
		expect(options(doc, { scope: "popover", group: "saved" })).toEqual(["saved:today", "saved:week", "saved:month", "saved:older"]);
		const labels = Array.from(
			doc.querySelectorAll('[data-test-discovery-form="popover"] .chip--filter'),
			(chip) => chip.textContent,
		);
		expect(labels).toEqual([
			"Under 5 min",
			"5–10 min",
			"10–20 min",
			"20+ min",
			"Today",
			"This week",
			"This month",
			"Older",
		]);
	});

	it("draws each option as a checkbox behind a filter chip", () => {
		const option = element(discoveryDoc(), '[data-test-discovery-form="popover"] [data-test-discovery-option="time:5-10"]');

		const input = option.querySelector('input[type="checkbox"]');
		assert(input, "each option must hold its checkbox");
		expect([input.getAttribute("name"), input.getAttribute("value"), input.className]).toEqual([
			"time",
			"5-10",
			"chip__input sr-only",
		]);
		expect(input.nextElementSibling?.className).toBe("chip chip--filter");
	});

	it("ticks exactly the options the URL names, in both copies of the drawer", () => {
		const doc = discoveryDoc({
			filters: { ...UNFILTERED, discovery: { time: ["5-10", "20-plus"], saved: ["older"] } },
		});

		const ticked = ["time:5-10", "time:20-plus", "saved:older"];
		expect(checkedOptions(doc, "popover")).toEqual(ticked);
		expect(checkedOptions(doc, "fallback")).toEqual(ticked);
	});

	it("posts Apply to the filters route with the place and the search in the action, in both copies of the drawer", () => {
		const doc = discoveryDoc({
			filters: {
				readlist: WORK,
				tab: "done",
				order: "asc",
				page: 2,
				discovery: { q: "focus", time: ["5-10"], saved: [] },
			},
		});

		const action: [string, [string, string][]] = [
			"/queue/filters",
			[
				["queue", "work"],
				["tab", "done"],
				["order", "asc"],
				["q", "focus"],
				["time", "5-10"],
				["utm_source", "queue-filter-drawer"],
				["utm_medium", "internal"],
				["utm_content", "apply"],
			],
		];
		expect(hrefParts(element(doc, '[data-test-discovery-form="popover"]').getAttribute("action"))).toEqual(action);
		expect(hrefParts(element(doc, '[data-test-discovery-form="fallback"]').getAttribute("action"))).toEqual(action);
	});

	it("offers Close only inside the popover copy, which hides that popover", () => {
		const doc = discoveryDoc();

		const closes = Array.from(doc.querySelectorAll('[data-test-action="close-discovery-filters"]'), (close) => [
			close.closest("[data-test-discovery-form]")?.getAttribute("data-test-discovery-form"),
			close.getAttribute("popovertarget"),
			close.getAttribute("popovertargetaction"),
			close.textContent,
		]);
		expect(closes).toEqual([["popover", "readlist-filters", "hide", "Close"]]);
	});

	it("submits both copies of the drawer as boosted POST forms that paint their own in-flight state on Apply", () => {
		const doc = discoveryDoc();

		const forms = Array.from(doc.querySelectorAll('[data-test-form="readlist-filters"]'), (form) => [
			form.getAttribute("data-test-discovery-form"),
			form.getAttribute("method"),
			form.getAttribute("hx-boost"),
			form.getAttribute("hx-swap"),
			form.getAttribute("hx-indicator"),
			form.querySelector(form.getAttribute("hx-disabled-elt")?.replace("find ", "") ?? "")?.getAttribute("data-test-action"),
		]);
		expect(forms).toEqual([
			["fallback", "POST", "true", "outerHTML show:none", "closest form, .readlist-listing", "apply-discovery-filters"],
			["popover", "POST", "true", "outerHTML show:none", "closest form, .readlist-listing", "apply-discovery-filters"],
		]);
	});

	it("holds the Apply label's width while the in-flight dots replace it", () => {
		const apply = element(discoveryDoc(), '[data-test-discovery-form="popover"] [data-test-action="apply-discovery-filters"]');

		expect(apply.getAttribute("type")).toBe("submit");
		expect(Array.from(apply.children, (child) => child.className)).toEqual([
			"readlist-filters__apply-label",
			"readlist-filters__apply-loader in-flight-dots",
		]);
		expect(apply.querySelector(".readlist-filters__apply-label")?.textContent).toBe("Apply filters");
	});

	it("labels each copy's title by its own id", () => {
		const doc = discoveryDoc();

		const titles = Array.from(doc.querySelectorAll(".readlist-filters__title"), (title) => [
			title.closest("[data-test-discovery-form]")?.getAttribute("data-test-discovery-form"),
			title.getAttribute("id"),
		]);
		expect(titles).toEqual([
			["fallback", "readlist-filters-fallback-title"],
			["popover", "readlist-filters-title"],
		]);
	});
});
