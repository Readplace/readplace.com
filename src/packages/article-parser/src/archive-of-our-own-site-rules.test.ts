import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { archiveOfOurOwnSiteRules } from "./archive-of-our-own-site-rules";
import { initReadabilityParser } from "./readability-parser";
import { readabilityAdditions } from "./readability-additions";

const WORK_URL = "https://archiveofourown.org/works/12345678";

const WORK_PARAGRAPHS = [
	"The lighthouse keeper counted the boats twice every evening, once from the gallery and once from the kitchen window, because the two numbers had never agreed since the spring the harbour wall was moved.",
	"Her brother rowed out with the lamp oil on the first calm morning of the month, and he always brought a loaf, a folded newspaper and one question he had been saving since his last visit.",
	"That morning the question was about the bell, which had rung in the night although the rope was coiled on its hook and the door to the tower had been barred from the inside since supper.",
	"She told him that metal remembers the cold, that it shrinks and complains, and that a bell of that size could speak on its own if the wind came round the headland at the right angle.",
	"He wrote the answer in the margin of the newspaper, thanked her, and then asked why the wind had left wet footprints on the stairs, small ones, leading up to the lamp and not down again.",
	"They climbed together with the good lantern between them, and at the top they found the glass polished, the wick trimmed and a boat they did not recognise drawn in the dust on the sill.",
	"By noon the same boat stood off the point with its sail down, and the keeper counted the harbour again from the gallery and from the kitchen, and for the first time the numbers matched.",
	"Nobody came ashore, but in the evening the bell rang once more, gently, and the two of them set a third cup on the table and left the door to the tower open until the tide had turned.",
];

const SHORT_WORK_PARAGRAPHS = [
	"The gardener planted one blue tulip among the red ones and told nobody where it was.",
	"In April the whole village walked past the bed slowly, pretending to look at the sky.",
];

const PROMPT_PARAGRAPHS = [
	"Welcome to the example library. Before you go on to the reading room, please take a moment to look over the house rules that every visitor agrees to when they borrow from these shelves.",
	"Visitors keep their own notes, and the library keeps a record of the desk they used and the hour they arrived. The record is held for a season and is then removed by the evening staff.",
	"Books may be read by anyone in the building. Some shelves carry a coloured label, and a visitor who opens a book from one of them does so knowing what the label on the shelf means.",
	"The rules were last changed in the winter, and the full text hangs beside the front door, next to the opening hours, the map of the floors and the names of the people who look after them.",
	"By ticking the box below and pressing the button, you tell the staff that you have read the rules, that you accept them, and that they may store your answer so that they need not ask you again on your next visit to the reading room.",
];

function paragraphs(texts: readonly string[]): string {
	return texts.map((text) => `<p>${text}</p>`).join("");
}

function pageWithPromptShowing(workParagraphs: readonly string[]): string {
	return `<!DOCTYPE html><html><head><title>An Invented Work</title></head><body>
		<div id="tos_prompt" class="hidden" style="display: block;">${paragraphs(PROMPT_PARAGRAPHS)}</div>
		<div id="outer" class="wrapper" aria-hidden="true" style="visibility: hidden;"><div id="workskin">${paragraphs(workParagraphs)}</div></div>
	</body></html>`;
}

function runTransform(bodyHtml: string): { before: string; after: string } {
	const { document } = parseHTML(`<!DOCTYPE html><html><head></head><body>${bodyHtml}</body></html>`);
	const before = document.body.innerHTML;
	archiveOfOurOwnSiteRules.transform({ document });
	return { before, after: document.body.innerHTML };
}

describe("archiveOfOurOwnSiteRules.matches", () => {
	it("matches archiveofourown.org", () => {
		expect(archiveOfOurOwnSiteRules.matches({ url: WORK_URL, hostname: "archiveofourown.org" })).toBe(true);
	});

	it("declines the site's download host", () => {
		expect(
			archiveOfOurOwnSiteRules.matches({
				url: "https://download.archiveofourown.org/downloads/12345678/work.html",
				hostname: "download.archiveofourown.org",
			}),
		).toBe(false);
	});
});

describe("archiveOfOurOwnSiteRules.transform", () => {
	it("shows the page the terms prompt hid and removes the prompt", () => {
		const { after } = runTransform(
			'<div id="tos_prompt" class="hidden" style="display: block;"><p>Terms</p></div><div id="outer" class="wrapper" aria-hidden="true" style="visibility: hidden;"><p>Work</p></div>',
		);
		expect(after).toBe('<div id="outer" class="wrapper"><p>Work</p></div>');
	});

	it("leaves a page the server sent as it was", () => {
		const { before, after } = runTransform('<div id="outer" class="wrapper"><p>Work</p></div>');
		expect(after).toBe(before);
	});

	it("leaves a page without the page container as it was", () => {
		const { before, after } = runTransform(
			'<div id="tos_prompt" class="hidden" style="display: block;"><p>Terms</p></div><p>Notice</p>',
		);
		expect(after).toBe(before);
	});
});

describe("archiveOfOurOwnSiteRules end-to-end through parseHtml", () => {
	type ParserSiteRules = Parameters<typeof initReadabilityParser>[0]["siteRules"];

	const parse = (page: { siteRules: ParserSiteRules; url: string; workParagraphs: readonly string[] }) =>
		initReadabilityParser({
			logWarn: jest.fn(),
			coverageRules: { inspect: () => [] },
			siteRules: page.siteRules,
			readabilityAdditions,
			logError: () => {},
		}).parseHtml({
			url: page.url,
			documentUrl: page.url,
			html: pageWithPromptShowing(page.workParagraphs),
			thumbnailUrl: null,
		});

	const storedParagraphs = (page: { siteRules: ParserSiteRules; workParagraphs: readonly string[] }) => {
		const result = parse({ ...page, url: WORK_URL });
		assert(result.ok, "the page must parse");
		const { document } = parseHTML(result.article.content);
		return Array.from(document.querySelectorAll("p")).map((paragraph) => paragraph.textContent);
	};

	it("stores the work when the page arrived with the terms prompt showing", () => {
		expect(
			storedParagraphs({ siteRules: [archiveOfOurOwnSiteRules], workParagraphs: WORK_PARAGRAPHS }),
		).toEqual(WORK_PARAGRAPHS);
	});

	it("stores a work shorter than the prompt", () => {
		expect(
			storedParagraphs({ siteRules: [archiveOfOurOwnSiteRules], workParagraphs: SHORT_WORK_PARAGRAPHS }),
		).toEqual(SHORT_WORK_PARAGRAPHS);
	});

	it("stores the terms prompt when the rule is not registered", () => {
		expect(storedParagraphs({ siteRules: [], workParagraphs: WORK_PARAGRAPHS })).toEqual(PROMPT_PARAGRAPHS);
	});

	it("leaves the same page saved from another address as it was", () => {
		const page = { url: "https://example.com/works/12345678", workParagraphs: WORK_PARAGRAPHS };
		expect(parse({ ...page, siteRules: [archiveOfOurOwnSiteRules] })).toEqual(parse({ ...page, siteRules: [] }));
	});
});
