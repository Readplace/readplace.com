import { INBOX_ADDRESS_MAX_PER_USER } from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import type { AlertContent } from "@packages/web-shell";

import { saveQueuedNotice } from "../../api/save-queued-siren";
import {
	readlistCreateRejections,
	READLIST_ERROR_LIMIT,
	READLIST_ERROR_PIN_LIMIT,
	READLIST_ERROR_UNKNOWN_READLIST,
	readlistLimitMessage,
	READLIST_NOTICE_SAVE_QUEUED,
	readlistPinLimitMessage,
	readlistRenameRejections,
} from "./readlist.error";

function errorAlert(alert: { title: string; body: string }): AlertContent {
	return {
		variant: "error",
		title: { text: alert.title, element: "p" },
		message: { text: alert.body },
	};
}

const { t } = readerTranslator(hutchReadlist);

function renameAlertTitle() {
	return t("readlistAlerts.renameTitle");
}

function createAlertTitle() {
	return t("readlistAlerts.createTitle");
}

function alerts(): Record<string, AlertContent> {
	return {
		[READLIST_ERROR_LIMIT]: errorAlert({
			title: t("readlistAlerts.limitTitle"),
			body: readlistLimitMessage(),
		}),
		[READLIST_ERROR_UNKNOWN_READLIST]: errorAlert({
			title: t("readlistAlerts.notFound.title"),
			body: t("readlistAlerts.notFound.body"),
		}),
		[READLIST_ERROR_PIN_LIMIT]: errorAlert({
			title: t("readlistNav.pin.alerts.limit.title"),
			body: readlistPinLimitMessage(),
		}),
		[READLIST_NOTICE_SAVE_QUEUED]: { variant: "info", message: { text: saveQueuedNotice() } },
		...Object.fromEntries(
			Object.entries(readlistRenameRejections()).map(([reason, rejection]) => [
				`rename_${reason}`,
				errorAlert({ title: renameAlertTitle(), body: rejection.message }),
			]),
		),
		...Object.fromEntries(
			Object.entries(readlistCreateRejections()).map(([reason, rejection]) => [
				`create_${reason}`,
				errorAlert({ title: createAlertTitle(), body: rejection.message }),
			]),
		),
	};
}

export function inboxUnavailableAlert(): AlertContent {
	return {
		variant: "error",
		title: { text: t("readlistAlerts.inboxUnavailable.title"), element: "p" },
		message: { text: t("readlistAlerts.inboxUnavailable.body") },
	};
}

export function inboxLimitAlert(): AlertContent {
	return errorAlert({
		title: t("readlistInboxes.create.alerts.limit.title"),
		body: t("readlistInboxes.create.alerts.limit.body", { max: INBOX_ADDRESS_MAX_PER_USER }),
	});
}

export function inboxCreateFailedAlert(): AlertContent {
	return errorAlert({
		title: t("readlistInboxes.create.alerts.failed.title"),
		body: t("readlistInboxes.create.alerts.failed.body"),
	});
}

function gmailSaveAlertTitle() {
	return t("readlistAlerts.gmail.title");
}

export function gmailSelectionAlert(): AlertContent {
	return errorAlert({
		title: gmailSaveAlertTitle(),
		body: t("readlistAlerts.gmail.selection"),
	});
}

export function gmailUnavailableAlert(): AlertContent {
	return errorAlert({
		title: gmailSaveAlertTitle(),
		body: t("readlistAlerts.gmail.unavailable"),
	});
}

export function readlistAlertFor(query: Record<string, unknown>): AlertContent | undefined {
	const code = typeof query.queue_error === "string" ? query.queue_error : undefined;
	if (code === undefined) return undefined;
	return Object.hasOwn(alerts(), code) ? alerts()[code] : undefined;
}
