import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READLIST_PURPOSE_MAX_LENGTH } from "@packages/domain/readlist";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, renderConfirmPopover, withInternalTracking } from "@packages/web-shell";

import { renderReadlistNameForm } from "./readlist-name-form.component";

export const READLIST_CREATE_POPOVER_ID = "readlist-create";

const SMART_TEMPLATE = readFileSync(join(__dirname, "readlist-create-smart.template.html"), "utf-8");

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

export interface ReadlistCreateSmartOption {
	checked: boolean;
	purpose: string;
}

export function readlistCreateAction(path: string): string {
	return withInternalTracking(path, { source: "queue-nav", content: "new-readlist" });
}

export function renderReadlistCreateForm(input: {
	popoverId: string;
	key: string;
	action: string;
	value: string;
	error?: string;
	hiddenFields: readonly { name: string; value: string }[];
	smart?: ReadlistCreateSmartOption;
}): string {
	const { smart } = input;
	return renderReadlistNameForm({
		key: input.key,
		popoverId: input.popoverId,
		action: input.action,
		inputId: `${input.popoverId}-name`,
		value: input.value,
		commitLabel: t("readlistCreate.submit"),
		failureMessage: t("readlistCreate.failure"),
		error: input.error,
		hiddenFields: input.hiddenFields,
		smart:
			smart === undefined
				? undefined
				: {
					fieldsHtml: render(SMART_TEMPLATE, {
						...smart,
						inputId: `${input.popoverId}-purpose`,
						maxLength: READLIST_PURPOSE_MAX_LENGTH,
					}),
					commitLabel: t("readlistSmart.create.submit"),
				},
	});
}

export const READLIST_CREATE_INLINE_ID = "create-readlist";

export function renderReadlistCreateInline(input: {
	action: string;
	value: string;
	error: string | undefined;
	hiddenFields: readonly { name: string; value: string }[];
	smart: ReadlistCreateSmartOption;
}): string {
	return renderReadlistNameForm({
		key: READLIST_CREATE_INLINE_ID,
		popoverId: undefined,
		action: input.action,
		inputId: `${READLIST_CREATE_INLINE_ID}-name`,
		value: input.value,
		commitLabel: t("readlistCreate.submit"),
		failureMessage: t("readlistCreate.failure"),
		error: input.error,
		hiddenFields: input.hiddenFields,
		smart: {
			fieldsHtml: render(SMART_TEMPLATE, {
				...input.smart,
				inputId: `${READLIST_CREATE_INLINE_ID}-purpose`,
				maxLength: READLIST_PURPOSE_MAX_LENGTH,
			}),
			commitLabel: t("readlistSmart.create.submit"),
		},
	});
}

export function renderReadlistCreate(input: {
	popoverId: string;
	key: string;
	action: string;
	hiddenFields: readonly { name: string; value: string }[];
	smart?: ReadlistCreateSmartOption;
}): string {
	return renderConfirmPopover({
		id: input.popoverId,
		key: input.key,
		title: t("readlistCreate.title"),
		body: "",
		actionsHtml: renderReadlistCreateForm({ ...input, value: "" }),
	});
}
