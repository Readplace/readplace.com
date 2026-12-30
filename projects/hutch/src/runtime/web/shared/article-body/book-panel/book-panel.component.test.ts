import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { BOOK_MINIMUM_WORDS } from "../../../../providers/reader-book/reader-book";
import { type BookPanel, bookPanelFor } from "./book-panel.component";

function bookPanel(reportOffered: boolean): BookPanel {
	const panel = bookPanelFor({ wordCount: BOOK_MINIMUM_WORDS, reportOffered });
	assert(panel, "a book has a panel");
	return panel;
}

function partOf(html: string): DocumentFragment {
	const { document, HTMLTemplateElement } = new JSDOM(html).window;
	const template = document.querySelector("[data-book-panel-part]");
	assert(template instanceof HTMLTemplateElement, "a panel part stays inert until the script lays it out");
	return template.content;
}

describe("bookPanelFor", () => {
	it("starts at the word count where a saved article is a book", () => {
		expect([BOOK_MINIMUM_WORDS - 1, BOOK_MINIMUM_WORDS].map((wordCount) => bookPanelFor({ wordCount, reportOffered: true })?.popoverId))
			.toEqual([undefined, "book-panel"]);
	});

	it("names the panel and gives it two ways to close, with focus on the visible one", () => {
		const { popoverId, topHtml } = bookPanel(true);
		const top = partOf(topHtml);

		expect(top.querySelector(`#${popoverId}-title`)?.textContent).toBe("Highlights and article history");
		expect(Array.from(top.querySelectorAll("button"), (button) => [
			button.getAttribute("popovertarget"),
			button.getAttribute("popovertargetaction"),
			button.getAttribute("aria-label"),
			button.hasAttribute("autofocus"),
		])).toEqual([[popoverId, "hide", "Close", false], [popoverId, "hide", "Close", true]]);
	});

	it("ends with the report button only where a report is offered", () => {
		const report = partOf(bookPanel(true).endHtml).querySelector("button");

		expect([report?.textContent, report?.getAttribute("popovertarget")]).toEqual(["Report this article", "report-article"]);
		expect(bookPanel(false).endHtml).toBe("");
	});
});
