import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readingBlocks, readingContent, wordsOf } from "./reading-blocks";

function blockNames(body: string): string[] {
	const { document } = new JSDOM(`<!DOCTYPE html><html><body><div><section class="article-body__content">${body}</section></div></body></html>`).window;
	const content = readingContent(document);
	assert(content, "the fixture must render the article's text");
	return readingBlocks(content).map((block) => block.id);
}

describe("readingBlocks", () => {
	it("lists the nearest block around each piece of text once, in page order", () => {
		expect(
			blockNames(`
				<h2 id="heading">One <em>two</em></h2>
				<ul id="list"><li id="item">Three <p id="nested">four</p> five</li></ul>
				<blockquote id="quote"><p id="quoted">Six</p></blockquote>
				<div id="blank"> <img alt="Seven"></div>
				<table><tr><th id="head">Eight</th><td id="cell"><b>Nine</b></td></tr></table>
			`),
		).toEqual(["heading", "item", "nested", "quoted", "head", "cell"]);
	});

	it("leaves out text that only the article itself holds", () => {
		expect(blockNames('Loose words <p id="first">First</p> <b>and more</b>')).toEqual(["first"]);
	});
});

describe("wordsOf", () => {
	function wordsIn(text: string): string {
		const block = new JSDOM("<p></p>").window.document.querySelector("p");
		assert(block, "the fixture must render a paragraph");
		block.textContent = text;
		return wordsOf(block);
	}

	it("collapses the spaces and keeps the first 120 characters", () => {
		expect(wordsIn("  One\n\t two\u00a0 three ")).toBe("One two three");
		expect(wordsIn("a".repeat(130))).toBe("a".repeat(120));
	});

	it("never ends inside a character", () => {
		expect(wordsIn(`${"a".repeat(119)}\u{1F600}`)).toBe("a".repeat(119));
		expect(wordsIn(`${"a".repeat(118)}\u{1F600}b`)).toBe(`${"a".repeat(118)}\u{1F600}`);
	});
});
