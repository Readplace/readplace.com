import assert from "node:assert/strict";
import { BOOK } from "@packages/media-contracts";
import { parseHTML } from "linkedom";
import {
	renderUploadDropzone,
	renderUploadDropzoneRefusal,
	renderUploadDropzoneStaged,
	UPLOAD_DROPZONE_SCRIPT,
	UPLOAD_DROPZONE_STYLES,
	type UploadDropzoneInput,
} from "./upload-dropzone.component";

const BASE_INPUT: UploadDropzoneInput = {
	importAction: "/import?utm_source=test",
	uploadStartAction: "/upload?utm_source=test",
	bookFallbackHref: "/upload?utm_source=test",
	idPrefix: "test",
	formId: "test-upload-form",
	showSubmit: true,
	uploadOnChoose: true,
	kinds: [BOOK],
};

function renderForm(overrides: Partial<UploadDropzoneInput> = {}) {
	const { document } = parseHTML(`<!doctype html><html><body>${renderUploadDropzone({ ...BASE_INPUT, ...overrides })}</body></html>`);
	const form = document.querySelector("form[data-upload-dropzone]");
	assert(form, "the dropzone must render its form");
	return { document, form };
}

describe("renderUploadDropzone", () => {
	it("posts the file to the import action as multipart, natively and through htmx when the client triggers it", () => {
		const { form } = renderForm();

		expect(form.getAttribute("action")).toBe("/import?utm_source=test");
		expect(form.getAttribute("method")).toBe("POST");
		expect(form.getAttribute("enctype")).toBe("multipart/form-data");
		expect(form.getAttribute("data-upload-state")).toBe("idle");
		expect(form.getAttribute("data-test-form")).toBe("upload-file");
		expect(form.getAttribute("hx-post")).toBe("/import?utm_source=test");
		expect(form.getAttribute("hx-trigger")).toBe("upload-links");
		expect(form.getAttribute("hx-target")).toBe("next [data-upload-dropzone-staging]");
		expect(form.getAttribute("hx-swap")).toBe("innerHTML");
	});

	it("starts a media upload through a hidden htmx form outside the file form, answering into the staging slot", () => {
		const { document } = renderForm();

		const start = document.querySelector("form[data-upload-dropzone-start]");
		assert(start, "the dropzone must render its start form");
		expect(start.closest("form[data-upload-dropzone]")).toBeNull();
		expect(start.getAttribute("hx-post")).toBe("/upload?utm_source=test");
		expect(start.getAttribute("hx-trigger")).toBe("upload-media");
		expect(start.getAttribute("hx-target")).toBe("next [data-upload-dropzone-staging]");
		expect(Array.from(start.querySelectorAll("input"), (input) => input.getAttribute("name"))).toEqual([
			"fileName",
			"byteLength",
		]);
		expect(document.querySelector("[data-upload-dropzone-root] > [data-upload-dropzone-staging]")).not.toBeNull();
	});

	it("names the file input after the id prefix", () => {
		const { form } = renderForm({ idPrefix: "add-article" });

		const input = form.querySelector('input[type="file"]');
		assert(input, "the dropzone must render a file input");
		expect(input.getAttribute("id")).toBe("add-article-file");
		expect(input.getAttribute("name")).toBe("file");
		expect(input.hasAttribute("required")).toBe(true);
	});

	it("names the formats and both caps", () => {
		const { form } = renderForm();

		const meta = form.querySelector("[data-upload-dropzone-meta]");
		assert(meta, "the dropzone must name the formats and caps");
		expect(meta.textContent).toBe(
			"HTML, JSON, or plain text · Max 4.5 MB · Up to 2,000 links · or a DRM-free EPUB up to 200 MB",
		);
	});

	it("hands the client each offered kind's accept list and byte cap and the import cap", () => {
		const { form } = renderForm();

		const kinds = Array.from(form.querySelectorAll("[data-upload-kind]"));
		expect(kinds.map((kind) => kind.getAttribute("data-upload-kind"))).toEqual(["book"]);
		expect(kinds[0].getAttribute("data-accept")).toBe("application/epub+zip,.epub");
		expect(kinds[0].getAttribute("data-max-bytes")).toBe(String(200 * 1024 * 1024));
		expect(kinds[0].getAttribute("data-message-too-large")).toBe("That book is too large. The limit is 200 MB.");
		expect(Number(form.getAttribute("data-import-max-bytes"))).toBeGreaterThan(0);
	});

	it("names its form with the given id", () => {
		expect(renderForm({ formId: "add-article-upload-form" }).form.getAttribute("id")).toBe("add-article-upload-form");
	});

	it("tells the client whether choosing a file starts the upload", () => {
		expect(renderForm({ uploadOnChoose: true }).form.getAttribute("data-upload-on-choose")).toBe("true");
		expect(renderForm({ uploadOnChoose: false }).form.getAttribute("data-upload-on-choose")).toBe("false");
	});

	it("leaves the Upload button out when the caller supplies its own submit", () => {
		expect(renderForm({ showSubmit: false }).form.querySelector('[data-test-action="upload-file"]')).toBeNull();
	});

	it("tells a reader with a file over the import cap to split the export", () => {
		const { form } = renderForm();

		expect(form.getAttribute("data-message-import-too-large")).toContain(
			"split the export into smaller files and import them one at a time",
		);
		expect(form.getAttribute("data-message-unsupported")).toBe(
			"That file type isn't supported. Choose a list of links (HTML, JSON, CSV, or plain text) or a DRM-free EPUB.",
		);
		expect(form.getAttribute("data-message-failed")).toBe("The upload didn't go through. Try again.");
	});

	it("leaves the input and the submit enabled", () => {
		const { form } = renderForm();

		expect(form.querySelector('input[type="file"]')?.hasAttribute("disabled")).toBe(false);
		expect(form.querySelector('[data-test-action="upload-file"]')?.hasAttribute("disabled")).toBe(false);
	});

	it("carries the sign-in href only when one is given", () => {
		expect(renderForm().form.hasAttribute("data-sign-in-href")).toBe(false);
		expect(renderForm({ signInHref: "/signup?return=%2Fupload" }).form.getAttribute("data-sign-in-href")).toBe(
			"/signup?return=%2Fupload",
		);
	});

	it("links a reader without script to the book upload page", () => {
		const { form } = renderForm();

		const noscript = form.querySelector("noscript");
		assert(noscript, "the dropzone must carry a no-script fallback");
		expect(noscript.innerHTML).toContain('href="/upload?utm_source=test"');
	});

	it("ships the dragover state and the client bundle alongside the markup", () => {
		expect(UPLOAD_DROPZONE_STYLES).toContain(".upload-dropzone--dragover");
		expect(UPLOAD_DROPZONE_SCRIPT).toBe('<script src="/client-dist/upload-dropzone.client.js" defer></script>');
	});
});

describe("renderUploadDropzoneStaged", () => {
	it("renders the storage form's presigned fields with no file input, and the received form", () => {
		const { document } = parseHTML(
			`<!doctype html><html><body>${renderUploadDropzoneStaged({
				url: "https://media.example/bucket",
				fields: { key: "pending/abc/original", success_action_status: "201" },
				receivedAction: "/upload/abc/received",
			})}</body></html>`,
		);

		const storage = document.querySelector("form[data-upload-dropzone-storage]");
		assert(storage, "the fragment must carry the storage form");
		expect(storage.getAttribute("action")).toBe("https://media.example/bucket");
		expect(
			Array.from(storage.querySelectorAll("input"), (input) => [input.getAttribute("name"), input.getAttribute("value")]),
		).toEqual([
			["key", "pending/abc/original"],
			["success_action_status", "201"],
		]);
		const received = document.querySelector("form[data-upload-dropzone-received]");
		expect(received?.getAttribute("hx-post")).toBe("/upload/abc/received");
		expect(received?.getAttribute("hx-trigger")).toBe("upload-received");
		expect(received?.getAttribute("hx-target")).toBe("closest [data-upload-dropzone-staging]");
	});
});

describe("renderUploadDropzoneRefusal", () => {
	it("escapes the message it carries", () => {
		expect(renderUploadDropzoneRefusal("Too <b>big</b>")).toBe(
			"<p data-upload-dropzone-refusal>Too &lt;b&gt;big&lt;/b&gt;</p>",
		);
	});
});
