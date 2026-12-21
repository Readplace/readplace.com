import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HIGHLIGHT_NOTE_MAX_LENGTH, type HighlightId } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render, renderInFlightDots } from "@packages/web-shell";

const TEMPLATE = readFileSync(
	join(__dirname, "highlight-note-form.template.html"),
	"utf-8",
);

const { t } = readerTranslator(hutchReader);

export const HIGHLIGHT_NOTE_FIELD = "note";

export function highlightNoteLabel(): string {
	return t("articleBody.highlightNote.label");
}

export function highlightNoteFailure(): string {
	return t("articleBody.highlightNote.failure");
}

export type HighlightNoteRefusal = "passage";

export type HighlightNoteFormLocal = { action: "create" } | { action: "note"; highlightId: HighlightId };

const LOADER_HTML = renderInFlightDots(
	"readlist-name-form__loader in-flight-dots",
);

export function renderHighlightNoteForm(input: {
	popoverId?: string;
	key: string;
	inputId: string;
	action: string;
	value: string;
	error?: string;
	refusal?: HighlightNoteRefusal;
	hiddenFields: readonly { name: string; value: string }[];
	answersInPlace: boolean;
	pushesHistory: boolean;
	autofocus: boolean;
	local: HighlightNoteFormLocal | undefined;
	noteEditor: boolean;
	deleteTriggerHtml?: string;
}): string {
	return render(TEMPLATE, {
		...input,
		field: HIGHLIGHT_NOTE_FIELD,
		fieldLabel: highlightNoteLabel(),
		maxLength: HIGHLIGHT_NOTE_MAX_LENGTH,
		failureMessage: highlightNoteFailure(),
		commitLabel: t("articleBody.highlightNote.save"),
		loaderHtml: LOADER_HTML,
	}).trim();
}
