import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READLIST_PURPOSE_MAX_LENGTH } from "@packages/domain/readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render } from "@packages/web-shell";

import type { WizardStep } from "../../shared/wizard/wizard.types";

const { t } = readerTranslator(hutchReadlist);

const PURPOSE_STEP_TEMPLATE = readFileSync(
	join(__dirname, "readlist-purpose-step.template.html"),
	"utf-8",
);

export interface ReadlistPreferencesWizardViewModel {
	purpose: string;
}

export const READLIST_PREFERENCES_WIZARD_ID = "readlist-preferences-wizard";

export const READLIST_PREFERENCES_WIZARD_KEY = "readlist-preferences";

export function readlistPreferencesStep(): WizardStep<ReadlistPreferencesWizardViewModel> {
	return {
		id: "purpose",
		title: t("readlistPurpose.step.title"),
		description: t("readlistPurpose.step.description"),
		template: ({ values, field }) =>
			render(PURPOSE_STEP_TEMPLATE, {
				purpose: values.purpose ?? "",
				fieldId: `${field.idPrefix}-purpose`,
				errorId: field.errorId,
				invalid: field.invalid,
				autofocus: field.autofocus,
				required: true,
				maxLength: READLIST_PURPOSE_MAX_LENGTH,
			}),
	};
}
