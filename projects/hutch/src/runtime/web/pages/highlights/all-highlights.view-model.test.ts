import { toAllHighlightsViewModel } from "./all-highlights.view-model";

const pageHref = (input: { path: string; content: string }): string =>
	`${input.path}${input.path.includes("?") ? "&" : "?"}utm_source=highlights-page&utm_medium=internal&utm_content=${input.content}`;

describe("toAllHighlightsViewModel", () => {
	it("links first, last and one either side", () => {
		const { pager } = toAllHighlightsViewModel({ runs: [], total: 125, page: 4, totalPages: 7 });

		expect(pager.pages.map((page) => page.label)).toEqual(["1", "…", "3", "4", "5", "…", "7"]);
		expect(pager.pages.filter((page) => page.isCurrent).map((page) => page.label)).toEqual(["4"]);
		expect(pager.pages.filter((page) => page.number === 1 || page.number === 3).map((page) => page.href)).toEqual([
			pageHref({ path: "/highlights", content: "page-1" }),
			pageHref({ path: "/highlights?page=3", content: "page-3" }),
		]);
		expect(pager.previousHref).toBe(pageHref({ path: "/highlights?page=3", content: "previous" }));
		expect(pager.nextHref).toBe(pageHref({ path: "/highlights?page=5", content: "next" }));
	});

	it("links nothing before the first page or after the last", () => {
		const first = toAllHighlightsViewModel({ runs: [], total: 21, page: 1, totalPages: 2 }).pager;
		const last = toAllHighlightsViewModel({ runs: [], total: 21, page: 2, totalPages: 2 }).pager;

		expect({ previous: first.previousHref, next: first.nextHref }).toEqual({
			previous: undefined,
			next: pageHref({ path: "/highlights?page=2", content: "next" }),
		});
		expect({ previous: last.previousHref, next: last.nextHref }).toEqual({
			previous: pageHref({ path: "/highlights", content: "previous" }),
			next: undefined,
		});
	});
});
