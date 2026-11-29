import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_IMPORT_FILE_BYTES } from "@packages/domain/import-session";
import type { MediaKindManifest } from "@packages/media-contracts";
import { render } from "@packages/web-shell";
import { importRefusalMessage } from "../../pages/import/import.error";
import { IMPORT_LIMITS } from "../../pages/import/import.limits";
import { uploadFormatsOf } from "../../pages/upload/upload-copy";
import { acceptAttributeOf } from "../../pages/upload/upload.viewmodel";

export { UPLOAD_DROPZONE_STYLES } from "./upload-dropzone.styles";

export const UPLOAD_DROPZONE_SCRIPT = `<script src="/client-dist/upload-dropzone.client.js" defer></script>`;

const UPLOAD_DROPZONE_TEMPLATE = readFileSync(join(__dirname, "upload-dropzone.template.html"), "utf-8");

const STAGED_TEMPLATE = `<form method="POST" action="{{url}}" enctype="multipart/form-data" data-upload-dropzone-storage>{{#each fields}}<input type="hidden" name="{{name}}" value="{{value}}">{{/each}}</form>
<form hx-post="{{receivedAction}}" hx-trigger="upload-received" hx-target="closest [data-upload-dropzone-staging]" hx-swap="innerHTML" data-upload-dropzone-received></form>`;

const REFUSAL_TEMPLATE = `<p data-upload-dropzone-refusal>{{message}}</p>`;

function messagesOf(kinds: readonly MediaKindManifest[]) {
	return {
		unsupported: `That file type isn't supported. Choose a list of links (HTML, JSON, CSV, or plain text) or ${uploadFormatsOf(kinds)}.`,
		importTooLarge: importRefusalMessage("import_too_large"),
		failed: "The upload didn't go through. Try again.",
	};
}

function offeredKindOf(kind: MediaKindManifest) {
	return {
		name: kind.name,
		accept: [...Object.keys(kind.accepts), acceptAttributeOf([kind])].join(","),
		maxBytes: kind.uploadCeilingBytes,
		ceilingLabel: kind.ceilingLabel,
		format: uploadFormatsOf([kind]),
		tooLarge: `That ${kind.label.toLowerCase()} is too large. The limit is ${kind.ceilingLabel}.`,
	};
}

export interface UploadDropzoneInput {
	readonly importAction: string;
	readonly uploadStartAction: string;
	readonly bookFallbackHref: string;
	readonly signInHref?: string;
	readonly idPrefix: string;
	readonly formId: string;
	readonly showSubmit: boolean;
	readonly uploadOnChoose: boolean;
	readonly kinds: readonly MediaKindManifest[];
}

export function renderUploadDropzone(input: UploadDropzoneInput): string {
	return render(UPLOAD_DROPZONE_TEMPLATE, {
		...input,
		offeredKinds: input.kinds.map(offeredKindOf),
		importMaxBytes: MAX_IMPORT_FILE_BYTES,
		limits: IMPORT_LIMITS,
		messages: messagesOf(input.kinds),
	});
}

export function renderUploadDropzoneStaged(staged: {
	readonly url: string;
	readonly fields: Readonly<Record<string, string>>;
	readonly receivedAction: string;
}): string {
	return render(STAGED_TEMPLATE, {
		url: staged.url,
		fields: Object.entries(staged.fields).map(([name, value]) => ({ name, value })),
		receivedAction: staged.receivedAction,
	});
}

export function renderUploadDropzoneRefusal(message: string): string {
	return render(REFUSAL_TEMPLATE, { message });
}
