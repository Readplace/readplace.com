import type { Response } from "express";
import { sendComponent } from "@packages/web-shell";
import { HxRedirectPage } from "../../hx-redirect-page";
import {
	renderUploadDropzoneRefusal,
	renderUploadDropzoneStaged,
} from "../../shared/upload-dropzone/upload-dropzone.component";
import { ALL_READLIST_PATH } from "../readlist/readlist.url";
import { UPLOAD_FAILED_MESSAGE, type UploadErrorCode, uploadErrorMessageOf } from "./upload.error";
import type { UploadOutcomeWriters, UploadWriteContext } from "./upload.outcome";
import { type UploadProtocol, UPLOAD_OUTCOME_HTML, writeStartPage } from "./upload.page";
import { type TranscriptRefusalReason, bookQuotaMessageOf, uploadRefusalCopyOf } from "./upload.refusal";

function refuse(res: Response, message: string): void {
	res.status(422).type("html").send(renderUploadDropzoneRefusal(message));
}

function redirect(res: Response, context: UploadWriteContext, url: string): void {
	sendComponent(context.req, res, HxRedirectPage(url));
}

function errorWriter(code: UploadErrorCode): (res: Response, _outcome: unknown, context: UploadWriteContext) => void {
	return (res, _outcome, context) => {
		refuse(res, uploadErrorMessageOf({ code, kinds: context.kinds }));
	};
}

function refusalWriter(
	reason: TranscriptRefusalReason,
): (res: Response, _outcome: unknown, context: UploadWriteContext) => void {
	return (res, _outcome, context) => {
		refuse(res, uploadRefusalCopyOf(context.transcriptAllowanceSeconds)[reason]);
	};
}

const UPLOAD_OUTCOME_HTMX: UploadOutcomeWriters = {
	staged: (res, outcome) => {
		res.type("html").send(
			renderUploadDropzoneStaged({
				url: outcome.post.url,
				fields: outcome.post.fields,
				receivedAction: `/upload/${outcome.uploadId}/received`,
			}),
		);
	},
	committed: (res, _outcome, context) => {
		redirect(res, context, ALL_READLIST_PATH);
	},
	"staged-for-review": (res, outcome, context) => {
		redirect(res, context, `/upload/${outcome.uploadId}`);
	},
	continue: UPLOAD_OUTCOME_HTML.continue,
	failed: (res) => {
		refuse(res, UPLOAD_FAILED_MESSAGE);
	},
	upload_unsupported_type: errorWriter("upload_unsupported_type"),
	upload_too_large: errorWriter("upload_too_large"),
	upload_not_received: errorWriter("upload_not_received"),
	upload_session_not_found: errorWriter("upload_session_not_found"),
	"transcript-quota": refusalWriter("transcript-quota"),
	"transcript-too-long": refusalWriter("transcript-too-long"),
	"unreadable-audio": refusalWriter("unreadable-audio"),
	"no-audio-track": refusalWriter("no-audio-track"),
	"book-quota": (res, outcome) => {
		refuse(res, bookQuotaMessageOf(outcome.retryAt));
	},
};

export const UPLOAD_PROTOCOL_HTMX: UploadProtocol = {
	start: writeStartPage,
	writers: UPLOAD_OUTCOME_HTMX,
	s3SuccessAction: () => ({ status: "201" }),
};
