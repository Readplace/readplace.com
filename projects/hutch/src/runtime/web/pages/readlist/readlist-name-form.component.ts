import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READLIST_LABEL_MAX_LENGTH } from "@packages/domain/readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, renderInFlightDots } from "@packages/web-shell";

const TEMPLATE = readFileSync(join(__dirname, "readlist-name-form.template.html"), "utf-8");

const { t } = readerTranslator(hutchReadlist);

export const READLIST_NAME_FIELD = "label";

export function readlistNameLabel(): string {
	return t("readlistName.label");
}

export function readlistNamePlaceholder(): string {
	return t("readlistName.placeholder");
}

export const READLIST_CLIENT_SCRIPT =
	'<script src="/client-dist/readlist.client.js" defer></script>';

const LOADER_HTML = renderInFlightDots("readlist-name-form__loader in-flight-dots");

export function renderReadlistNameForm(input: {
	key: string;
	popoverId: string | undefined;
	action: string;
	inputId: string;
	value: string;
	commitLabel: string;
	failureMessage: string;
	error?: string;
	hiddenFields: readonly { name: string; value: string }[];
	smart?: { fieldsHtml: string; commitLabel: string };
}): string {
	return render(TEMPLATE, {
		...input,
		smartFieldsHtml: input.smart?.fieldsHtml,
		smartCommitLabel: input.smart?.commitLabel,
		field: READLIST_NAME_FIELD,
		fieldLabel: readlistNameLabel(),
		placeholder: readlistNamePlaceholder(),
		maxLength: READLIST_LABEL_MAX_LENGTH,
		loaderHtml: LOADER_HTML,
	});
}
