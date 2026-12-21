import { parseHTML } from "linkedom";
import { wechatSiteRules } from "./wechat-site-rules";
import { initReadabilityParser } from "./readability-parser";
import { readabilityAdditions } from "./readability-additions";

const ARTICLE_URL = "https://mp.weixin.qq.com/s/Qz7vLm2KpX9wRt4NbYc1Hd";

const PARAGRAPHS = [
	"山间小寺的晨钟 The morning bell of a small mountain temple rings across the valley before dawn, and the painted walls inside slowly appear as the light comes through the eastern window.",
	"壁画上的人物 The figures on the mural walk in a long procession toward a seated teacher, each carrying a lotus, a bowl, or a folded scroll tied with a red cord.",
	"颜料的来历 The pigments came from distant hills: blue from crushed stone, green from copper ore, and a warm red that the painters ground by hand over many patient evenings.",
	"观看的方式 A visitor who stands close sees brush strokes and cracks, while a visitor who steps back sees the whole story unfold from the doorway to the far corner of the hall.",
	"修复的工作 Restorers worked through three long summers, cleaning soot from the ceiling and fixing loose plaster without adding a single new line to the original drawing.",
	"旅人的记录 An old travel diary describes the same hall in winter, noting that the candles made the gold leaf shimmer as if the painted clouds were moving gently overhead.",
	"今天的意义 Today the temple receives students who sketch the murals in quiet notebooks, learning how earlier artists balanced crowded scenes with calm and open empty space.",
	"结语 In the end the walls remain a conversation between makers and viewers, carried across centuries by color, gesture, and the simple habit of coming back to look again.",
];

const IMAGE_URLS = [
	"https://mmbiz.qpic.cn/sz_mmbiz_png/AbCdEfGhIjKlMnOpQrStUv/640?wx_fmt=png&from=appmsg",
	"https://mmbiz.qpic.cn/mmbiz_jpg/ZyXwVuTsRqPoNmLkJiHgFe/640?wx_fmt=jpeg&from=appmsg",
	"https://mmbiz.qpic.cn/mmbiz_png/MnBvCxZaSdFgHjKlQwErTy/640?wx_fmt=png&from=appmsg",
];

function wechatArticlePage(): string {
	const body = PARAGRAPHS.map((text, index) => {
		const image = IMAGE_URLS[index];
		const figure =
			image === undefined
				? ""
				: `<p style="text-align: center;"><img data-src="${image.replace(/&/g, "&amp;")}" class="rich_pages wxw-img" data-type="png" style="vertical-align:middle;max-width:100%;" /></p>`;
		return `<section style="box-sizing: border-box;"><p style="text-indent: 2em;"><span>${text}</span></p>${figure}</section>`;
	}).join("");
	return `<!DOCTYPE html><html><head>
		<meta property="og:title" content="山寺壁画 | Mountain Temple Murals" />
		<meta property="og:url" content="${ARTICLE_URL}" />
		<title>山寺壁画 | Mountain Temple Murals</title>
	</head><body>
		<div id="js_article" class="rich_media">
			<div class="rich_media_inner">
				<h1 class="rich_media_title" id="activity-name">山寺壁画 | Mountain Temple Murals</h1>
				<div class="rich_media_content js_underline_content" id="js_content" style="visibility: hidden; opacity: 0; "><section style="box-sizing: border-box;font-size: 16px;" data-pm-slice="0 0 []">${body}</section></div>
			</div>
		</div>
	</body></html>`;
}

function runTransform(bodyHtml: string): { before: string; after: string } {
	const { document } = parseHTML(
		`<!DOCTYPE html><html><head></head><body>${bodyHtml}</body></html>`,
	);
	const before = document.body.innerHTML;
	wechatSiteRules.transform({ document });
	return { before, after: document.body.innerHTML };
}

describe("wechatSiteRules.matches", () => {
	it("matches mp.weixin.qq.com", () => {
		expect(wechatSiteRules.matches({ url: ARTICLE_URL, hostname: "mp.weixin.qq.com" })).toBe(true);
	});

	it("declines another host", () => {
		expect(wechatSiteRules.matches({ url: "https://example.com/s/x", hostname: "example.com" })).toBe(false);
	});
});

describe("wechatSiteRules.transform", () => {
	it("drops the hiding declarations and keeps the others", () => {
		const { after } = runTransform(
			'<div id="js_content" style="color: red; visibility: hidden; opacity: 0; font-size: 16px"><p>Text</p></div>',
		);
		expect(after).toBe('<div id="js_content" style="color: red; font-size: 16px"><p>Text</p></div>');
	});

	it("copies data-src into src on images that lack one", () => {
		const { after } = runTransform(
			'<div id="js_content"><img data-src="https://mmbiz.qpic.cn/a/640"><img src="https://example.com/b.png" data-src="https://mmbiz.qpic.cn/b/640"></div>',
		);
		expect(after).toBe(
			'<div id="js_content"><img src="https://mmbiz.qpic.cn/a/640" data-src="https://mmbiz.qpic.cn/a/640"><img src="https://example.com/b.png" data-src="https://mmbiz.qpic.cn/b/640"></div>',
		);
	});

	it("leaves a page without #js_content untouched", () => {
		const { before, after } = runTransform(
			'<div style="visibility: hidden; opacity: 0"><img data-src="https://mmbiz.qpic.cn/a/640"></div>',
		);
		expect(after).toBe(before);
	});
});

describe("wechatSiteRules end-to-end through parseHtml", () => {
	const parser = (siteRules: Parameters<typeof initReadabilityParser>[0]["siteRules"]) =>
		initReadabilityParser({
			logWarn: jest.fn(),
			coverageRules: { inspect: () => [] },
			siteRules,
			readabilityAdditions,
			logError: () => {},
		});

	const parse = (siteRules: Parameters<typeof initReadabilityParser>[0]["siteRules"], url: string) =>
		parser(siteRules).parseHtml({ url, documentUrl: url, html: wechatArticlePage(), thumbnailUrl: null });

	it("keeps the hidden article body and loads its lazy images", () => {
		const result = parse([wechatSiteRules], ARTICLE_URL);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.article.wordCount).toBeGreaterThanOrEqual(200);
		expect(result.article.content).toContain("颜料的来历");
		expect(result.article.content).toContain("simple habit of coming back to look again");
		const srcs = Array.from(result.article.content.matchAll(/<img[^>]*\ssrc="(https:\/\/mmbiz\.qpic\.cn\/[^"]+)"/g));
		expect(srcs).toHaveLength(IMAGE_URLS.length);
	});

	it("loses the article body when the rule is not registered", () => {
		const result = parse([], ARTICLE_URL);

		const wordCount = result.ok ? result.article.wordCount : 0;
		expect(wordCount).toBeLessThan(100);
	});

	it("leaves the same page on another host as it was", () => {
		const url = "https://example.com/s/Qz7vLm2KpX9wRt4NbYc1Hd";
		expect(parse([wechatSiteRules], url)).toEqual(parse([], url));
	});
});
