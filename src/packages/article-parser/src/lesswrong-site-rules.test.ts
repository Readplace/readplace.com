import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { initArticleSiteRules } from "./article-site-rules";
import { readabilityAdditions } from "./readability-additions";
import { initReadabilityParser } from "./readability-parser";

const WIKI_URL = "https://www.lesswrong.com/w/tide-pool-succession";
const noNetwork = () => {
	throw new Error("LessWrong pages are parsed from the rendered page");
};

const siteRules = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: noNetwork, logError: noNetwork }).siteRules;

function parsePage(params: { html: string; url?: string; useSiteRules?: boolean }) {
	const url = params.url ?? WIKI_URL;
	const { parseHtml } = initReadabilityParser({
		coverageRules: { inspect: () => [] },
		logWarn: jest.fn(),
		logError: noNetwork,
		siteRules: params.useSiteRules === false ? [] : siteRules,
		readabilityAdditions,
	});
	const result = parseHtml({ url, documentUrl: WIKI_URL, html: params.html, thumbnailUrl: null });
	assert(result.ok);
	return result.article;
}

function renderedText(html: string): string {
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
	return document.body.textContent.replace(/\s+/g, " ");
}

const SECTIONS = ["Introduction", "Pioneer species", "Epistemic status"];
const ARTICLE_SENTENCE = "Barnacles settle on bare rock first, mussels crowd them out, and a storm that clears the rock starts the order again.";
const FORM_SENTENCE = "You can edit these summaries by clicking on them and reorder them by dragging.";

const paragraphs = (sentence: string) => `<p>${sentence}</p>`.repeat(8);

const article = `<div><div class="ContentStyles-base content ContentStyles-tagBody"><div class="LWTagPage-description">${SECTIONS.map((section) => `<h1 id="${section}">${section}</h1>${paragraphs(ARTICLE_SENTENCE)}`).join("")}</div></div></div>`;

const editorCopyOfArticle = `<div class="EditorFormComponent-commentEditorHeight EditorFormComponent-ckEditorStyles"><div class="ck ck-content ck-editor__editable" role="textbox" contenteditable="true">${SECTIONS.map((section) => `<h1>${section}</h1>${paragraphs(ARTICLE_SENTENCE)}`).join("")}</div></div>`;

const summariesEditor = `<div class="FormGroupLayout-formSection form-section-summaries"><span class="SummariesEditForm-root"><span class="SummariesEditForm-topRowText">${FORM_SENTENCE}</span>${paragraphs("Tide pools refill in a set order, so a reader who sees mussels can tell that the barnacles came first.")}</span></div>`;

const editForm = `<span class="LWTagPage-unselectedEditForm"><form class="vulcan-form">${editorCopyOfArticle}${summariesEditor}</form></span>`;

const page = (parts: string) =>
	`<!DOCTYPE html><html><head><title>Tide pool succession — LessWrong</title><style>.LWTagPage-unselectedEditForm{display:none}</style></head><body><span class="Header-headerHeight"><div class="LWTagPage-wikiSection LWTagPage-centralColumn">${parts}</div></span></body></html>`;

describe("LessWrong wiki page", () => {
	it("keeps the article instead of the edit form the site hides beside it", () => {
		const text = renderedText(parsePage({ html: page(editForm + article) }).content);

		for (const section of SECTIONS) expect(text).toContain(section);
		expect(text).toContain(ARTICLE_SENTENCE);
		expect(text).not.toContain(FORM_SENTENCE);
	});

	it("reads only the hidden edit form without the rule", () => {
		const text = renderedText(parsePage({ html: page(editForm + article), useSiteRules: false }).content);

		expect(text).toContain(FORM_SENTENCE);
		expect(text).not.toContain(ARTICLE_SENTENCE);
	});

	it("reads a page without the form as it did without the rule", () => {
		const html = page(article);

		expect(parsePage({ html }).content).toBe(parsePage({ html, useSiteRules: false }).content);
	});

	it("keeps the article when the saved link is a shortener that redirects to LessWrong", () => {
		const text = renderedText(parsePage({ html: page(editForm + article), url: "https://t.co/tidepools" }).content);

		expect(text).toContain(ARTICLE_SENTENCE);
		expect(text).not.toContain(FORM_SENTENCE);
	});
});
