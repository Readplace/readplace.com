import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { hasSpokenBlocks, spokenBlocks } from "./spoken-blocks";

const TITLE = "How tides work";

function contentOf(html: string): Element {
	const { document } = new JSDOM(`<div class="article-body__content">${html}</div>`).window;
	const content = document.querySelector(".article-body__content");
	assert(content, "the fixture holds an article body");
	return content;
}

function blocksOf(html: string, title = TITLE) {
	return spokenBlocks(contentOf(html), title);
}

function textsOf(html: string, title = TITLE): string[] {
	return blocksOf(html, title).map((block) => block.text);
}

describe("turns the article into spoken blocks", () => {
	it.each([
		["headings and paragraphs", "<h2>One</h2><p>Two</p><p>Three</p>", ["One", "Two", "Three"]],
		["a nested list", "<ul><li>One<ul><li>Two</li></ul></li></ul>", ["One", "Two"]],
		["a list item that goes on after its nested list", "<ul><li>One<ul><li>Two</li></ul>Three</li></ul>", ["One", "Two", "Three"]],
		["a quote", "<blockquote><p>a</p><p>b</p></blockquote>", ["a", "b"]],
		["a figure", '<figure><img src="x" alt="No"><figcaption>The moon</figcaption></figure>', ["The moon"]],
		["loose text around a div", "One<div>Two</div>Three", ["One", "Two", "Three"]],
		["pages of a book", '<div data-book-page="1"><p>One</p></div><div data-book-page="2"><p>Two</p></div>', ["One", "Two"]],
		["loose text on both sides of a rule", "One<hr>Two", ["One", "Two"]],
		["terms and their descriptions", "<dl><dt>One</dt><dt>Two</dt><dd>Three</dd><dd>Four</dd></dl>", ["One", "Two", "Three", "Four"]],
	])("reads each block once: %s", (_name, html, expected) => {
		expect(textsOf(html)).toEqual(expected);
	});

	it.each(["h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "blockquote", "figure", "figcaption", "pre", "ul", "ol"])(
		"ends the loose text before and after a %s",
		(tag) => {
			const texts = textsOf(`One<${tag}>Two</${tag}>Three`);

			expect([texts.at(0), texts.at(-1)]).toEqual(["One", "Three"]);
		},
	);

	it("joins inline elements and cleans the white space", () => {
		expect(textsOf("<p>The  <b>mo</b>on\n\tpul\u00ADls <em>hardest</em>.<!-- no --></p>")).toEqual(["The moon pulls hardest."]);
	});

	it("reads one line break as a space", () => {
		expect(textsOf("<p>One<br>two</p>")).toEqual(["One two"]);
	});

	it.each([
		["side by side", "<p>One<br><br>Two</p>"],
		["with white space between", "<p>One<br>\n&nbsp; <br>Two</p>"],
		["three in a row", "<p>One<br><br><br>Two</p>"],
	])("ends the block at a second line break: %s", (_name, html) => {
		expect(textsOf(html)).toEqual(["One", "Two"]);
	});

	it("keeps lines with text between their breaks in one block", () => {
		expect(textsOf("<p>One<br>two<br>three</p>")).toEqual(["One two three"]);
	});

	it.each([
		["pre", "<p>One</p><pre><code>let x = 1;</code></pre><p>Two</p>", ["One", "Two"]],
		["pre inside running text", "<div>One<pre>let x = 1;</pre>Two</div>", ["One", "Two"]],
		["math", "<p>One <math><mi>x</mi></math> two</p>", ["One two"]],
		["script", "<p>One <script>let x = 1;</script>two</p>", ["One two"]],
		["style", "<p>One <style>p { color: red }</style>two</p>", ["One two"]],
		["the video line", '<p>One</p><p class="reader-video-placeholder"><a href="x">Watch this video on YouTube</a></p>', ["One"]],
	])("leaves out %s with its content", (_name, html, expected) => {
		expect(textsOf(html)).toEqual(expected);
	});

	it.each([
		["a number", "<p>Tides<sup>3</sup> rise</p>", ["Tides rise"]],
		["a linked number in brackets", '<p>Tides<sup> <a href="#n">[12]</a> </sup> rise</p>', ["Tides rise"]],
		["a power", "<p>x<sup>2</sup> grows</p>", ["x grows"]],
		["several numbers", "<p>Tides<sup>1,2</sup> rise<sup>3, 4–6</sup></p>", ["Tides rise"]],
		["several numbers in brackets", "<p>Tides<sup>[1][2]</sup> rise<sup>[3], [4]</sup></p>", ["Tides rise"]],
		["a note in brackets", "<p>Tides<sup>[a]</sup> rise<sup>[note 1]</sup></p>", ["Tides rise"]],
		["a word", "<p>Tide<sup>TM</sup> rises</p>", ["TideTM rises"]],
		["an ordinal", "<p>The 19<sup>th</sup> century</p>", ["The 19th century"]],
	])("leaves out footnote marks only: %s", (_name, html, expected) => {
		expect(textsOf(html)).toEqual(expected);
	});

	it("reads inline code as text", () => {
		expect(textsOf("<p>Run <code>ls</code> first</p>")).toEqual(["Run ls first"]);
	});

	it.each([
		["with a caption", "<table><caption>Heights</caption><tbody><tr><th>Port</th><td>4 m</td></tr></tbody></table>", ["Heights"]],
		["without a caption", "<table><tbody><tr><th>Port</th><td>4 m</td></tr></tbody></table>", []],
		[
			"with a table inside that has its own caption",
			"<table><tbody><tr><th>Port</th><td><table><caption>Inner</caption><tbody><tr><td>4 m</td></tr></tbody></table></td></tr></tbody></table>",
			[],
		],
	])("reads only the caption of a table that has headings: %s", (_name, html, expected) => {
		expect(textsOf(html)).toEqual(expected);
	});

	it("reads each cell of a table without headings", () => {
		expect(textsOf("<table><caption>Heights</caption><tbody><tr><td>One</td><td>Two</td></tr></tbody></table>")).toEqual(["Heights", "One", "Two"]);
	});

	it("does not count a nested table's heading for the table around it", () => {
		expect(
			textsOf(
				"<table><tbody><tr><td>One</td><td><table><caption>Inner</caption><tbody><tr><th>Port</th></tr></tbody></table></td></tr></tbody></table>",
			),
		).toEqual(["One", "Inner"]);
	});

	it("drops a block with no letter and no digit", () => {
		expect(textsOf("<p>* * *</p><p>—</p><p>7</p><p>Ж</p>")).toEqual(["7", "Ж"]);
	});

	it("drops a first block that repeats the title, once", () => {
		expect(textsOf("<p>***</p><h1>How  tides\nwork</h1><p>How tides work</p><p>One</p>", " How tides  work ")).toEqual(["How tides work", "One"]);
	});

	it("keeps the title's words when another block comes before them", () => {
		expect(textsOf("<p>One</p><p>How tides work</p>")).toEqual(["One", "How tides work"]);
	});

	it.each([
		["exactly 2,000 characters stay whole", "a".repeat(2000), ["a".repeat(2000)]],
		["after the last sentence end that fits", `One. ${"a".repeat(1000)}. ${"b".repeat(1500)}`, [`One. ${"a".repeat(1000)}.`, "b".repeat(1500)]],
		["with the closing quote and bracket", `${"a".repeat(1000)}!”) ${"b".repeat(1500)}`, [`${"a".repeat(1000)}!”)`, "b".repeat(1500)]],
		["at a sentence end that fits exactly", `One ${"a".repeat(1995)}? ${"b".repeat(10)}`, [`One ${"a".repeat(1995)}?`, "b".repeat(10)]],
		["not at a sentence end one character too far", `One ${"海".repeat(1996)}。${"月".repeat(10)}`, ["One", `${"海".repeat(1996)}。`, "月".repeat(10)]],
		["not at a full stop inside a word", `One two.${"a".repeat(2100)}`, ["One", `two.${"a".repeat(1996)}`, "a".repeat(104)]],
		["after a Chinese sentence end without a space", `${"海".repeat(1500)}。」${"月".repeat(1000)}`, [`${"海".repeat(1500)}。」`, "月".repeat(1000)]],
		["at the last space that fits", `${"a".repeat(900)} ${"b".repeat(900)} ${"c".repeat(900)}`, [`${"a".repeat(900)} ${"b".repeat(900)}`, "c".repeat(900)]],
		["at 2,000 when nothing else fits", "a".repeat(4500), ["a".repeat(2000), "a".repeat(2000), "a".repeat(500)]],
	])("cuts long text: %s", (_name, text, expected) => {
		expect(textsOf(`<p>${text}</p>`)).toEqual(expected);
	});

	it("keeps both halves of a cut inside an emoji run whole", () => {
		expect(textsOf(`<p>a${"🌊".repeat(1200)}</p>`)).toEqual([`a${"🌊".repeat(999)}`, "🌊".repeat(201)]);
	});

	it("gives a block its text nodes without the ones that hold only white space", () => {
		const [block] = blocksOf('<p>Hello <a href="x">link</a>\n</p>');

		expect(block?.nodes.map((node) => node.data)).toEqual(["Hello ", "link"]);
	});

	it("gives every part of a cut block all of the block's nodes", () => {
		const blocks = blocksOf(`<p>${"a".repeat(1500)} <b>${"b".repeat(1500)}</b></p>`);

		expect(blocks.map((block) => block.nodes.map((node) => node.data.length))).toEqual([
			[1501, 1500],
			[1501, 1500],
		]);
	});
});

describe("tells whether there is anything to read", () => {
	it.each([
		["words", "<p>One</p>", true],
		["the title and then words", "<h1>How tides work</h1><p>One</p>", true],
		["the title alone", "<h1>How tides work</h1>", false],
		["code alone", "<pre>let x = 1;</pre>", false],
		["nothing", "", false],
	])("%s", (_name, html, expected) => {
		expect(hasSpokenBlocks(contentOf(html), TITLE)).toBe(expected);
	});

	it("reads no further than the first words of a long book", () => {
		const content = contentOf("<h1>How tides work</h1><p>One</p><p>Two</p>");
		const last = content.querySelector("p:last-child");
		assert(last, "the fixture holds a last paragraph");
		Object.defineProperty(last, "childNodes", {
			get: () => assert.fail("the last paragraph was read"),
		});

		expect(hasSpokenBlocks(content, TITLE)).toBe(true);
	});
});
