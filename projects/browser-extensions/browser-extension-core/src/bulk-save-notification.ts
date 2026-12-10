import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { browserExtension } from "@packages/translations/browser-extension";
import type { GuardedResult } from "./auth/auth.types";
import { summarizeBulkSave } from "./popup/save-all-tabs";
import type { BulkSaveResult } from "./reading-list/reading-list.types";

const { t } = translator(browserExtension, DEFAULT_LOCALE);

export const BULK_SAVE_FAILED_TITLE = t("notification.bulkSave.failedTitle");
const BULK_SAVE_FAILED_MESSAGE = t("notification.bulkSave.failedMessage");

export function bulkSaveNotification(params: {
	outcome: GuardedResult<BulkSaveResult>;
	tabCount: number;
	saveableCount: number;
}): { title: string; message: string } {
	if (!params.outcome.ok) {
		if (params.outcome.reason === "not-logged-in") {
			return {
				title: t("notification.bulkSave.signedOutTitle"),
				message: t("notification.bulkSave.signedOutMessage"),
			};
		}
		return { title: BULK_SAVE_FAILED_TITLE, message: BULK_SAVE_FAILED_MESSAGE };
	}
	const { title, summary, tooBig } = summarizeBulkSave({
		result: params.outcome.value,
		tabCount: params.tabCount,
		saveableCount: params.saveableCount,
	});
	const lines = [summary];
	if (tooBig !== null) lines.push(tooBig);
	if (params.outcome.value.unauthorized) lines.push(t("notification.bulkSave.signInForRest"));
	return { title, message: lines.join("\n") };
}
