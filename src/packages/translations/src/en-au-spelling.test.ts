import assert from "node:assert/strict";
import { ALL_SURFACES } from "./all-surfaces";
import { lookupMessage } from "./define-surface";
import { readerTranslator, withReaderLocale } from "./reader-locale";
import { hutchAuth } from "./surfaces/hutch-auth";
import { hutchEmails } from "./surfaces/hutch-emails";
import { hutchIntegrations } from "./surfaces/hutch-integrations";

const EXEMPT_SURFACES = new Set(["hutch-stored", "browser-extension"]);

const IZE_KEEP =
	/^(size|sizes|sized|sizing|resize|resized|resizes|resizing|downsize|oversize|oversized|prize|prizes|seize|seized|capsize|citizen)$/i;

const US_SPELLINGS: ReadonlyArray<{ family: string; pattern: RegExp; isUs: (word: string) => boolean }> = [
	{
		family: "-ize/-ization",
		pattern: /\b[a-z]+i[sz]?z(e|es|ed|ing|ation|ations|er|ers)\b/gi,
		isUs: (word) => !IZE_KEEP.test(word) && /iz(e|es|ed|ing|ation|ations|er|ers)$/i.test(word),
	},
	{ family: "-yze", pattern: /\b[a-z]+yz(e|es|ed|ing)\b/gi, isUs: () => true },
	{
		family: "-or/-our",
		pattern:
			/\b(colou?r(s|ed|ful)?|behaviou?r(s|al)?|favou?rite(s)?|favou?r(s|ed)?|honou?r(s|ed)?|labou?r|neighbou?r(s)?|flavou?r(s)?|humou?r|rumou?r(s)?|endeavou?r|harbou?r)\b/gi,
		isUs: (word) => !/our/i.test(word),
	},
	{ family: "center/centre", pattern: /\bcent(er|ers|ered|ering)\b/gi, isUs: () => true },
	{
		family: "doubled -l",
		pattern:
			/\b(cancel(ed|ing)|label(ed|ing)|travel(ed|ing|er|ers)|model(ed|ing)|signal(ed|ing)|total(ed|ing)|fuel(ed|ing)|level(ed|ing)|marvel(ed|ing))\b/gi,
		isUs: () => true,
	},
	{ family: "single -l", pattern: /\b(enrollment|fulfill(s|ment)?|skillful|installment(s)?)\b/gi, isUs: () => true },
	{ family: "-og/-ogue", pattern: /\b(catalog(s)?|dialog(s)?|analog)\b/gi, isUs: () => true },
	{ family: "-se/-ce", pattern: /\b(license(s|d)?|defense|offense|practicing|practiced)\b/gi, isUs: () => true },
	{
		family: "misc",
		pattern: /\b(gray|judgment(s)?|acknowledgment(s)?|aging|artifact(s)?|toward|zip code|ZIP|cell phone|vacation|checkbook)\b/g,
		isUs: () => true,
	},
];

function usSpellingsIn(message: string): string[] {
	return US_SPELLINGS.flatMap(({ pattern, isUs }) =>
		Array.from(message.matchAll(pattern), (match) => match[0]).filter(isUs),
	);
}

type Node = string | { readonly [key: string]: Node };

function leavesOf(node: Node, path: string): Array<{ path: string; message: string }> {
	if (typeof node === "string") return [{ path, message: node }];
	return Object.entries(node).flatMap(([key, child]) => leavesOf(child, path ? `${path}.${key}` : key));
}

describe("en-AU spelling", () => {
	it("holds no US spelling in any surface a reader sees", () => {
		const hits = Object.entries(ALL_SURFACES)
			.filter(([name]) => !EXEMPT_SURFACES.has(name))
			.flatMap(([name, surface]) =>
				leavesOf(surface.locales["en-AU"], "").flatMap(({ path, message }) =>
					usSpellingsIn(message).map((word) => `${name} ${path}: ${word}`),
				),
			);
		assert.deepEqual(hits, []);
	});

	it("flags each family of US spelling and spares the Australian one", () => {
		assert.deepEqual(usSpellingsIn("Authorize and organize the catalog"), ["Authorize", "organize", "catalog"]);
		assert.deepEqual(usSpellingsIn("Pick a color at the center, gray, canceled"), ["color", "center", "canceled", "gray"]);
		assert.deepEqual(usSpellingsIn("Resize the prize; authorise the colour"), []);
	});

	it("leaves every exempt surface in en-US spelling on purpose", () => {
		for (const name of EXEMPT_SURFACES) {
			assert.ok(Object.hasOwn(ALL_SURFACES, name), `${name} is not a surface`);
		}
	});
});

describe("en-AU overrides", () => {
	const auth = readerTranslator(hutchAuth).t;
	const integrations = readerTranslator(hutchIntegrations).t;
	const emails = readerTranslator(hutchEmails).t;
	const inAustralia = <T>(run: () => T): T => withReaderLocale("en-AU", run);

	it("respells the OAuth consent and completion pages", () => {
		inAustralia(() => {
			assert.equal(
				auth("oauthConsent.selfRegisteredNotice.between"),
				" registered itself with Readplace and will send your authorisation to ",
			);
			assert.equal(
				auth("oauthConsent.selfRegisteredBody", { clientName: "Claude" }),
				"Allow Claude to read and change your readlists. Its tools can save and open articles, change their read status and organise them into readlists.",
			);
			assert.equal(
				auth("oauthConsent.consentRequired"),
				"Reopen the authorisation page and choose Allow access to connect this app.",
			);
			assert.equal(auth("oauthComplete.title"), "Authorisation Complete");
			assert.equal(auth("oauthComplete.seo.title"), "Authorisation Complete — Readplace");
			assert.equal(auth("oauthComplete.seo.description"), "OAuth authorisation is complete.");
			assert.equal(auth("oauthComplete.body"), lookupMessage(hutchAuth.locales["en-US"], "oauthComplete.body"));
		});
	});

	it("respells the MCP setup steps", () => {
		inAustralia(() => {
			assert.equal(integrations("mcpConnect.setup.chatgpt.steps.s1"), "Complete the OAuth sign-in to authorise ChatGPT.");
			assert.equal(
				integrations("mcpConnect.setup.gemini.steps.s3"),
				"Complete the browser sign-in to authorise Gemini, then run “/mcp list” to confirm Readplace is connected.",
			);
			assert.equal(
				integrations("mcpConnect.setup.claude.steps.s1"),
				"Complete the one-time OAuth sign-in to authorise Claude.",
			);
			assert.equal(
				integrations("mcpConnect.setup.perplexity.steps.s3"),
				"Authorise Readplace when you are redirected to the sign-in screen.",
			);
		});
	});

	it("respells the Gmail newsletter notice email", () => {
		inAustralia(() => {
			assert.equal(
				emails("gmailNewsletterNoticeEmail.single.opening.beforeUnnamed"),
				"Readplace recognises this newsletter in your Gmail: ",
			);
			assert.equal(
				emails("gmailNewsletterNoticeEmail.single.opening.beforeNamed", { name: "Weekly" }),
				"Readplace recognises Weekly in your Gmail: ",
			);
			assert.equal(
				emails("gmailNewsletterNoticeEmail.group.introLine", { count: 3 }),
				"Readplace recognises 3 newsletters in your Gmail that are ready to connect to your readlists:",
			);
		});
	});

	it("keeps the en-US spelling outside an en-AU scope", () => {
		assert.equal(auth("oauthComplete.title"), "Authorization Complete");
		assert.equal(integrations("mcpConnect.setup.chatgpt.steps.s1"), "Complete the OAuth sign-in to authorize ChatGPT.");
		assert.equal(
			emails("gmailNewsletterNoticeEmail.single.opening.beforeUnnamed"),
			"Readplace recognizes this newsletter in your Gmail: ",
		);
	});
});
