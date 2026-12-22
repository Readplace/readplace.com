import assert from "node:assert/strict";
import { type Highlight, HighlightIdSchema } from "@packages/domain/article";
import * as highlightText from "@packages/domain/article/highlight";
import {
	collectTextChunks,
	describeRange,
	normaliseText,
} from "@packages/domain/article/highlight";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { mintPrivateItemUrl, UploadIdSchema } from "@packages/media-contracts";
import { articleBody } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import { parseHTML } from "linkedom";
import { prepareReaderContent } from "./reader-content";
import { readerPresentationFor } from "./reader-presentation";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "./section-pages";

const TEST_READER_SECTION = {
	requested: undefined,
	readerPath: "/queue/a/view",
	thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES,
};
const TEST_READER_URL = "https://example.com/post";
const APP_ORIGIN = "https://readplace.com";
const CANONICAL_HASH = "canonical-hash";
const READER_ID = HighlightIdSchema.parse(
	"0b8f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e",
);
const PUBLISHER_ID = "1c9a7d2f-3e4b-4c6d-9e0f-1a2b3c4d5e6f";

function browserTextOf(html: string): string {
	const doc = new JSDOM(
		`<!doctype html><html><body><div id="probe">${html}</div></body></html>`,
	).window.document;
	const root = doc.querySelector("div#probe");
	assert(root);
	return normaliseText(collectTextChunks<Node>(root)).text;
}

function prepare(input: {
	content: string;
	highlights?: readonly Highlight[];
}) {
	return prepareReaderContent({
		presentation: "article",
		content: articleBody(input.content),
		appOrigin: APP_ORIGIN,
		url: TEST_READER_URL,
		section: TEST_READER_SECTION,
		highlights:
			input.highlights === undefined
				? undefined
				: { rows: input.highlights, canonicalContentHash: CANONICAL_HASH },
	});
}

function highlightOn(input: { text: string; exact: string }): Highlight {
	const start = input.text.indexOf(input.exact);
	assert.ok(start >= 0, `"${input.exact}" must be in the served text`);
	const described = describeRange({
		text: input.text,
		start,
		end: start + input.exact.length,
	});
	return {
		...described,
		highlightId: READER_ID,
		highlightOf: TEST_READER_URL,
		anchoredContentHash: CANONICAL_HASH,
		anchorState: "anchored",
		orderKey: 0,
		createdAt: new Date("2026-11-01T00:00:00.000Z"),
		updatedAt: new Date("2026-11-01T00:00:00.000Z"),
		anchorRevision: 0,
	};
}

function marksOf(html: string): {
	text: string | null;
	id: string | null;
	highlightId: string | null;
	className: string | null;
}[] {
	const doc = new JSDOM(`<!doctype html><html><body>${html}</body></html>`)
		.window.document;
	return Array.from(doc.querySelectorAll("mark"), (mark) => ({
		text: mark.textContent,
		id: mark.getAttribute("id"),
		highlightId: mark.getAttribute("data-highlight-id"),
		className: mark.getAttribute("class"),
	}));
}

describe("prepareReaderContent highlights", () => {
	it("gives a publisher's mark no attributes when there are no highlights", () => {
		const prepared = prepare({
			content: '<p>Some <mark class="pub" title="t">marked</mark> text</p>',
		});

		expect(marksOf(prepared.html)).toEqual([
			{ text: "marked", id: null, highlightId: null, className: null },
		]);
		expect(prepared.states).toEqual([]);
	});

	it("keeps only the reader's ids when a publisher's mark is shaped like a minted one", () => {
		const content = `<p>Lead <mark class="article-highlight" id="highlight-${PUBLISHER_ID}" data-highlight-id="${PUBLISHER_ID}">theirs</mark> and ours here</p>`;
		const highlight = highlightOn({
			text: browserTextOf(prepare({ content }).html),
			exact: "ours",
		});

		const prepared = prepare({ content, highlights: [highlight] });

		expect(marksOf(prepared.html)).toEqual([
			{ text: "theirs", id: null, highlightId: null, className: null },
			{
				text: "ours",
				id: `highlight-${READER_ID}`,
				highlightId: READER_ID,
				className: "article-highlight",
			},
		]);
		expect(prepared.states.map((state) => state.place)).toEqual([
			{ start: highlight.start, end: highlight.end },
		]);
	});

	it("serves a formula through section anchoring, highlight marking and the second sanitiser pass", () => {
		const content =
			'<p>Solve <math display="block"><mfrac><mi>a</mi><mi>b</mi></mfrac></math> first.</p>';

		const prepared = prepare({ content });

		expect(prepared.html).toBe(content);
	});

	it("marks a quote that ends inside a formula", () => {
		const content =
			'<p>Solve <math display="block"><mfrac><mi>a</mi><mi>b</mi></mfrac></math> first.</p>';
		const highlight = highlightOn({
			text: browserTextOf(prepare({ content }).html),
			exact: "Solve a",
		});

		const prepared = prepare({ content, highlights: [highlight] });

		expect(prepared.html).toBe(
			`<p><mark class="article-highlight" id="highlight-${READER_ID}" data-highlight-id="${READER_ID}">Solve </mark><math display="block"><mfrac><mi><mark class="article-highlight" data-highlight-id="${READER_ID}">a</mark></mi><mi>b</mi></mfrac></math> first.</p>`,
		);
	});

	it("keeps an encoded javascript: href dead after marking", () => {
		const content =
			'<p><a href="&#106;avascript:alert(1)">bad link</a> then words</p>';
		const highlight = highlightOn({
			text: browserTextOf(prepare({ content }).html),
			exact: "bad link then",
		});

		const prepared = prepare({ content, highlights: [highlight] });

		expect(prepared.html).not.toMatch(/javascript/i);
		expect(
			marksOf(prepared.html)
				.map((mark) => mark.text)
				.join(""),
		).toBe("bad link then");
	});

	it.each([
		[
			"a table",
			"<table><tbody><tr><th>Name</th><td>Ada</td></tr>\n<tr><th>Role</th><td>Engineer</td></tr></tbody></table>",
			"Ada\nRole",
		],
		[
			"a list",
			"<ul>\n<li>First item</li>\n<li>Second <em>item</em></li>\n</ul>",
			"item\nSecond item",
		],
		[
			"a block inside a paragraph",
			"<p>Before<div>inside block</div>after</p>",
			"inside block",
		],
	])("serves the text it anchored against, in %s", (_name, content, exact) => {
		const servedText = browserTextOf(prepare({ content }).html);
		const highlight = highlightOn({ text: servedText, exact });

		const prepared = prepare({ content, highlights: [highlight] });

		expect(browserTextOf(prepared.html)).toBe(servedText);
		expect(prepared.states.map((state) => state.place)).toEqual([
			{ start: highlight.start, end: highlight.end },
		]);
		expect(
			marksOf(prepared.html)
				.map((mark) => mark.text)
				.join(""),
		).toBe(exact.replace("\n", ""));
	});
});

function pageTextOf(html: string): string {
	const { document } = parseHTML(
		`<!DOCTYPE html><html><body><div id="probe">${html}</div></body></html>`,
	);
	const root = document.querySelector("div#probe");
	assert(root);
	return normaliseText(collectTextChunks<Node>(root)).text;
}

describe("prepareReaderContent measured images", () => {
	it("keeps a measured image's size and box style through table description and highlight marking", () => {
		const content =
			'<p>Lead words to mark</p><img src="https://cdn.example.com/a.png" data-reader-image-size="1456x1005"><table><tbody><tr><td>cell</td></tr></tbody></table>';
		const highlight = highlightOn({
			text: browserTextOf(prepare({ content }).html),
			exact: "words to",
		});

		const prepared = prepare({ content, highlights: [highlight] });

		const doc = new JSDOM(`<!doctype html><html><body>${prepared.html}</body></html>`).window.document;
		const image = doc.querySelector("img");
		assert(image, "the prepared body keeps the image");
		expect(image.getAttribute("data-reader-image-size")).toBe("1456x1005");
		expect(image.getAttribute("style")).toBe("--reader-image-width:1456px;--reader-image-ratio:1456 / 1005");
		expect(marksOf(prepared.html).map((mark) => mark.text)).toEqual(["words to"]);
	});
});

describe("prepareReaderContent text", () => {
	it("serves each section page's text as a slice of the whole article's text, in page order", () => {
		const content = articleBody(
			[
				`<h2>Chapter 1</h2><p>${"word ".repeat(150)}</p>`,
				"<h2>Chapter 2</h2><p>The second chapter opens here.</p>",
				"<h2>Chapter 3</h2><p>The third chapter closes the book.</p>",
			].join(""),
		);
		const pages = [1, 2, 3].map((requested) =>
			prepareReaderContent({
				presentation: "article",
				content,
				appOrigin: APP_ORIGIN,
				url: TEST_READER_URL,
				section: { ...TEST_READER_SECTION, requested, thresholdBytes: 600 },
			}),
		);

		let previous = -1;
		for (const page of pages) {
			assert.equal(page.kind, "paged");
			const pageText = pageTextOf(page.html);
			const offset = page.text.indexOf(pageText);
			expect(offset).toBeGreaterThan(previous);
			expect(page.text.slice(offset, offset + pageText.length)).toBe(pageText);
			previous = offset;
		}
	});

	it("serves the whole article's text as the page's text when the article is not paged", () => {
		const prepared = prepare({
			content: "<h2>One</h2><p>First part.</p><h2>Two</h2><p>Second part.</p>",
		});

		expect(prepared.kind).toBe("whole");
		expect(browserTextOf(prepared.html)).toBe(prepared.text);
	});
});

describe("prepareReaderContent at the reader body limit", () => {
	it("pages a 5.9 MB book of 10 flat chapters within the Lambda budget", () => {
		const paragraph = `<p>${"A chapter sentence of a long book. ".repeat(10)}</p>`;
		const chapters = Array.from(
			{ length: 10 },
			(_, index) =>
				`<section><h2 id="section-ch-${index + 1}">Chapter ${index + 1}</h2>${paragraph.repeat(1_657)}</section>`,
		);
		const content = articleBody(chapters.join(""));
		expect(Buffer.byteLength(content)).toBeGreaterThan(READER_SECTION_PAGE_THRESHOLD_BYTES);

		const startedAt = performance.now();
		const prepared = prepareReaderContent({
			presentation: "article",
			content,
			appOrigin: APP_ORIGIN,
			url: mintPrivateItemUrl(UploadIdSchema.parse("0123456789abcdef0123456789abcdef")),
			section: { requested: 2, readerPath: "/queue/x/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES },
		});
		const elapsedMs = performance.now() - startedAt;

		assert.equal(prepared.kind, "paged");
		assert.equal(prepared.pager.total, 10);
		assert.equal(prepared.pager.current, 2);
		expect(prepared.html).toContain("Chapter 2</h2>");
		expect(prepared.html).not.toContain("Chapter 1</h2>");
		expect(prepared.html).not.toContain("Chapter 3</h2>");
		expect(elapsedMs).toBeLessThan(5_000);
	}, 30_000);
});

const EMAIL_ISSUE_URL = emailIssueArticleUrl({
	userId: UserIdSchema.parse("reader-1"),
	receivedAtMessageId: "2026-06-24T09:00:00.000Z#<issue@example.com>",
});

function prepareAt(input: { url: string; content: string }) {
	return prepareReaderContent({
		content: articleBody(input.content),
		appOrigin: APP_ORIGIN,
		url: input.url,
		section: TEST_READER_SECTION,
		presentation: readerPresentationFor(input.url),
	});
}

function servedRoot(html: string): Element {
	const root = parseHTML(
		`<!doctype html><html><body><div id="served">${html}</div></body></html>`,
	).document.querySelector("div#served");
	assert(root);
	return root;
}

function attributesOf(element: Element | null): Record<string, string> {
	assert(element);
	return Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value]));
}

describe("prepareReaderContent unsaved images in an email issue", () => {
	it("labels a link whose only content is an unsaved image and drops a sender's copy of the marks", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content:
					'<p>Intro words</p><a href="https://example.com/watch"><img alt="" width="600" height="338"></a>' +
					'<p><a href="https://example.com/more" data-reader-image-unsaved="" aria-label="Forged label">Read more</a></p>' +
					'<span data-reader-image-description="" role="img" aria-label="Forged description">Plain words</span>',
			}).html,
		);

		const [labelled, forged] = Array.from(served.querySelectorAll("a"));
		assert.deepEqual(attributesOf(labelled), {
			href: "https://example.com/watch",
			"data-reader-image-unsaved": "",
			"aria-label": "Image not saved",
		});
		assert.deepEqual(attributesOf(forged), {
			href: "https://example.com/more",
		});
		assert.deepEqual(attributesOf(served.querySelector("span")), {});
	});

	it("keeps a video embed's link around a nested unsaved poster and labels it", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content:
					'<div><a href="https://example.com/p/video-post"><span><img alt="" width="560" height="315"></span></a></div><p>After the video</p>',
			}).html,
		);

		const link = served.querySelector("a");
		assert.deepEqual(attributesOf(link), {
			href: "https://example.com/p/video-post",
			"data-reader-image-unsaved": "",
			"aria-label": "Image not saved",
		});
		assert.equal(link?.querySelector("span > img")?.getAttribute("width"), "560");
	});

	it("labels a figure link with an empty alt and flows its layout table with the caption row", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content:
					'<table><tbody><tr><td><a href="https://example.com/figure"><img alt=" " width="500"></a></td><td></td></tr>' +
					"<tr><td>A synthetic caption</td><td></td></tr></tbody></table>",
			}).html,
		);

		const table = served.querySelector("table");
		assert.deepEqual(attributesOf(table), { "data-reader-flow": "" });
		assert.deepEqual(
			Array.from(served.querySelectorAll("td"), (cell) => cell.textContent),
			["", "A synthetic caption"],
		);
		assert.equal(served.querySelector("a")?.getAttribute("aria-label"), "Image not saved");
	});

	it("names both the image and the label when the unsaved image in a link has alt text", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content: '<a href="https://example.com/chart"><img alt="Monthly chart" width="600"></a>',
			}).html,
		);

		assert.equal(served.querySelector("a")?.getAttribute("aria-label"), "Monthly chart · Image not saved");
	});

	it("leaves an icon link of 32px unlabelled", () => {
		const content = '<p><a href="https://example.com/share"><img alt="" width="32" height="32"></a></p>';

		assert.equal(
			prepareAt({ url: EMAIL_ISSUE_URL, content }).html,
			'<p><a href="https://example.com/share"><img alt="" width="32" height="32" /></a></p>',
		);
	});

	it("describes an unsaved image outside a link by its alt text and leaves one with no alt as it was", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content: '<p>Before</p><img alt="A synthetic diagram"><img alt="" width="400"><p>After</p>',
			}).html,
		);

		assert.deepEqual(attributesOf(served.querySelector("span")), {
			"data-reader-image-description": "",
			role: "img",
			"aria-label": "A synthetic diagram",
		});
		assert.deepEqual(attributesOf(served.querySelector("img")), {
			alt: "",
			width: "400",
		});
	});

	it("keeps a data table in an email a table", () => {
		const served = servedRoot(
			prepareAt({
				url: EMAIL_ISSUE_URL,
				content:
					"<table><tbody><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>Free</td></tr></tbody></table>",
			}).html,
		);

		assert.deepEqual(attributesOf(served.querySelector("table")), {
			"data-reader-fits": "",
		});
	});

	it("serves the same text with and without labels, and the browser reads that text from the labelled page", () => {
		const content =
			'<p>Opening words</p><a href="https://example.com/watch"><img alt="Poster" width="600"></a><img alt="A diagram"><p>Closing words</p>';

		const email = prepareAt({ url: EMAIL_ISSUE_URL, content });
		const web = prepareAt({ url: TEST_READER_URL, content });

		assert.equal(email.text, web.text);
		assert.equal(browserTextOf(email.html), email.text);
		assert.equal(email.text, "Opening words\nClosing words");
	});

	it("serves a doubly encoded javascript: link in an email as the inert span the sanitiser leaves", () => {
		const content = '<a href="&amp;#106;avascript:alert(1)"><img alt="" width="600"></a>';

		assert.equal(prepareAt({ url: EMAIL_ISSUE_URL, content }).html, '<span><img alt="" width="600" /></span>');
	});

	it("keeps an escaped ampersand in a labelled link's href", () => {
		const content = '<a href="/x?a=1&amp;b=2"><img alt="" width="600"></a>';

		assert.equal(
			prepareAt({ url: EMAIL_ISSUE_URL, content }).html,
			'<a aria-label="Image not saved" data-reader-image-unsaved="" href="/x?a=1&amp;b=2"><img alt="" width="600"></a>',
		);
	});

	it("does not share a cached result between an email issue and a web article with the same content", () => {
		const content =
			'<table><tbody><tr><td><a href="https://example.com/figure"><img alt="" width="500"></a></td></tr></tbody></table>';
		const flowedAndLabelled =
			'<table data-reader-flow=""><tbody><tr><td><a aria-label="Image not saved" data-reader-image-unsaved="" href="https://example.com/figure"><img alt="" width="500"></a></td></tr></tbody></table>';
		const flowed =
			'<table data-reader-flow><tbody><tr><td><a href="https://example.com/figure"><img alt="" width="500" /></a></td></tr></tbody></table>';

		assert.equal(prepareAt({ url: EMAIL_ISSUE_URL, content }).html, flowedAndLabelled);
		assert.equal(prepareAt({ url: TEST_READER_URL, content }).html, flowed);
		assert.equal(prepareAt({ url: EMAIL_ISSUE_URL, content }).html, flowedAndLabelled);
	});
});

describe("prepareReaderContent web articles", () => {
	it("leaves a srcset-only image, an alt-only image and a layout-shaped table as the article reader serves them", () => {
		const content =
			'<p><img srcset="https://example.com/a.png 1x" alt=""></p><p><a href="https://example.com/x"><img alt="A synthetic photo"></a></p>' +
			"<table><tbody><tr><td>Left words</td><td></td></tr><tr><td>More words</td><td>Right words</td></tr></tbody></table>";

		assert.equal(
			prepareAt({ url: TEST_READER_URL, content }).html,
			'<p><img srcset="https://example.com/a.png 1x" alt="" /></p><p><a href="https://example.com/x"><img alt="A synthetic photo" /></a></p>' +
				"<table data-reader-fits><tbody><tr><td>Left words</td><td></td></tr><tr><td>More words</td><td>Right words</td></tr></tbody></table>",
		);
	});
});

describe("prepareReaderContent without highlights", () => {
	let normalisations: jest.SpiedFunction<typeof highlightText.normaliseText>;
	let articleNumber = 0;

	function uniqueArticle(): string {
		articleNumber += 1;
		return `<h2>Article ${articleNumber}</h2><p>Lead <mark id="x" class="pub" data-highlight-id="${PUBLISHER_ID}">their mark</mark> and caf\u00e9 \u201cwords\u201d \u2014 here.</p><table><tbody><tr><td>Cell</td></tr></tbody></table>`;
	}

	function referenceTextsOf(content: string): { text: string; pageText: string } {
		const prepared = prepare({
			content,
			highlights: [{ ...highlightOn({ text: browserTextOf(prepare({ content }).html), exact: "Lead" }), exact: "absent passage", anchorState: "orphaned" }],
		});
		return { text: prepared.text, pageText: prepared.page.text };
	}

	beforeEach(() => {
		normalisations = jest.spyOn(highlightText, "normaliseText");
	});

	afterEach(() => {
		normalisations.mockRestore();
	});

	it("normalises no text while the page's html, states, note ends and places are read", () => {
		const prepared = prepare({ content: uniqueArticle(), highlights: [] });

		expect([prepared.kind, prepared.states.length, prepared.noteEnds.size, prepared.page.places.size]).toEqual(["whole", 0, 0, 0]);
		expect(marksOf(prepared.html)).toEqual([{ text: "their mark", id: null, highlightId: null, className: null }]);
		expect(normalisations).not.toHaveBeenCalled();
	});

	it("serves an omitted and an explicitly empty highlight list the same result, normalised once in either reading order", () => {
		const content = uniqueArticle();
		const omitted = prepare({ content });
		const empty = prepare({ content, highlights: [] });

		expect(empty).toBe(omitted);
		expect([omitted.page.text, empty.text, omitted.text, empty.page.text].length).toBe(4);
		expect(normalisations).toHaveBeenCalledTimes(1);
	});

	it("serves the highlighting pass's served text and page text", () => {
		const content = uniqueArticle();
		const reference = referenceTextsOf(content);

		const prepared = prepare({ content });

		expect({ text: prepared.text, pageText: prepared.page.text }).toEqual(reference);
		expect(prepared.text).toBe(browserTextOf(prepared.html));
	});

	it("goes back to no marks and the same text when a populated list empties again", () => {
		const content = uniqueArticle();
		const first = prepare({ content });
		const text = first.text;
		const highlight = highlightOn({ text, exact: "words" });
		const populated = prepare({ content, highlights: [highlight] });
		const other = prepare({ content, highlights: [{ ...highlight, highlightId: HighlightIdSchema.parse(PUBLISHER_ID) }] });
		normalisations.mockClear();

		const emptied = prepare({ content, highlights: [] });

		expect(marksOf(populated.html).map((mark) => mark.highlightId)).toEqual([null, READER_ID]);
		expect(marksOf(other.html).map((mark) => mark.highlightId)).toEqual([null, PUBLISHER_ID]);
		expect(marksOf(emptied.html).map((mark) => mark.highlightId)).toEqual([null]);
		expect(normalisations).not.toHaveBeenCalled();
		expect(emptied.text).toBe(text);
		expect(emptied.page.text).toBe(populated.page.text);
		expect(normalisations).toHaveBeenCalledTimes(1);
	});

	it("reads a kept result's text from its own article after another article has taken the cache", () => {
		const content = uniqueArticle();
		const reference = referenceTextsOf(content);
		const kept = prepare({ content });
		prepare({ content: uniqueArticle() });
		prepare({ content: uniqueArticle(), highlights: [] });

		expect({ pageText: kept.page.text, text: kept.text }).toEqual(reference);
	});

	it("normalises the whole article once across its section pages", () => {
		articleNumber += 1;
		const content = articleBody(
			`<h2>Chapter ${articleNumber}</h2><p>${"word ".repeat(150)}</p><h2>Chapter 2</h2><p>The second chapter.</p>`,
		);
		const pages = [1, 2].map((requested) =>
			prepareReaderContent({
				presentation: "article",
				content,
				appOrigin: APP_ORIGIN,
				url: TEST_READER_URL,
				section: { ...TEST_READER_SECTION, requested, thresholdBytes: 600 },
			}),
		);
		expect(pages.map((page) => page.kind)).toEqual(["paged", "paged"]);
		expect(normalisations).not.toHaveBeenCalled();

		expect(pages[1].text).toBe(pages[0].text);
		expect(pages[1].page.text).toBe(pages[0].page.text);
		expect(normalisations).toHaveBeenCalledTimes(1);
	});

	it("labels an email issue without normalising its text, and serves the web article's text when asked", () => {
		articleNumber += 1;
		const content = `<p>Opening ${articleNumber}</p><a href="https://example.com/watch"><img alt="Poster" width="600"></a>`;
		const email = prepareAt({ url: EMAIL_ISSUE_URL, content });

		expect(email.html).toContain('data-reader-image-unsaved=""');
		expect(normalisations).not.toHaveBeenCalled();
		expect(email.text).toBe(prepareAt({ url: TEST_READER_URL, content }).text);
	});
});
