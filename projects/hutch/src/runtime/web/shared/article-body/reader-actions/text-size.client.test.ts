import assert from "node:assert/strict";
import { TEXT_SIZES, type TextSize } from "@packages/domain/user";
import { JSDOM } from "jsdom";
import { readerMainClass } from "../../../pages/reader/reader-main-class.component";
import { renderTextSizeRow } from "./text-size-row.component";
import { initTextSize } from "./text-size.client";

interface Box {
	top: number;
	height: number;
}

type Layout = Record<string, Box | undefined>;

const ROW = renderTextSizeRow({ action: "/queue/abc/text-size", selected: "default" });

const CONTENT = `<div class="article-body__content">
	<p id="first">The first paragraph.</p>
	<table><tr id="header"><th id="head">Stage</th></tr><tr><td id="cell">Crawl</td></tr></table>
	<p id="last">The last paragraph.</p>
</div>`;

const SHOWN: Layout = {
	first: { top: -300, height: 200 },
	head: { top: -100, height: 40 },
	cell: { top: 42, height: 40 },
	last: { top: 90, height: 100 },
};

interface Page {
	row?: string;
	content?: string;
	edge?: number;
	layouts?: Record<string, Layout>;
}

function open(page: Page = {}) {
	const dom = new JSDOM(
		`<!DOCTYPE html><html><body><main class="reader">${page.row ?? ROW}${page.content ?? CONTENT}</main></body></html>`,
		{ url: "https://readplace.com/queue/abc/view" },
	);
	const { document } = dom.window;
	const main = document.querySelector("main");
	assert(main, "the fixture must render a <main>");
	const scrolls: number[] = [];
	for (const block of document.querySelectorAll<HTMLElement>(".article-body__content [id]")) {
		const rect = () => {
			const box = (page.layouts?.[main.className] ?? SHOWN)[block.id];
			return box === undefined ? undefined : dom.window.DOMRect.fromRect({ x: 0, y: box.top, width: 100, height: box.height });
		};
		Object.defineProperty(block, "getClientRects", { value: () => [rect()].filter((box) => box !== undefined) });
		Object.defineProperty(block, "getBoundingClientRect", { value: () => rect() ?? dom.window.DOMRect.fromRect() });
	}
	initTextSize({ document, edge: () => page.edge ?? 0, scrollBy: (top) => scrolls.push(top) });
	return { dom, document, main, scrolls };
}

type OpenPage = ReturnType<typeof open>;

function part(page: OpenPage, selector: string): Element {
	const found = page.document.querySelector(selector);
	assert(found, `"${selector}" must be on the page`);
	return found;
}

function selectOf(page: OpenPage): HTMLSelectElement {
	const select = part(page, "[data-test-text-size-select]");
	assert(select instanceof page.dom.window.HTMLSelectElement, "the row must hold a select");
	return select;
}

function pick(page: OpenPage, size: TextSize): void {
	const select = selectOf(page);
	select.value = size;
	select.dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
}

function answer(page: OpenPage, input: { status: number; textSize: TextSize; from?: string }): void {
	part(page, input.from ?? "[data-text-size]").dispatchEvent(
		new page.dom.window.CustomEvent("htmx:afterRequest", {
			bubbles: true,
			detail: {
				elt: part(page, input.from ?? "[data-text-size]"),
				xhr: { status: input.status },
				requestConfig: { parameters: { textSize: input.textSize } },
			},
		}),
	);
}

function stateOf(page: OpenPage) {
	return {
		main: page.main.className,
		select: selectOf(page).value,
		saved: part(page, "[data-text-size]").getAttribute("data-saved"),
		error: part(page, "[data-test-text-size-error]").textContent,
	};
}

const FAILED = "Couldn't save the text size. Try again.";

describe("Text size in More options", () => {
	it.each([...TEXT_SIZES])("resizes before the answer: %s", (size) => {
		const page = open();
		page.main.className = readerMainClass("small");

		pick(page, size);

		expect(stateOf(page)).toEqual({ main: readerMainClass(size), select: size, saved: "default", error: "" });
	});

	it("keeps the size once it is saved", () => {
		const page = open();
		pick(page, "large");

		answer(page, { status: 204, textSize: "large" });

		expect(stateOf(page)).toEqual({ main: "reader reader--text-large", select: "large", saved: "large", error: "" });
	});

	it.each([200, 500, 0])("goes back and says so when the answer is %i", (status) => {
		const page = open();
		pick(page, "large");
		answer(page, { status: 204, textSize: "large" });
		pick(page, "largest");

		answer(page, { status, textSize: "largest" });

		expect(stateOf(page)).toEqual({ main: "reader reader--text-large", select: "large", saved: "large", error: FAILED });

		pick(page, "small");

		expect(stateOf(page).error).toBe("");
	});

	it("keeps a newer pick when an older save fails", () => {
		const page = open();
		pick(page, "large");
		pick(page, "largest");

		answer(page, { status: 500, textSize: "large" });

		expect(stateOf(page)).toEqual({ main: "reader reader--text-largest", select: "largest", saved: "default", error: "" });
	});

	it("leaves other controls and their answers alone", () => {
		const page = open({ content: `${CONTENT}<input id="other">` });

		part(page, "#other").dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
		page.document.dispatchEvent(new page.dom.window.Event("change"));
		answer(page, { status: 500, textSize: "default", from: "#other" });

		expect(stateOf(page)).toEqual({ main: "reader", select: "default", saved: "default", error: "" });
	});

	it("ignores the answer to a row that left the page", () => {
		const page = open();
		const row = part(page, "[data-text-size]");
		row.remove();

		page.document.dispatchEvent(
			new page.dom.window.CustomEvent("htmx:afterRequest", { detail: { elt: row, xhr: { status: 500 } } }),
		);

		expect(page.main.className).toBe("reader");
	});
});

describe("The line a reader holds while the text resizes", () => {
	it("holds the line under a pinned toolbar", () => {
		const page = open({
			edge: 72,
			layouts: {
				reader: { first: { top: -28, height: 200 } },
				"reader reader--text-large": { first: { top: -8, height: 400 } },
			},
		});

		pick(page, "large");

		expect(page.scrolls).toEqual([120]);
	});

	it("holds the next paragraph where it stood when the edge falls between two", () => {
		const page = open({
			edge: 72,
			layouts: {
				reader: { first: { top: -200, height: 260 }, last: { top: 76, height: 100 } },
				"reader reader--text-large": { first: { top: -200, height: 400 }, last: { top: 216, height: 200 } },
			},
		});

		pick(page, "large");

		expect(page.scrolls).toEqual([140]);
	});

	it("holds the next shown line when the size hides the held one", () => {
		const page = open({
			layouts: {
				reader: { first: { top: -300, height: 200 }, head: { top: -10, height: 40 }, cell: { top: 42, height: 40 } },
				"reader reader--text-large": { first: { top: -300, height: 250 }, cell: { top: 60, height: 80 } },
			},
		});

		pick(page, "large");

		expect(page.scrolls).toEqual([60]);
	});

	it("does not scroll above the first paragraph", () => {
		const page = open({ layouts: { reader: { first: { top: 0, height: 200 } }, "reader reader--text-large": { first: { top: 30, height: 300 } } } });

		pick(page, "large");

		expect(page.scrolls).toEqual([]);
	});

	it.each([
		{ what: "the article has no text", content: '<div class="article-body__content"> </div>' },
		{ what: "the article has no body yet", content: "" },
		{ what: "nothing after the edge is left to hold", content: '<div class="article-body__content"><p id="first">Read.</p></div>' },
	])("does not scroll when $what", ({ content }) => {
		const page = open({ content });

		pick(page, "large");

		expect({ main: page.main.className, scrolls: page.scrolls }).toEqual({ main: "reader reader--text-large", scrolls: [] });
	});

	it("does not scroll when the size hides every line from the held one on", () => {
		const page = open({
			layouts: {
				reader: { first: { top: -300, height: 200 }, head: { top: -10, height: 40 } },
				"reader reader--text-large": { first: { top: -300, height: 250 } },
			},
		});

		pick(page, "large");

		expect(page.scrolls).toEqual([]);
	});
});
