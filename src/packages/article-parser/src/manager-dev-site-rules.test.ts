import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { initArticleSiteRules } from "./article-site-rules";
import { managerDevSiteRules } from "./manager-dev-site-rules";
import { readabilityAdditions } from "./readability-additions";
import { initReadabilityParser } from "./readability-parser";

const documentUrl = "https://www.manager.dev/newsletter/how-to-plan-a-quarter";
const title = "How to plan a quarter";
const intro = "As I shared in Explaining to the business side why planning is still slow, the question I hear most is why it takes so long.";
const introMarkup = intro.replace("Explaining to the business side why planning is still slow", '<a href="https://www.manager.dev/newsletter/planning-is-slow">$&</a>');
const answer = "The article is another try at an answer, written for managers who plan with a small team and a long backlog of requests.";
const outcomes = "An outcome names what changes for a customer, not what the team ships, so a task that moves none of the three outcomes waits for the next quarter while the team keeps its focus on the work that matters most.";
const review = "Review the outcomes with the team every two weeks, drop the ones the quarter has already settled, and say out loud which requests were left for later, so nobody learns about a cut from the release notes.";
const sponsor ='<div class="callout sponsor-block"><p>Thanks Lantern for supporting today\'s article! Lantern shows where your sprint time goes.</p><a class="cta-button" href="https://lantern.example/">See your own data</a></div>';
const markup = [
	`<html><head><title>${title}</title><meta property="og:site_name" content="Manager.dev"></head><body>`,
	'<nav><a href="/">Home</a><a href="/newsletter">Newsletter</a></nav>',
	`<header><h1>${title}</h1></header>`,
	`<main><div id="post-body" class="prose">${sponsor}`,
	`<div><div><div><div><p>${introMarkup}</p></div><div><img src="https://media.example/plan.png" alt="A planning board"></div>`,
	`<div><p>${answer}</p></div><div><h2>Start from the outcomes</h2></div><div><p>Write three outcomes before you list a single task, then check each task against them.</p></div>`,
	`<div><p>${outcomes}</p></div><div><p>${review}</p></div></div></div></div>`,
	`${sponsor}<p>Planning gets shorter once the outcomes are agreed, because every request now has a place to be compared.</p></div></main>`,
	'<footer><form><input type="email"><button>Subscribe</button></form></footer>',
	"</body></html>",
].join("");

describe("manager.dev newsletter posts", () => {
	it("keeps the post body with its intro and drops the sponsor blocks", () => {
		const unavailable = () => { throw new Error("Already fetched"); };
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: unavailable, logError: unavailable });
		const { parseHtml } = initReadabilityParser({ logWarn: jest.fn(), coverageRules: { inspect: () => [] }, siteRules, readabilityAdditions, logError: unavailable });

		const result = parseHtml({ url: documentUrl, documentUrl, html: markup, thumbnailUrl: null });

		assert(result.ok);
		const document = parseHTML(result.article.content).document;
		expect(result.article.title).toBe(title);
		expect([...document.querySelectorAll("p")].map((line) => line.textContent).filter(Boolean)).toEqual([
			intro,
			answer,
			"Write three outcomes before you list a single task, then check each task against them.",
			outcomes,
			review,
			"Planning gets shorter once the outcomes are agreed, because every request now has a place to be compared.",
		]);
		expect([...document.querySelectorAll("img")].map((image) => image.getAttribute("alt"))).toEqual(["A planning board"]);
	});

	it.each([
		["another publisher", markup, "https://example.net/newsletter/how-to-plan-a-quarter"],
		["the newsletter index", markup, "https://www.manager.dev/newsletter"],
		["a page without a post body", markup.replace('id="post-body"', 'id="page-body"'), documentUrl],
		["two post bodies", markup.replace("<footer>", '<footer><div id="post-body"><p>Archive</p></div>'), documentUrl],
		["a post body that is only a sponsor", markup.replace(/<main>.*<\/main>/, `<main><div id="post-body">${sponsor}</div></main>`), documentUrl],
	])("leaves the source intact for %s", (_name, html, landed) => {
		const { document } = parseHTML(html);
		const before = document.toString();

		managerDevSiteRules.transform({ document }, { savedUrl: documentUrl, documentUrl: landed });

		expect(document.toString()).toBe(before);
	});

	it("keeps a post whose page has two top headings without moving either", () => {
		const { document } = parseHTML(markup.replace("</header>", "<h1>Manager.dev</h1></header>"));

		managerDevSiteRules.transform({ document }, { savedUrl: documentUrl, documentUrl });

		expect([...document.querySelectorAll("body > article > *")].map((element) => element.id)).toEqual(["post-body"]);
	});

	it("matches only newsletter posts on www.manager.dev", () => {
		expect([
			documentUrl,
			`${documentUrl}/`,
			"https://www.manager.dev/",
			"https://newsletter.manager.dev/p/how-to-plan-a-quarter",
			"not a url",
		].map((url) => managerDevSiteRules.matches({ url, hostname: "" }))).toEqual([true, true, false, false, false]);
	});
});
