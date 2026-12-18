import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SaveableUrlErrorCode } from "@packages/domain/article";
import { AUDIO, BOOK, VIDEO } from "@packages/media-contracts";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import {
	type AlertContent,
	render,
	renderAlert,
	renderConfirmPopover,
	withInternalTracking,
} from "@packages/web-shell";
import type { SaveTipState } from "../../shared/save-tip/save-tip";
import type { SaveTip } from "../../shared/save-tip/save-tip.component";
import type { ComponentError } from "../../shared/component-error.types";
import { renderUploadDropzone } from "../../shared/upload-dropzone/upload-dropzone.component";
import { DEFAULT_READLIST } from "@packages/domain/readlist";
import { READLIST_SAVE_PATH, readlistReturnQuery, type ReadlistUrlState } from "./readlist.url";
import type { ImportSkippedViewModel } from "./readlist.viewmodel";
import { UPLOAD_ENTRY_HREFS } from "../upload/upload-entry-ctas";

const CONTROL_TEMPLATE = readFileSync(join(__dirname, "readlist-add-link.template.html"), "utf-8");
const FORM_TEMPLATE = readFileSync(join(__dirname, "readlist-add-link-form.template.html"), "utf-8");
const TABS_TEMPLATE = readFileSync(join(__dirname, "readlist-add-link-tabs.template.html"), "utf-8");
const PENDING_TEMPLATE = readFileSync(join(__dirname, "readlist-add-link-pending.template.html"), "utf-8");
const FEEDBACK_TEMPLATE = readFileSync(join(__dirname, "readlist-save-feedback.template.html"), "utf-8");
const SKIPPED_TEMPLATE = readFileSync(join(__dirname, "readlist-save-feedback-skipped.template.html"), "utf-8");

export const ADD_LINK_POPOVER_ID = "add-link";

const { t } = readerTranslator(hutchReadlist);

function addArticleModes() {
	return [
		{ value: "file", label: t("readlistAddArticle.modes.file"), checked: true },
		{ value: "link", label: t("readlistAddArticle.modes.link"), checked: false },
	];
}

function addLinkTitle(): string {
	return t("readlistAddArticle.title");
}

function addLinkFailure(): string {
	return t("readlistAddArticle.failure");
}

interface Attribute {
	name: string;
	value: string;
}

export interface AddLinkFormError {
	message: string;
	code?: SaveableUrlErrorCode;
}

const ADD_ARTICLE_IMPORT_ACTION = withInternalTracking("/import", { source: "queue-add-article", content: "import" });

export function addLinkAction(filters: ReadlistUrlState): string {
	return withInternalTracking(
		`${READLIST_SAVE_PATH}${readlistReturnQuery({ ...filters, readlist: DEFAULT_READLIST.slug, discovery: undefined })}`,
		{ source: "queue", content: "save" },
	);
}

function errorAttributes(error: AddLinkFormError | undefined): Attribute[] {
	if (error === undefined) return [];
	const attributes = [{ name: "data-test-save-error", value: "" }];
	if (error.code !== undefined) attributes.push({ name: "data-test-saveable-url-code", value: error.code });
	return attributes;
}

export function renderAddLinkForm(input: {
	action: string;
	value: string;
	error?: AddLinkFormError;
	dailySaveDetailsHtml?: string;
	pickGesture?: string;
	saveTipState: SaveTipState;
	autoSubmit: boolean;
	autofocus: boolean;
}): string {
	return render(FORM_TEMPLATE, {
		...input,
		error: input.error?.message,
		errorAttributes: errorAttributes(input.error),
		failureMessage: addLinkFailure(),
	});
}

export interface ReadlistAddLink {
	controlHtml: string;
	dialogHtml: string;
	pendingHtml: string;
}

export const NO_ADD_LINK: ReadlistAddLink = { controlHtml: "", dialogHtml: "", pendingHtml: "" };

export function renderReadlistAddLink(input: {
	filters: ReadlistUrlState;
	saveTip: SaveTip;
	saveUrl?: string;
}): ReadlistAddLink {
	const action = addLinkAction(input.filters);
	const form = (surface: { value: string; autoSubmit: boolean; autofocus: boolean }) =>
		renderAddLinkForm({
			action,
			saveTipState: input.saveTip.state,
			...surface,
		});
	if (input.saveUrl !== undefined) {
		return {
			controlHtml: "",
			dialogHtml: "",
			pendingHtml: render(PENDING_TEMPLATE, {
				title: addLinkTitle(),
				formHtml: form({ value: input.saveUrl, autoSubmit: true, autofocus: false }),
			}),
		};
	}
	return {
		controlHtml: render(CONTROL_TEMPLATE, {
			forms: [{ action, bookFallbackHref: UPLOAD_ENTRY_HREFS.addArticleFallback }],
		}),
		dialogHtml: renderConfirmPopover({
			id: ADD_LINK_POPOVER_ID,
			key: ADD_LINK_POPOVER_ID,
			title: addLinkTitle(),
			body: "",
			actionsHtml: [
				render(TABS_TEMPLATE, {
					modes: addArticleModes(),
					linkFormHtml: form({ value: "", autoSubmit: false, autofocus: false }),
					dropzoneHtml: renderUploadDropzone({
						importAction: ADD_ARTICLE_IMPORT_ACTION,
						uploadStartAction: UPLOAD_ENTRY_HREFS.addArticleStart,
						bookFallbackHref: UPLOAD_ENTRY_HREFS.addArticleFallback,
						idPrefix: "add-article",
						formId: "add-article-upload-form",
						showSubmit: false,
						uploadOnChoose: false,
						kinds: [BOOK, AUDIO, VIDEO],
					}),
				}),
				input.saveTip.html,
			].join("\n"),
		}),
		pendingHtml: "",
	};
}

interface FeedbackItem {
	attributes: Attribute[];
	html: string;
}

function saveErrorItem(error: ComponentError | undefined, code: SaveableUrlErrorCode | undefined, dailySaveNoticeHtml: string | undefined): FeedbackItem[] {
	if (!error?.message) return [];
	return [
		{
			attributes: errorAttributes({ message: error.message, code }),
			html: renderAlert({
				key: "save-link-error",
				content: {
					variant: "error",
					title: { text: t("readlistAddArticle.saveError"), element: "p" },
					message: dailySaveNoticeHtml ? { html: dailySaveNoticeHtml } : { text: error.message },
				},
			}),
		},
	];
}

function importFlashItem(importFlash: string | undefined): FeedbackItem[] {
	if (importFlash === undefined) return [];
	const content: AlertContent = { variant: "info", message: { text: importFlash } };
	return [{ attributes: [{ name: "data-test-import-flash", value: "" }], html: renderAlert({ key: "import-result", content }) }];
}

function importSkippedItem(skipped: ImportSkippedViewModel | undefined): FeedbackItem[] {
	if (skipped === undefined || skipped.entries.length === 0) return [];
	return [
		{
			attributes: [{ name: "data-test-import-skipped", value: "" }],
			html: renderAlert({
				key: "import-skipped",
				content: {
					variant: "error",
					title: { text: t("readlistSaveFeedback.importSkipped"), element: "p" },
					message: { html: render(SKIPPED_TEMPLATE, skipped) },
				},
			}),
		},
	];
}

export function renderReadlistSaveFeedback(input: {
	dailySaveNoticeHtml?: string;
	errors?: ComponentError[];
	saveErrorCode?: SaveableUrlErrorCode;
	importFlash?: string;
	importSkipped?: ImportSkippedViewModel;
}): string {
	return render(FEEDBACK_TEMPLATE, {
		items: [
			...saveErrorItem(input.errors?.[0], input.saveErrorCode, input.dailySaveNoticeHtml),
			...importFlashItem(input.importFlash),
			...importSkippedItem(input.importSkipped),
		],
	});
}
