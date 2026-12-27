import assert from "node:assert/strict";
import { READING_PLACE_SCRIPT } from "../../shared/article-body/reading-place/reading-place.component";
import { READER_PAGE_SCRIPTS } from "../readlist/reader-skeleton/reader-skeleton.component";
import { DEFAULT_LOCALE } from "@packages/translations/locale";
import { JSDOM } from "jsdom";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import {
	MinutesSchema,
	ReaderArticleHashIdSchema,
} from "@packages/domain/article";
import { ABSENT_ENCLOSURE, type SavedArticle } from "@packages/domain/article";
import { HighlightIdSchema } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { generateCspNonce } from "@packages/web-shell";
import { toAbsoluteDate, toAbsoluteTime } from "@packages/web-shell/local-time.format";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { destinationUrl, siteLabel } from "../../test-helpers/article-fixtures";
import { Base } from "../../base.component";
import { ReaderPage, type ReaderPageHighlights } from "./reader.component";
import { READER_STYLES } from "./reader.styles";
import { SHARE_DIALOG_STYLES } from "../../shared/share-dialog/share-dialog.styles";
import { READLIST_NAME_FORM_STYLES } from "../readlist/readlist-name-form.styles";
import { EXIT_CONFIRM_SCOPE } from "./reader-exit-confirm.component";
import {
	ChromelessReader,
	type RenderReaderActions,
	WebReader,
} from "../../shared/article-body/reader-actions/reader-actions.component";
import type { ReaderReadlistFiling } from "../readlist/reader-readlist-filing";
import { buildArticleDeletion } from "../readlist/readlist-card/delete-confirm.component";
import type { ArticleVersion } from "../../shared/article-reader/article-reader.types";
import { articleBody, saveableUrlFixture } from "@packages/test-fixtures";
import { epubDownloadGuideFor } from "../../shared/epub/epub-download-guide";
import { READER_SECTION_PAGE_THRESHOLD_BYTES } from "../../shared/article-body/reader-slot/section-pages";

const NO_HIGHLIGHTS: ReaderPageHighlights = { rows: [], canonicalContentHash: undefined, scope: undefined, openNote: undefined, copiedUrl: "/queue/abc/highlights/copied" };
const TEST_READER_SECTION = { requested: undefined, readerPath: "/queue/a/view", thresholdBytes: READER_SECTION_PAGE_THRESHOLD_BYTES };

const NO_QUEUE_FILING: ReaderReadlistFiling = {
	tags: undefined,
	picker: undefined,
	markStatusConfirmReadlists: undefined,
	toast: undefined,
};

const PICKER = {
	assignUrl: "/queue/abc/assign?swap=filing&utm_source=reader-readlists&utm_medium=internal&utm_content=assign",
	returnTo: "/queue/abc/view",
	choice: "single" as const,
	filterHtml: "",
	options: [{ slug: ReadlistSlugSchema.parse("work"), label: "Work", iconName: "folder" as const }],
	create: {
		createUrl: "/queue/abc/create-and-assign?utm_source=reader-readlists&utm_medium=internal&utm_content=create-and-assign",
		maxLength: 24,
		popoverId: "reader-readlist-create",
		nameLabel: "Readlist name",
		namePlaceholder: "Enter readlist name",
	},
};

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const articleId = ReaderArticleHashIdSchema.parse(
	"0123456789abcdef0123456789abcdef",
);
const url = saveableUrlFixture("https://example.com/post");

function makeArticle(overrides: Partial<SavedArticle> = {}): SavedArticle {
	return {
		id: articleId,
		userId,
		url,
		destinationUrl: destinationUrl(url),
		metadata: {
			title: "Hello World",
			siteName: siteLabel("example.com"),
			excerpt: "A lovely article.",
			wordCount: 500,
		},
		content: "<p>Body copy.</p>",
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(3),
		status: "unread",
		savedAt: new Date(),
		...overrides,
	};
}

const TEST_DELETION = buildArticleDeletion({ surface: "reader", articleId: articleId.value, query: "", acknowledged: false });

const DEFAULT_APP_ORIGIN = "http://localhost:3000";
const TEST_BACK_LINK = {
	topHref: "/queue?back=top",
	label: "Back to readlist",
};
const NOW = new Date("2026-08-05T12:00:00.000Z");
const CSP_NONCE = generateCspNonce();
const TEST_CURRENT_PATH = "/queue/abc/view";
const TEST_READER_PATH = (id: string) => `/queue/${id}/view`;

function renderReaderDocument(
	renderActions: RenderReaderActions,
	readlistFiling: ReaderReadlistFiling = NO_QUEUE_FILING,
): Document {
	const html = Base(
		ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: undefined, appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions, readlistFiling, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
		{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
	).to("text/html").body;
	return new JSDOM(html).window.document;
}

function versionAt(iso: string): ArticleVersion {
	return { minuteId: iso, date: toAbsoluteDate({ iso, locale: DEFAULT_LOCALE }), time: toAbsoluteTime({ iso, locale: DEFAULT_LOCALE }) };
}

function renderReaderPageDocument(options: Partial<Parameters<typeof ReaderPage>[1]>): Document {
	const html = Base(
		ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
			readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
			content: undefined,
			appOrigin: DEFAULT_APP_ORIGIN,
			backLink: TEST_BACK_LINK,
			renderActions: WebReader,
			readlistFiling: NO_QUEUE_FILING,
			provenance: undefined,
			now: NOW,
			currentPath: TEST_CURRENT_PATH,
			readerPathFor: TEST_READER_PATH,
			deletion: TEST_DELETION,
			...options,
		}),
		{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
	).to("text/html").body;
	return new JSDOM(html).window.document;
}

function renderRail(options: Partial<Parameters<typeof ReaderPage>[1]>): Element {
	const rail = renderReaderPageDocument(options).querySelector(".reading-layout > [data-test-reader-rail]");
	assert(rail, "the reader must render its rail beside the main track");
	return rail;
}

function railLandmark(rail: Element): { tag: string; label: string | null } {
	return { tag: rail.tagName, label: rail.getAttribute("aria-label") };
}

function railChildTags(rail: Element): string[] {
	return Array.from(rail.children, (child) => child.tagName);
}

const READER_PATH_FOR_READLIST = (id: string) => `/queue/${id}/view`;

const OWNER_READER_OPTIONS = {
	readerPathForReadlist: READER_PATH_FOR_READLIST,
	exitConfirmScopes: [EXIT_CONFIRM_SCOPE.nextReadCard],
	offersFeedLinks: false,
	textSize: undefined,
	textSizeAction: "/queue/abc/text-size",
	readingPlace: undefined,
	readingPlaceAction: "/queue/abc/place",
} as const;

const READY_PAST_READS = {
	status: "ready" as const,
	items: [
		{
			id: ReaderArticleHashIdSchema.parse("fedcba9876543210fedcba9876543210"),
			title: "An earlier read on the subject",
			siteName: siteLabel("Example"),
			reason: "Same subject",
		},
	],
};

describe("ReaderPage", () => {
	it("names the rail Article details and lists the versions in it, outside the article column, ahead of the Top link", () => {
		const rail = renderRail({
			crawlVersions: [versionAt("2026-07-10T09:14Z"), versionAt("2026-06-28T22:01Z")],
		});

		expect(railLandmark(rail)).toEqual({ tag: "ASIDE", label: "Article details" });
		expect(railChildTags(rail)).toEqual(["SECTION", "DIV", "DETAILS", "SECTION", "A"]);
		const card = rail.querySelector(":scope > details[data-test-article-history]");
		assert(card, "Article history must be the rail's own child");
		expect(
			Array.from(card.querySelectorAll("[data-test-article-history-version]"), (row) =>
				row.getAttribute("data-test-article-history-version"),
			),
		).toEqual(["canonical", "2026-06-28T22:01Z"]);
		expect(rail.ownerDocument.querySelectorAll("[data-article-body] [data-test-article-history]")).toHaveLength(0);
		expect(rail.lastElementChild?.hasAttribute("data-test-reader-top")).toBe(true);
	});

	it("names the rail Article details when the table of contents is its only card", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: articleBody("<h2>Why it matters</h2><p>One</p>"),
				crawl: { status: "ready" },
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const rail = doc.querySelector(".reading-layout > [data-test-reader-rail]");
		assert(rail, "the reader must render its rail beside the main track");
		expect(rail.firstElementChild?.id).toBe("highlights-rail");
		const tableOfContents = rail.firstElementChild?.nextElementSibling;
		assert(tableOfContents, "the rail must hold the table of contents after the highlights rail");
		expect(railLandmark(rail)).toEqual({ tag: "ASIDE", label: "Article details" });
		expect([
			tableOfContents.id,
			tableOfContents.getAttribute("data-test-table-of-contents"),
			tableOfContents.closest("[data-article-body]"),
		]).toEqual(["table-of-contents", "listed", null]);
		expect(railChildTags(rail)).toEqual(["SECTION", "DIV", "SECTION", "A"]);
	});

	it("names the rail Article details when past reads has a card to show and the article has no version", () => {
		const rail = renderRail({
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			crawlVersions: [],
			readerPathForReadlist: READER_PATH_FOR_READLIST,
			previouslyRead: READY_PAST_READS,
		});

		expect(railLandmark(rail)).toEqual({ tag: "ASIDE", label: "Article details" });
		expect(railChildTags(rail)).toEqual(["SECTION", "DIV", "SECTION", "A"]);
		expect(rail.querySelectorAll(":scope > [data-test-reader-topic-reads] details.past-reads__card")).toHaveLength(1);
	});

	it("leaves the rail an unnamed div while it has no card to show: no version, the reader view pending, and past reads still pending", () => {
		const rail = renderRail({
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			crawlVersions: [],
			readerPathForReadlist: READER_PATH_FOR_READLIST,
			previouslyRead: { status: "pending" },
			previouslyReadPollUrl: "/queue/abc/topic-reads?poll=1",
			previouslyReadComputeUrl: "/queue/abc/topic-reads",
		});

		expect(railLandmark(rail)).toEqual({ tag: "DIV", label: null });
		expect(railChildTags(rail)).toEqual(["SECTION", "DIV", "SECTION", "NOSCRIPT", "A"]);
	});

	it("names the rail Article details when the highlights rail has rows, and places it above the table of contents", () => {
		const rail = renderRail({
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			highlights: {
				rows: [
					{
						highlightId: HighlightIdSchema.parse("6b9f6c1e-2f4a-4c3d-9e8b-1a2b3c4d5e6f"),
						highlightOf: "example.com/article",
						exact: "a passage",
						prefix: "",
						suffix: "",
						start: 0,
						end: 9,
						anchoredContentHash: "hash",
						anchorState: "anchored",
						orderKey: 0,
						createdAt: new Date("2026-11-05T10:00:00.000Z"),
						updatedAt: new Date("2026-11-05T10:00:00.000Z"),
						anchorRevision: 0,
					},
				],
				canonicalContentHash: undefined,
				scope: { articleId: "abc", readlist: [], surface: [] },
				openNote: undefined,
				copiedUrl: "/queue/abc/highlights/copied",
			},
		});

		expect(railLandmark(rail)).toEqual({ tag: "ASIDE", label: "Article details" });
		expect(rail.firstElementChild?.id).toBe("highlights-rail");
	});

	it("keeps the rail an unnamed div when the highlights rail has no rows", () => {
		const rail = renderRail({
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			highlights: {
				rows: [],
				canonicalContentHash: undefined,
				scope: { articleId: "abc", readlist: [], surface: [] },
				openNote: undefined,
				copiedUrl: "/queue/abc/highlights/copied",
			},
		});

		expect(railLandmark(rail)).toEqual({ tag: "DIV", label: null });
		expect(rail.querySelector("[data-test-highlights-rail]")).not.toBeNull();
	});

	it("stacks Article history, the stored copy's template and past reads in the rail when the page reads offline", () => {
		const cards = {
			crawlVersions: [versionAt("2026-07-10T09:14Z")],
			readerPathForReadlist: READER_PATH_FOR_READLIST,
			previouslyRead: READY_PAST_READS,
		};

		const offline = renderRail({ ...cards, offlineCopyRow: true });
		const online = renderRail(cards);

		expect(railChildTags(offline)).toEqual(["SECTION", "DIV", "DETAILS", "TEMPLATE", "SECTION", "A"]);
		expect(offline.querySelector(":scope > template")?.hasAttribute("data-offline-copy-template")).toBe(true);
		expect(railChildTags(online)).toEqual(["SECTION", "DIV", "DETAILS", "SECTION", "A"]);
	});

	it("hands the owner's removal controls to the version they authored", () => {
		const rail = renderRail({
			crawlVersions: [versionAt("2026-07-10T09:14Z")],
			articleHistoryRemoval: {
				authoredMinuteIds: ["2026-07-10T09:14Z"],
				removeVersionUrl: "/queue/abc/remove-my-version",
			},
		});

		expect(
			Array.from(rail.querySelectorAll("form[data-test-article-history-remove]"), (form) => form.getAttribute("action")),
		).toEqual(["/queue/abc/remove-my-version"]);
	});

	it("renders the previously-read section when the owner reader supplies its reading-list link builder", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
				readerPathForReadlist: (id: string) => `/queue/${id}/view`,
				previouslyRead: { status: "pending" },
				previouslyReadPollUrl: "/queue/abc/topic-reads?poll=1",
				previouslyReadComputeUrl: "/queue/abc/topic-reads",
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const rail = doc.querySelector("[data-test-reader-rail]");
		assert(rail, "the rail must be rendered");
		const section = doc.querySelector("[data-test-reader-topic-reads]");
		assert(section, "the past-reads section renders in the rail");
		expect(section.getAttribute("data-topic-reads-status")).toBe("pending");
		expect(section.parentElement).toBe(rail);
	});


	it("repeats ready past reads inside the article card, right after the summary, while the rail keeps its own copy", () => {
		const doc = renderReaderPageDocument({
			readerPathForReadlist: READER_PATH_FOR_READLIST,
			previouslyRead: READY_PAST_READS,
		});

		const card = doc.querySelector("[data-test-article-card]");
		assert(card, "the article card must be rendered");
		const summary = card.querySelector(":scope > [data-test-reader-summary]");
		assert(summary, "the summary slot must sit in the article card");
		const inline = summary.nextElementSibling;
		assert(inline, "the summary must be followed by the inline past reads");
		assert.equal(inline.hasAttribute("data-test-reader-topic-reads-inline"), true);
		expect(Array.from(inline.attributes, (attribute) => attribute.name)).toEqual([
			"id",
			"class",
			"data-test-reader-topic-reads-inline",
			"data-topic-reads-status",
		]);
		expect(
			Array.from(inline.querySelectorAll("[data-test-topic-read-item]"), (row) =>
				row.getAttribute("data-test-topic-read-item"),
			),
		).toEqual(["fedcba9876543210fedcba9876543210"]);
		const railCopy = doc.querySelector("[data-test-reader-rail] > [data-test-reader-topic-reads]");
		assert(railCopy, "the rail must keep its past-reads copy");
		expect(
			Array.from(railCopy.querySelectorAll("[data-test-topic-read-item]"), (row) =>
				row.getAttribute("data-test-topic-read-item"),
			),
		).toEqual(["fedcba9876543210fedcba9876543210"]);
	});

	it("keeps the polling and the compute request on the rail copy alone while past reads is pending", () => {
		const doc = renderReaderPageDocument({
			readerPathForReadlist: READER_PATH_FOR_READLIST,
			previouslyRead: { status: "pending" },
			previouslyReadPollUrl: "/queue/abc/topic-reads?poll=1",
			previouslyReadComputeUrl: "/queue/abc/topic-reads",
		});

		const railCopy = doc.querySelector("[data-test-reader-rail] > [data-test-reader-topic-reads]");
		assert(railCopy, "the rail must keep its past-reads copy");
		expect(railCopy.getAttribute("hx-get")).toBe("/queue/abc/topic-reads?poll=1");
		expect(
			Array.from(railCopy.children, (child) => [child.tagName, child.getAttribute("hx-trigger")]),
		).toEqual([["FORM", "load"]]);
		const inline = doc.querySelector("[data-test-article-card] > [data-test-reader-topic-reads-inline]");
		assert(inline, "the inline copy must sit in the article card");
		expect(Array.from(inline.attributes, (attribute) => attribute.name)).toEqual([
			"id",
			"class",
			"data-test-reader-topic-reads-inline",
			"data-topic-reads-status",
		]);
		expect(inline.children).toHaveLength(0);
	});

	it("offers Share from the toolbar, outside the Next Read slot", () => {
		const doc = renderReaderDocument(WebReader);

		const opener = doc.querySelector('[data-test-share-slot] [data-test-action="share-open"]');
		assert(opener, "the toolbar must offer Share");
		const dialog = doc.querySelector('[data-test-confirm-popover="share"]');
		assert(dialog, "the share dialog must be rendered for the toolbar to open");
		expect(dialog.id).toBe(opener.getAttribute("popovertarget"));
		expect(dialog.closest("main.reader")).not.toBeNull();
		const slot = doc.querySelector("[data-test-reader-related]");
		assert(slot, "the reader always renders the Next Read slot");
		expect([
			slot.parentElement?.classList.contains("reading-layout"),
			slot.previousElementSibling?.classList.contains("reading-layout__main"),
			slot.querySelectorAll('[data-test-action="share-open"]').length,
		]).toEqual([true, true, 0]);
	});

	it.each([
		["WebReader", WebReader],
		["ChromelessReader", ChromelessReader],
	])("dims Share and Download on a private newsletter issue in the %s, opening one dialog that says why", (_name, renderActions) => {
		const downloadHref = "/view/inbox/owner?format=epub";
		const html = Base(
			ReaderPage(makeArticle({ url: "email://inbox/owner/2026-06-24T09%3A00%3A00.000Z%23%3Cm%40x%3E" }), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: articleBody("<p>Issue body</p>"),
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
				epubDownloadHref: downloadHref,
				epubDownloadGuide: epubDownloadGuideFor({
					osFamily: "windows",
					downloadHref,
					learnMoreHref: "/blog/read-your-saved-articles-on-a-kindle-or-kobo",
				}),
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		expect(
			Array.from(doc.querySelectorAll(".article-body__actions--top > *"), (slot) => slot.classList.item(0)),
		).toEqual([
			"article-body__back-slot",
			"article-body__readlists-slot",
			"article-body__mark-read-slot",
			"article-body__share-slot",
			"article-body__downloads-slot",
			"article-body__more-slot",
		]);
		expect(
			Array.from(doc.querySelectorAll("[data-test-confirm-popover]"), (dialog) =>
				dialog.getAttribute("data-test-confirm-popover"),
			),
		).toEqual(["exit-confirm", "delete", "sharing-off"]);
		const triggers = Array.from(
			doc.querySelectorAll(
				'[data-test-action="share-withheld"], [data-test-action="download-withheld"], [data-test-action="menu-share-withheld"], [data-test-action="menu-download-withheld"]',
			),
		);
		expect(
			triggers.map((trigger) => [
				trigger.getAttribute("data-test-action"),
				trigger.getAttribute("popovertarget"),
				trigger.getAttribute("aria-disabled"),
			]),
		).toEqual([
			["share-withheld", "reader-sharing-off", "true"],
			["download-withheld", "reader-sharing-off", "true"],
			["menu-share-withheld", "reader-sharing-off", "true"],
			["menu-download-withheld", "reader-sharing-off", "true"],
		]);
		expect(
			Array.from(
				doc.querySelectorAll(
					".article-body__share-fallback-panel, .article-body__download-fallback-panel, .article-body__menu-fallback-panel",
				),
				(panel) => panel.querySelector(".confirm-popover__body")?.textContent,
			),
		).toEqual([
			"This issue is an email sent to you, so only you can open it. It has no public link to share or download.",
			"This issue is an email sent to you, so only you can open it. It has no public link to share or download.",
			"This issue is an email sent to you, so only you can open it. It has no public link to share or download.",
			"This issue is an email sent to you, so only you can open it. It has no public link to share or download.",
		]);
		expect([html.includes("/view/inbox/"), html.includes("format=epub"), doc.querySelectorAll("[data-share-url]").length]).toEqual([
			false,
			false,
			0,
		]);
		const report = doc.querySelector("[data-test-report-article]");
		assert(report, "the reader must render the report slot");
		expect(report.classList.contains("article-body__report--withheld")).toBe(true);
	});

	it.each([
		["WebReader", WebReader],
		["ChromelessReader", ChromelessReader],
	])("dims Share but keeps the EPUB download on a private upload in the %s, opening the dialog that says why", (_name, renderActions) => {
		const downloadHref = "/queue/private-book/view?format=epub";
		const html = Base(
			ReaderPage(makeArticle({ url: "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef" }), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: articleBody("<p>Book body</p>"),
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
				epubDownloadHref: downloadHref,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		expect(
			Array.from(
				doc.querySelectorAll('[data-test-action="share-withheld"], [data-test-action="menu-share-withheld"]'),
				(trigger) => [
					trigger.getAttribute("data-test-action"),
					trigger.getAttribute("popovertarget"),
					trigger.getAttribute("aria-disabled"),
				],
			),
		).toEqual([
			["share-withheld", "reader-sharing-off", "true"],
			["menu-share-withheld", "reader-sharing-off", "true"],
		]);
		const dialog = doc.querySelector('[data-test-confirm-popover="sharing-off"]');
		assert(dialog, "the sharing-off dialog must render");
		expect([
			dialog.querySelector(".confirm-popover__title")?.textContent,
			dialog.querySelector(".confirm-popover__body")?.textContent,
		]).toEqual([
			"Sharing is off",
			"This is your private upload, so only you can open it. It has no public link to share.",
		]);
		expect([
			doc.querySelectorAll('[data-test-action="download-withheld"], [data-test-action="menu-download-withheld"]').length,
			doc.querySelectorAll(`a[href="${downloadHref}"]`).length > 0,
			doc.querySelectorAll("[data-share-url]").length,
			doc.querySelectorAll('a[href*=".invalid"]').length,
		]).toEqual([0, true, 0, 0]);
		const report = doc.querySelector("[data-test-report-article]");
		assert(report, "the reader must render the report slot");
		expect(report.classList.contains("article-body__report--withheld")).toBe(true);
	});

	it("offers a report dialog naming the article's public view, against the supplied appOrigin, with no email field", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: articleBody("<p>Body</p>"), appOrigin: "https://staging.readplace.com", backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const opener = doc.querySelector('[data-test-action="report-article"]');
		assert(opener, "the reader must offer a report button");
		assert.equal(opener.getAttribute("popovertarget"), "report-article");
		const article = doc.querySelector('[data-test-form="report-article"] input[name="article"]');
		assert(article, "the reader must render the report dialog");
		assert.equal(article.getAttribute("value"), "https://staging.readplace.com/view/example.com/post");
		assert.equal(doc.querySelector("[data-test-report-email]"), null);
	});

	it("styles the share and naming dialogs", () => {
		expect([
			READER_STYLES.includes(SHARE_DIALOG_STYLES),
			READER_STYLES.includes(READLIST_NAME_FORM_STYLES),
		]).toEqual([true, true]);
	});

	it("opts the reader <main> out of htmx history snapshots so a boosted open never restores it", () => {
		const html = Base(ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: undefined, appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }), {
			isAuthenticated: true,
			emailVerified: undefined,
			cspNonce: CSP_NONCE,
		}).to("text/html").body;
		const doc = new JSDOM(html).window.document;
		expect(doc.querySelector("main.reader")?.getAttribute("hx-history")).toBe("false");
	});

	it("loads the reader-open client so a boosted queue open can fill the reader in place", () => {
		const html = Base(ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: undefined, appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }), {
			isAuthenticated: true,
			emailVerified: undefined,
			cspNonce: CSP_NONCE,
		}).to("text/html").body;
		const doc = new JSDOM(html).window.document;
		const script = doc.querySelector('script[src="/client-dist/reader-open.client.js"]');
		assert(script, "the reader page must load the reader-open bundle");
		expect(script.hasAttribute("defer")).toBe(true);
	});

	it("points the header's Original link at the redirect destination for a merged article", () => {
		const article = makeArticle({
			url: saveableUrlFixture("https://example.com/post.html"),
			destinationUrl: destinationUrl("https://example.com/post"),
		});
		const html = Base(
			ReaderPage(article, { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: undefined, appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const link = doc.querySelector("[data-test-original-link]");
		assert(link, "header must render an Original link");
		assert.equal(link.getAttribute("href"), "https://example.com/post");
	});

	it("names when the owner saved the article, relative to the render time", () => {
		const html = Base(
			ReaderPage(makeArticle({ savedAt: new Date("2026-08-05T06:00:00.000Z") }), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const saved = doc.querySelector("[data-test-reader-saved]");
		assert(saved, "the owner's header must name the saved time");
		assert.equal(saved.textContent, "6h ago");
		assert.equal(saved.getAttribute("datetime"), "2026-08-05T06:00:00.000Z");
	});

	it("points the toolbar back link at the supplied backLink href", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: undefined, appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		assert(
			doc.querySelector(".article-body__toolbar [data-test-back-link]"),
			"the back link must live inside the toolbar row",
		);
		assert.equal(
			doc.querySelector("[data-test-back-link]")?.getAttribute("href"),
			TEST_BACK_LINK.topHref,
		);
	});

	it("stamps the reader's <main> with the article's content state, from the same classifier as the card", () => {
		const states = (
			[
				{ status: "ready" },
				{ status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
				{ status: "failed", outcomeRevision: 1, reason: "crawl-failed" },
			] as const
		).map((crawl) => {
			const html = Base(
				ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
					readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
					content: undefined,
					appOrigin: DEFAULT_APP_ORIGIN,
					crawl,
					backLink: TEST_BACK_LINK,
					renderActions: WebReader,
					readlistFiling: NO_QUEUE_FILING,
					provenance: undefined,
					now: NOW,
					currentPath: TEST_CURRENT_PATH,
					readerPathFor: TEST_READER_PATH,
					deletion: TEST_DELETION,
				}),
				{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
			).to("text/html").body;
			return new JSDOM(html).window.document.querySelector("main.reader")?.getAttribute("data-content-state");
		});

		expect(states).toEqual(["available", "processing", "unavailable"]);
	});

	it("renders the TL;DR collapsed by default (internal reader) — an expand is then a deliberate, measurable act", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				summary: { status: "ready", summary: "Key points." },
				crawl: { status: "ready" },
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const details = doc.querySelector(".tldr-disclosure");
		assert(details, "ready summary <details> must render");
		expect(details.hasAttribute("open")).toBe(false);
	});

	it("stamps the summary <details> with its tracking URL and loads the summary-toggle beacon script", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				summary: { status: "ready", summary: "Key points." },
				crawl: { status: "ready" },
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const details = doc.querySelector(".tldr-disclosure");
		assert(details, "ready summary <details> must render");
		expect(details.getAttribute("data-summary-toggle-url")).toBe(
			`/queue/${articleId.value}/summary-toggle`,
		);
		expect(html).toContain("/client-dist/summary-toggle.client.js");
	});

	it("hands the tapped kick-off URL to the capture button and the automatic one to the blocked notice", () => {
		const capturePollUrls = {
			manual: `/queue/${articleId.value}/reader?poll=1&captureNotice=1&captureTrigger=manual`,
			automatic: `/queue/${articleId.value}/reader?poll=1&captureNotice=1&captureTrigger=automatic`,
		};
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				summary: { status: "skipped" },
				crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) },
				capturePollUrls,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const notice = doc.querySelector("[data-test-reader-notice]");
		assert(notice, "the blocked notice must render");
		expect({
			manual: notice.querySelector("[data-reader-capture]")?.getAttribute("hx-get"),
			automatic: notice.getAttribute("hx-get"),
		}).toEqual(capturePollUrls);
	});

	it("loads the script that holds a device's capture-failed report until htmx can hear it", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				summary: { status: "ready", summary: "Key points." },
				crawl: { status: "ready" },
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;

		expect(html).toContain('<script src="/client-dist/capture-failed-relay.client.js" defer></script>');
	});

	it("keeps same-host in-article links in the reader tab while leaving external links alone", () => {
		const article = makeArticle();
		const body = articleBody(
			'<a href="https://readplace.com/queue" target="_blank">my queue</a>' +
				'<a href="https://example.com/other" target="_blank">elsewhere</a>',
		);
		const html = Base(ReaderPage(article, { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, appOrigin: "https://readplace.com", content: body, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }), {
			isAuthenticated: true,
			emailVerified: undefined,
			cspNonce: CSP_NONCE,
		}).to("text/html").body;

		const content = new JSDOM(html).window.document.querySelector(
			"[data-test-reader-content]",
		);
		assert(content, "reader content must be rendered");

		const internal = content.querySelector(
			'a[href="https://readplace.com/queue"]',
		);
		const external = content.querySelector(
			'a[href="https://example.com/other"]',
		);
		assert(internal, "internal link must be present");
		assert(external, "external link must be present");
		assert.equal(internal.getAttribute("target"), "_top");
		assert.equal(external.getAttribute("target"), "_blank");
	});

	it("keeps a title carrying markup as text in the exit confirmation", () => {
		const article = makeArticle({
			metadata: {
				title: 'Why <script> & "quotes" break naive templates',
				siteName: siteLabel("example.com"),
				excerpt: "A lovely article.",
				wordCount: 500,
			},
		});
		const html = Base(
			ReaderPage(article, { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
				exitConfirmScopes: [
					EXIT_CONFIRM_SCOPE.articleBody,
					EXIT_CONFIRM_SCOPE.nextReadCard,
				],
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const articleTitle = doc.querySelector("#reader-exit-confirm-lead");
		assert(articleTitle, "the exit confirmation must name the article it is leaving");
		assert.equal(articleTitle.textContent, 'Why <script> & "quotes" break naive templates');
		assert.equal(articleTitle.className, "sr-only");
		assert.equal(articleTitle.querySelector("script"), null);
	});

	it("asks nothing on exit once the article is read, but still loads the script the next swap needs", () => {
		const html = Base(
			ReaderPage(makeArticle({ status: "read" }), { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS,
				content: undefined,
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
				exitConfirmScopes: [
					EXIT_CONFIRM_SCOPE.articleBody,
					EXIT_CONFIRM_SCOPE.nextReadCard,
				],
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		assert.equal(doc.querySelectorAll("[data-test-confirm-popover='exit-confirm']").length, 0);
		expect(html).toContain("/client-dist/reader-exit-confirm.client.js");
	});

	it("loads the reading place script", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: articleBody("<p>Body</p>"), appOrigin: DEFAULT_APP_ORIGIN, backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		assert.equal(doc.querySelectorAll('script[src="/client-dist/reading-place.client.js"][defer]').length, 1);
		assert(READER_PAGE_SCRIPTS.includes(READING_PLACE_SCRIPT), "a readlist opens the reader without loading a page, so it must load the script too");
	});

	it("renders the share dialog's link against the supplied appOrigin, not a hardcoded host", () => {
		const html = Base(
			ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: articleBody("<p>Body</p>"), appOrigin: "https://staging.readplace.com", backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const doc = new JSDOM(html).window.document;

		const copy = doc.querySelector('[data-test-confirm-popover="share"] [data-test-share-copy="reader-view"]');
		assert(copy, "the share dialog must carry its Copy button");
		const copyUrl = new URL(copy.getAttribute("data-share-url") ?? "");
		assert.equal(copyUrl.origin, "https://staging.readplace.com");
		assert.equal(copyUrl.pathname, "/view/example.com/post");

		const facebook = doc.querySelector('[data-test-confirm-popover="share"] [data-test-share-targets="reader-view"] [data-test-share-target="facebook"]');
		assert(facebook, "the share dialog must carry its Facebook target");
		const shared = new URL(new URL(facebook.getAttribute("href") ?? "").searchParams.get("u") ?? "");
		assert.equal(shared.origin, "https://staging.readplace.com");
	});

	it("offers the reader view beside the original only once the reader view has content and its crawl is ready", () => {
		const shareRowsFor = (state: { content: ReturnType<typeof articleBody> | undefined; crawl: ArticleCrawl | undefined }) => {
			const html = Base(
				ReaderPage(makeArticle(), { ...OWNER_READER_OPTIONS, readerSection: TEST_READER_SECTION, enclosure: ABSENT_ENCLOSURE, highlights: NO_HIGHLIGHTS, content: state.content, crawl: state.crawl, appOrigin: "https://readplace.com", backLink: TEST_BACK_LINK, renderActions: WebReader, readlistFiling: NO_QUEUE_FILING, provenance: undefined, now: NOW, currentPath: TEST_CURRENT_PATH, readerPathFor: TEST_READER_PATH, deletion: TEST_DELETION }),
				{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
			).to("text/html").body;
			const doc = new JSDOM(html).window.document;
			return {
				dialog: Array.from(doc.querySelectorAll('[data-test-share-panel="dialog"] [data-test-share-url]'), (field) => field.getAttribute("data-test-share-url")),
				placements: Array.from(doc.querySelectorAll("[data-test-share-panel]"), (panel) => panel.getAttribute("data-test-share-panel")),
				report: doc.querySelector('[data-test-form="report-article"] input[name="article"]')?.getAttribute("value") === "https://readplace.com/view/example.com/post",
			};
		};
		const body = articleBody("<p>Body</p>");

		expect([
			shareRowsFor({ content: body, crawl: { status: "ready" } }),
			shareRowsFor({ content: body, crawl: undefined }),
			shareRowsFor({ content: body, crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" } }),
			shareRowsFor({ content: body, crawl: { status: "failed", outcomeRevision: 1, reason: "blocked" } }),
			shareRowsFor({ content: undefined, crawl: { status: "ready" } }),
		]).toEqual([
			{ dialog: ["reader-view", "original"], placements: ["toolbar", "menu", "dialog"], report: true },
			{ dialog: ["reader-view", "original"], placements: ["toolbar", "menu", "dialog"], report: true },
			{ dialog: ["original"], placements: ["toolbar", "menu", "dialog"], report: true },
			{ dialog: ["original"], placements: ["toolbar", "menu", "dialog"], report: true },
			{ dialog: ["original"], placements: ["toolbar", "menu", "dialog"], report: true },
		]);
	});

	it("renders the create dialog only when the picker offers create, posting the name back to the reader", () => {
		const offered = renderReaderDocument(WebReader, { ...NO_QUEUE_FILING, picker: PICKER });
		const form = offered.querySelector('[data-test-confirm-popover="readlist-create"] [data-test-form="readlist-create"]');
		assert(form, "the create dialog must render its naming form");
		expect(form.closest("[popover]")?.id).toBe("reader-readlist-create");
		expect(form.getAttribute("action")).toBe(PICKER.create.createUrl);
		const fields = Array.from(form.querySelectorAll("input, label"), (field) =>
			field.tagName === "LABEL" ? "label" : `${field.getAttribute("type")}:${field.getAttribute("name")}`,
		);
		expect(fields).toEqual(["hidden:returnTo", "label", "text:label"]);
		expect(form.querySelector('input[name="returnTo"]')?.getAttribute("value")).toBe(PICKER.returnTo);

		const withheld = renderReaderDocument(WebReader, {
			...NO_QUEUE_FILING,
			picker: { ...PICKER, create: undefined },
		});
		expect(withheld.querySelectorAll('[data-test-confirm-popover="readlist-create"]').length).toBe(0);
	});

	it("loads the readlist picker and naming scripts on every reader page, so a reader opened in place can file and create", () => {
		const readlistScriptsOf = (doc: Document) =>
			Array.from(doc.querySelectorAll("script[src]"), (script) => script.getAttribute("src")).filter(
				(src) => src === "/client-dist/readlist-picker.client.js" || src === "/client-dist/readlist.client.js",
			);
		const scriptsFor = {
			withoutPicker: readlistScriptsOf(renderReaderDocument(WebReader, NO_QUEUE_FILING)),
			withoutCreate: readlistScriptsOf(renderReaderDocument(WebReader, { ...NO_QUEUE_FILING, picker: { ...PICKER, create: undefined } })),
			withCreate: readlistScriptsOf(renderReaderDocument(WebReader, { ...NO_QUEUE_FILING, picker: PICKER })),
		};

		const both = ["/client-dist/readlist-picker.client.js", "/client-dist/readlist.client.js"];
		expect(scriptsFor).toEqual({ withoutPicker: both, withoutCreate: both, withCreate: both });
	});

	it("mounts the filing toast in the page's status toast slot", () => {
		const filed = renderReaderDocument(WebReader, {
			...NO_QUEUE_FILING,
			toast: {
				message: "Added to Deep Work",
				undoUrl: "/queue/abc/unassign",
				undoFields: { queue: ["deep-work"], returnTo: "/queue/abc/view" },
			},
		});
		const mount = filed.querySelector("main.reader #status-toast");
		assert(mount, "the reader must carry the status toast mount");
		expect(mount.querySelector("[data-test-toast-message]")?.textContent).toBe("Added to Deep Work");

		const quiet = renderReaderDocument(WebReader).querySelector("main.reader #status-toast");
		assert(quiet, "the reader must carry the status toast mount");
		expect(quiet.innerHTML).toBe("");
	});


	it("lays the article column in the main track, then Next Read, then the rail", () => {
		const doc = renderReaderDocument(WebReader);

		const layout = doc.querySelector("main.reader > .reading-layout");
		assert(layout, "the reader must render its reading layout");
		const main = layout.querySelector(":scope > .reading-layout__main");
		assert(main, "the main track must sit inside the reading layout");
		expect(Array.from(main.children, (child) => child.hasAttribute("data-article-body"))).toEqual([true]);
		expect(
			Array.from(layout.children, (child) => [
				child.classList.contains("reading-layout__main"),
				child.hasAttribute("data-test-reader-related"),
				child.hasAttribute("data-test-reader-rail"),
			]),
		).toEqual([
			[true, false, false],
			[false, true, false],
			[false, false, true],
		]);
		const rail = layout.querySelector(":scope > [data-test-reader-rail]");
		assert(rail, "the rail must sit beside the main track");
		expect(rail.previousElementSibling?.hasAttribute("data-test-reader-related")).toBe(true);
	});

	it.each([
		["web", WebReader],
		["chromeless", ChromelessReader],
	])("ends the %s reader's rail with the Top link, a plain jump to the page top", (_variant, renderActions) => {
		const rail = renderReaderDocument(renderActions).querySelector("[data-test-reader-rail]");
		assert(rail, "the rail must be rendered");

		const top = rail.lastElementChild;
		assert(top, "the rail must hold the Top link");
		expect([top.hasAttribute("data-test-reader-top"), top.getAttribute("href"), top.textContent?.trim()]).toEqual([
			true,
			"#top",
			"Top",
		]);
	});

	it("loads the Top script that reveals the link once the page scrolls past a viewport", () => {
		const doc = renderReaderDocument(WebReader);

		const script = doc.querySelector('script[src="/client-dist/reader-top.client.js"]');
		assert(script, "the reader must load the Top script");
		expect(script.hasAttribute("defer")).toBe(true);
	});

	it("loads the script that keeps the rail's own scroll when the page swaps", () => {
		const doc = renderReaderDocument(WebReader);

		const script = doc.querySelector('script[src="/client-dist/rail-scroll.client.js"]');
		assert(script, "the reader must load the rail scroll script");
		expect(script.hasAttribute("defer")).toBe(true);
	});

	it("loads the table of contents script right after the Top script", () => {
		const doc = renderReaderDocument(WebReader);

		const bundles = Array.from(doc.querySelectorAll('script[src^="/client-dist/"]'), (script) =>
			script.getAttribute("src"),
		);
		const top = bundles.indexOf("/client-dist/reader-top.client.js");
		expect(bundles.slice(top, top + 2)).toEqual([
			"/client-dist/reader-top.client.js",
			"/client-dist/table-of-contents.client.js",
		]);
	});
});

describe("ReaderPage highlight share", () => {
	const HIGHLIGHT = {
		highlightId: HighlightIdSchema.parse("66666666-6666-4666-8666-666666666666"),
		highlightOf: "https://example.com/post",
		exact: "body text",
		prefix: "The ",
		suffix: " here.",
		start: 4,
		end: 13,
		anchoredContentHash: "hash",
		anchorState: "anchored" as const,
		orderKey: 0,
		createdAt: new Date("2026-11-01T00:00:00.000Z"),
		updatedAt: new Date("2026-11-01T00:00:00.000Z"),
		anchorRevision: 0,
	};
	const HIGHLIGHTS: ReaderPageHighlights = {
		rows: [HIGHLIGHT],
		canonicalContentHash: undefined,
		scope: { articleId: "abc", readlist: [], surface: [] },
		openNote: undefined,
		copiedUrl: "/queue/abc/highlights/copied",
	};
	const QUOTE = "“body text”";

	function sharePanelOf(article: SavedArticle): { attributes: Record<string, string>; targets: (string | null)[][] } {
		const html = Base(
			ReaderPage(article, { ...OWNER_READER_OPTIONS,
				readerSection: TEST_READER_SECTION,
				enclosure: ABSENT_ENCLOSURE,
				highlights: HIGHLIGHTS,
				content: articleBody("<p>The body text here.</p>"),
				crawl: { status: "ready" },
				appOrigin: DEFAULT_APP_ORIGIN,
				backLink: TEST_BACK_LINK,
				renderActions: WebReader,
				readlistFiling: NO_QUEUE_FILING,
				provenance: undefined,
				now: NOW,
				currentPath: TEST_CURRENT_PATH,
				readerPathFor: TEST_READER_PATH,
				deletion: TEST_DELETION,
			}),
			{ isAuthenticated: true, emailVerified: undefined, cspNonce: CSP_NONCE },
		).to("text/html").body;
		const panel = new JSDOM(html).window.document.querySelector(`[data-highlight-popover="${HIGHLIGHT.highlightId}"]`);
		assert(panel, "the marked highlight has a panel");
		const button = panel.querySelector("[data-highlight-share]");
		assert(button, "the panel offers Share highlight");
		return {
			attributes: Object.fromEntries(
				Array.from(button.attributes)
					.filter(({ name }) => name.startsWith("data-share-"))
					.map(({ name, value }) => [name, value]),
			),
			targets: Array.from(panel.querySelectorAll("[data-highlight-share-target]"), (target) => [
				target.getAttribute("data-highlight-share-target"),
				target.getAttribute("href"),
				target.getAttribute("data-share-fragment"),
			]),
		};
	}

	const QUOTE_ONLY_TARGETS = [
		["whatsapp", `https://wa.me/?text=${encodeURIComponent(QUOTE)}`, "false"],
		["x", `https://x.com/intent/post?text=${encodeURIComponent(QUOTE)}`, "false"],
		["email", `mailto:?body=${encodeURIComponent(QUOTE)}`, "false"],
	];

	it.each([
		["an email issue", "email://inbox/owner/2026-06-24T09%3A00%3A00.000Z%23%3Cm%40x%3E"],
		["a private upload", "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef"],
	])("shares only the quote of %s, through WhatsApp, X and email", (_case, articleUrl) => {
		expect(sharePanelOf(makeArticle({ url: articleUrl }))).toEqual({
			attributes: { "data-share-text": QUOTE, "data-share-linked": "none", "data-share-fragment": "false" },
			targets: QUOTE_ONLY_TARGETS,
		});
	});

	it("shares a shareable article's quote, title and tagged /view link with the passage's text fragment", () => {
		const view = "http://localhost:3000/view/example.com/post";
		const link = (medium: string) =>
			`${view}?utm_source=highlight-share&utm_medium=${medium}&utm_campaign=reader-internal&utm_content=reader-view#:~:text=body%20text`;

		expect(sharePanelOf(makeArticle())).toEqual({
			attributes: {
				"data-share-text": QUOTE,
				"data-share-title": "Hello World",
				"data-share-url": link("native-share"),
				"data-share-linked": "view",
				"data-share-fragment": "true",
			},
			targets: [
				["whatsapp", `https://wa.me/?text=${encodeURIComponent(`${QUOTE}\nHello World ${link("whatsapp")}`)}`, "true"],
				["facebook", `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link("facebook"))}`, "true"],
				["x", `https://x.com/intent/post?url=${encodeURIComponent(link("x"))}&text=${encodeURIComponent(`${QUOTE}\nHello World`)}`, "true"],
				["email", `mailto:?subject=${encodeURIComponent("Hello World")}&body=${encodeURIComponent(`${QUOTE}\r\n\r\n${link("email")}`)}`, "true"],
				["reddit", `https://www.reddit.com/submit?url=${encodeURIComponent(link("reddit"))}&title=${encodeURIComponent("Hello World")}`, "true"],
			],
		});
	});
});
