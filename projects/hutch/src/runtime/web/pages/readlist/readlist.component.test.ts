import assert from "node:assert/strict";
import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema, DEFAULT_READLIST, type ReadlistRef, type UnreadCheckView } from "@packages/domain/readlist";
import { iconSvg } from "@packages/ui-icons";
import { generateCspNonce } from "@packages/web-shell";
import { JSDOM } from "jsdom";
import type { InstallableClientOnboarding, OnboardingContext } from "../../onboarding/onboarding.types";
import type { ReadlistRailViewModel } from "./readlist-rail";
import { buildArticleDeletion } from "./readlist-card/delete-confirm.component";
import { moveCreatePopoverId, moveDialogPopoverId } from "./readlist-card/move-dialog.component";
import { markStatusConfirmPopoverId } from "./mark-status-confirm.component";
import { READLIST_CREATE_PATH, type ReadlistUrlState } from "./readlist.url";
import type { ReadlistArticleViewModel, ReadlistViewModel } from "./readlist.viewmodel";
import { readlistRenamePopoverId } from "./readlist-rename.component";
import { READLIST_CLIENT_SCRIPT } from "./readlist-name-form.component";
import { OFFLINE_DOWNLOAD_SCRIPT } from "../../shared/offline-reader/offline-download-script";
import { ReadlistPage, type ReadlistPageOptions } from "./readlist.component";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";

const WORK: ReadlistRef = { slug: ReadlistSlugSchema.parse("work"), label: "Work Reading" };
const RAIL: ReadlistRailViewModel = {
	readlists: [DEFAULT_READLIST, WORK],
	activeReadlist: DEFAULT_READLIST,
	newReadlistAction: READLIST_CREATE_PATH,
	limitAlertHref: "/queue?queue_error=limit",
	canCreate: true,
	offer: undefined,
	nonEmptyReadlists: [],
	pinnedReadlists: [],
};
const DEFAULT_FILTERS: ReadlistUrlState = { readlist: DEFAULT_READLIST_SLUG, tab: "queue", page: 1 };

const CONFIRMED_ARTICLE: ReadlistArticleViewModel = {
	id: "abc123",
	title: "Article Title",
	siteName: "example.com",
	excerpt: "An excerpt.",
	excerptSource: "generated",
	url: "https://example.com/article",
	status: "unread",
	readTime: { value: "3", label: "3 min read" },
	saved: { iso: "2025-06-01T12:50:00.000Z", label: "10m ago", mode: "relative" },
	actions: [],
	deletion: buildArticleDeletion({ surface: "queue-card", articleId: "abc123", query: "", acknowledged: false }),
	markStatusConfirm: {
		articleId: "abc123",
		popoverId: markStatusConfirmPopoverId("abc123"),
		url: "/queue/abc123/status",
		status: "read",
		readlists: [{ slug: ReadlistSlugSchema.parse("default"), label: "All" }],
	},
	contentState: "available",
	readerHref: "/queue/abc123/view",
	isStalePending: false,
	kind: undefined,
	kindLabel: undefined,
	processingLabel: "Processing",
	hasOrigin: true,
	crawlEstimate: undefined,
};

const PLAIN_ARTICLE: ReadlistArticleViewModel = {
	id: "def456",
	title: "Plain Article",
	siteName: "example.org",
	excerpt: "Another excerpt.",
	excerptSource: "generated",
	url: "https://example.org/plain",
	status: "unread",
	readTime: undefined,
	saved: { iso: "2025-06-01T12:50:00.000Z", label: "10m ago", mode: "relative" },
	actions: [],
	deletion: buildArticleDeletion({ surface: "queue-card", articleId: "def456", query: "", acknowledged: true }),
	contentState: "available",
	readerHref: "/queue/def456/view",
	isStalePending: false,
	kind: undefined,
	kindLabel: undefined,
	processingLabel: "Processing",
	hasOrigin: true,
	crawlEstimate: undefined,
};

function baseViewModel(overrides: Partial<ReadlistViewModel> = {}): ReadlistViewModel {
	return {
		articles: [],
		filters: DEFAULT_FILTERS,
		isEmpty: true,
		currentPage: 1,
		countsUrl: "/queue/counts",
		paginationUrls: {},
		subscriptionBanner: { state: "none" },
		paidFeaturesLocked: false,
		...overrides,
	};
}

function pageOptions(overrides: Partial<ReadlistPageOptions> = {}): ReadlistPageOptions {
	return {
		cspNonce: generateCspNonce(),
		deviceClass: "desktop",
		keepOffer: { shown: false, reason: "not-trial" },
		readlistHoldsArticles: false,
		libraryHoldsArticles: true,
		tabHoldsRows: false,
		rail: RAIL,
		saveTip: { state: "due", html: "" },
		onboarding: {
			context: { hasInstallableClient: false },
			dismissed: false,
			completedBefore: false,
			completionUnearned: false,
		},
		purpose: undefined,
		unreadCheck: undefined,
		query: {},
		minutesHtml: "",
		generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		textSize: undefined,
		...overrides,
	};
}

function installableClient(
	overrides: Partial<Omit<InstallableClientOnboarding, "hasInstallableClient">>,
): InstallableClientOnboarding {
	return {
		hasInstallableClient: true,
		installed: false,
		savedArticle: false,
		savedCount: 0,
		platform: "chrome",
		inboxArticleQueued: false,
		emailStepMarkedDone: false,
		paidFeatures: true,
		...overrides,
	};
}

function onboardingWith(context: OnboardingContext): ReadlistPageOptions["onboarding"] {
	return { context, dismissed: false, completedBefore: false, completionUnearned: false };
}

function buildPage(
	vmOverrides: Partial<ReadlistViewModel> = {},
	optOverrides: Partial<ReadlistPageOptions> = {},
) {
	return ReadlistPage(baseViewModel(vmOverrides), pageOptions(optOverrides));
}

describe("readlist menu styles", () => {
	it("ships the shared panel and row styles with the readlist page", () => {
		const styles = buildPage().styles;
		expect(styles).toContain(".menu__panel {");
		expect(styles).toContain(".menu__item {");
	});

	it("ships the shared readlist row styles with the readlist page", () => {
		const styles = buildPage().styles;
		expect(styles).toContain(".readlist-row {");
		expect(styles).toContain(".readlist-row--selected {");
	});
});

function pageDoc(
	vmOverrides: Partial<ReadlistViewModel> = {},
	optOverrides: Partial<ReadlistPageOptions> = {},
): Document {
	return new JSDOM(buildPage(vmOverrides, optOverrides).content.html).window.document;
}

function readlistPopovers(doc: Document): (string | null)[] {
	return Array.from(
		doc.querySelectorAll(
			'[data-test-confirm-popover="readlist-rename"], [data-test-confirm-popover="readlist-create"], [data-test-confirm-popover="readlist-delete"]',
		),
		(popover) => popover.getAttribute("data-test-confirm-popover"),
	);
}

function saveInput(doc: Document): HTMLInputElement {
	const input = doc.querySelector<HTMLInputElement>('[data-test-form="save-article"] input[name="url"]');
	assert(input, "the save input must always render");
	return input;
}

function emptyActionSubmission(action: Element): { method: string | null; url: URL } {
	const form = action.closest("form");
	assert(form, "an empty-state action must submit a form");
	const url = new URL(form.getAttribute("action") ?? "", "https://internal.invalid");
	for (const field of form.querySelectorAll('input[type="hidden"]')) {
		url.searchParams.append(field.getAttribute("name") ?? "", field.getAttribute("value") ?? "");
	}
	return { method: form.getAttribute("method"), url };
}

function emptyActionKeys(doc: Document): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-empty-action]"), (action) =>
		action.getAttribute("data-test-empty-action"),
	);
}

function olderSavesActionKeys(doc: Document): (string | null)[] {
	return Array.from(doc.querySelectorAll(".readlist__older-saves [data-test-action]"), (action) =>
		action.getAttribute("data-test-action"),
	);
}

function tabKeys(doc: Document): (string | null)[] {
	return Array.from(doc.querySelectorAll("[data-test-filter]"), (tab) =>
		tab.getAttribute("data-test-filter"),
	);
}

function offlineDownload(doc: Document): HTMLElement {
	const control = doc.querySelector<HTMLElement>("[data-test-offline-download]");
	assert(control, "the unread download control must always render");
	return control;
}

function urlParams(href: string | null): URLSearchParams {
	return new URL(href ?? "", "https://internal.invalid").searchParams;
}

describe("ReadlistPage", () => {
	it("points the tab strip's request indicator at the strip, the pressed tab and the listing", () => {
		const doc = pageDoc();

		const tabs = doc.querySelector("[data-test-filters]");
		assert(tabs, "the design page must render its tab strip");
		expect(tabs.getAttribute("hx-indicator")).toBe(
			"closest .underline-tabs, closest .underline-tabs__tab, .readlist-listing",
		);
	});

	it("marks the page as the design variant of the readlist", () => {
		const body = buildPage();

		expect(body.bodyClass).toBe("page-readlist");
	});

	it("shows the alert for a query the alert catalogue recognises", () => {
		const doc = pageDoc({}, { query: { queue_error: "limit" } });

		const alert = doc.querySelector('[data-test-alert="readlist"]');
		assert(alert, "the alert region must always render");
		expect(alert.classList.contains("alert--visible")).toBe(true);
		expect(alert.getAttribute("data-test-alert-variant")).toBe("error");
		expect(alert.getAttribute("role")).toBe("alert");
		expect(alert.querySelector("[data-test-alert-title]")?.textContent).toBe("Readlist limit reached");
	});

	it("hides the alert when the query carries no recognised error", () => {
		const doc = pageDoc({}, { query: {} });

		const alert = doc.querySelector('[data-test-alert="readlist"]');
		assert(alert, "the alert region must always render");
		expect(alert.classList.contains("alert--hidden")).toBe(true);
	});

	it.each([
		["To read", "queue", "?from=queue"],
		["Read", "done", "?from=done"],
	] as const)("shows a set purpose above the tabs on %s, with an edit dialog that saves back to it", (_tab, tab, from) => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug, tab } },
			{ purpose: "Papers for the team offsite" },
		);

		const card = doc.querySelector('[data-test-action="readlist-purpose-edit"]');
		assert(card, "a set purpose must render the Purpose card");
		expect(card.nextElementSibling?.classList.contains("readlist__tabs-bar")).toBe(true);
		expect(card.getAttribute("popovertarget")).toBe("readlist-preferences-wizard");
		expect(card.querySelector("[data-test-readlist-purpose-text]")?.textContent).toBe("Papers for the team offsite");
		const action = doc.querySelector("#readlist-preferences-wizard [data-test-wizard]")?.getAttribute("action");
		assert(action, "the edit dialog must post the purpose");
		const url = new URL(action, "https://internal.invalid");
		expect(`${url.pathname}?from=${url.searchParams.get("from")}`).toBe(`/queue/queues/${WORK.slug}/preferences${from}`);
	});

	it("shows no Purpose card and no edit dialog on a readlist without a purpose", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } });

		expect(doc.querySelectorAll("[data-test-readlist-purpose], #readlist-preferences-wizard")).toHaveLength(0);
	});

	it("shows a free-plan reader the full purpose, with no edit dialog", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug }, paidFeaturesLocked: true },
			{ purpose: "Papers for the team offsite" },
		);

		expect(doc.querySelector("[data-test-readlist-purpose-text]")?.textContent).toBe("Papers for the team offsite");
		expect(doc.querySelectorAll('[data-test-action="readlist-purpose-edit"], #readlist-preferences-wizard')).toHaveLength(0);
	});

	it("ships the Purpose card and its dialog's styles", () => {
		const styles = buildPage().styles;

		expect(styles).toContain(".readlist-purpose");
		expect(styles).toContain(".wizard__title");
	});

	it("leaves Add link and its dialog out of a custom readlist and keeps them on All", () => {
		const onWork = pageDoc({ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } });
		const onAll = pageDoc();

		expect(onWork.querySelectorAll('[data-test-action="add-link"]')).toHaveLength(0);
		expect(onWork.querySelectorAll("#add-link")).toHaveLength(0);
		expect(onAll.querySelectorAll('.readlist__tabs-bar [data-test-action="add-link"]')).toHaveLength(1);
		const form = onAll.querySelector('#add-link [data-test-form="save-article"]');
		assert(form, "the Add link dialog must submit through a form");
		const action = form.getAttribute("action");
		assert(action, "the save form must have a destination");
		expect(new URL(action, "https://internal.invalid").pathname).toBe("/queue/save");
	});

	it("points every filter tab at its own listing", () => {
		const doc = pageDoc();

		const unread = doc.querySelector('[data-test-filter="unread"]');
		const read = doc.querySelector('[data-test-filter="read"]');
		assert(unread, "the To Read tab must render");
		assert(read, "the Read tab must render");
		expect(urlParams(unread.getAttribute("href")).get("tab")).toBe(null);
		expect(urlParams(read.getAttribute("href")).get("tab")).toBe("done");
	});

	it("labels the filter tabs without a count", () => {
		const doc = pageDoc();

		const labels = Array.from(doc.querySelectorAll("[data-test-filter] .underline-tabs__label"), (label) =>
			label.textContent,
		);
		expect(labels).toEqual(["To Read", "Read"]);
	});

	it("sorts oldest first once the reader has reordered ascending", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, order: "asc" } });

		const sort = doc.querySelector("[data-test-sort]");
		assert(sort, "the sort control must render");
		expect(sort.textContent?.trim()).toBe("Oldest first");
	});

	it("leaves the save input enabled for a free-plan reader, since saving is a core write", () => {
		const doc = pageDoc({ paidFeaturesLocked: true });

		expect(saveInput(doc).disabled).toBe(false);
	});

	it("points the counts loader at the counts route", () => {
		const doc = pageDoc({ countsUrl: "/queue/counts?tab=done" });

		const span = doc.getElementById("readlist-counts");
		assert(span, "the counts loader span must render");
		expect(span.getAttribute("hx-get")).toBe("/queue/counts?tab=done");
	});

	it("shows the exact saved count only on the first page with nothing more to load", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false, currentPage: 1, paginationUrls: {} });

		const label = doc.querySelector("#readlist-count");
		assert(label, "the count label must render");
		expect(label.textContent).toBe("1 Saved Article");
		const number = label.querySelector("[data-test-listing-count-number]");
		assert(number, "the count number span must render");
		expect(number.getAttribute("class")).toBe(
			"readlist__count-value readlist__count-value--known",
		);
	});

	it("keeps the saved noun on the Read tab", () => {
		const doc = pageDoc({
			filters: { ...DEFAULT_FILTERS, tab: "done" },
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 1,
			paginationUrls: {},
		});

		const label = doc.querySelector("#readlist-count");
		assert(label, "the count label must render");
		expect(label.textContent).toBe("1 Saved Article");
	});

	it("leaves the number pending once a next page exists, since the total isn't known yet", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 1,
			paginationUrls: { next: "/queue?page=2" },
		});

		const number = doc.querySelector("#readlist-count [data-test-listing-count-number]");
		const noun = doc.querySelector("#readlist-count [data-test-listing-count-noun]");
		assert(number, "the count number span must render");
		assert(noun, "the count noun span must render");
		expect(number.textContent).toBe("");
		expect(number.getAttribute("class")).toBe(
			"readlist__count-value readlist__count-value--pending",
		);
		expect(noun.textContent).toBe("Saved Articles");
	});

	it("leaves the number pending once the reader has paged forward", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 2,
			paginationUrls: { prev: "/queue" },
		});

		const number = doc.querySelector("#readlist-count [data-test-listing-count-number]");
		assert(number, "the count number span must render");
		expect(number.getAttribute("class")).toBe(
			"readlist__count-value readlist__count-value--pending",
		);
	});

	it.each([
		{
			device: "a device with no installable client",
			context: { hasInstallableClient: false } as const,
			text: "Save your first article with the Upload button, or set up one-tap saving from your browser, phone, or AI assistant.",
			label: "Set up one-tap saving",
			client: null,
		},
		{
			device: "Chrome",
			context: installableClient({ platform: "chrome" }),
			text: "Save your first article with the Upload button, or use the Readplace browser extension to save it in one click.",
			label: "Install Chrome extension",
			client: "chrome",
		},
		{
			device: "Firefox",
			context: installableClient({ platform: "firefox" }),
			text: "Save your first article with the Upload button, or use the Readplace browser extension to save it in one click.",
			label: "Install Firefox extension",
			client: "firefox",
		},
		{
			device: "iPhone",
			context: installableClient({ platform: "iphone" }),
			text: "Save your first article with the Upload button, or use the Readplace iPhone app to save it from the share sheet.",
			label: "Install iPhone app",
			client: "iphone",
		},
	])("invites installing the client for $device when nothing has ever been saved to the default readlist", ({ context, text, label, client }) => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: DEFAULT_READLIST_SLUG } },
			{ readlistHoldsArticles: false, onboarding: onboardingWith(context) },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("Nothing saved yet");
		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(text);
		expect(emptyActionKeys(doc)).toEqual(["install"]);
		const install = doc.querySelector('[data-test-empty-action="install"]');
		assert(install, "the install CTA must be offered");
		expect(install.textContent).toBe(label);
		const { method, url: href } = emptyActionSubmission(install);
		expect(method).toBe("GET");
		expect(href.pathname).toBe("/install");
		expect(href.searchParams.get("client")).toBe(client);
		expect(href.searchParams.get("utm_source")).toBe("queue-empty");
		expect(href.searchParams.get("utm_medium")).toBe("internal");
		expect(href.searchParams.get("utm_content")).toBe("install");
	});

	it("offers no install to a reader who already has the extension when nothing has ever been saved", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: DEFAULT_READLIST_SLUG } },
			{
				readlistHoldsArticles: false,
				onboarding: onboardingWith(installableClient({ platform: "chrome", installed: true })),
			},
		);

		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(
			"Save your first article with the Upload button, or use the Readplace browser extension to save it in one click.",
		);
		expect(emptyActionKeys(doc)).toEqual([]);
	});

	it("offers Add older saves from All as a neutral button on a Hand Picked page that lists articles", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: HAND_PICKED_SCOPE }, articles: [PLAIN_ARTICLE], isEmpty: false },
			{ readlistHoldsArticles: true },
		);

		const button = doc.querySelector('[data-test-action="add-older-saves"]');
		assert(button, "the Add older saves button must be offered");
		expect(button.className).toBe("btn btn--neutral");
		expect(button.textContent).toBe("Add older saves from All");
		const href = new URL(button.getAttribute("href") ?? "", "https://readplace.com");
		expect(href.pathname).toBe("/queue");
		expect(href.searchParams.get("utm_source")).toBe("queue-heading");
		expect(href.searchParams.get("utm_content")).toBe("add-older-saves");
		expect(olderSavesActionKeys(doc)).toEqual(["add-older-saves"]);
	});

	it("offers no Add older saves button outside Hand Picked", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false }, { readlistHoldsArticles: true });

		expect(olderSavesActionKeys(doc)).toEqual([]);
	});

	it("tells a reader whose Hand Picked is empty how articles get added, with Browse All as the only control", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, readlist: HAND_PICKED_SCOPE } }, { readlistHoldsArticles: false, libraryHoldsArticles: true });

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("No hand-picked articles here yet");
		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(
			"Saves from the web, browser extensions and mobile apps appear here. You can also add articles from All.",
		);
		expect(emptyActionKeys(doc)).toEqual(["browse-all"]);
		expect(olderSavesActionKeys(doc)).toEqual([]);
	});

	it("shows Nothing saved yet with the install action on Hand Picked when the library is empty", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: HAND_PICKED_SCOPE } },
			{ readlistHoldsArticles: false, libraryHoldsArticles: false, onboarding: onboardingWith(installableClient({ platform: "chrome" })) },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("Nothing saved yet");
		expect(emptyActionKeys(doc)).toEqual(["install"]);
	});

	it("shows No finished articles yet with no action on Hand Picked's Done tab when Hand Picked holds unread articles", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: HAND_PICKED_SCOPE, tab: "done" } },
			{ readlistHoldsArticles: true, libraryHoldsArticles: true },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("No finished articles yet");
		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(
			"Once you finish an article and mark it as read, you'll find it here.",
		);
		expect(emptyActionKeys(doc)).toEqual([]);
	});

	it("tells a reader with an empty custom readlist to add an article from All, and offers its preferences as Beta", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } }, { readlistHoldsArticles: false });

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe(
			"No articles in this readlist yet",
		);
		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(
			"Choose an article from All and add it here to start organising this readlist. Set its preferences so links from the emails and newsletters you choose come here automatically when you import them in bulk.",
		);
		expect(emptyActionKeys(doc)).toEqual(["preferences"]);
		const action = doc.querySelector('[data-test-empty-action="preferences"]');
		assert(action, "the readlist preferences CTA must be offered");
		expect(action.querySelector("[data-test-empty-action-beta]")?.textContent).toBe("Beta");
		const submission = emptyActionSubmission(action);
		expect([
			submission.method,
			submission.url.pathname,
			submission.url.searchParams.get("utm_source"),
			submission.url.searchParams.get("utm_content"),
			submission.url.hash,
		]).toEqual(["GET", "/queue/queues/work/preferences", "queue-empty", "preferences", "#readlist-smart"]);
	});

	it("sends an empty readlist with a purpose to its preferences, with no jump to the Smart section", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } },
			{ readlistHoldsArticles: false, purpose: "Papers for the team offsite" },
		);

		const action = doc.querySelector('[data-test-empty-action="preferences"]');
		assert(action, "the readlist preferences CTA must be offered");
		const submission = emptyActionSubmission(action);
		expect([submission.url.pathname, submission.url.hash]).toEqual(["/queue/queues/work/preferences", ""]);
	});

	describe("an empty Smart Readlist", () => {
		const RESET = new Date("2026-12-26T00:00:00.000Z");
		const NUMBERS = { total: 40, leftOut: 0, checked: 40, added: 0, unchecked: 0 };
		const FILLS = "New saves that match this readlist’s purpose are added here.";
		const OFFER =
			"New saves that match this readlist’s purpose are added here. You can also check the unread articles you already saved, up to 1,000 a day.";
		const RUNNING = "Readplace is checking your unread articles. The ones that match are added to this readlist.";

		function smartDoc(unreadCheck: UnreadCheckView): Document {
			return pageDoc(
				{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } },
				{ readlistHoldsArticles: false, purpose: "Papers for the team offsite", unreadCheck },
			);
		}

		function emptyCopy(doc: Document) {
			return {
				title: doc.querySelector(".readlist-empty__title")?.textContent,
				text: doc.querySelector(".readlist-empty__text")?.textContent,
				keys: emptyActionKeys(doc),
			};
		}

		function onlyAction(doc: Document) {
			const action = doc.querySelector("[data-test-empty-action]");
			assert(action, "an empty Smart Readlist must offer one action");
			const { method, url } = emptyActionSubmission(action);
			return {
				label: action.textContent?.trim(),
				method,
				path: url.pathname,
				hash: url.hash,
				source: url.searchParams.get("utm_source"),
				content: url.searchParams.get("utm_content"),
			};
		}

		it.each<{ state: string; view: UnreadCheckView }>([
			{ state: "ready", view: { kind: "ready" } },
			{ state: "stopped", view: { kind: "stopped", ...NUMBERS } },
			{ state: "limit, once the next day has begun", view: { kind: "limit", ...NUMBERS } },
		])("offers to check unread articles on an empty Smart Readlist: $state", ({ view }) => {
			const doc = smartDoc(view);

			expect(emptyCopy(doc)).toEqual({ title: "No articles in this readlist yet", text: OFFER, keys: ["check-unread"] });
			expect(onlyAction(doc)).toEqual({
				label: "Check unread articles",
				method: "POST",
				path: "/queue/queues/work/preferences/smart/unread",
				hash: "",
				source: "queue-empty",
				content: "smart-check-unread",
			});
			expect(doc.querySelectorAll(".readlist-empty input")).toHaveLength(0);
		});

		it("links to the progress while the check runs", () => {
			const doc = smartDoc({ kind: "running", ...NUMBERS });

			expect(emptyCopy(doc)).toEqual({ title: "No articles in this readlist yet", text: RUNNING, keys: ["see-progress"] });
			expect(onlyAction(doc)).toEqual({
				label: "See progress",
				method: "GET",
				path: "/queue/queues/work/preferences",
				hash: "#readlist-smart-unread",
				source: "queue-empty",
				content: "smart-check-progress",
			});
		});

		it.each<{ state: string; view: UnreadCheckView }>([
			{ state: "done", view: { kind: "done", ...NUMBERS } },
			{ state: "busy", view: { kind: "busy" } },
			{ state: "limit", view: { kind: "limit", ...NUMBERS, limitResetsAt: RESET } },
			{ state: "ready with the limit used", view: { kind: "ready", limitResetsAt: RESET } },
			{ state: "stopped with the limit used", view: { kind: "stopped", ...NUMBERS, limitResetsAt: RESET } },
		])("says only how it fills when a press would start nothing: $state", ({ view }) => {
			const doc = smartDoc(view);

			expect(emptyCopy(doc)).toEqual({ title: "No articles in this readlist yet", text: FILLS, keys: ["preferences"] });
			expect(doc.querySelector("[data-test-empty-action-beta]")?.textContent).toBe("Beta");
			expect(onlyAction(doc)).toMatchObject({
				method: "GET",
				path: "/queue/queues/work/preferences",
				hash: "",
				source: "queue-empty",
				content: "preferences",
			});
		});
	});

	it("marks no other empty-state action as Beta", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, tab: "done" } }, { readlistHoldsArticles: true });

		expect(emptyActionKeys(doc)).toEqual([]);
		expect(doc.querySelector("[data-test-empty-action-beta]")).toBeNull();
	});

	it("offers no action to a reader who is caught up on To Read", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, tab: "queue" } }, { readlistHoldsArticles: true });

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("You're all caught up");
		expect(emptyActionKeys(doc)).toEqual([]);
	});

	it("offers no action to a reader with nothing read yet", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, tab: "done" } }, { readlistHoldsArticles: true });

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("No finished articles yet");
		expect(emptyActionKeys(doc)).toEqual([]);
	});

	it("offers no action to a caught-up reader of a custom readlist", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug, tab: "queue" } },
			{ readlistHoldsArticles: true },
		);

		expect(emptyActionKeys(doc)).toEqual([]);
	});

	it.each([
		{
			active: "a search",
			discovery: { q: "focus", time: [], saved: [] },
			text: "Nothing in To Read matches your search.",
			named: [],
			label: "Clear search",
		},
		{
			active: "filters",
			discovery: { time: ["5-10" as const], saved: ["month" as const] },
			text: "Nothing in To Read matches your filters: 5–10 min, This month. Your filters stay on as you browse until you clear them.",
			named: ["5–10 min", "This month"],
			label: "Clear all",
		},
		{
			active: "a search and filters",
			discovery: { q: "focus", time: ["5-10" as const], saved: [] },
			text: "Nothing in To Read matches your search and filters: 5–10 min. Your filters stay on as you browse until you clear them.",
			named: ["5–10 min"],
			label: "Clear all",
		},
	])("tells a reader whose tab holds rows that nothing matches $active, naming the filters and offering one clear action", ({ discovery, text, named, label }) => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, discovery } },
			{ readlistHoldsArticles: true, tabHoldsRows: true },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("No matching articles");
		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe(text);
		expect(Array.from(doc.querySelectorAll(".readlist-empty__filter"), (name) => name.textContent)).toEqual(named);
		expect(emptyActionKeys(doc)).toEqual(named.length ? [] : ["clear-discovery"]);
		const action = doc.querySelector(named.length ? '#readlist-applied button' : '[data-test-empty-action="clear-discovery"]');
		assert(action, "the clear action must be offered");
		expect(action.textContent).toBe(label);
	});

	it("names the Read tab when nothing read matches", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, tab: "done", discovery: { q: "focus", time: [], saved: [] } } },
			{ readlistHoldsArticles: true, tabHoldsRows: true },
		);

		expect(doc.querySelector(".readlist-empty__text")?.textContent).toBe("Nothing in Read matches your search.");
	});

	it("posts the clear action to the filters route for the same readlist, tab and order while retaining the search", () => {
		const doc = pageDoc(
			{
				filters: {
					readlist: WORK.slug,
					tab: "done",
					order: "asc",
					page: 1,
					discovery: { q: "focus", time: ["5-10"], saved: [] },
				},
			},
			{ readlistHoldsArticles: true, tabHoldsRows: true },
		);

		const action = doc.querySelector('#readlist-applied button');
		assert(action, "the clear action must be offered");
		const { method, url } = emptyActionSubmission(action);
		expect([method, url.pathname]).toEqual(["POST", "/queue/filters"]);
		expect([...url.searchParams]).toEqual([
			["queue", WORK.slug],
			["tab", "done"],
			["order", "asc"],
			["q", "focus"],
			["utm_source", "queue-filter-drawer"],
			["utm_medium", "internal"],
			["utm_content", "clear-all"],
		]);
	});

	it("keeps the caught-up reason while a search runs over a tab that holds nothing", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, discovery: { q: "focus", time: [], saved: [] } } },
			{ readlistHoldsArticles: true, tabHoldsRows: false },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("You're all caught up");
	});

	it("keeps the empty-readlist reason ahead of a search that matches nothing", () => {
		const doc = pageDoc(
			{ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug, discovery: { q: "focus", time: [], saved: [] } } },
			{ readlistHoldsArticles: false, tabHoldsRows: true },
		);

		expect(doc.querySelector(".readlist-empty__title")?.textContent).toBe("No articles in this readlist yet");
	});

	it("keeps the reader's search and filters on the sort link", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			filters: { ...DEFAULT_FILTERS, discovery: { q: "focus", time: ["5-10"], saved: [] } },
		});

		const sort = doc.querySelector("[data-test-sort]");
		assert(sort, "the sort control must render");
		const params = urlParams(sort.getAttribute("href"));
		expect([params.get("order"), params.get("q"), params.getAll("time")]).toEqual(["asc", "focus", ["5-10"]]);
	});

	it("leaves the search and filters off the save action and the unread download", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			filters: { ...DEFAULT_FILTERS, discovery: { q: "focus", time: ["5-10"], saved: [] } },
		});

		const form = doc.querySelector('[data-test-form="save-article"]');
		assert(form, "the save form must render");
		expect([...urlParams(form.getAttribute("action")).keys()]).toEqual(["utm_source", "utm_medium", "utm_content"]);
		expect([...urlParams(offlineDownload(doc).getAttribute("data-offline-download")).keys()]).toEqual([
			"queue",
			"utm_source",
			"utm_medium",
			"utm_content",
		]);
	});

	it("leads the results with the search row and closes main with the filter drawer", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false }, { tabHoldsRows: true });

		const results = doc.querySelector(".readlist__results");
		assert(results, "the results group must render");
		expect(results.firstElementChild?.hasAttribute("data-test-discovery")).toBe(true);
		const drawer = doc.querySelector("[data-test-discovery-drawer]");
		assert(drawer, "the filter drawer must render inside main");
		expect(drawer.closest("main")).toBe(doc.querySelector("main"));
		expect(drawer.classList.contains("popover--scrimmed")).toBe(true);
	});

	it("ships the search row and drawer styles with the readlist page", () => {
		const styles = buildPage().styles;

		expect(styles).toContain(".readlist-discovery--visible {");
		expect(styles).toContain(".readlist-filters:popover-open {");
	});

	it("hides the list header on an empty list", () => {
		const doc = pageDoc({ isEmpty: true });

		const header = doc.querySelector(".readlist-listing__header");
		assert(header, "the list header must always render");
		expect(header.classList.contains("readlist-listing__header--hidden")).toBe(true);
	});

	it("shows the list header on a list that holds articles", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false });

		const header = doc.querySelector(".readlist-listing__header");
		assert(header, "the list header must always render");
		expect(header.classList.contains("readlist-listing__header--visible")).toBe(true);
	});

	it("offers the Preferences tab on a custom readlist", () => {
		const doc = pageDoc({ filters: { ...DEFAULT_FILTERS, readlist: WORK.slug } });

		expect(tabKeys(doc)).toEqual(["unread", "read", "preferences"]);
		const preferences = doc.querySelector('[data-test-filter="preferences"]');
		assert(preferences, "the Preferences tab must render on a custom readlist");
		const href = new URL(preferences.getAttribute("href") ?? "", "https://internal.invalid");
		expect(href.pathname).toBe(`/queue/queues/${WORK.slug}/preferences`);
	});

	it("keeps the Preferences tab off the readlist every save lands in", () => {
		const doc = pageDoc({});

		expect(tabKeys(doc)).toEqual(["unread", "read"]);
	});

	it("enables pagination controls when both directions exist", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 2,
			paginationUrls: { prev: "/queue?page=1", next: "/queue?page=3" },
		});

		const prev = doc.querySelector("[data-test-pagination-prev]");
		const next = doc.querySelector("[data-test-pagination-next]");
		assert(prev, "the previous-page control must render");
		assert(next, "the next-page control must render");
		expect(prev.classList.contains("pagination__link--enabled")).toBe(true);
		expect(next.classList.contains("pagination__link--enabled")).toBe(true);
		expect(urlParams(prev.getAttribute("href")).get("utm_content")).toBe("prev");
		expect(urlParams(next.getAttribute("href")).get("utm_content")).toBe("next");
	});

	it("renders the pagination controls as inert, unfocusable text when there is only one page", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false, paginationUrls: {} });

		const prev = doc.querySelector("[data-test-pagination-prev]");
		const next = doc.querySelector("[data-test-pagination-next]");
		assert(prev, "the previous-page control must render");
		assert(next, "the next-page control must render");
		expect(prev.tagName.toLowerCase()).toBe("span");
		expect(next.tagName.toLowerCase()).toBe("span");
		expect(prev.classList.contains("pagination__link--disabled")).toBe(true);
		expect(next.classList.contains("pagination__link--disabled")).toBe(true);
		expect(prev.getAttribute("aria-disabled")).toBe("true");
		expect(next.getAttribute("aria-disabled")).toBe("true");
	});

	it("leads Previous with the left chevron and trails Next with the right chevron", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 2,
			paginationUrls: { prev: "/queue?page=1", next: "/queue?page=3" },
		});

		const prev = doc.querySelector("[data-test-pagination-prev]");
		const next = doc.querySelector("[data-test-pagination-next]");
		assert(prev, "the previous-page control must render");
		assert(next, "the next-page control must render");
		const leftChevron = new JSDOM(iconSvg("chevron-left")).window.document.querySelector("svg");
		const rightChevron = new JSDOM(iconSvg("chevron-right")).window.document.querySelector("svg");
		assert(leftChevron, "the left chevron must be an svg drawing");
		assert(rightChevron, "the right chevron must be an svg drawing");
		expect(prev.firstElementChild?.tagName.toLowerCase()).toBe("svg");
		expect(prev.firstElementChild?.innerHTML).toBe(leftChevron.innerHTML);
		expect(next.lastElementChild?.tagName.toLowerCase()).toBe("svg");
		expect(next.lastElementChild?.innerHTML).toBe(rightChevron.innerHTML);
	});

	it("names the enabled pagination links by their relation, so a client can follow the next page", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 2,
			paginationUrls: { prev: "/queue?page=1", next: "/queue?page=3" },
		});

		const prev = doc.querySelector("[data-test-pagination-prev]");
		const next = doc.querySelector("[data-test-pagination-next]");
		assert(prev, "the previous-page control must render");
		assert(next, "the next-page control must render");
		expect(prev.getAttribute("rel")).toBe("prev");
		expect(next.getAttribute("rel")).toBe("next");
	});

	it("offers the unread download beside the sort control", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false });

		const control = offlineDownload(doc);
		expect(control.classList.contains("readlist-listing__offline--offered")).toBe(true);
		expect(control.previousElementSibling?.hasAttribute("data-test-sort")).toBe(true);
		const start = control.querySelector("[data-test-offline-download-start]");
		assert(start, "the control must hold its start button");
		expect(start.tagName.toLowerCase()).toBe("button");
		expect(start.getAttribute("type")).toBe("button");
		expect(Array.from(start.classList)).toEqual(["btn", "btn--neutral", "btn--s"]);
		const progress = control.querySelector("[data-test-offline-download-progress]");
		assert(progress, "the control must hold its progress bar");
		expect(progress.tagName.toLowerCase()).toBe("progress");
		const status = control.querySelector("[data-test-offline-download-status]");
		assert(status, "the control must hold its status line");
		expect(status.getAttribute("aria-live")).toBe("polite");
	});

	it("points the unread download at the first page of the unread listing, in its current order and readlist, tracked as its own click", () => {
		const doc = pageDoc({
			articles: [PLAIN_ARTICLE],
			isEmpty: false,
			currentPage: 3,
			filters: { readlist: WORK.slug, tab: "queue", order: "asc", page: 3 },
		});

		const href = offlineDownload(doc).getAttribute("data-offline-download");
		const url = new URL(href ?? "", "https://internal.invalid");
		expect(url.pathname).toBe("/queue");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			queue: WORK.slug,
			order: "asc",
			utm_source: "queue-listing",
			utm_medium: "internal",
			utm_content: "download-offline",
		});
	});

	it("withholds the unread download on the Read tab", () => {
		const doc = pageDoc({ articles: [PLAIN_ARTICLE], isEmpty: false, filters: { ...DEFAULT_FILTERS, tab: "done" } });

		expect(offlineDownload(doc).classList.contains("readlist-listing__offline--withheld")).toBe(true);
	});

	it("withholds the unread download when there is nothing unread to download", () => {
		const doc = pageDoc({ isEmpty: true });

		expect(offlineDownload(doc).classList.contains("readlist-listing__offline--withheld")).toBe(true);
	});

	it("hides the pager on an empty list", () => {
		const doc = pageDoc({ isEmpty: true });

		const pager = doc.querySelector("[data-test-pagination]");
		assert(pager, "the pager must always render");
		expect(pager.classList.contains("pagination--hidden")).toBe(true);
	});

	it("illustrates the article delete confirmation and the readlist delete confirmation with the trash can", () => {
		const doc = pageDoc({ articles: [CONFIRMED_ARTICLE], isEmpty: false });

		const articleConfirm = doc.querySelector('[data-test-confirm-popover="delete"]');
		const readlistConfirm = doc.querySelector('[data-test-confirm-popover="readlist-delete"]');
		assert(articleConfirm, "the article delete confirmation must render");
		assert(readlistConfirm, "the readlist delete confirmation must render");
		expect(articleConfirm.classList.contains("confirm-popover--illustrated")).toBe(true);
		expect(readlistConfirm.classList.contains("confirm-popover--illustrated")).toBe(true);
		expect(articleConfirm.querySelectorAll('.confirm-popover__illustration [data-test-illustration="trash-can"]')).toHaveLength(1);
		expect(readlistConfirm.querySelectorAll('.confirm-popover__illustration [data-test-illustration="trash-can"]')).toHaveLength(1);
	});

	it("asks where the articles go only for the readlists the rail says hold some", () => {
		const finance: ReadlistRef = { slug: ReadlistSlugSchema.parse("finance"), label: "Finance" };
		const doc = pageDoc(
			{},
			{ rail: { ...RAIL, readlists: [DEFAULT_READLIST, WORK, finance], nonEmptyReadlists: [WORK.slug] } },
		);

		const titles = Array.from(
			doc.querySelectorAll('[data-test-confirm-popover="readlist-delete"]'),
			(panel) => doc.getElementById(`${panel.id}-title`)?.textContent,
		);
		expect(titles).toEqual(["Move or delete articles", "Delete this readlist?"]);
	});

	it("leads the empty readlist with the book and lightbulb", () => {
		const doc = pageDoc();

		const empty = doc.querySelector("[data-test-empty-readlist]");
		assert(empty, "the empty readlist must render");
		expect(empty.querySelectorAll('.readlist-empty__illustration [data-test-illustration="book-lightbulb"]')).toHaveLength(1);
	});

	it("offers a rename popover for each readlist the reader owns", () => {
		const doc = pageDoc();

		const popover = doc.getElementById(readlistRenamePopoverId(WORK.slug));
		assert(popover, "the owned readlist's rename popover must render");
		expect(doc.querySelectorAll('[data-test-confirm-popover="readlist-rename"]')).toHaveLength(1);
	});

	it("offers the create dialog the rail's create row opens", () => {
		const doc = pageDoc();

		const popover = doc.querySelector('[data-test-confirm-popover="readlist-create"]');
		assert(popover, "the create dialog must render for a reader who can create");
		expect(popover.getAttribute("id")).toBe("readlist-create");
		expect(popover.closest("main")?.tagName).toBe("MAIN");
	});

	it("keeps the rename and delete popovers but not the create dialog once the reader is at the cap", () => {
		const doc = pageDoc({}, { rail: { ...RAIL, canCreate: false } });

		expect(readlistPopovers(doc)).toEqual(["readlist-rename", "readlist-delete"]);
		const limit = doc.querySelector('[data-test-form="readlist-limit"]');
		assert(limit, "the capped rail must offer the limit form");
		expect(limit.closest("main")?.tagName).toBe("MAIN");
	});

	it("points the status toast's Undo action back at the article", () => {
		const doc = pageDoc({
			statusFlash: { message: "Marked as read", undoUrl: "/queue/abc123/status", undoStatus: "unread" },
		});

		const action = doc.querySelector("[data-test-toast-action]")?.closest("form");
		assert(action, "the status toast must post its Undo through a form");
		expect(urlParams(action.getAttribute("action")).get("utm_content")).toBe("undo");
	});

	it("renders each card's move and create dialogs inside main, outside the cards", () => {
		const finance: ReadlistRef = { slug: ReadlistSlugSchema.parse("finance"), label: "Finance" };
		const movable: ReadlistArticleViewModel = {
			...CONFIRMED_ARTICLE,
			move: {
				articleId: "abc123",
				popoverId: moveDialogPopoverId("abc123"),
				mode: "add",
				from: DEFAULT_READLIST_SLUG,
				url: "/queue/abc123/move",
				destinations: [finance],
				create: { popoverId: moveCreatePopoverId("abc123") },
				opens: moveDialogPopoverId("abc123"),
			},
		};
		const doc = pageDoc({ articles: [movable, PLAIN_ARTICLE], isEmpty: false });

		const dialogs = Array.from(
			doc.querySelectorAll('[data-test-confirm-popover="move"], [data-test-confirm-popover="readlist-create-move"]'),
		);
		expect(dialogs.map((dialog) => dialog.id)).toEqual(["readlist-move-abc123", "readlist-create-move-abc123"]);
		expect(dialogs.map((dialog) => [dialog.closest("main")?.tagName, dialog.closest("[data-test-article]")])).toEqual([
			["MAIN", null],
			["MAIN", null],
		]);
		expect(doc.getElementById("readlist-move-abc123-lead")?.textContent).toBe("Article: Article Title");
	});

	it("renders only the create dialog for a card with nowhere left to move to", () => {
		const createOnly: ReadlistArticleViewModel = {
			...PLAIN_ARTICLE,
			move: {
				articleId: "def456",
				popoverId: moveDialogPopoverId("def456"),
				mode: "add",
				from: DEFAULT_READLIST_SLUG,
				url: "/queue/def456/move",
				destinations: [],
				create: { popoverId: moveCreatePopoverId("def456") },
				opens: moveCreatePopoverId("def456"),
			},
		};
		const doc = pageDoc({ articles: [createOnly], isEmpty: false });

		expect(
			Array.from(
				doc.querySelectorAll('[data-test-confirm-popover="move"], [data-test-confirm-popover="readlist-create-move"]'),
				(dialog) => dialog.id,
			),
		).toEqual(["readlist-create-move-def456"]);
	});

	it("puts the move toast in the status toast mount with an Undo that posts the inverse move", () => {
		const doc = pageDoc({
			moveFlash: {
				message: "Added to Finance",
				undoUrl: "/queue/abc123/move",
				undoFields: { from: ReadlistSlugSchema.parse("finance"), to: DEFAULT_READLIST_SLUG },
			},
		});

		const mount = doc.getElementById("status-toast");
		assert(mount, "the page must keep its status toast mount");
		expect(mount.querySelector("[data-test-toast-message]")?.textContent).toBe("Added to Finance");
		const action = mount.querySelector("[data-test-toast-action]")?.closest("form");
		assert(action, "the move toast must post its Undo through a form");
		expect(urlParams(action.getAttribute("action")).get("utm_content")).toBe("undo-move");
		expect(
			Array.from(action.querySelectorAll("input[type='hidden']"), (input) => [
				input.getAttribute("name"),
				input.getAttribute("value"),
			]),
		).toEqual([
			["from", "finance"],
			["to", "default"],
		]);
	});

	it("leaves the status toast mount empty when nothing changed", () => {
		const mount = pageDoc().getElementById("status-toast");

		assert(mount, "the page must keep its status toast mount");
		expect(mount.innerHTML).toBe("");
	});

	it("resubmits a pending save once the page loads, only when a save is actually pending", () => {
		const withUrl = buildPage({}, { saveUrl: "https://example.com/x" });
		const withoutUrl = buildPage();
		assert(withUrl.scripts, "the page must ship its scripts");
		assert(withoutUrl.scripts, "the page must ship its scripts");

		expect(withUrl.scripts.includes("requestSubmit")).toBe(true);
		expect(withoutUrl.scripts.includes("requestSubmit")).toBe(false);
	});

	it("ships the design client script that drives the nav menus and the naming dialogs", () => {
		const body = buildPage();
		assert(body.scripts, "the page must ship its scripts");

		expect(body.scripts.includes(READLIST_CLIENT_SCRIPT)).toBe(true);
	});

	it("ships the client that drives the unread download", () => {
		const body = buildPage();
		assert(body.scripts, "the page must ship its scripts");

		expect(body.scripts.includes(OFFLINE_DOWNLOAD_SCRIPT)).toBe(true);
	});
});
