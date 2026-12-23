import assert from "node:assert/strict";
import { xArticleHtml } from "./x-article-html";

type StyleRange = { offset: number; length: number; style: string };
type EntityRange = { offset: number; length: number; key: number | string };

const block = (overrides: {
	type?: string;
	text: string;
	inline_style_ranges?: StyleRange[];
	entity_ranges?: EntityRange[];
}) => ({ data: {}, key: "50l12", type: "unstyled", inline_style_ranges: [], entity_ranges: [], ...overrides });

const wapoUrl = "https://www.washingtonpost.com/archive/business/1983/07/17/guerrillas-shift-power-balance-in-the-office/";
const imageUrl = "https://pbs.twimg.com/media/HVkV_L8bMAARkvl.png";

const link = (url: string) => ({ key: "0", value: { type: "LINK", data: { url } } });
const media = (mediaId: string) => ({
	key: "1",
	value: { type: "MEDIA", data: { media_items: [{ media_category: "DraftTweetImage", media_id: mediaId }] } },
});
const imageEntity = { media_id: "2114745675309330432", media_info: { __typename: "ApiImage", original_img_url: imageUrl } };

function answerWith(article: Record<string, unknown>) {
	return { data: { tweet_result_by_rest_id: { result: { __typename: "Tweet", article: { article_results: { result: article } } } } } };
}

function render(article: { blocks: unknown[]; entity_map?: unknown[] } & Record<string, unknown>): string {
	const { blocks, entity_map = [], ...rest } = article;
	const rendered = xArticleHtml(answerWith({ title: "T", content_state: { blocks, entity_map }, ...rest }));
	assert(rendered.ok, "the answer must hold an article");
	return rendered.html;
}

function renderedBlocks(article: { blocks: unknown[]; entity_map?: unknown[]; media_entities?: unknown }): string {
	const html = render(article);
	const start = "<body><article><h1>T</h1>";
	const end = "</article></body></html>";
	assert(html.includes(start) && html.endsWith(end), "the blocks follow the title inside the article");
	return html.slice(html.indexOf(start) + start.length, -end.length);
}

describe("xArticleHtml", () => {
	it("renders the title, paragraphs, headings, links and images of an article", () => {
		const html = render({
			title: "Replit and the dawn of the self-driving company",
			blocks: [
				block({ text: "One thing I love about Amjad is, sometimes he really says the thing", inline_style_ranges: [{ offset: 33, length: 9, style: "Italic" }] }),
				block({ type: "header-one", text: "Computers", inline_style_ranges: [{ offset: 0, length: 9, style: "Bold" }] }),
				block({ text: "PCs mostly arrived because people brought them", entity_ranges: [{ key: 0, offset: 0, length: 3 }] }),
				block({ type: "atomic", text: " ", entity_ranges: [{ key: 1, offset: 0, length: 1 }] }),
			],
			entity_map: [link(wapoUrl), media("2114745675309330432")],
			media_entities: [imageEntity],
			cover_media_results: { result: { media_info: { original_img_url: "https://pbs.twimg.com/media/HVkVWPpaYAAwUNY.jpg" } } },
			metadata: { first_published_at_secs: 1793030928 },
		});

		expect(html).toBe(
			"<html><head><title>Replit and the dawn of the self-driving company</title>" +
				'<meta property="og:image" content="https://pbs.twimg.com/media/HVkVWPpaYAAwUNY.jpg">' +
				'<meta property="article:published_time" content="2026-10-26T16:08:48.000Z"></head>' +
				"<body><article><h1>Replit and the dawn of the self-driving company</h1>" +
				"<p>One thing I love about Amjad is, <em>sometimes</em> he really says the thing</p>" +
				"<h2><strong>Computers</strong></h2>" +
				`<p><a href="${wapoUrl}">PCs</a> mostly arrived because people brought them</p>` +
				`<figure><img src="${imageUrl}" alt=""></figure></article></body></html>`,
		);
	});

	it.each([
		["unstyled", "p"],
		["header-one", "h2"],
		["header-two", "h3"],
		["header-three", "h4"],
		["header-four", "h5"],
		["header-five", "h6"],
		["header-six", "h6"],
		["blockquote", "blockquote"],
		["code-block", "pre"],
		["atomic", "figure"],
		["a-type-x-adds-later", "p"],
	])("renders a %s block as %s", (type, tag) => {
		expect(renderedBlocks({ blocks: [block({ type, text: "Computers" })] })).toBe(`<${tag}>Computers</${tag}>`);
	});

	it("keeps the line breaks inside a block between its styled ranges", () => {
		const text = "one great word: chaos.\n\n“Today, most agents live somewhere chaotic.”";
		const inline_style_ranges = [
			{ offset: 24, length: 44, style: "Italic" },
			{ offset: 16, length: 5, style: "Bold" },
		];

		expect(renderedBlocks({ blocks: [block({ text, inline_style_ranges })] })).toBe(
			"<p>one great word: <strong>chaos</strong>.<br><br><em>“Today, most agents live somewhere chaotic.”</em></p>",
		);
	});

	it("leaves the newlines of a code block as they are", () => {
		expect(renderedBlocks({ blocks: [block({ type: "code-block", text: "a = 1\nb = 2" })] })).toBe("<pre>a = 1\nb = 2</pre>");
	});

	it("shares one list between adjacent items of one type", () => {
		const bullet = (text: string) => block({ type: "unordered-list-item", text });
		const step = (text: string) => block({ type: "ordered-list-item", text });

		expect(renderedBlocks({ blocks: [bullet("a"), bullet("b"), step("c"), step("d"), block({ text: "e" }), step("f")] })).toBe(
			"<ul><li>a</li><li>b</li></ul><ol><li>c</li><li>d</li></ol><p>e</p><ol><li>f</li></ol>",
		);
	});

	it("renders overlapping style ranges given in any order", () => {
		const styled = block({
			text: "one two three",
			inline_style_ranges: [
				{ offset: 4, length: 9, style: "Italic" },
				{ offset: 0, length: 7, style: "Bold" },
			],
		});

		expect(renderedBlocks({ blocks: [styled] })).toBe("<p><strong>one </strong><em><strong>two</strong></em><em> three</em></p>");
	});

	it("keeps the text of a style it does not know", () => {
		const styled = block({ text: "Chaos!", inline_style_ranges: [{ offset: 0, length: 6, style: "Wavy" }] });

		expect(renderedBlocks({ blocks: [styled] })).toBe("<p>Chaos!</p>");
	});

	it("keeps one anchor around text of mixed styles and escapes its URL", () => {
		const linked = block({
			text: "see the memo now",
			inline_style_ranges: [{ offset: 8, length: 8, style: "Bold" }],
			entity_ranges: [{ key: 0, offset: 4, length: 8 }],
		});

		expect(renderedBlocks({ blocks: [linked], entity_map: [link('https://example.com/?a=1&b="2"')] })).toBe(
			'<p>see <a href="https://example.com/?a=1&amp;b=&quot;2&quot;">the <strong>memo</strong></a><strong> now</strong></p>',
		);
	});

	it.each([
		["the article holds no media", undefined],
		["the media has no entity", [{ ...imageEntity, media_id: "1" }]],
		["the media entity has no image URL", [{ media_id: imageEntity.media_id, media_info: { __typename: "ApiVideo" } }]],
	])("renders no image when %s", (_case, mediaEntities) => {
		const figure = block({ type: "atomic", text: " ", entity_ranges: [{ key: 1, offset: 0, length: 1 }] });

		expect(renderedBlocks({ blocks: [figure], entity_map: [media(imageEntity.media_id)], media_entities: mediaEntities })).toBe("<figure></figure>");
	});

	it("links to an embedded tweet", () => {
		const embed = block({ type: "atomic", text: " ", entity_ranges: [{ key: 3, offset: 0, length: 1 }] });

		expect(renderedBlocks({ blocks: [embed], entity_map: [{ key: "3", value: { type: "TWEET", data: { tweet_id: "2107844240562954325" } } }] })).toBe(
			'<figure><a href="https://x.com/i/web/status/2107844240562954325">https://x.com/i/web/status/2107844240562954325</a></figure>',
		);
	});

	it.each([
		["a tweet id that is not digits", [{ key: "3", value: { type: "TWEET", data: { tweet_id: "1/../evil" } } }]],
		["an unknown entity type", [{ key: "3", value: { type: "POLL", data: {} } }]],
		["an entity without a type", [{ key: "3", value: null }]],
		["an entity missing from the map", []],
	])("keeps the plain text for %s", (_case, entityMap) => {
		const text = block({ text: "Agents are next", entity_ranges: [{ key: 3, offset: 0, length: 6 }] });

		expect(renderedBlocks({ blocks: [text], entity_map: entityMap })).toBe("<p>Agents are next</p>");
	});

	it("escapes markup in the title and the text", () => {
		const html = render({ title: "R&D </title><script>", blocks: [block({ text: "<script>alert(1)</script> & more" })] });

		expect(html).toBe(
			"<html><head><title>R&amp;D &lt;/title&gt;&lt;script&gt;</title></head>" +
				"<body><article><h1>R&amp;D &lt;/title&gt;&lt;script&gt;</h1><p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; more</p></article></body></html>",
		);
	});

	it.each([
		["absent", {}],
		["malformed", { cover_media_results: { result: null }, metadata: { first_published_at_secs: 1e300 }, media_entities: "none" }],
	])("renders the article when its cover and date are %s", (_case, decoration) => {
		expect(render({ blocks: [block({ text: "Chaos!" })], ...decoration })).toBe(
			"<html><head><title>T</title></head><body><article><h1>T</h1><p>Chaos!</p></article></body></html>",
		);
	});

	it("reads offsets as UTF-16 units", () => {
		const styled = block({ text: "\u{1F680} Chaos wins", inline_style_ranges: [{ offset: 3, length: 5, style: "Bold" }] });

		expect(renderedBlocks({ blocks: [styled] })).toBe("<p>\u{1F680} <strong>Chaos</strong> wins</p>");
	});

	it.each([
		["a tweet without an article", { data: { tweet_result_by_rest_id: { result: { __typename: "Tweet" } } } }, "data.tweet_result_by_rest_id.result.article"],
		[
			"an article without blocks",
			answerWith({ title: "T", content_state: { entity_map: [] } }),
			"data.tweet_result_by_rest_id.result.article.article_results.result.content_state.blocks",
		],
	])("names the missing field for %s", (_case, answer, issue) => {
		expect(xArticleHtml(answer)).toEqual({ ok: false, issue });
	});
});
