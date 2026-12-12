import assert from "node:assert/strict";
import { fireEvent } from "@testing-library/dom";
import { JSDOM } from "jsdom";
import { BUTTON_STYLES } from "../../base.styles";
import { initClipboardCopy } from "./clipboard-copy.client";

const TEXT = "https://readplace.com/mcp";
const COPY_SELECTOR = "[data-copy]";
const TEXT_ATTR = "data-copy-text";

interface NavigatorStub {
	clipboard?: { writeText(text: string): Promise<void> };
}

const DEFAULT_LABELS = 'data-clipboard-copied-label="Copied" data-clipboard-failed-label="Press Ctrl+C"';

function buildDom(options: { malformed?: boolean; labels?: string } = {}): Document {
	const malformed = options.malformed
		? `<button type="button" data-copy hidden>Copy</button>`
		: "";
	const labels = options.labels ?? DEFAULT_LABELS;
	const dom = new JSDOM(`<!DOCTYPE html><html><body ${labels}>
		<code>${TEXT}</code>
		<button type="button" data-copy data-copy-text="${TEXT}" hidden>Copy</button>
		${malformed}
	</body></html>`);
	return dom.window.document;
}

function setup(options: { navigator?: NavigatorStub; malformed?: boolean; labels?: string } = {}) {
	const document = buildDom({ malformed: options.malformed, labels: options.labels });
	const navigator: NavigatorStub = options.navigator ?? {
		clipboard: { writeText: jest.fn(() => Promise.resolve()) },
	};
	const ctrl = initClipboardCopy({
		document,
		navigator,
		setTimeoutFn: setTimeout,
		clearTimeoutFn: clearTimeout,
		copySelector: COPY_SELECTOR,
		textAttr: TEXT_ATTR,
	});
	return { document, navigator, ctrl };
}

function copyButton(doc: Document): HTMLButtonElement {
	const btn = doc.querySelector<HTMLButtonElement>(`[data-copy][${TEXT_ATTR}]`);
	assert(btn, "well-formed copy button must exist in fixture");
	return btn;
}

async function flushPromises(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

beforeEach(() => {
	jest.useFakeTimers();
});

afterEach(() => {
	jest.useRealTimers();
});

describe("initClipboardCopy", () => {
	it("leaves the copy button hidden when the clipboard API is unavailable", () => {
		const { document, ctrl } = setup({ navigator: {} });

		ctrl.attach();

		expect(copyButton(document).hidden).toBe(true);
	});

	it("reveals the copy button and copies the text on click, flashing then restoring the label", async () => {
		const writeText = jest.fn(() => Promise.resolve());
		const { document, ctrl } = setup({ navigator: { clipboard: { writeText } } });
		ctrl.attach();
		const btn = copyButton(document);
		expect(btn.hidden).toBe(false);

		fireEvent.click(btn);
		expect(writeText).toHaveBeenCalledWith(TEXT);

		await flushPromises();
		expect(btn.textContent).toBe("Copied");

		jest.advanceTimersByTime(2000);
		expect(btn.textContent).toBe("Copy");
	});

	it("shows a manual-copy hint when writeText rejects", async () => {
		const writeText = jest.fn(() => Promise.reject(new Error("denied")));
		const { document, ctrl } = setup({ navigator: { clipboard: { writeText } } });
		ctrl.attach();
		const btn = copyButton(document);

		fireEvent.click(btn);
		await flushPromises();

		expect(btn.textContent).toBe("Press Ctrl+C");
	});

	it("reserves the width of every label it can flash, so the row keeps its footprint", () => {
		const { document, ctrl } = setup();

		ctrl.attach();

		const btn = copyButton(document);
		expect(btn.children).toHaveLength(1);
		const stack = btn.children[0];
		assert(stack, "the label stack must wrap the button's label");
		expect(stack.className).toBe("btn__label-stack");
		expect([stack.getAttribute("data-reserve-1"), stack.getAttribute("data-reserve-2")]).toEqual([
			"Copied",
			"Press Ctrl+C",
		]);
		expect(stack.textContent).toBe("Copy");
		expect(BUTTON_STYLES).toContain(`.${stack.className}::before {`);
		expect(BUTTON_STYLES).toContain(`.${stack.className}::after {`);
	});

	it("keeps the button's own markup when the clipboard API is unavailable to flash into it", () => {
		const { document, ctrl } = setup({ navigator: {} });

		ctrl.attach();

		expect(copyButton(document).innerHTML).toBe("Copy");
	});

	it("holds the copied label for a full window across two clicks, then restores the original", async () => {
		const writeText = jest.fn(() => Promise.resolve());
		const { document, ctrl } = setup({ navigator: { clipboard: { writeText } } });
		ctrl.attach();
		const btn = copyButton(document);

		fireEvent.click(btn);
		await flushPromises();
		expect(btn.textContent).toBe("Copied");

		jest.advanceTimersByTime(1000);
		fireEvent.click(btn);
		await flushPromises();
		expect(btn.textContent).toBe("Copied");

		// The first click's reset was cancelled by the second flash, so the label
		// must still read "Copied" at the point the first timer would have fired.
		jest.advanceTimersByTime(1000);
		expect(btn.textContent).toBe("Copied");

		// Only the second flash's timer restores the original, a full window later.
		jest.advanceTimersByTime(1000);
		expect(btn.textContent).toBe("Copy");
	});

	it("leaves the copy button hidden when the page carries no labels to flash", () => {
		const { document, ctrl } = setup({ labels: "" });

		ctrl.attach();

		expect(copyButton(document).hidden).toBe(true);
		expect(copyButton(document).innerHTML).toBe("Copy");
	});

	it("leaves the copy button hidden when the page carries no failed label", () => {
		const { document, ctrl } = setup({ labels: 'data-clipboard-copied-label="Copied"' });

		ctrl.attach();

		expect(copyButton(document).hidden).toBe(true);
		expect(copyButton(document).innerHTML).toBe("Copy");
	});

	it("skips a malformed copy button that carries no text attribute", () => {
		const { document, ctrl } = setup({ malformed: true });

		ctrl.attach();

		const malformed = document.querySelector(`[data-copy]:not([${TEXT_ATTR}])`);
		expect(malformed?.hasAttribute("hidden")).toBe(true);
	});

	it("wires each button once even when attach runs again after a swap", () => {
		const writeText = jest.fn(() => Promise.resolve());
		const { document, ctrl } = setup({ navigator: { clipboard: { writeText } } });

		ctrl.attach();
		ctrl.attach();
		fireEvent.click(copyButton(document));

		expect(writeText).toHaveBeenCalledTimes(1);
	});

	it("wires a copy button that a swap splices in after the first attach", () => {
		const writeText = jest.fn(() => Promise.resolve());
		const { document, ctrl } = setup({ navigator: { clipboard: { writeText } } });
		ctrl.attach();
		const late = document.createElement("button");
		late.setAttribute("type", "button");
		late.setAttribute("data-copy", "");
		late.setAttribute("data-copy-text", "https://readplace.com/late");
		late.hidden = true;
		late.textContent = "Copy";
		document.body.appendChild(late);

		ctrl.attach();

		expect(late.hidden).toBe(false);
		fireEvent.click(late);
		expect(writeText).toHaveBeenCalledWith("https://readplace.com/late");
	});
});
