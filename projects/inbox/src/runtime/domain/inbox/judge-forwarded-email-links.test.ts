import { judgeForwardedEmailLinks } from "./judge-forwarded-email-links";

const CREDITED_STORY = "https://news.example.com/story?ref=https%3A%2F%2Fwww.facebook.com%2Fbrand";
const TOKEN = "0123456789abcdef0123456789abcdef01234567";
const PAGE = `https://www.org.example/page?e=${TOKEN}&utm_source=org&utm_medium=email&utm_campaign=x`;

function judge(input: { urls: string[]; html?: string; listUnsubscribeUrls?: string[] }) {
	const judged = judgeForwardedEmailLinks({ html: "", listUnsubscribeUrls: [], ...input });
	return {
		reasons: [...judged.classifications.values()].map((c) => (c.action === "skip" ? c.reason : c.action)),
		texts: [...judged.anchorTexts.values()],
		imageLinks: [...judged.imageLinks],
	};
}

describe("judgeForwardedEmailLinks", () => {
	it("leaves an article whose address names a profile that is not where it leads", () => {
		expect(judge({ urls: [CREDITED_STORY], html: `<a href="${CREDITED_STORY}">The full story</a>` }).reasons).toEqual(["crawl"]);
	});

	it("asks for the destination of an image link whose address names a profile", () => {
		expect(judge({ urls: [CREDITED_STORY], html: `<a href="${CREDITED_STORY}"><img alt=""></a>` })).toEqual({ reasons: ["crawl"], texts: [""], imageLinks: [CREDITED_STORY] });
	});

	it("labels every repeat of a page with the first text any of them shows", () => {
		const urls = [`${PAGE}&n=1`, `${PAGE}&n=2`, `${PAGE}&n=3`];
		const html = `<a href="mailto:a@example.com">Mail</a><a href="${urls[0]}"><img alt="Banner"></a><a href="${urls[1]}">Have your say</a><a href="${urls[2]}">Read more</a>`;

		expect(judge({ urls, html })).toEqual({
			reasons: ["crawl", "repeated-link", "repeated-link"],
			texts: ["Have your say", "Have your say", "Have your say"],
			imageLinks: [],
		});
	});

	it("does not save the repeat of a link that is an unsubscribe endpoint", () => {
		expect(judge({ urls: [`${PAGE}&n=1`, `${PAGE}&n=2`], listUnsubscribeUrls: [`${PAGE}&n=1`] }).reasons).toEqual(["list-unsubscribe", "repeated-link"]);
	});

	it("names only links that show an image as image links", () => {
		const image = "https://brand.cmail19.com/t/j-l-abc-def-j/";
		const plainText = "https://example.com/plain";

		expect(judge({ urls: [image, plainText], html: `<a href="${image}"><img alt="TikTok"></a> ${plainText}` }).imageLinks).toEqual([image]);
	});
});
