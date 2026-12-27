import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";
import { BOOK_MINIMUM_WORDS } from "../../../../providers/reader-book/reader-book";

const TOP_TEMPLATE = readFileSync(join(__dirname, "book-panel-top.template.html"), "utf-8");
const END_TEMPLATE = readFileSync(join(__dirname, "book-panel-end.template.html"), "utf-8");
const POPOVER_ID = "book-panel";

export interface BookPanel {
	popoverId: string;
	topHtml: string;
	endHtml: string;
}

export function bookPanelFor(input: { wordCount: number; reportOffered: boolean }): BookPanel | undefined {
	if (input.wordCount < BOOK_MINIMUM_WORDS) return undefined;
	return {
		popoverId: POPOVER_ID,
		topHtml: render(TOP_TEMPLATE, { popoverId: POPOVER_ID }),
		endHtml: input.reportOffered ? render(END_TEMPLATE, {}) : "",
	};
}
