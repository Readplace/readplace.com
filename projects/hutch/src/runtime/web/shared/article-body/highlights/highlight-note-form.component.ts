import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HIGHLIGHT_NOTE_MAX_LENGTH, type HighlightId } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render, renderInFlightDots } from "@packages/web-shell";

const TEMPLATE = readFileSync(
	join(__dirname, "highlight-note-form.template.html"),
	"utf-8",
);

const { t } = translator(hutchReader, DEFAULT_LOCALE);

export const HIGHLIGHT_NOTE_FIELD = "note";

export const HIGHLIGHT_NOTE_LABEL = t("articleBody.highlightNote.label");

export const HIGHLIGHT_NOTE_FAILURE = t("articleBody.highlightNote.failure");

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
		fieldLabel: HIGHLIGHT_NOTE_LABEL,
		maxLength: HIGHLIGHT_NOTE_MAX_LENGTH,
		failureMessage: HIGHLIGHT_NOTE_FAILURE,
		commitLabel: t("articleBody.highlightNote.save"),
		loaderHtml: LOADER_HTML,
	}).trim();
}
