interface CopyClipboard {
	writeText(text: string): Promise<void>;
}

interface CopyNavigator {
	clipboard?: CopyClipboard;
}

type CopyTimerId = ReturnType<typeof setTimeout>;

export const CLIPBOARD_COPY_SELECTOR = "[data-clipboard-copy]";
export const CLIPBOARD_TEXT_ATTR = "data-clipboard-text";
const COPIED_LABEL_ATTR = "data-clipboard-copied-label";
const FAILED_LABEL_ATTR = "data-clipboard-failed-label";

interface FlashLabels {
	copied: string;
	failed: string;
}

interface ClipboardCopyDeps {
	document: Document;
	navigator: CopyNavigator;
	setTimeoutFn: (cb: () => void, ms: number) => CopyTimerId;
	clearTimeoutFn: (id: CopyTimerId) => void;
	copySelector: string;
	textAttr: string;
}

interface ClipboardCopyController {
	attach(): void;
}

export function initClipboardCopy(deps: ClipboardCopyDeps): ClipboardCopyController {
	const RESET_MS = 2000;
	const wired = new WeakSet<HTMLButtonElement>();

	function stackLabel(button: HTMLButtonElement, labels: FlashLabels): HTMLSpanElement {
		const label = deps.document.createElement("span");
		label.textContent = button.textContent;
		const stack = deps.document.createElement("span");
		stack.className = "btn__label-stack";
		stack.setAttribute("data-reserve-1", labels.copied);
		stack.setAttribute("data-reserve-2", labels.failed);
		stack.append(label);
		button.replaceChildren(stack);
		return label;
	}

	function wire(button: HTMLButtonElement, clipboard: CopyClipboard, labels: FlashLabels): void {
		const text = button.getAttribute(deps.textAttr);
		if (text === null) return;
		if (wired.has(button)) return;
		wired.add(button);
		const label = stackLabel(button, labels);
		const idleLabel = label.textContent;
		let pendingReset: CopyTimerId | undefined;

		function flash(message: string): void {
			if (pendingReset !== undefined) deps.clearTimeoutFn(pendingReset);
			label.textContent = message;
			pendingReset = deps.setTimeoutFn(() => {
				label.textContent = idleLabel;
				pendingReset = undefined;
			}, RESET_MS);
		}

		// Revealed only here: the no-JS baseline is the selectable source text,
		// so the button stays hidden until the clipboard API is present.
		button.hidden = false;
		button.addEventListener("click", () => {
			clipboard.writeText(text).then(
				() => flash(labels.copied),
				() => flash(labels.failed),
			);
		});
	}

	function attach(): void {
		const clipboard = deps.navigator.clipboard;
		if (clipboard === undefined) return;
		const copied = deps.document.body.getAttribute(COPIED_LABEL_ATTR);
		if (copied === null) return;
		const failed = deps.document.body.getAttribute(FAILED_LABEL_ATTR);
		if (failed === null) return;
		const labels = { copied, failed };
		for (const button of Array.from(
			deps.document.querySelectorAll<HTMLButtonElement>(deps.copySelector),
		)) {
			wire(button, clipboard, labels);
		}
	}

	return { attach };
}
