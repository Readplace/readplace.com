import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initShareDialog } from "./share-dialog.client";
import { renderShareDialog, renderSharePanel } from "./share-dialog.component";

const ORIGINAL_LINK = "https://example.com/post";

const ARTICLE = {
	readerViewUrl: "https://readplace.com/view/example.com/post",
	originalUrl: ORIGINAL_LINK,
	title: "Why readers keep tabs open",
	campaign: "reader-internal",
} as const;

const COPIED_LINK =
	"https://readplace.com/view/example.com/post?utm_source=share-dialog&utm_medium=copy&utm_campaign=reader-internal&utm_content=reader-view";

const DIALOG = '[data-test-confirm-popover="share"]';
const FALLBACK = "[data-test-share-fallback]";

interface FakeClipboard {
	writes: string[];
	settled(): Promise<void>;
	clipboard: { writeText(text: string): Promise<void> };
}

function clipboardThat(answer: "grants" | "refuses"): FakeClipboard {
	const writes: string[] = [];
	let last: Promise<void> = Promise.resolve();
	return {
		writes,
		settled: () => last.catch(() => undefined),
		clipboard: {
			writeText(text: string) {
				writes.push(text);
				last = answer === "grants" ? Promise.resolve() : Promise.reject(new Error("NotAllowedError"));
				return last;
			},
		},
	};
}

function pageWithShare(fake: FakeClipboard | undefined) {
	const dom = new JSDOM(
		`<!DOCTYPE html><html><body>${renderShareDialog(ARTICLE)}<details data-test-share-fallback open><summary>Share</summary><div>${renderSharePanel(ARTICLE, "toolbar")}</div></details><p id="elsewhere">The article itself.</p></body></html>`,
	);
	const shareDialog = initShareDialog({
		document: dom.window.document,
		navigator: fake === undefined ? {} : { clipboard: fake.clipboard },
		setTimeoutFn: (callback, ms) => setTimeout(callback, ms),
		clearTimeoutFn: (id) => clearTimeout(id),
	});
	shareDialog.attach();
	return { dom, shareDialog };
}

function inside(dom: JSDOM, { scope, selector }: { scope: string; selector: string }): HTMLElement {
	const element = dom.window.document.querySelector<HTMLElement>(`${scope} ${selector}`);
	assert(element, `"${scope} ${selector}" must be in the page`);
	return element;
}

function click(dom: JSDOM, element: Element): void {
	element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, composed: true }));
}

function copyState(dom: JSDOM, scope: string): { idleHidden: boolean; doneHidden: boolean; status: string } {
	return {
		idleHidden: inside(dom, { scope, selector: "[data-share-copy-idle]" }).hasAttribute("hidden"),
		doneHidden: inside(dom, { scope, selector: "[data-share-copy-done]" }).hasAttribute("hidden"),
		status: inside(dom, { scope, selector: "[data-share-status]" }).textContent ?? "",
	};
}

const IDLE = { idleHidden: false, doneHidden: true, status: "" };
const COPIED = { idleHidden: true, doneHidden: false, status: "Link copied to clipboard" };

describe("share dialog copy", () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it("reveals every Copy button when the page can write the clipboard", () => {
		const { dom } = pageWithShare(clipboardThat("grants"));

		expect([inside(dom, { scope: DIALOG, selector: "[data-share-copy]" }).hasAttribute("hidden"), inside(dom, { scope: FALLBACK, selector: "[data-share-copy]" }).hasAttribute("hidden")]).toEqual([
			false,
			false,
		]);
	});

	it("keeps Copy hidden, even after a swap, when there is no clipboard to write", () => {
		const { dom, shareDialog } = pageWithShare(undefined);

		shareDialog.reveal();

		expect([inside(dom, { scope: DIALOG, selector: "[data-share-copy]" }).hasAttribute("hidden"), inside(dom, { scope: FALLBACK, selector: "[data-share-copy]" }).hasAttribute("hidden")]).toEqual([
			true,
			true,
		]);
	});

	it("reveals the Copy button of a panel swapped in after load", () => {
		const { dom, shareDialog } = pageWithShare(clipboardThat("grants"));
		const swapped = dom.window.document.createElement("section");
		swapped.id = "swapped";
		swapped.innerHTML = renderSharePanel(ARTICLE, "menu");
		dom.window.document.body.append(swapped);
		expect(inside(dom, { scope: "#swapped", selector: "[data-share-copy]" }).hasAttribute("hidden")).toBe(true);

		shareDialog.reveal();

		expect(inside(dom, { scope: "#swapped", selector: "[data-share-copy]" }).hasAttribute("hidden")).toBe(false);
	});

	it("copies the tagged link, shows the check and announces it, then restores after two seconds", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);

		click(dom, inside(dom, { scope: DIALOG, selector: "[data-share-copy]" }));
		await fake.settled();

		expect(fake.writes).toEqual([COPIED_LINK]);
		expect(copyState(dom, DIALOG)).toEqual(COPIED);
		jest.advanceTimersByTime(1999);
		expect(copyState(dom, DIALOG)).toEqual(COPIED);
		jest.advanceTimersByTime(1);
		expect(copyState(dom, DIALOG)).toEqual(IDLE);
	});

	it("announces a copy in the words its panel carries, an apostrophe included", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);
		const panel = inside(dom, { scope: DIALOG, selector: "[data-share-panel]" });
		panel.setAttribute("data-copy", JSON.stringify({ copied: "L'article", pressCtrlC: "Ctrl+C" }));

		click(dom, inside(dom, { scope: DIALOG, selector: "[data-share-copy]" }));
		await fake.settled();

		expect(copyState(dom, DIALOG).status).toBe("L'article");
	});

	it("still copies from a reader page saved offline before its panel carried any copy", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);
		inside(dom, { scope: DIALOG, selector: "[data-share-panel]" }).removeAttribute("data-copy");

		click(dom, inside(dom, { scope: DIALOG, selector: "[data-share-copy]" }));
		await fake.settled();

		expect(fake.writes).toEqual([COPIED_LINK]);
		expect(copyState(dom, DIALOG)).toEqual({ idleHidden: true, doneHidden: false, status: "" });
	});

	it("selects the link and names the shortcut when the clipboard refuses", async () => {
		const fake = clipboardThat("refuses");
		const { dom } = pageWithShare(fake);

		click(dom, inside(dom, { scope: DIALOG, selector: "[data-share-copy-idle]" }));
		await fake.settled();

		const field = inside(dom, { scope: DIALOG, selector: "[data-share-field]" });
		assert(field instanceof dom.window.HTMLInputElement, "the link sits in a text field");
		expect([field.selectionStart, field.selectionEnd]).toEqual([0, COPIED_LINK.length]);
		expect(copyState(dom, DIALOG)).toEqual({ idleHidden: false, doneHidden: true, status: "Press Ctrl+C" });
		jest.advanceTimersByTime(2000);
		expect(copyState(dom, DIALOG)).toEqual(IDLE);
	});

	it("copies the original link from its own row", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);

		click(dom, inside(dom, { scope: DIALOG, selector: '[data-test-share-copy="original"]' }));
		await fake.settled();

		expect(fake.writes).toEqual([ORIGINAL_LINK]);
		expect(copyState(dom, DIALOG)).toEqual({ idleHidden: false, doneHidden: true, status: "Link copied to clipboard" });
		expect(
			[
				inside(dom, { scope: `${DIALOG} [data-test-share-link="original"]`, selector: "[data-share-copy-done]" }).hasAttribute("hidden"),
				inside(dom, { scope: `${DIALOG} [data-test-share-link="reader-view"]`, selector: "[data-share-copy-done]" }).hasAttribute("hidden"),
			],
		).toEqual([false, true]);
	});

	it("selects the original link, not the reader view, when the clipboard refuses the original", async () => {
		const fake = clipboardThat("refuses");
		const { dom } = pageWithShare(fake);

		click(dom, inside(dom, { scope: DIALOG, selector: '[data-test-share-copy="original"]' }));
		await fake.settled();

		const original = inside(dom, { scope: DIALOG, selector: '[data-test-share-url="original"]' });
		const readerView = inside(dom, { scope: DIALOG, selector: '[data-test-share-url="reader-view"]' });
		assert(original instanceof dom.window.HTMLInputElement && readerView instanceof dom.window.HTMLInputElement, "links sit in text fields");
		expect([
			[original.selectionStart, original.selectionEnd],
			(readerView.selectionEnd ?? 0) - (readerView.selectionStart ?? 0),
		]).toEqual([[0, ORIGINAL_LINK.length], 0]);
	});

	it("keeps a single restore timer when Copy is pressed twice in quick succession", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);
		const copy = inside(dom, { scope: DIALOG, selector: "[data-share-copy]" });

		click(dom, copy);
		await fake.settled();
		jest.advanceTimersByTime(1500);
		click(dom, copy);
		await fake.settled();

		expect(jest.getTimerCount()).toBe(1);
		jest.advanceTimersByTime(1999);
		expect(copyState(dom, DIALOG)).toEqual(COPIED);
		jest.advanceTimersByTime(1);
		expect(copyState(dom, DIALOG)).toEqual(IDLE);
	});

	it("announces a copy from the toolbar's fallback panel in that panel alone", async () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);

		click(dom, inside(dom, { scope: FALLBACK, selector: "[data-share-copy]" }));
		await fake.settled();

		expect([copyState(dom, FALLBACK), copyState(dom, DIALOG)]).toEqual([COPIED, IDLE]);
	});

	it("leaves every other click to the page", () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);
		const elsewhere = dom.window.document.getElementById("elsewhere");
		assert(elsewhere, "the fixture must carry the article");

		click(dom, elsewhere);

		expect(fake.writes).toEqual([]);
		expect(copyState(dom, DIALOG)).toEqual(IDLE);
	});

	it("fails loudly on a Copy button that carries no link", () => {
		const fake = clipboardThat("grants");
		const { dom } = pageWithShare(fake);
		const copy = inside(dom, { scope: DIALOG, selector: "[data-share-copy]" });
		copy.removeAttribute("data-share-url");
		const errors: string[] = [];
		dom.window.addEventListener("error", (event) => {
			event.preventDefault();
			errors.push(event.message);
		});

		click(dom, copy);

		expect(errors).toEqual(["a copy button always carries the link it copies"]);
		expect(fake.writes).toEqual([]);
	});
});
