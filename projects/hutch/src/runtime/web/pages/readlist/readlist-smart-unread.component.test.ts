import assert from "node:assert/strict";
import { ReadlistSlugSchema, type UnreadCheckView } from "@packages/domain/readlist";
import { type AppSurface, WEB_SURFACE } from "@packages/web-shell";
import { JSDOM } from "jsdom";
import { renderReadlistSmartUnread } from "./readlist-smart-unread.component";

const ESSAYS = ReadlistSlugSchema.parse("a1b2c3d4");
const MIDNIGHT = new Date("2026-12-28T00:00:00.000Z");
const IPHONE_APP: AppSurface = { platform: "ios", appShell: true };

const NOTE =
	"Readplace can also check the unread articles you already saved and add the ones that match. It checks the newest first, up to 1,000 a day across all your Smart Readlists. Newsletter links are left out.";
const BUTTON = "Check unread articles";
const REFRESH = "Refresh progress";
const WORKING = "Checking your unread articles…";
const LEAVE = "You can leave this page. The check continues.";
const EDIT = "Edit the purpose to change what matches.";
const LIMIT = [
	"You’ve reached today’s limit.",
	"Readplace checks up to 1,000 unread articles a day across all your Smart Readlists. You can check more after Dec 28, 2026, 00:00 UTC.",
];
const STOPPED = [
	"Couldn’t finish checking your unread articles",
	"Any articles already added stay in this readlist. Check again to continue.",
];

const NONE = { leftOut: 0, checked: 0, added: 0, unchecked: 0 };

function sectionOf(view: UnreadCheckView, surface: AppSurface = WEB_SURFACE): Element {
	const html = renderReadlistSmartUnread({ slug: ESSAYS, view, surface });
	const section = new JSDOM(html).window.document.body.firstElementChild;
	assert(section, "the section renders in every state");
	return section;
}

function textOf(element: Element): string {
	return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function linesOf(section: Element): string[] {
	return Array.from(section.querySelectorAll("p, .alert__title, .alert__message, button, a"), textOf);
}

function attributesOf(section: Element, selector: string, name: string): (string | null)[] {
	return Array.from(section.querySelectorAll(selector), (element) => element.getAttribute(name));
}

function spokenOf(section: Element): { role: string | null; text: string }[] {
	return Array.from(section.querySelectorAll("[role]"), (element) => ({ role: element.getAttribute("role"), text: textOf(element) }));
}

const PREFERENCES = "/queue/queues/a1b2c3d4/preferences";

describe("renderReadlistSmartUnread", () => {
	const status = (text: string) => [{ role: "status", text }];
	const limitAlert = status(LIMIT.join(""));

	it.each<{ state: string; view: UnreadCheckView; lines: string[]; spoken: { role: string; text: string }[]; polls: boolean }>([
		{ state: "Ready", view: { kind: "ready" }, lines: [NOTE, BUTTON], spoken: [], polls: false },
		{ state: "Ready, today's limit used", view: { kind: "ready", limitResetsAt: MIDNIGHT }, lines: [NOTE, ...LIMIT], spoken: limitAlert, polls: false },
		{ state: "Running, total unknown", view: { kind: "running", ...NONE }, lines: [WORKING, LEAVE, "", REFRESH], spoken: status(WORKING), polls: true },
		{
			state: "Running",
			view: { kind: "running", total: 2400, leftOut: 3, checked: 1000, added: 12, unchecked: 2 },
			lines: [WORKING, LEAVE, "Checked 1,000 of 2,400. Added 12 so far.", REFRESH],
			spoken: status(WORKING),
			polls: true,
		},
		{
			state: "Done, some added",
			view: { kind: "done", total: 42, leftOut: 1200, checked: 42, added: 5, unchecked: 2 },
			lines: [
				"Checked 42 unread articles and added 5.",
				"1,200 newsletter links were left out.",
				"2 articles couldn’t be checked yet. Check again later.",
				BUTTON,
			],
			spoken: status("Checked 42 unread articles and added 5."),
			polls: false,
		},
		{
			state: "Done, one of each",
			view: { kind: "done", total: 1, leftOut: 1, checked: 1, added: 1, unchecked: 1 },
			lines: [
				"Checked 1 unread article and added 1.",
				"1 newsletter link was left out.",
				"1 article couldn’t be checked yet. Check again later.",
				BUTTON,
			],
			spoken: status("Checked 1 unread article and added 1."),
			polls: false,
		},
		{
			state: "Done, today's limit used",
			view: { kind: "done", total: 1000, leftOut: 0, checked: 1000, added: 5, unchecked: 0, limitResetsAt: MIDNIGHT },
			lines: ["Checked 1,000 unread articles and added 5.", ...LIMIT],
			spoken: limitAlert,
			polls: false,
		},
		{
			state: "Done, none added",
			view: { kind: "done", total: 42, leftOut: 3, checked: 42, added: 0, unchecked: 0 },
			lines: ["Checked 42 unread articles. None were added to this readlist.", EDIT, "3 newsletter links were left out.", BUTTON],
			spoken: status("Checked 42 unread articles. None were added to this readlist."),
			polls: false,
		},
		{
			state: "Done, the only one not added",
			view: { kind: "done", total: 1, leftOut: 0, checked: 1, added: 0, unchecked: 0 },
			lines: ["Checked 1 unread article. It wasn’t added to this readlist.", EDIT, BUTTON],
			spoken: status("Checked 1 unread article. It wasn’t added to this readlist."),
			polls: false,
		},
		{
			state: "Done, nothing left",
			view: { kind: "done", total: 0, leftOut: 4, checked: 0, added: 0, unchecked: 0 },
			lines: ["There are no unread articles left to check.", "4 newsletter links were left out.", BUTTON],
			spoken: status("There are no unread articles left to check."),
			polls: false,
		},
		{
			state: "Done, nothing could be checked",
			view: { kind: "done", total: 3, leftOut: 4, checked: 0, added: 0, unchecked: 3 },
			lines: ["3 articles couldn’t be checked yet. Check again later.", "4 newsletter links were left out.", BUTTON],
			spoken: status("3 articles couldn’t be checked yet. Check again later."),
			polls: false,
		},
		{
			state: "Limit reached",
			view: { kind: "limit", total: 2400, leftOut: 3, checked: 1000, added: 12, unchecked: 2, limitResetsAt: MIDNIGHT },
			lines: [
				"Checked 1,000 of 2,400 unread articles and added 12.",
				"3 newsletter links were left out.",
				"2 articles couldn’t be checked yet. Check again later.",
				...LIMIT,
			],
			spoken: limitAlert,
			polls: false,
		},
		{
			state: "Limit reached, a day later",
			view: { kind: "limit", total: 2400, leftOut: 0, checked: 1000, added: 12, unchecked: 0 },
			lines: ["Checked 1,000 of 2,400 unread articles and added 12.", BUTTON],
			spoken: status("Checked 1,000 of 2,400 unread articles and added 12."),
			polls: false,
		},
		{ state: "Stopped, total unknown", view: { kind: "stopped", ...NONE }, lines: [...STOPPED, BUTTON], spoken: [{ role: "alert", text: STOPPED.join("") }], polls: false },
		{
			state: "Stopped",
			view: { kind: "stopped", total: 1, leftOut: 3, checked: 0, added: 0, unchecked: 2 },
			lines: ["Checked 0 of 1 unread article and added 0.", ...STOPPED, BUTTON],
			spoken: [{ role: "alert", text: STOPPED.join("") }],
			polls: false,
		},
		{
			state: "Stopped, today's limit used",
			view: { kind: "stopped", total: 1200, leftOut: 0, checked: 1000, added: 7, unchecked: 0, limitResetsAt: MIDNIGHT },
			lines: ["Checked 1,000 of 1,200 unread articles and added 7.", ...LIMIT],
			spoken: limitAlert,
			polls: false,
		},
		{
			state: "Another readlist's check runs",
			view: { kind: "busy" },
			lines: [
				"Readplace is checking your unread articles for another readlist. You can check them for this readlist when it finishes.",
				REFRESH,
			],
			spoken: [],
			polls: true,
		},
	])("shows each state its own lines: $state", ({ view, lines, spoken, polls }) => {
		const section = sectionOf(view);

		expect(section.id).toBe("readlist-smart-unread");
		expect(attributesOf(section, "h3", "class")).toEqual(["readlist-smart__heading"]);
		expect(linesOf(section)).toEqual(lines);
		expect(spokenOf(section)).toEqual(spoken);
		expect(section.getAttribute("hx-get")).toBe(polls ? `${PREFERENCES}/smart/unread` : null);
		expect(section.hasAttribute("data-background-request")).toBe(polls);
		expect(attributesOf(section, "noscript a", "class")).toEqual(polls ? ["readlist-smart__source-link"] : []);
	});

	it("swaps only itself every five seconds", () => {
		const section = sectionOf({ kind: "busy" });

		expect(["hx-trigger", "hx-target", "hx-select", "hx-swap"].map((name) => section.getAttribute(name))).toEqual([
			"every 5s",
			"this",
			"#readlist-smart-unread",
			"outerHTML",
		]);
	});

	it("keeps the count outside the spoken sentence", () => {
		const section = sectionOf({ kind: "running", ...NONE, total: 3 });

		expect(attributesOf(section, "div.readlist-smart__note[role='status'] > *", "class")).toEqual(["readlist-article__processing"]);
		expect(Array.from(section.querySelectorAll(":scope > p.readlist-smart__count"), textOf)).toEqual(["Checked 0 of 3. Added 0 so far."]);
	});

	it("says when the limit ends in the reader's own time", () => {
		const section = sectionOf({ kind: "ready", limitResetsAt: MIDNIGHT });

		expect(attributesOf(section, "time", "datetime")).toEqual(["2026-12-28T00:00:00.000Z"]);
		expect(attributesOf(section, "time", "data-local-time")).toEqual(["datetime"]);
	});

	it("starts the check with a plain, tracked POST", () => {
		const section = sectionOf({ kind: "ready" });

		expect(attributesOf(section, "[data-test-form='smart-check-unread']", "method")).toEqual(["post"]);
		expect(attributesOf(section, "form", "action")).toEqual([
			`${PREFERENCES}/smart/unread?utm_source=queue-preferences&utm_medium=internal&utm_content=smart-check-unread`,
		]);
		expect(attributesOf(section, "button", "class")).toEqual(["btn btn--neutral btn--m"]);
		expect(attributesOf(section, "button", "type")).toEqual(["submit"]);
	});

	it("links a reader without scripts to the page, with no fragment", () => {
		expect(attributesOf(sectionOf({ kind: "busy" }), "noscript a", "href")).toEqual([
			`${PREFERENCES}?utm_source=queue-preferences&utm_medium=internal&utm_content=smart-unread-refresh`,
		]);
	});

	it("keeps the app marker on the form, the poll and the link", () => {
		const ready = sectionOf({ kind: "ready" }, IPHONE_APP);
		const busy = sectionOf({ kind: "busy" }, IPHONE_APP);

		expect(attributesOf(ready, "form", "action")).toEqual([
			`${PREFERENCES}/smart/unread?platform=ios&shell=app&utm_source=queue-preferences&utm_medium=internal&utm_content=smart-check-unread`,
		]);
		expect(busy.getAttribute("hx-get")).toBe(`${PREFERENCES}/smart/unread?platform=ios&shell=app`);
		expect(attributesOf(busy, "noscript a", "href")).toEqual([
			`${PREFERENCES}?platform=ios&shell=app&utm_source=queue-preferences&utm_medium=internal&utm_content=smart-unread-refresh`,
		]);
	});
});
