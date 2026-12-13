import type { InboxLinkSaveState } from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";

const { t } = readerTranslator(inbox);

export type SaveButtonState = "saved" | "saving" | "unsaved";

export interface InboxSaveButtonViewModel {
	label: string;
	ariaLabel: string;
	saveState: SaveButtonState;
	iconName: string | undefined;
}

function saveButtonCopy() {
	return {
		saved: {
			label: t("inboxSaveButton.saved"),
			ariaLabelKey: "inboxSaveButton.ariaLabel.saved",
			iconName: "check",
		},
		saving: {
			label: t("inboxSaveButton.saving"),
			ariaLabelKey: "inboxSaveButton.ariaLabel.saving",
			iconName: undefined,
		},
		unsaved: {
			label: t("inboxSaveButton.unsaved"),
			ariaLabelKey: "inboxSaveButton.ariaLabel.unsaved",
			iconName: undefined,
		},
	} as const satisfies Record<
		SaveButtonState,
		{ label: string; ariaLabelKey: string; iconName: string | undefined }
	>;
}

export interface SaveButtonLabelReserves {
	reserve1: string;
	reserve2: string;
}

function labelReservesByState(): Record<SaveButtonState, SaveButtonLabelReserves> {
	return {
		saved: { reserve1: saveButtonCopy().saving.label, reserve2: saveButtonCopy().unsaved.label },
		saving: { reserve1: saveButtonCopy().saved.label, reserve2: saveButtonCopy().unsaved.label },
		unsaved: { reserve1: saveButtonCopy().saved.label, reserve2: saveButtonCopy().saving.label },
	};
}

export function saveButtonLabelReserves(saveState: SaveButtonState): SaveButtonLabelReserves {
	return labelReservesByState()[saveState];
}

/** The save button never stops being a save button. A saved link keeps its
 * action, its URL and its method, so re-saving from here is the same POST the
 * unsaved state makes — and lands on the same queue-side upsert the website and
 * the extension re-save through, which bumps `savedAt` and resurfaces a
 * read article as unread. */
export function toInboxSaveButtonViewModel(input: {
	/** Keyed by the link's stored URL. */
	linkSaveStates: ReadonlyMap<string, InboxLinkSaveState>;
	url: string;
	displayUrl: string;
	whenNotSaved: Exclude<SaveButtonState, "saved">;
}): InboxSaveButtonViewModel {
	const saveState = input.linkSaveStates.get(input.url) === "saved" ? "saved" : input.whenNotSaved;
	const copy = saveButtonCopy()[saveState];
	return {
		label: copy.label,
		ariaLabel: t(copy.ariaLabelKey, { url: input.displayUrl }),
		saveState,
		iconName: copy.iconName,
	};
}
