import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { EPUB_STATUS_FORMS, type EpubStatusForm, renderEpubFormFragments, renderEpubStatus } from "./epub-status.component";

const SUBMIT = {
	hero: { key: "try-epub", label: "Convert to EPUB", className: "btn btn--on-dark" },
	close: { key: "try-epub", label: "Convert to EPUB", className: "btn btn--primary" },
	sample: { key: "try-epub-sample", label: "Try a sample article", className: "btn btn--on-dark-ghost" },
} satisfies Record<EpubStatusForm, { key: string; label: string; className: string }>;

function parseFragment(html: string, form: EpubStatusForm) {
	const { document } = new JSDOM(`<body>${html}</body>`).window;
	const region = document.querySelector(`#lp-epub-status-${form}`);
	assert(region, "the fragment must hold the form's status line");
	const action = document.querySelector(`#lp-epub-action-${form}`);
	assert(action, "the fragment must hold the form's button");
	return { region, action };
}

describe("renderEpubFormFragments", () => {
	it.each(EPUB_STATUS_FORMS)("renders the starting fragment as the first pending answer without a poll address (%s)", (form) => {
		const starting = parseFragment(renderEpubFormFragments(form).startingHtml, form);
		const pending = parseFragment(
			renderEpubStatus({
				form,
				status: { kind: "pending", waitingFor: "text", pollUrl: "/view/epub-status?poll=1" },
				noticeId: "notice",
				preserveNotice: false,
				dailySaveNoticeHtml: undefined,
			}),
			form,
		);

		expect(starting.region.getAttribute("data-test-epub-status")).toBe("starting");
		expect(starting.region.querySelector("[data-test-epub-status-message]")?.textContent).toBe("Reading the page…");
		expect(starting.region.innerHTML).toBe(pending.region.innerHTML);
		expect(starting.action.outerHTML).toBe(pending.action.outerHTML);
		expect(pending.region.hasAttribute("hx-get")).toBe(true);
		expect(starting.region.hasAttribute("hx-get")).toBe(false);
		expect(starting.region.hasAttribute("hx-trigger")).toBe(false);
	});

	it.each(EPUB_STATUS_FORMS)("renders the failed fragment with the unanswered sentence and the form's own submit button (%s)", (form) => {
		const { region, action } = parseFragment(renderEpubFormFragments(form).failedHtml, form);

		expect(region.getAttribute("data-test-epub-status")).toBe("unanswered");
		expect(region.textContent?.trim()).toBe("Readplace didn't answer. Check your connection and try again.");
		expect(region.hasAttribute("hx-get")).toBe(false);
		expect(action.hasAttribute("data-epub-action")).toBe(true);
		expect(action.getAttribute("type")).toBe("submit");
		expect(action.getAttribute("class")).toBe(SUBMIT[form].className);
		expect(action.getAttribute("data-test-cta")).toBe(SUBMIT[form].key);
		expect(action.textContent).toBe(SUBMIT[form].label);
	});
});
