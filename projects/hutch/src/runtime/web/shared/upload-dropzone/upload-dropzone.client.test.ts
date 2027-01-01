import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { acceptsFile, classifyFile, formatBytes, initUploadDropzone, type UploadCopy, type UploadProgress, type UploadRequest } from "./upload-dropzone.client";

const ORIGIN = "https://readplace.com";
const BOOK_ACCEPT = "application/epub+zip,.epub";
const STORAGE_URL = "https://media.example/bucket";

const COPY: UploadCopy = {
	uploading: "Uploading {loaded} of {total} ({percent})",
	kilobytes: "{size} KB",
	megabytes: "{size} MB",
};

interface MarkupInput {
	copy?: UploadCopy;
	signInHref?: string;
	uploadOnChoose?: boolean;
}

function formMarkup(input: MarkupInput = {}): string {
	const signIn = input.signInHref ? ` data-sign-in-href="${input.signInHref}"` : "";
	const uploadOnChoose = input.uploadOnChoose ?? true;
	const copy = JSON.stringify(input.copy ?? COPY).replaceAll('"', "&quot;");
	return `<div id="root" data-upload-dropzone-root>
<form id="form" method="POST" action="/import?utm_source=test" enctype="multipart/form-data"
	hx-post="/import?utm_source=test" hx-trigger="upload-links"
	data-upload-dropzone data-copy="${copy}" data-upload-state="idle" data-test-form="upload-file"
	data-import-max-bytes="100"${signIn}
	data-upload-on-choose="${uploadOnChoose}"
	data-message-unsupported="Unsupported" data-message-import-too-large="Import too large"
	data-message-failed="Failed">
	<span hidden data-upload-kind="book" data-accept="${BOOK_ACCEPT}" data-max-bytes="1000" data-message-too-large="Book too large"></span>
	<div class="upload-dropzone__idle">
		<label id="zone" data-upload-dropzone-zone>
			<input id="input" type="file" name="file">
			<span id="primary" data-upload-dropzone-primary>Choose a file</span>
			<span id="meta" data-upload-dropzone-meta>HTML, JSON</span>
		</label>
		<p id="error" data-upload-dropzone-error hidden></p>
	</div>
	<div><div id="fill" data-upload-dropzone-progress-fill style="width: 0%"></div><p id="label" data-upload-dropzone-progress-label>Preparing</p></div>
</form>
<form id="start" hidden hx-post="/upload" hx-trigger="upload-media" data-upload-dropzone-start>
	<input id="start-name" type="hidden" name="fileName">
	<input type="hidden" name="byteLength">
</form>
<div id="staging" hidden data-upload-dropzone-staging></div>
</div>
<form id="other-form" method="POST" action="/elsewhere"><button id="other-submit" type="submit">Go</button></form>
<p id="outside">outside</p>`;
}

const STAGED_FRAGMENT = `<form method="POST" action="${STORAGE_URL}" enctype="multipart/form-data" data-upload-dropzone-storage><input type="hidden" name="key" value="pending/abc/original"><input type="hidden" name="success_action_status" value="201"></form>
<form id="received" hx-post="/upload/abc/received" hx-trigger="upload-received" data-upload-dropzone-received></form>`;

interface FakeRequest extends UploadRequest {
	method: string;
	url: string;
	body: FormData | undefined;
	respond(status: number): void;
	fail(): void;
	progress(event: UploadProgress): void;
}

function fakeRequest(): FakeRequest {
	const request: FakeRequest = {
		method: "",
		url: "",
		body: undefined,
		upload: { onprogress: null },
		onload: null,
		onerror: null,
		status: 0,
		open(method, url) {
			request.method = method;
			request.url = url;
		},
		send(body) {
			request.body = body;
		},
		respond(status) {
			Object.assign(request, { status });
			request.onload?.();
		},
		fail() {
			request.onerror?.();
		},
		progress(event) {
			request.upload.onprogress?.(event);
		},
	};
	return request;
}

const HTMX_TRIGGERS = ["upload-links", "upload-media", "upload-received"];

function setup(input: MarkupInput = {}) {
	const dom = new JSDOM(`<!doctype html><html><body>${formMarkup(input)}</body></html>`, { url: `${ORIGIN}/import` });
	const document = dom.window.document;
	const requests: FakeRequest[] = [];
	const navigations: string[] = [];
	const triggered: { type: string; on: string }[] = [];
	for (const type of HTMX_TRIGGERS) {
		document.addEventListener(type, (event) => {
			assert(event.target instanceof dom.window.Element);
			triggered.push({ type, on: event.target.id });
		}, true);
	}
	initUploadDropzone({
		document,
		createRequest: () => {
			const request = fakeRequest();
			requests.push(request);
			return request;
		},
		navigate: (url) => navigations.push(url),
	});
	const byId = (id: string) => {
		const element = document.getElementById(id);
		assert(element, `#${id} must exist`);
		return element;
	};
	const input2 = byId("input");
	assert(input2 instanceof dom.window.HTMLInputElement);
	const choose = (file: File) => {
		Object.defineProperty(input2, "files", { configurable: true, writable: true, value: [file] });
		input2.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	};
	const file = (parts: string[], name: string, type: string) => new dom.window.File(parts, name, { type });
	const settle = (html: string) => {
		const staging = byId("staging");
		staging.innerHTML = html;
		staging.dispatchEvent(new dom.window.CustomEvent("htmx:afterSettle", { bubbles: true }));
	};
	const htmxEvent = (id: string, type: string, detail?: unknown) =>
		byId(id).dispatchEvent(new dom.window.CustomEvent(type, { bubbles: true, detail }));
	const listenerErrors: string[] = [];
	dom.window.addEventListener("error", (event) => {
		event.preventDefault();
		listenerErrors.push(event.error.message);
	});
	return { dom, document, requests, navigations, triggered, byId, input: input2, choose, file, settle, htmxEvent, listenerErrors };
}

function startBook(input: MarkupInput = {}) {
	const context = setup(input);
	context.choose(context.file(["PK"], "book.epub", "application/epub+zip"));
	return context;
}

describe("classifyFile", () => {
	it.each([
		[{ name: "book.epub", type: "application/epub+zip" }, "upload"],
		[{ name: "BOOK.EPUB", type: "" }, "upload"],
		[{ name: "renamed", type: "application/epub+zip" }, "upload"],
		[{ name: "bookmarks.html", type: "text/html" }, "links"],
		[{ name: "export.json", type: "application/json" }, "links"],
		[{ name: "feed.opml", type: "application/rss+xml" }, "links"],
		[{ name: "data.jsonld", type: "application/ld+json" }, "links"],
		[{ name: "notes", type: "" }, "links"],
		[{ name: "paper.pdf", type: "application/pdf" }, "unsupported"],
		[{ name: "photo.png", type: "image/png" }, "unsupported"],
	])("classifies %o as %s", (file, expected) => {
		expect(classifyFile(file, [BOOK_ACCEPT])).toBe(expected);
	});

	it("routes a file to upload when any offered kind accepts it", () => {
		expect(classifyFile({ name: "talk.mp3", type: "audio/mpeg" }, [BOOK_ACCEPT, "audio/mpeg,.mp3"])).toBe("upload");
	});

	it("leaves a type no kind is offered for to the link import or refuses it", () => {
		expect(classifyFile({ name: "book.epub", type: "" }, [])).toBe("links");
		expect(classifyFile({ name: "talk.mp3", type: "audio/mpeg" }, [BOOK_ACCEPT])).toBe("unsupported");
	});
});

describe("acceptsFile", () => {
	it("matches an accept list's types exactly and its extensions case-blind", () => {
		expect(acceptsFile({ name: "a.EPUB", type: "" }, " .Epub ,application/epub+zip")).toBe(true);
		expect(acceptsFile({ name: "a", type: "application/epub+zip" }, BOOK_ACCEPT)).toBe(true);
		expect(acceptsFile({ name: "a.epub.txt", type: "text/plain" }, BOOK_ACCEPT)).toBe(false);
	});
});

describe("formatBytes", () => {
	it.each([
		[0, "0 KB"],
		[1024, "1 KB"],
		[10 * 1024, "10 KB"],
		[600_000, "0.6 MB"],
		[1_500_000, "1.4 MB"],
		[3 * 1024 * 1024, "3.0 MB"],
		[4718592, "4.5 MB"],
	])("formats %i bytes as %s", (bytes, expected) => {
		expect(formatBytes(bytes, { copy: COPY, locale: "en-US" })).toBe(expected);
	});

	it("clamps a negative byte count to 0 KB", () => {
		expect(formatBytes(-1, { copy: COPY, locale: "en-US" })).toBe("0 KB");
	});

	it("clamps a NaN byte count to 0 KB", () => {
		expect(formatBytes(Number.NaN, { copy: COPY, locale: "en-US" })).toBe("0 KB");
	});
});

describe("initUploadDropzone", () => {
	it("refuses to start outside a window", () => {
		const { document } = new JSDOM("").window;
		const detached = document.implementation.createHTMLDocument("");
		expect(() => initUploadDropzone({ document: detached, createRequest: fakeRequest, navigate: () => {} })).toThrow(
			"the upload dropzone must live in a window",
		);
	});

	it("tints the zone while a file is held over it and clears it when the file leaves", () => {
		const { dom, byId } = setup();
		const zone = byId("zone");
		const enter = new dom.window.Event("dragenter", { bubbles: true, cancelable: true });

		zone.dispatchEvent(enter);
		expect(zone.classList.contains("upload-dropzone--dragover")).toBe(true);
		expect(enter.defaultPrevented).toBe(true);
		zone.dispatchEvent(new dom.window.Event("dragleave", { bubbles: true }));
		expect(zone.classList.contains("upload-dropzone--dragover")).toBe(false);
		zone.dispatchEvent(new dom.window.Event("dragover", { bubbles: true, cancelable: true }));
		expect(zone.classList.contains("upload-dropzone--dragover")).toBe(true);
		zone.dispatchEvent(new dom.window.Event("dragend", { bubbles: true }));
		expect(zone.classList.contains("upload-dropzone--dragover")).toBe(false);
	});

	it.each(["outside", "staging"])("leaves drags, drops, changes and submits on #%s alone", (id) => {
		const { dom, byId, triggered } = setup();
		const element = byId(id);
		const enter = new dom.window.Event("dragenter", { bubbles: true, cancelable: true });
		element.dispatchEvent(enter);
		element.dispatchEvent(new dom.window.Event("dragleave", { bubbles: true }));
		const drop = new dom.window.Event("drop", { bubbles: true, cancelable: true });
		element.dispatchEvent(drop);
		element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

		expect(enter.defaultPrevented).toBe(false);
		expect(drop.defaultPrevented).toBe(false);
		expect(triggered).toEqual([]);
	});

	it("leaves a change to the start form's own fields alone", () => {
		const { dom, byId, triggered } = setup();
		byId("start-name").dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		const submit = new dom.window.Event("submit", { bubbles: true, cancelable: true });
		byId("start").dispatchEvent(submit);

		expect(submit.defaultPrevented).toBe(false);
		expect(triggered).toEqual([]);
	});

	it("hands a dropped file to the input and imports it", () => {
		const { dom, byId, input, file, triggered } = setup();
		const zone = byId("zone");
		Object.defineProperty(input, "files", { configurable: true, writable: true, value: [] });
		zone.classList.add("upload-dropzone--dragover");
		const dropped = [file(["https://a.example"], "links.txt", "text/plain")];
		const drop = new dom.window.Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", { value: { files: dropped } });

		zone.dispatchEvent(drop);

		expect(drop.defaultPrevented).toBe(true);
		expect(zone.classList.contains("upload-dropzone--dragover")).toBe(false);
		expect(input.files).toBe(dropped);
		expect(triggered).toEqual([{ type: "upload-links", on: "form" }]);
	});

	it("does nothing with a drop that carries no files", () => {
		const { dom, byId, triggered } = setup();
		const empty = new dom.window.Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(empty, "dataTransfer", { value: { files: [] } });
		byId("zone").dispatchEvent(empty);
		byId("zone").dispatchEvent(new dom.window.Event("drop", { bubbles: true, cancelable: true }));

		expect(triggered).toEqual([]);
	});

	it("does nothing when the picker closes without a file", () => {
		const { dom, input, triggered } = setup();
		Object.defineProperty(input, "files", { configurable: true, value: [] });
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

		expect(triggered).toEqual([]);
	});

	it("shows the file name and refuses a type it cannot read", () => {
		const { byId, choose, file, input, triggered, document } = setup();
		choose(file(["%PDF"], "paper.pdf", "application/pdf"));

		expect(byId("meta").textContent).toBe("paper.pdf");
		expect(byId("error").textContent).toBe("Unsupported");
		expect(byId("error").hidden).toBe(false);
		expect(input.getAttribute("aria-invalid")).toBe("true");
		expect(document.getElementById("form")?.getAttribute("data-upload-state")).toBe("idle");
		expect(triggered).toEqual([]);
	});

	it("clears an earlier error when the next file is chosen", () => {
		const { byId, choose, file, input } = setup();
		choose(file(["%PDF"], "paper.pdf", "application/pdf"));
		choose(file(["https://a.example"], "links.txt", "text/plain"));

		expect(byId("error").textContent).toBe("");
		expect(byId("error").hidden).toBe(true);
		expect(input.hasAttribute("aria-invalid")).toBe(false);
	});

	it("refuses a link export over the import cap", () => {
		const { byId, choose, file, triggered } = setup();
		choose(file(["x".repeat(101)], "links.txt", "text/plain"));

		expect(byId("error").textContent).toBe("Import too large");
		expect(triggered).toEqual([]);
	});

	it("refuses a book over the book cap", () => {
		const { byId, choose, file, triggered } = setup();
		choose(file(["x".repeat(1001)], "book.epub", "application/epub+zip"));

		expect(byId("error").textContent).toBe("Book too large");
		expect(triggered).toEqual([]);
	});

	it("sends a signed-out reader with a book to sign up without a request", () => {
		const { navigations, triggered, requests } = startBook({ signInHref: "/signup?return=%2Fupload" });

		expect(navigations).toEqual(["/signup?return=%2Fupload"]);
		expect(triggered).toEqual([]);
		expect(requests).toEqual([]);
	});

	it("hands a link export to htmx and shows the progress htmx reports for it", () => {
		const { choose, file, triggered, requests, byId, htmxEvent } = setup();
		choose(file(["https://a.example"], "links.txt", "text/plain"));

		expect(byId("form").getAttribute("data-upload-state")).toBe("uploading");
		expect(triggered).toEqual([{ type: "upload-links", on: "form" }]);
		expect(requests).toEqual([]);

		htmxEvent("form", "htmx:xhr:progress", { loaded: 50, total: 0, lengthComputable: false });
		expect(byId("label").textContent).toBe("Preparing");
		htmxEvent("form", "htmx:xhr:progress", { loaded: 512, total: 1024, lengthComputable: true });
		expect(byId("fill").style.width).toBe("50%");
		expect(byId("label").textContent).toBe("Uploading 1 KB of 1 KB (50%)");
	});

	it("words the progress from the form's own copy, in the order that copy puts the numbers", () => {
		const { choose, file, byId, htmxEvent } = setup({ copy: { ...COPY, uploading: "{percent}: {loaded}" } });
		choose(file(["https://a.example"], "links.txt", "text/plain"));

		htmxEvent("form", "htmx:xhr:progress", { loaded: 1024, total: 2048, lengthComputable: true });
		expect(byId("label").textContent).toBe("50%: 1 KB");
	});

	it("ignores the start form's progress and names a progress event without counts a bug", () => {
		const { byId, htmxEvent, listenerErrors } = setup();
		htmxEvent("start", "htmx:xhr:progress", { loaded: 512, total: 1024, lengthComputable: true });
		expect(byId("label").textContent).toBe("Preparing");

		htmxEvent("form", "htmx:xhr:progress");
		expect(listenerErrors).toEqual(["htmx progress events carry their counts"]);
	});

	it("shows a refusal fragment inline, goes back to idle and empties the staging slot", () => {
		const { choose, file, byId, settle, navigations } = setup();
		choose(file(["nothing"], "links.txt", "text/plain"));

		settle("<p data-upload-dropzone-refusal>No links</p>");

		expect(byId("error").textContent).toBe("No links");
		expect(byId("error").hidden).toBe(false);
		expect(byId("form").getAttribute("data-upload-state")).toBe("idle");
		expect(byId("staging").innerHTML).toBe("");
		expect(navigations).toEqual([]);
	});

	it("reports an answer that is neither staged nor a refusal as a failed upload", () => {
		const { byId, settle } = startBook();
		settle("<h1>Your account is locked</h1>");

		expect(byId("error").textContent).toBe("Failed");
		expect(byId("staging").innerHTML).toBe("");
	});

	it("ignores a settle outside the staging slot", () => {
		const { byId, htmxEvent } = startBook();
		htmxEvent("form", "htmx:afterSettle");

		expect(byId("error").hidden).toBe(true);
	});

	it.each(["htmx:responseError", "htmx:sendError"])("reports %s from the dropzone as a failed upload", (type) => {
		const { byId, htmxEvent } = startBook();
		htmxEvent("start", type);

		expect(byId("error").textContent).toBe("Failed");
		expect(byId("form").getAttribute("data-upload-state")).toBe("idle");
	});

	it("leaves htmx errors outside a dropzone alone", () => {
		const { byId, htmxEvent } = setup();
		htmxEvent("outside", "htmx:responseError");

		expect(byId("error").hidden).toBe(true);
	});

	it("starts a book through the start form, posts it to storage with the file last, then confirms it through the received form", () => {
		const { byId, triggered, requests, settle } = startBook();
		expect(byId("form").getAttribute("data-upload-state")).toBe("uploading");
		expect(triggered).toEqual([{ type: "upload-media", on: "start" }]);
		const start = byId("start");
		expect(start.querySelector<HTMLInputElement>('input[name="fileName"]')?.value).toBe("book.epub");
		expect(start.querySelector<HTMLInputElement>('input[name="byteLength"]')?.value).toBe("2");

		settle(STAGED_FRAGMENT);

		const [request] = requests;
		expect(request.method).toBe("POST");
		expect(request.url).toBe(STORAGE_URL);
		const body = request.body;
		assert(body);
		expect(Array.from(body.keys())).toEqual(["key", "success_action_status", "file"]);
		expect(body.get("key")).toBe("pending/abc/original");

		request.progress({ loaded: 1024, total: 2048, lengthComputable: true });
		expect(byId("label").textContent).toBe("Uploading 1 KB of 2 KB (50%)");

		request.respond(201);
		expect(triggered).toEqual([
			{ type: "upload-media", on: "start" },
			{ type: "upload-received", on: "received" },
		]);
	});

	it.each([
		{ answer: "a status other than 201", act: (request: FakeRequest) => request.respond(403) },
		{ answer: "a network failure", act: (request: FakeRequest) => request.fail() },
	])("reports storage answering with $answer as a failed upload", ({ act }) => {
		const { byId, triggered, requests, settle } = startBook();
		settle(STAGED_FRAGMENT);
		act(requests[0]);

		expect(byId("error").textContent).toBe("Failed");
		expect(triggered.map((event) => event.type)).toEqual(["upload-media"]);
	});

	it("names a staged answer with no chosen file a bug", () => {
		const { input, settle, listenerErrors } = startBook();
		Object.defineProperty(input, "files", { configurable: true, value: [] });

		settle(STAGED_FRAGMENT);
		expect(listenerErrors).toEqual(["a staged upload must have its file chosen"]);
	});

	it("restarts the book flow when the form is submitted after a failed upload, without a native submit", () => {
		const { dom, byId, triggered, htmxEvent } = startBook();
		htmxEvent("start", "htmx:responseError");
		expect(byId("error").textContent).toBe("Failed");

		const submit = new dom.window.Event("submit", { bubbles: true, cancelable: true });
		byId("form").dispatchEvent(submit);

		expect(submit.defaultPrevented).toBe(true);
		expect(triggered.map((event) => event.type)).toEqual(["upload-media", "upload-media"]);
		expect(byId("error").hidden).toBe(true);
	});

	it("does nothing when the form is submitted with no file chosen", () => {
		const { dom, triggered, byId } = setup();

		const submit = new dom.window.Event("submit", { bubbles: true, cancelable: true });
		byId("form").dispatchEvent(submit);

		expect(submit.defaultPrevented).toBe(true);
		expect(triggered).toEqual([]);
	});

	it("leaves other forms' submits alone", () => {
		const { dom, triggered, byId } = setup();

		const submit = new dom.window.Event("submit", { bubbles: true, cancelable: true });
		byId("other-form").dispatchEvent(submit);

		expect(submit.defaultPrevented).toBe(false);
		expect(triggered).toEqual([]);
	});
});

describe("initUploadDropzone when choosing a file waits for Send", () => {
	it("keeps a chosen file in the input, names it and clears an earlier error, without uploading", () => {
		const { byId, choose, file, input, triggered } = setup({ uploadOnChoose: false });
		byId("error").textContent = "Earlier";
		byId("error").hidden = false;
		input.setAttribute("aria-invalid", "true");

		choose(file(["PK"], "book.epub", "application/epub+zip"));

		expect(byId("primary").textContent).toBe("book.epub");
		expect(byId("error").hidden).toBe(true);
		expect(input.hasAttribute("aria-invalid")).toBe(false);
		expect(triggered).toEqual([]);
	});

	it("keeps a dropped file in the input without uploading", () => {
		const { dom, byId, input, file, triggered } = setup({ uploadOnChoose: false });
		Object.defineProperty(input, "files", { configurable: true, writable: true, value: [] });
		const dropped = [file(["https://a.example"], "links.txt", "text/plain")];
		const drop = new dom.window.Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(drop, "dataTransfer", { value: { files: dropped } });

		byId("zone").dispatchEvent(drop);

		expect(input.files).toBe(dropped);
		expect(byId("primary").textContent).toBe("links.txt");
		expect(triggered).toEqual([]);
	});

	it("leaves the dropzone alone when the picker closes without a file", () => {
		const { dom, byId, input, triggered } = setup({ uploadOnChoose: false });
		Object.defineProperty(input, "files", { configurable: true, value: [] });
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

		expect(byId("primary").textContent).toBe("Choose a file");
		expect(triggered).toEqual([]);
	});

	it("uploads the kept file when the form is submitted", () => {
		const { dom, choose, file, triggered, byId } = setup({ uploadOnChoose: false });
		choose(file(["https://a.example"], "links.txt", "text/plain"));

		byId("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));

		expect(triggered).toEqual([{ type: "upload-links", on: "form" }]);
	});
});

describe("initUploadDropzone never asks Readplace for Siren", () => {
	it("leaves every Readplace request to htmx and makes its own only to storage", () => {
		const { choose, file, requests, settle, triggered } = setup();
		choose(file(["https://a.example"], "links.txt", "text/plain"));
		choose(file(["PK"], "book.epub", "application/epub+zip"));
		settle(STAGED_FRAGMENT);
		requests[0].respond(201);

		expect(requests.map((request) => request.url)).toEqual([STORAGE_URL]);
		expect(triggered.map((event) => event.type)).toEqual(["upload-links", "upload-media", "upload-received"]);
	});
});
