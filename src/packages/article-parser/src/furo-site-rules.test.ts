import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { initArticleSiteRules } from "./article-site-rules";
import { readabilityAdditions } from "./readability-additions";
import { initReadabilityParser } from "./readability-parser";

const DOCS_URL = "https://fieldkit.example.org/en/stable/";
const noNetwork = () => {
	throw new Error("Furo pages are parsed from the fetched page");
};

const siteRules = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch: noNetwork, logError: noNetwork }).siteRules;

function parsePage(params: { html: string; useSiteRules?: boolean }) {
	const { parseHtml } = initReadabilityParser({
		coverageRules: { inspect: () => [] },
		logWarn: jest.fn(),
		logError: noNetwork,
		siteRules: params.useSiteRules === false ? [] : siteRules,
		readabilityAdditions,
	});
	const result = parseHtml({ url: DOCS_URL, documentUrl: DOCS_URL, html: params.html, thumbnailUrl: null });
	assert(result.ok);
	return result.article;
}

function renderedText(html: string): string {
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
	return document.body.textContent.replace(/\s+/g, " ");
}

function linkTexts(html: string): string[] {
	const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
	return Array.from(document.querySelectorAll("a"), (link) => link.textContent.trim());
}

const furoIndex = readFileSync(join(__dirname, "fixtures", "furo-index.html"), "utf-8");

const furoContentPage = furoIndex.replace(
	/<section id="contents">[\s\S]*?<\/section>/,
	`<section id="recording"><h2>Recording observations</h2>
		${"<p>Each observation records the site, the date, the observer and the species seen, so a later query can group sightings by any of them. </p>".repeat(8)}
	</section>`,
);

describe("Furo documentation page", () => {
	it("keeps an index page's prose and contents links instead of the theme footer", () => {
		const article = parsePage({ html: furoIndex });

		const text = renderedText(article.content);
		expect(text).toContain("Command-line tool and Python library for keeping field-survey notes in one searchable notebook.");
		expect(text).toContain("fieldkit is not intended to replace a full database server");
		expect(linkTexts(article.content)).toEqual(expect.arrayContaining(["Installation", "fieldkit command-line tool", "Filtering rows for exporting to csv"]));
		expect(text).not.toContain("Made with Sphinx");
	});

	it("reads only the theme footer of an index page without the rule", () => {
		const text = renderedText(parsePage({ html: furoIndex, useSiteRules: false }).content);

		expect(text).toContain("Made with Sphinx");
		expect(text).not.toContain("Command-line tool and Python library");
	});

	it("reads a content page as it did without the rule", () => {
		const article = parsePage({ html: furoContentPage });

		expect(renderedText(article.content)).toContain("Each observation records the site, the date, the observer and the species seen");
		expect(article.content).toBe(parsePage({ html: furoContentPage, useSiteRules: false }).content);
	});

	it("leaves a page with Furo's article but no Sphinx script to the default parser", () => {
		const withoutSphinx = furoIndex.replace(/<script src="_static\/documentation_options[^"]*"><\/script>/, "");

		const article = parsePage({ html: withoutSphinx });

		expect(renderedText(article.content)).toContain("Made with Sphinx");
		expect(article.content).toBe(parsePage({ html: withoutSphinx, useSiteRules: false }).content);
	});

	it("leaves a Sphinx page of another theme to the default parser", () => {
		const otherTheme = furoIndex.replace('id="furo-main-content"', 'id="main-content"');

		const article = parsePage({ html: otherTheme });

		expect(renderedText(article.content)).toContain("Made with Sphinx");
		expect(article.content).toBe(parsePage({ html: otherTheme, useSiteRules: false }).content);
	});
});
