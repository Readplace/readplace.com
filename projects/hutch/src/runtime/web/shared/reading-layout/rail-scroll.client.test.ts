import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initRailScroll } from "./rail-scroll.client";

const ORIGIN = "https://readplace.test";
const READER_PATH = "/queue/abc/view";
const RAIL = '<aside class="reading-layout__rail"></aside>';
const MAIN = `<main><div id="reader-slot"></div>${RAIL}</main>`;

function openReader(body = MAIN) {
	const { window } = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { url: `${ORIGIN}${READER_PATH}` });
	const { document } = window;
	initRailScroll({ document, location: window.location });

	const find = (selector: string): Element => {
		const element = document.querySelector(selector);
		assert(element, `the page must hold ${selector}`);
		return element;
	};
	const rail = () => find(".reading-layout__rail");

	return {
		rail,
		scrollRailTo(top: number): void {
			rail().scrollTop = top;
		},
		beforeSwap(input: { target: string; shouldSwap: boolean; responseURL: string }): void {
			const target = find(input.target);
			target.dispatchEvent(
				new window.CustomEvent("htmx:beforeSwap", {
					bubbles: true,
					detail: { target, shouldSwap: input.shouldSwap, xhr: { responseURL: input.responseURL } },
				}),
			);
		},
		replaceMain(html = MAIN): void {
			find("main").outerHTML = html;
			find("main").dispatchEvent(new window.CustomEvent("htmx:afterSwap", { bubbles: true, detail: {} }));
		},
	};
}

describe("initRailScroll", () => {
	it.each([
		["the same address", READER_PATH],
		["another section of the same article", `${READER_PATH}?section=2`],
	])("puts the new rail where the old one was scrolled when the swap answers with %s", (_answer, path) => {
		const page = openReader();
		page.scrollRailTo(120);

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${path}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(120);
	});

	it("leaves the new rail at its top when the swap answers with another article", () => {
		const page = openReader();
		page.scrollRailTo(120);

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}/queue/def/view` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("restores the rail once, so a later swap it did not measure starts at the top", () => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it.each([
		["a response htmx will not swap", { target: "main", shouldSwap: false }],
		["a swap of a part of the page outside the rail", { target: "#reader-slot", shouldSwap: true }],
	])("forgets the kept place on %s", (_case, next) => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });

		page.beforeSwap({ ...next, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("keeps nothing from a page that has no rail", () => {
		const page = openReader("<main></main>");

		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});

	it("forgets the kept place when the new page has no rail", () => {
		const page = openReader();
		page.scrollRailTo(120);
		page.beforeSwap({ target: "main", shouldSwap: true, responseURL: `${ORIGIN}${READER_PATH}` });

		page.replaceMain("<main></main>");
		page.replaceMain();

		expect(page.rail().scrollTop).toBe(0);
	});
});
