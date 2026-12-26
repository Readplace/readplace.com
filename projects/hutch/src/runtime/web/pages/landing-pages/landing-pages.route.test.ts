import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { useTestServer } from "../../../test-app";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { freePriceStatement, savesStayStatement } from "../../price-statement";
import { ADVERTISED_CLIENTS, UNADVERTISED_CLIENTS } from "@packages/supported-clients";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, OCR_SCRIPT_PACKS } from "@packages/crawl-article";
import { INBOX_ADDRESS_MAX_PER_USER } from "@packages/domain/inbox";
import { LANDING_PAGE_CONTENT } from "./landing-pages.content";
import { OCR_TESTED_LANGUAGE_BY_PACK } from "./landing-pages.copy";
import type { LandingPageSlug } from "./landing-pages.types";

const SLUGS = Object.keys(LANDING_PAGE_CONTENT) as LandingPageSlug[];

const SECTIONS = [
	"lp-hero",
	"lp-how-it-works",
	"lp-proof",
	"lp-mechanism",
	"lp-limits",
	"lp-faq",
	"lp-offer",
	"lp-close",
];

const STATED_AMOUNTS = ["$10", "$5", "$60"];

const AMOUNTS_BY_SLUG: Record<LandingPageSlug, readonly string[]> = {
	"ai-reading-list": STATED_AMOUNTS,
	"article-to-epub": STATED_AMOUNTS,
	"pdf-ocr": STATED_AMOUNTS,
	"pdf-reflow": STATED_AMOUNTS,
	"pocket-alternative": STATED_AMOUNTS,
	"read-it-later-that-wont-die": STATED_AMOUNTS,
	"readwise-reader-alternative": ["$10", "$119.88", "$12.99", "$5", "$60", "$9.99", "$95.88"],
	"save-newsletter-links": STATED_AMOUNTS,
	"obsidian-read-it-later": STATED_AMOUNTS,
	"free-read-it-later-app": STATED_AMOUNTS,
};

const useApp = useTestServer();

function pageLoader() {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	return async (slug: LandingPageSlug) => {
		const response = await request(harness.server).get(`/${slug}`);
		return { response, doc: new JSDOM(response.text).window.document };
	};
}

function loadPage(slug: LandingPageSlug) {
	return pageLoader()(slug);
}

function heroSampleForm(doc: Document): Element {
	const form = doc.querySelector('[data-test-section="lp-hero"] form.lp-action--sample');
	assert(form, "article-to-epub must render the sample form in its hero");
	return form;
}

function hiddenFieldsOf(form: Element): Record<string, string | null> {
	return Object.fromEntries(
		Array.from(form.querySelectorAll('input[type="hidden"]'), (input) => [input.getAttribute("name"), input.getAttribute("value")]),
	);
}

describe("landing pages", () => {
	it.each(SLUGS)("renders a comparison table on /%s only where the content has one", async (slug) => {
		const { doc } = await loadPage(slug);

		expect(doc.querySelectorAll('[data-test-section="lp-mechanism"] table.lp-comparison')).toHaveLength(
			LANDING_PAGE_CONTENT[slug].comparisons.length,
		);
	});

	it("labels every comparison cell with its column so the table reads as cards on a phone", async () => {
		const { doc } = await loadPage("readwise-reader-alternative");

		const table = doc.querySelector("table.lp-comparison");
		assert(table, "readwise-reader-alternative must render its comparison table");
		const headers = Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent);
		const rows = Array.from(table.querySelectorAll("tbody tr"));
		expect(rows.length).toBeGreaterThan(0);
		for (const row of rows) {
			Array.from(row.children).forEach((cell, column) => {
				if (cell.tagName !== "TD") return;
				expect(cell.getAttribute("data-label")).toBe(headers[column]);
			});
		}
	});

	it("renders the comparison rows the content declares", async () => {
		const { doc } = await loadPage("readwise-reader-alternative");

		const [comparison] = LANDING_PAGE_CONTENT["readwise-reader-alternative"].comparisons;
		assert(comparison, "readwise-reader-alternative declares a comparison");
		const rowHeaders = Array.from(doc.querySelectorAll("table.lp-comparison tbody th")).map(
			(th) => th.textContent,
		);
		expect(rowHeaders).toEqual(comparison.rows.map((row) => row.feature));
	});

	it("renders the Highlights and notes row with the Readplace value the content declares", async () => {
		const { doc } = await loadPage("readwise-reader-alternative");

		const [comparison] = LANDING_PAGE_CONTENT["readwise-reader-alternative"].comparisons;
		assert(comparison, "readwise-reader-alternative declares a comparison");
		const declared = comparison.rows.find((row) => row.feature === "Highlights and notes");
		assert(declared, "readwise-reader-alternative declares a Highlights and notes row");
		const row = Array.from(doc.querySelectorAll("table.lp-comparison tbody tr")).find(
			(tr) => tr.querySelector("th")?.textContent === "Highlights and notes",
		);
		assert(row, "the comparison table must render a Highlights and notes row");
		const [readplaceCell] = Array.from(row.querySelectorAll("td"));
		expect(readplaceCell?.textContent).toBe(declared.readplace);
	});

	it("sends the newsletter page's hero to signup and back to the inbox", async () => {
		const { doc } = await loadPage("save-newsletter-links");

		const hero = doc.querySelector('[data-test-section="lp-hero"] form.lp-action');
		assert(hero, "save-newsletter-links must render a hero action");
		expect(hero.getAttribute("action")).toBe("/signup");
		expect(hero.querySelector('input[type="hidden"][name="return"]')?.getAttribute("value")).toBe("/inbox");
	});

	it("quotes the address cap from the inbox constant on /save-newsletter-links", async () => {
		const { doc } = await loadPage("save-newsletter-links");

		const limits = doc.querySelector('[data-test-section="lp-limits"]')?.textContent;
		expect(limits).toContain(`${INBOX_ADDRESS_MAX_PER_USER}`);
	});

	it("captions the newsletter page's screenshot with where a newsletter's articles land", async () => {
		const { doc } = await loadPage("save-newsletter-links");

		const caption = doc.querySelector('[data-test-section="lp-proof"] .lp-proof__caption');
		assert(caption, "save-newsletter-links must caption its proof screenshot");
		expect(caption.textContent).toBe("Articles from a newsletter land in your readlist.");
	});

	it.each<LandingPageSlug>(["pdf-ocr", "pdf-reflow"])("names every OCR script's tested language on /%s", async (slug) => {
		const { doc } = await loadPage(slug);

		const questions = Array.from(doc.querySelectorAll("[data-test-lp-faq-question]"));
		const index = questions.findIndex((question) => question.textContent === "What languages work?");
		const answer = doc.querySelectorAll("[data-test-lp-faq-answer]")[index]?.textContent;
		assert(answer, `${slug} answers "What languages work?"`);
		expect(answer).toContain(`${OCR_SCRIPT_PACKS.length} scripts`);
		for (const language of Object.values(OCR_TESTED_LANGUAGE_BY_PACK)) {
			expect(answer).toContain(language);
		}
	});

	it("quotes the PDF limits from the crawler's constants on /pdf-ocr", async () => {
		const { doc } = await loadPage("pdf-ocr");

		const limits = doc.querySelector('[data-test-section="lp-limits"]')?.textContent;
		expect(limits).toContain(`${MAX_PDF_PAGES} pages`);
		expect(limits).toContain(MAX_PDF_BYTES.label);
	});

	it("names every advertised assistant on /ai-reading-list, and no unadvertised one", async () => {
		const { response } = await loadPage("ai-reading-list");

		for (const client of ADVERTISED_CLIENTS) {
			if (client.group !== "aiAssistant") continue;
			expect(response.text).toContain(client.displayName);
		}
		for (const client of UNADVERTISED_CLIENTS) {
			expect(response.text).not.toContain(client.displayName);
		}
	});


	it.each(SLUGS)("serves /%s as HTML", async (slug) => {
		const { response } = await loadPage(slug);

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
	});

	it.each(SLUGS)("renders every section on /%s", async (slug) => {
		const { doc } = await loadPage(slug);

		const rendered = Array.from(doc.querySelectorAll("[data-test-section]")).map((section) =>
			section.getAttribute("data-test-section"),
		);
		expect(rendered).toEqual(
			LANDING_PAGE_CONTENT[slug].formSection === undefined
				? SECTIONS
				: ["lp-hero", "lp-form-section", ...SECTIONS.slice(1)],
		);
	});

	it.each(SLUGS)("states what /%s does not do, because the brand requires it", async (slug) => {
		const { doc } = await loadPage(slug);

		const limits = Array.from(doc.querySelectorAll(".lp-limits__item")).map(
			(item) => item.textContent,
		);
		expect(limits).toEqual([...LANDING_PAGE_CONTENT[slug].limits]);
	});

	it.each(SLUGS)("names the free plan, its limits and the upgrade price on /%s before the closing CTA", async (slug) => {
		const { doc } = await loadPage(slug);

		const offer = doc.querySelector('[data-test-section="lp-offer"]');
		assert(offer, `${slug} must state its offer`);
		expect(offer.textContent).toContain(freePriceStatement());
		expect(offer.textContent).toContain(savesStayStatement());
	});

	it.each(SLUGS)("leads /%s with the free account, not a trial of a subscription", async (slug) => {
		const { doc } = await loadPage(slug);

		const text = String(doc.body.textContent).toLowerCase();
		expect(text).toContain("free");
		for (const retired of ["free trial", "is a subscription", "whole product"]) {
			expect(text).not.toContain(retired);
		}
	});

	it.each(SLUGS)("quotes only the stated dollar amounts on /%s", async (slug) => {
		const { doc } = await loadPage(slug);

		const text = String(doc.body.textContent);
		expect([...new Set(text.match(/\$\d+(?:\.\d+)?/g))].sort()).toEqual(AMOUNTS_BY_SLUG[slug]);
	});

	it.each(SLUGS)("shows the product on /%s rather than only describing it", async (slug) => {
		const { doc } = await loadPage(slug);
		const proof = doc.querySelector('[data-test-section="lp-proof"]');
		assert(proof, `${slug} must render a proof section`);

		const image = proof.querySelector("img");
		if (image) {
			expect(image.getAttribute("loading")).toBe("lazy");
			/** Intrinsic dimensions reserve the box before the bytes arrive, so
			 * copy below a lazy screenshot does not jump on a mobile ad click. */
			expect(image.getAttribute("width")).toBeTruthy();
			expect(image.getAttribute("height")).toBeTruthy();
			expect(image.getAttribute("alt")).toBeTruthy();
		}

		expect(proof.textContent?.trim()).not.toBe("");
	});

	/** The hero is the navy gradient. An opaque header stacked above it reads as
	 * a bar bolted onto the page rather than the landing treatment the brand
	 * guidelines call for. */
	it.each(SLUGS)("floats the header over the navy hero on /%s", async (slug) => {
		const { doc } = await loadPage(slug);

		const header = doc.querySelector("header");
		assert(header, `${slug} must render the site header`);
		expect(header.className).toContain("header--transparent");
	});

	/** The one testimonial the product has. A page may use it or not; no page may
	 * invent a second one. */
	it("quotes only the reader who actually said it", async () => {
		const loadEachPage = pageLoader();
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			const quotes = Array.from(doc.querySelectorAll("[data-test-lp-quote]")).map(
				(quote) => quote.textContent,
			);
			for (const quote of quotes) {
				expect(quote).toBe("It just works.");
			}
		}
	});

	it.each(SLUGS)("marks the /%s limits as refusals, not features", async (slug) => {
		const { doc } = await loadPage(slug);

		const markers = doc.querySelectorAll(".lp-limits__item .lp-limits__marker svg");
		expect(markers).toHaveLength(LANDING_PAGE_CONTENT[slug].limits.length);
	});

	it.each(SLUGS)("stamps internal-click attribution on every /%s call to action", async (slug) => {
		const { doc } = await loadPage(slug);

		const forms = Array.from(doc.querySelectorAll("form.lp-action"));
		expect(forms.length).toBeGreaterThan(0);

		for (const form of forms) {
			const params = new Map(
				Array.from(form.querySelectorAll("input[type=hidden]")).map((input) => [
					input.getAttribute("name"),
					input.getAttribute("value"),
				]),
			);
			expect(params.get("utm_medium")).toBe("internal");
			expect(params.get("utm_source")).toMatch(new RegExp(`^lp-${slug}-(hero|form-section|close)$`));
			/** A GET submit discards the action's query string, so attribution
			 * only survives as hidden inputs — the action must stay a bare path. */
			expect(form.getAttribute("action")).toMatch(/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/);
		}
	});

	/** The ads pointing here land mostly on phones, and three of the four primary
	 * actions want a desktop — an export file, a connector setting, a link to
	 * hand. A reader the page convinced has to be able to act from where they
	 * are. */
	it("leaves every page with a way to start an account, whatever device it was opened on", async () => {
		const loadEachPage = pageLoader();
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			const closeTargets = Array.from(
				doc.querySelectorAll('[data-test-section="lp-close"] form.lp-action'),
			).map((form) => form.getAttribute("action"));

			expect(closeTargets).toContain("/signup");
		}
	});

	it("sends each page's primary action to the destination that matches its advantage", async () => {
		const destinations: Record<LandingPageSlug, string> = {
			"pocket-alternative": "/import",
			"pdf-ocr": "/view",
			"ai-reading-list": "/mcp",
			"read-it-later-that-wont-die": "/signup",
			"pdf-reflow": "/view",
			"save-newsletter-links": "/signup",
			"article-to-epub": "/view",
			"readwise-reader-alternative": "/view",
			"obsidian-read-it-later": "/install",
			"free-read-it-later-app": "/signup",
		};

		const loadEachPage = pageLoader();
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			const hero = doc.querySelector('[data-test-section="lp-hero"] form.lp-action');
			assert(hero, `${slug} must render a hero action`);
			expect(hero.getAttribute("action")).toBe(destinations[slug]);
		}
	});

	it("gives a paste field only to pages whose primary action opens the reader, and labels it for screen readers", async () => {
		const fieldsBySlug: Record<string, string[]> = {};
		const docsBySlug: Record<string, Document> = {};
		const loadEachPage = pageLoader();
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			docsBySlug[slug] = doc;
			fieldsBySlug[slug] = Array.from(doc.querySelectorAll("[data-test-lp-input]")).map(
				(input) => input.getAttribute("data-test-lp-input") ?? "",
			);
		}

		expect(fieldsBySlug).toEqual({
			"pocket-alternative": [],
			"pdf-ocr": ["try-pdf", "close-try-pdf"],
			"ai-reading-list": [],
			"read-it-later-that-wont-die": [],
			"pdf-reflow": ["try-reflow", "close-try-reflow"],
			"save-newsletter-links": [],
			"article-to-epub": ["try-epub", "try-epub-book", "close-try-epub"],
			"readwise-reader-alternative": ["try-reader", "close-try-reader"],
			"obsidian-read-it-later": [],
			"free-read-it-later-app": [],
		});

		const doc = docsBySlug["pdf-ocr"];
		assert(doc, "the pdf-ocr page must be among the landing pages");
		for (const input of Array.from(doc.querySelectorAll("[data-test-lp-input]"))) {
			const id = input.getAttribute("id");
			assert(id, "a paste field must carry an id its label can point at");
			const label = doc.querySelector(`label[for="${id}"]`);
			assert(label, `field ${id} must have a label`);
			expect(label.textContent).toBe("Link to a PDF or article");
			expect(input.getAttribute("name")).toBe("url");
		}
	});

	it("keeps the /article-to-epub hero form a one-line link field sent to /view", async () => {
		const { doc } = await loadPage("article-to-epub");

		const form = doc.querySelector('[data-test-section="lp-hero"] form.lp-action');
		assert(form, "article-to-epub must render a hero form");
		expect(form.getAttribute("action")).toBe("/view");
		const fields = Array.from(form.querySelectorAll("input, textarea"), (field) => ({
			tag: field.localName,
			type: field.getAttribute("type"),
			name: field.getAttribute("name"),
			value: field.getAttribute("value"),
			required: field.hasAttribute("required"),
		}));
		expect(fields).toEqual([
			{ tag: "input", type: "hidden", name: "lead", value: "epub", required: false },
			{ tag: "input", type: "hidden", name: "utm_source", value: "lp-article-to-epub-hero", required: false },
			{ tag: "input", type: "hidden", name: "utm_medium", value: "internal", required: false },
			{ tag: "input", type: "hidden", name: "utm_content", value: "try-epub", required: false },
			{ tag: "input", type: "hidden", name: "form", value: "hero", required: false },
			{ tag: "input", type: "url", name: "url", value: null, required: true },
		]);
	});

	it("adds a second form to /article-to-epub that takes several links, one per line, to /view/book", async () => {
		const { doc } = await loadPage("article-to-epub");

		const section = doc.querySelector('[data-test-section="lp-form-section"]');
		assert(section, "article-to-epub must render the several-links section");
		const jump = doc.querySelector('[data-test-section="lp-hero"] a[href="#several-links"]');
		assert(jump, "the first screen must link directly to the book form");
		expect(jump.getAttribute("href")).toBe(`#${section.id}`);
		expect(jump.getAttribute("hx-boost")).toBe("false");
		expect(section.querySelector("h2")?.textContent).toBe("Several links into one EPUB");
		const form = section.querySelector("form.lp-action");
		assert(form, "the several-links section must render a form");
		expect([form.getAttribute("method"), form.getAttribute("action")]).toEqual(["GET", "/view/book"]);
		const box = form.querySelector("textarea");
		assert(box, "the several-links form must carry a textarea");
		expect([box.getAttribute("name"), box.getAttribute("rows"), box.hasAttribute("required")]).toEqual(["links", "5", true]);
		expect(doc.querySelector(`label[for="${box.getAttribute("id")}"]`)?.textContent).toBe("Links to articles, one per line");
		expect(form.querySelector("[data-test-cta]")?.textContent).toBe("Make one EPUB book");
	});

	it("gives the several-links section to /article-to-epub alone", async () => {
		const loadEachPage = pageLoader();
		const pagesWithSection: string[] = [];
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			const textareas = doc.querySelectorAll("textarea").length;
			const sections = doc.querySelectorAll('[data-test-section="lp-form-section"]').length;
			if (textareas + sections > 0) pagesWithSection.push(`${slug}:${sections}:${textareas}`);
		}

		expect(pagesWithSection).toEqual(["article-to-epub:1:1"]);
	});

	it("draws both PDF paste fields with the shared field look and the focus ring of the button beside them", async () => {
		const { doc } = await loadPage("pdf-ocr");

		const fields = Array.from(doc.querySelectorAll("[data-test-lp-input]"));
		expect(fields).toHaveLength(2);
		for (const input of fields) {
			expect(input.classList.contains("form-input")).toBe(true);
			expect(input.classList.contains("form-input--cta-ring")).toBe(true);
		}
	});

	it("gives the PDF paste field a submit target /view can resolve", async () => {
		const { doc } = await loadPage("pdf-ocr");

		const form = doc.querySelector('[data-test-section="lp-hero"] form.lp-action');
		assert(form, "pdf-ocr must render a hero form");
		expect(form.getAttribute("method")?.toUpperCase()).toBe("GET");
		expect(form.getAttribute("action")).toBe("/view");
	});

	it("names EPUB in the /article-to-epub heading and on its convert button", async () => {
		const { doc } = await loadPage("article-to-epub");

		const buttons = Array.from(doc.querySelectorAll('[data-test-cta="try-epub"]')).map((button) => button.textContent);
		expect([doc.querySelector("h1")?.textContent, buttons]).toEqual([
			"Turn any web page into an EPUB.",
			["Convert to EPUB", "Convert to EPUB"],
		]);
	});

	it("asks /article-to-epub for an article address rather than a PDF one", async () => {
		const { doc } = await loadPage("article-to-epub");

		const fields = Array.from(doc.querySelectorAll("[data-test-lp-input]")).map((input) => {
			const label = doc.querySelector(`label[for="${input.getAttribute("id")}"]`);
			assert(label, "an article paste field must have a label");
			return [input.getAttribute("name"), input.getAttribute("placeholder"), label.textContent];
		});
		expect(fields).toEqual([
			["url", "https://example.com/article", "Paste a link to an article or PDF"],
			["links", "https://example.com/first-article\nhttps://example.org/second-article", "Links to articles, one per line"],
			["url", "https://example.com/article", "Paste a link to an article or PDF"],
		]);
	});

	it("marks both /article-to-epub forms as leading with the EPUB download", async () => {
		const { doc } = await loadPage("article-to-epub");

		const leads = Array.from(doc.querySelectorAll('form.lp-action--field[action="/view"]')).map(
			(form) => form.querySelector('input[type="hidden"][name="lead"]')?.getAttribute("value"),
		);
		expect(leads).toEqual(["epub", "epub"]);
	});

	it.each([
		{ section: "lp-hero", form: "hero", buttonClass: "btn btn--on-dark" },
		{ section: "lp-close", form: "close", buttonClass: "btn btn--primary" },
	])("converts on the page from the $form form of /article-to-epub, keeping the /view submit without JavaScript", async ({ section, form, buttonClass }) => {
		const { doc } = await loadPage("article-to-epub");

		const convert = doc.querySelector(`[data-test-section="${section}"] form.lp-action--field`);
		assert(convert, "the converter form must render");
		expect(convert.getAttribute("action")).toBe("/view");
		expect(convert.getAttribute("method")).toBe("GET");
		expect(convert.getAttribute("hx-get")).toBe("/view/epub-status");
		expect(convert.getAttribute("hx-target")).toBe(`#lp-epub-status-${form}`);
		expect(convert.getAttribute("hx-swap")).toBe("outerHTML");
		const params = Object.fromEntries(
			Array.from(convert.querySelectorAll("input[type=hidden]"), (input) => [input.getAttribute("name"), input.getAttribute("value")]),
		);
		expect(params).toEqual({ utm_source: `lp-article-to-epub-${form}`, utm_medium: "internal", utm_content: "try-epub", lead: "epub", form });
		const button = convert.querySelector(`#lp-epub-action-${form}`);
		assert(button, "the converter's button must carry the id its status swaps");
		expect(button.textContent).toBe("Convert to EPUB");
		expect(button.getAttribute("class")).toBe(buttonClass);
		const status = doc.querySelector(`#lp-epub-status-${form}`);
		assert(status, "the converter must render an empty status region for the fragment to replace");
		expect(status.getAttribute("role")).toBe("status");
		expect(status.getAttribute("aria-live")).toBe("polite");
		expect(status.textContent).toBe("");
	});

	it("shows the /article-to-epub link field's label above the field, in the hero and the close", async () => {
		const { doc } = await loadPage("article-to-epub");

		const labels = Array.from(doc.querySelectorAll('form.lp-action--field[action="/view"]'), (form) => {
			const label = form.querySelector("label");
			assert(label, "the converter form must carry a label");
			const field = label.nextElementSibling;
			assert(field, "the label must come right before its field");
			return [label.className, label.textContent, label.getAttribute("for") === field.id, field.getAttribute("name")];
		});
		expect(labels).toEqual([
			["form-field__label", "Paste a link to an article or PDF", true, "url"],
			["form-field__label", "Paste a link to an article or PDF", true, "url"],
		]);
	});

	it("keeps the paste field's label for screen readers only on every other landing page", async () => {
		const loadEachPage = pageLoader();
		const labelClasses: string[] = [];
		for (const slug of SLUGS.filter((candidate) => candidate !== "article-to-epub")) {
			const { doc } = await loadEachPage(slug);
			labelClasses.push(...Array.from(doc.querySelectorAll("form.lp-action label"), (label) => label.className));
		}

		expect(labelClasses).toEqual(new Array(6).fill("sr-only"));
	});

	it("offers a sample in the /article-to-epub hero as a GET form to /view that names the EPUB guide", async () => {
		const { doc } = await loadPage("article-to-epub");

		const sample = heroSampleForm(doc);
		expect([sample.getAttribute("method"), sample.getAttribute("action")]).toEqual(["GET", "/view"]);
		expect(hiddenFieldsOf(sample)).toMatchObject({
			lead: "epub",
			url: "https://readplace.com/blog/turn-a-web-page-into-an-epub",
		});
		const button = sample.querySelector("button");
		assert(button, "the sample form must carry its button");
		expect([button.getAttribute("type"), button.className, button.textContent]).toEqual([
			"submit",
			"btn btn--on-dark-ghost",
			"Try a sample article",
		]);
	});

	it("sends the sample to the status route as form=sample, into its own status line and button", async () => {
		const { doc } = await loadPage("article-to-epub");

		const sample = heroSampleForm(doc);
		expect(sample.getAttribute("hx-get")).toBe("/view/epub-status");
		expect(sample.getAttribute("hx-target")).toBe("#lp-epub-status-sample");
		expect(sample.getAttribute("hx-swap")).toBe("outerHTML");
		expect(hiddenFieldsOf(sample).form).toBe("sample");
		expect(sample.querySelector("button")?.id).toBe("lp-epub-action-sample");
		const status = doc.querySelector("#lp-epub-status-sample");
		assert(status, "the sample must render its own status region");
		expect([status.getAttribute("role"), status.getAttribute("aria-live"), status.textContent]).toEqual(["status", "polite", ""]);
	});

	it("tags the sample press try-epub-sample", async () => {
		const { doc } = await loadPage("article-to-epub");

		const sample = heroSampleForm(doc);
		expect(hiddenFieldsOf(sample)).toMatchObject({
			utm_source: "lp-article-to-epub-hero",
			utm_medium: "internal",
			utm_content: "try-epub-sample",
		});
		expect(sample.querySelector("button")?.getAttribute("data-test-cta")).toBe("try-epub-sample");
	});

	it("offers no sample in the close section or on any other landing page", async () => {
		const loadEachPage = pageLoader();
		const samples: string[] = [];
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			for (const button of doc.querySelectorAll('[data-test-cta="try-epub-sample"]')) {
				samples.push(`${slug}:${button.closest("section")?.getAttribute("data-test-section")}`);
			}
		}

		expect(samples).toEqual(["article-to-epub:lp-hero"]);
	});

	it("carries the starting and failed fragments inside each converter form", async () => {
		const { doc } = await loadPage("article-to-epub");

		const fragments = Array.from(doc.querySelectorAll("form[hx-get]"), (form) =>
			Array.from(form.querySelectorAll("template"), (template) => [
				template.getAttribute("data-epub-fragment"),
				template.content.querySelector("[data-test-epub-status]")?.id,
				template.content.querySelector("[data-test-epub-status-message]")?.textContent,
				template.content.querySelector("[data-epub-action]")?.id,
				template.content.querySelector("[data-epub-action]")?.textContent,
			]),
		);
		const fragmentsOf = (form: string, submitLabel: string) => [
			["starting", `lp-epub-status-${form}`, "Reading the page…", `lp-epub-action-${form}`, "Preparing EPUB…"],
			[
				"failed",
				`lp-epub-status-${form}`,
				"Readplace didn't answer. Check your connection and try again.",
				`lp-epub-action-${form}`,
				submitLabel,
			],
		];
		expect(fragments).toEqual([
			fragmentsOf("hero", "Convert to EPUB"),
			fragmentsOf("sample", "Try a sample article"),
			fragmentsOf("close", "Convert to EPUB"),
		]);
	});

	it("marks the hero and close forms, and not the sample, for step counting", async () => {
		const { doc } = await loadPage("article-to-epub");

		const marks = Array.from(doc.querySelectorAll("form[data-epub-form]"), (form) => [
			hiddenFieldsOf(form).form,
			form.getAttribute("data-epub-form-step"),
			form.querySelectorAll("[data-epub-action]").length,
		]);
		expect(marks).toEqual([
			["hero", "/article-to-epub/form-step", 1],
			["sample", null, 1],
			["close", "/article-to-epub/form-step", 1],
		]);
	});

	it("gives each converter form a 45-second timeout for its own request", async () => {
		const { doc } = await loadPage("article-to-epub");

		const timeouts = Array.from(doc.querySelectorAll("form[hx-get]"), (form) => {
			const settings = form.getAttribute("hx-request");
			assert(settings, "a converter form must carry its request settings");
			return JSON.parse(settings);
		});
		expect(timeouts).toEqual([{ timeout: 45000 }, { timeout: 45000 }, { timeout: 45000 }]);
	});

	it("drops a second submit of the hero and close forms while the first is unanswered", async () => {
		const { doc } = await loadPage("article-to-epub");

		const syncs = Array.from(doc.querySelectorAll("form[data-epub-form]"), (form) => [
			hiddenFieldsOf(form).form,
			form.getAttribute("hx-sync"),
		]);
		expect(syncs).toEqual([
			["hero", "this:drop"],
			["sample", null],
			["close", "this:drop"],
		]);
	});

	it("leaves the forms of a page without the converter free of request syncing", async () => {
		const { doc } = await loadPage("readwise-reader-alternative");

		expect(doc.querySelectorAll('[data-test-section="lp-hero"] form').length).toBeGreaterThan(0);
		expect(doc.querySelectorAll("form[hx-sync]").length).toBe(0);
	});

	it("loads the converter script on /article-to-epub alone", async () => {
		const loadEachPage = pageLoader();
		const pagesWithScript: string[] = [];
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			pagesWithScript.push(...Array.from(doc.querySelectorAll('script[src$="/client-dist/epub-form.client.js"]'), () => slug));
		}

		expect(pagesWithScript).toEqual(["article-to-epub"]);
	});

	it("fetches the changelog banner on every landing page but /article-to-epub, where it pushed Convert to EPUB and the sample below a phone's first screen", async () => {
		const loadEachPage = pageLoader();
		const pagesWithoutBanner: string[] = [];
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			if (doc.querySelector('[data-test-changelog-banner][hx-get^="/blog/changelog-banner"]') === null) pagesWithoutBanner.push(slug);
		}

		expect(pagesWithoutBanner).toEqual(["article-to-epub"]);
	});

	it("leaves every other landing page's forms as plain submits", async () => {
		const loadEachPage = pageLoader();
		const enhanced: Record<string, number> = {};
		for (const slug of SLUGS.filter((candidate) => candidate !== "article-to-epub")) {
			const { doc } = await loadEachPage(slug);
			enhanced[slug] = doc.querySelectorAll("form.lp-action[hx-get]").length + doc.querySelectorAll(".lp-epub-status").length;
		}
		expect(Object.values(enhanced)).toEqual(new Array(9).fill(0));
	});

	it("numbers the how-it-works steps from one", async () => {
		const { doc } = await loadPage("pocket-alternative");

		const ordinals = Array.from(doc.querySelectorAll(".lp-steps__ordinal")).map(
			(step) => step.textContent,
		);
		expect(ordinals).toEqual(["1", "2", "3"]);
	});

	it("keeps a single h1 per page for the document outline", async () => {
		const loadEachPage = pageLoader();
		for (const slug of SLUGS) {
			const { doc } = await loadEachPage(slug);
			const headings = Array.from(doc.querySelectorAll("main h1")).map((h) => h.textContent);
			expect(headings).toHaveLength(1);
		}
	});

	/** No LICENSE file exists at the repo root, so "open source" is a claim the
	 * repo cannot support. The permanence page raises the distinction rather
	 * than staying silent on it. */
	it("calls the project source-available and answers the open-source question directly", async () => {
		const { doc } = await loadPage("read-it-later-that-wont-die");

		const answers = Array.from(doc.querySelectorAll("[data-test-lp-faq-answer]")).map(
			(answer) => answer.textContent,
		);
		expect(answers).toContain(
			"No. It is source-available: the code is on GitHub to read, but no licence grants rights to reuse it.",
		);

		const limits = Array.from(doc.querySelectorAll(".lp-limits__item")).map(
			(item) => item.textContent,
		);
		expect(limits).toContain(
			"Source-available is not open source. The code is on GitHub to read, but no licence grants you rights to reuse it.",
		);
	});
});
