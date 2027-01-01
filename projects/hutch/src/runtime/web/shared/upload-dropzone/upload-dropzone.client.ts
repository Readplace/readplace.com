import { formatTagOf, supportedLocaleOrDefault } from "@packages/translations/locale";

export type FileKind = "upload" | "links" | "unsupported";

export function acceptsFile(file: { name: string; type: string }, accept: string): boolean {
	const name = file.name.toLowerCase();
	return accept
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.some((entry) => (entry.startsWith(".") ? name.endsWith(entry) : entry === file.type));
}

function isTextShaped(type: string): boolean {
	return type.startsWith("text/") || type === "application/json" || type.endsWith("+xml") || type.endsWith("+json");
}

export function classifyFile(file: { name: string; type: string }, accepts: readonly string[]): FileKind {
	if (accepts.some((accept) => acceptsFile(file, accept))) return "upload";
	if (file.type === "" || isTextShaped(file.type)) return "links";
	return "unsupported";
}

export interface UploadCopy {
	readonly uploading: string;
	readonly kilobytes: string;
	readonly megabytes: string;
}

function sized(message: string, size: string): string {
	return message.split("{size}").join(size);
}

export function formatBytes(bytes: number, text: { copy: UploadCopy; locale: string }): string {
	const { copy, locale } = text;
	const clamped = bytes > 0 ? bytes : 0;
	const mb = clamped / (1024 * 1024);
	if (mb < 0.1) {
		const kb = Math.round(clamped / 1024);
		return sized(copy.kilobytes, new Intl.NumberFormat(locale, { useGrouping: false }).format(kb));
	}
	const rounded = Math.round(mb * 10) / 10;
	const megabytes = new Intl.NumberFormat(locale, {
		useGrouping: false,
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	});
	return sized(copy.megabytes, megabytes.format(rounded));
}

export interface UploadProgress {
	readonly loaded: number;
	readonly total: number;
	readonly lengthComputable: boolean;
}

export interface UploadRequest {
	open(method: string, url: string): void;
	send(body: FormData): void;
	readonly upload: { onprogress: ((event: UploadProgress) => void) | null };
	onload: (() => void) | null;
	onerror: (() => void) | null;
	readonly status: number;
}

interface UploadDropzoneDeps {
	document: Document;
	createRequest: () => UploadRequest;
	navigate: (url: string) => void;
}

function assert(cond: unknown, message: string): asserts cond {
	if (!cond) throw new Error(message);
}

interface OfferedKind {
	readonly accept: string;
	readonly maxBytes: number;
	readonly tooLarge: string;
}

function requiredAttribute(element: Element, name: string): string {
	const value = element.getAttribute(name);
	assert(value, `the upload dropzone must carry ${name}`);
	return value;
}

function offeredKindOf(element: Element): OfferedKind {
	return {
		accept: requiredAttribute(element, "data-accept"),
		maxBytes: Number(requiredAttribute(element, "data-max-bytes")),
		tooLarge: requiredAttribute(element, "data-message-too-large"),
	};
}

interface Widget {
	form: HTMLFormElement;
	start: HTMLFormElement;
	staging: HTMLElement;
	input: HTMLInputElement;
	zone: HTMLElement;
	primary: HTMLElement;
	error: HTMLElement;
	meta: HTMLElement;
	fill: HTMLElement;
	label: HTMLElement;
}

function widgetOf(view: Window & typeof globalThis, target: EventTarget | null): Widget | undefined {
	if (!(target instanceof view.Element)) return undefined;
	const root = target.closest("[data-upload-dropzone-root]");
	if (!root) return undefined;
	const form = root.querySelector("form[data-upload-dropzone]");
	const start = root.querySelector("form[data-upload-dropzone-start]");
	const staging = root.querySelector<HTMLElement>("[data-upload-dropzone-staging]");
	assert(form instanceof view.HTMLFormElement && start instanceof view.HTMLFormElement && staging, "the upload dropzone is missing its forms");
	const input = form.querySelector<HTMLInputElement>('input[type="file"]');
	const zone = form.querySelector<HTMLElement>("[data-upload-dropzone-zone]");
	const primary = form.querySelector<HTMLElement>("[data-upload-dropzone-primary]");
	const error = form.querySelector<HTMLElement>("[data-upload-dropzone-error]");
	const meta = form.querySelector<HTMLElement>("[data-upload-dropzone-meta]");
	const fill = form.querySelector<HTMLElement>("[data-upload-dropzone-progress-fill]");
	const label = form.querySelector<HTMLElement>("[data-upload-dropzone-progress-label]");
	assert(input && zone && primary && error && meta && fill && label, "the upload dropzone is missing one of its parts");
	return { form, start, staging, input, zone, primary, error, meta, fill, label };
}

function windowOf(doc: Document): Window & typeof globalThis {
	const view = doc.defaultView;
	assert(view, "the upload dropzone must live in a window");
	return view;
}

function namedInput(form: HTMLFormElement, name: string): HTMLInputElement {
	const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	assert(input, `the upload start form must carry ${name}`);
	return input;
}

export function initUploadDropzone(deps: UploadDropzoneDeps): void {
	const doc = deps.document;
	const view = windowOf(doc);

	function message(widget: Widget, key: string): string {
		return requiredAttribute(widget.form, `data-message-${key}`);
	}

	function showError(widget: Widget, text: string): void {
		widget.form.dataset.uploadState = "idle";
		widget.error.textContent = text;
		widget.error.hidden = false;
		widget.input.setAttribute("aria-invalid", "true");
	}

	function showFailed(widget: Widget): void {
		showError(widget, message(widget, "failed"));
	}

	function clearError(widget: Widget): void {
		widget.error.textContent = "";
		widget.error.hidden = true;
		widget.input.removeAttribute("aria-invalid");
	}

	function showProgress(widget: Widget, progress: UploadProgress): void {
		if (!progress.lengthComputable || progress.total <= 0) return;
		const pct = Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)));
		widget.fill.style.width = `${pct}%`;
		const copy: UploadCopy = JSON.parse(requiredAttribute(widget.form, "data-copy"));
		const locale = formatTagOf(supportedLocaleOrDefault(doc.documentElement.lang));
		const percent = new Intl.NumberFormat(locale, { style: "percent" }).format(pct / 100);
		widget.label.textContent = copy.uploading
			.split("{loaded}")
			.join(formatBytes(progress.loaded, { copy, locale }))
			.split("{total}")
			.join(formatBytes(progress.total, { copy, locale }))
			.split("{percent}")
			.join(percent);
	}

	function chosenFile(widget: Widget): File | undefined {
		const files = widget.input.files;
		assert(files, "a file input always has a file list");
		return files[0];
	}

	function uploadToStorage(widget: Widget, storage: HTMLFormElement, received: HTMLFormElement): void {
		const file = chosenFile(widget);
		assert(file, "a staged upload must have its file chosen");
		const body = new view.FormData(storage);
		body.append("file", file, file.name);
		const request = deps.createRequest();
		request.open("POST", storage.action);
		request.upload.onprogress = (progress) => showProgress(widget, progress);
		request.onload = () => {
			if (request.status === 201) received.dispatchEvent(new view.CustomEvent("upload-received"));
			else showFailed(widget);
		};
		request.onerror = () => showFailed(widget);
		request.send(body);
	}

	function settleStaging(widget: Widget): void {
		const refusal = widget.staging.querySelector("[data-upload-dropzone-refusal]");
		const storage = widget.staging.querySelector("form[data-upload-dropzone-storage]");
		const received = widget.staging.querySelector("form[data-upload-dropzone-received]");
		if (refusal) {
			showError(widget, String(refusal.textContent));
			widget.staging.replaceChildren();
		} else if (storage instanceof view.HTMLFormElement && received instanceof view.HTMLFormElement) {
			uploadToStorage(widget, storage, received);
		} else {
			widget.staging.replaceChildren();
			showFailed(widget);
		}
	}

	function startMedia(widget: Widget, file: File): void {
		namedInput(widget.start, "fileName").value = file.name;
		namedInput(widget.start, "byteLength").value = String(file.size);
		widget.start.dispatchEvent(new view.CustomEvent("upload-media"));
	}

	function handle(widget: Widget, file: File | undefined): void {
		if (!file) return;
		widget.meta.textContent = file.name;
		clearError(widget);
		const offered = Array.from(widget.form.querySelectorAll("[data-upload-kind]"), offeredKindOf);
		const route = classifyFile(file, offered.map((kind) => kind.accept));
		if (route === "unsupported") {
			showError(widget, message(widget, "unsupported"));
			return;
		}
		if (route === "links") {
			if (file.size > Number(widget.form.getAttribute("data-import-max-bytes"))) {
				showError(widget, message(widget, "import-too-large"));
				return;
			}
			widget.form.dataset.uploadState = "uploading";
			widget.form.dispatchEvent(new view.CustomEvent("upload-links"));
			return;
		}
		const kind = offered.find((candidate) => acceptsFile(file, candidate.accept));
		assert(kind, "a file routed to upload must match one of the offered kinds");
		if (file.size > kind.maxBytes) {
			showError(widget, kind.tooLarge);
			return;
		}
		const signInHref = widget.form.getAttribute("data-sign-in-href");
		if (signInHref) {
			deps.navigate(signInHref);
			return;
		}
		widget.form.dataset.uploadState = "uploading";
		startMedia(widget, file);
	}

	function keep(widget: Widget, file: File | undefined): void {
		if (!file) return;
		widget.primary.textContent = file.name;
		clearError(widget);
	}

	function choose(widget: Widget, file: File | undefined): void {
		if (widget.form.dataset.uploadOnChoose === "true") handle(widget, file);
		else keep(widget, file);
	}

	function insideForm(widget: Widget, target: EventTarget | null): boolean {
		return target instanceof view.Node && widget.form.contains(target);
	}

	doc.addEventListener("change", (event) => {
		const widget = widgetOf(view, event.target);
		if (widget && insideForm(widget, event.target)) choose(widget, chosenFile(widget));
	});

	for (const type of ["dragenter", "dragover"]) {
		doc.addEventListener(type, (event) => {
			const widget = widgetOf(view, event.target);
			if (!widget || !insideForm(widget, event.target)) return;
			event.preventDefault();
			widget.zone.classList.add("upload-dropzone--dragover");
		});
	}

	for (const type of ["dragleave", "dragend"]) {
		doc.addEventListener(type, (event) => {
			widgetOf(view, event.target)?.zone.classList.remove("upload-dropzone--dragover");
		});
	}

	doc.addEventListener("submit", (event) => {
		const widget = widgetOf(view, event.target);
		if (!widget || event.target !== widget.form) return;
		event.preventDefault();
		handle(widget, chosenFile(widget));
	});

	doc.addEventListener("drop", (event) => {
		const widget = widgetOf(view, event.target);
		if (!widget || !insideForm(widget, event.target)) return;
		event.preventDefault();
		widget.zone.classList.remove("upload-dropzone--dragover");
		const files: FileList | undefined = Reflect.get(event, "dataTransfer")?.files;
		if (!files || files.length === 0) return;
		widget.input.files = files;
		choose(widget, files[0]);
	});

	doc.addEventListener("htmx:xhr:progress", (event) => {
		const widget = widgetOf(view, event.target);
		if (!widget || event.target !== widget.form) return;
		const detail: unknown = Reflect.get(event, "detail");
		assert(typeof detail === "object" && detail !== null, "htmx progress events carry their counts");
		showProgress(widget, {
			loaded: Number(Reflect.get(detail, "loaded")),
			total: Number(Reflect.get(detail, "total")),
			lengthComputable: Reflect.get(detail, "lengthComputable") === true,
		});
	});

	doc.addEventListener("htmx:afterSettle", (event) => {
		const widget = widgetOf(view, event.target);
		if (widget && event.target === widget.staging) settleStaging(widget);
	});

	for (const type of ["htmx:responseError", "htmx:sendError"]) {
		doc.addEventListener(type, (event) => {
			const widget = widgetOf(view, event.target);
			if (widget) showFailed(widget);
		});
	}
}
