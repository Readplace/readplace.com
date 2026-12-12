import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { render, renderAlert } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import type { UploadErrorCode } from "./upload.error";
import { UPLOAD_FAILED_MESSAGE } from "./upload.error";
import { UPLOAD_STYLES } from "./upload.styles";
import type { UploadRefusal } from "./upload.refusal";
import type { UploadStartViewModel } from "./upload.viewmodel";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

const UPLOAD_TEMPLATE = readFileSync(join(__dirname, "upload.template.html"), "utf-8");
const BOOK_QUOTA_TEMPLATE = readFileSync(join(__dirname, "upload-book-quota.template.html"), "utf-8");

function refusalAlertMessageOf(refusal: UploadRefusal): { text: string } | { html: string } {
	return refusal.reason === "book-quota"
		? { html: render(BOOK_QUOTA_TEMPLATE, { retryAt: refusal.retryAt }) }
		: { text: refusal.message };
}

export type UploadPageState =
	| {
			view: "start";
			start: UploadStartViewModel;
			error?: { code: UploadErrorCode; message: string };
		}
	| {
			view: "staged";
			staged: {
				url: string;
				fields: { name: string; value: string }[];
				heading: string;
				descriptions: readonly string[];
				accept: string;
			};
		}
	| { view: "continue"; uploadId: string }
	| { view: "failed" };

function templateDataOf(state: UploadPageState): object {
	switch (state.view) {
		case "start":
			return {
				start: state.start,
				heading: state.start.heading,
				errorCode: state.error?.code,
				refusalAlertHtml: renderAlert({
					key: "upload-refusal",
					content: state.start.refusal
						? { variant: "error", message: refusalAlertMessageOf(state.start.refusal) }
						: undefined,
				}),
				errorAlertHtml:
					state.error &&
					renderAlert({
						key: "upload",
						content: {
							variant: "error",
							message: { text: state.error.message },
						},
					}),
			};
		case "staged":
			return { staged: state.staged, heading: state.staged.heading };
		case "continue":
			return { continueUploadId: state.uploadId };
		case "failed":
			return {
				failedAlertHtml: renderAlert({
					key: "upload",
					content: {
						variant: "warning",
						message: {
							text: UPLOAD_FAILED_MESSAGE,
						},
					},
				}),
			};
	}
}

export function UploadPage(state: UploadPageState): PageBody {
	return {
		seo: {
			title: t("uploadPage.meta.title"),
			description: t("uploadPage.meta.description"),
			canonicalUrl: "/upload",
			robots: "noindex, follow",
		},
		styles: UPLOAD_STYLES,
		bodyClass: "page-upload",
		content: { html: render(UPLOAD_TEMPLATE, templateDataOf(state)) },
	};
}
