import { INBOX_ADDRESS_MAX_PER_USER } from "@packages/domain/inbox";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import type { AlertContent } from "@packages/web-shell";

import { SAVE_QUEUED_NOTICE } from "../../api/save-queued-siren";
import {
	READLIST_CREATE_REJECTIONS,
	READLIST_ERROR_LIMIT,
	READLIST_ERROR_PIN_LIMIT,
	READLIST_ERROR_UNKNOWN_READLIST,
	READLIST_LIMIT_MESSAGE,
	READLIST_NOTICE_SAVE_QUEUED,
	READLIST_PIN_LIMIT_MESSAGE,
	READLIST_RENAME_REJECTIONS,
} from "./readlist.error";

function errorAlert(alert: { title: string; body: string }): AlertContent {
	return {
		variant: "error",
		title: { text: alert.title, element: "p" },
		message: { text: alert.body },
	};
}

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

const RENAME_ALERT_TITLE = t("readlistAlerts.renameTitle");

const CREATE_ALERT_TITLE = t("readlistAlerts.createTitle");

const ALERTS: Record<string, AlertContent> = {
	[READLIST_ERROR_LIMIT]: errorAlert({
		title: t("readlistAlerts.limitTitle"),
		body: READLIST_LIMIT_MESSAGE,
	}),
	[READLIST_ERROR_UNKNOWN_READLIST]: errorAlert({
		title: t("readlistAlerts.notFound.title"),
		body: t("readlistAlerts.notFound.body"),
	}),
	[READLIST_ERROR_PIN_LIMIT]: errorAlert({
		title: t("readlistNav.pin.alerts.limit.title"),
		body: READLIST_PIN_LIMIT_MESSAGE,
	}),
	[READLIST_NOTICE_SAVE_QUEUED]: { variant: "info", message: { text: SAVE_QUEUED_NOTICE } },
	...Object.fromEntries(
		Object.entries(READLIST_RENAME_REJECTIONS).map(([reason, rejection]) => [
			`rename_${reason}`,
			errorAlert({ title: RENAME_ALERT_TITLE, body: rejection.message }),
		]),
	),
	...Object.fromEntries(
		Object.entries(READLIST_CREATE_REJECTIONS).map(([reason, rejection]) => [
			`create_${reason}`,
			errorAlert({ title: CREATE_ALERT_TITLE, body: rejection.message }),
		]),
	),
};

export const INBOX_UNAVAILABLE_ALERT: AlertContent = {
	variant: "error",
	title: { text: t("readlistAlerts.inboxUnavailable.title"), element: "p" },
	message: { text: t("readlistAlerts.inboxUnavailable.body") },
};

export const INBOX_LIMIT_ALERT: AlertContent = errorAlert({
	title: t("readlistInboxes.create.alerts.limit.title"),
	body: t("readlistInboxes.create.alerts.limit.body", { max: INBOX_ADDRESS_MAX_PER_USER }),
});

export const INBOX_CREATE_FAILED_ALERT: AlertContent = errorAlert({
	title: t("readlistInboxes.create.alerts.failed.title"),
	body: t("readlistInboxes.create.alerts.failed.body"),
});

const GMAIL_SAVE_ALERT_TITLE = t("readlistAlerts.gmail.title");

export const GMAIL_SELECTION_ALERT: AlertContent = errorAlert({
	title: GMAIL_SAVE_ALERT_TITLE,
	body: t("readlistAlerts.gmail.selection"),
});

export const GMAIL_UNAVAILABLE_ALERT: AlertContent = errorAlert({
	title: GMAIL_SAVE_ALERT_TITLE,
	body: t("readlistAlerts.gmail.unavailable"),
});

export function readlistAlertFor(query: Record<string, unknown>): AlertContent | undefined {
	const code = typeof query.queue_error === "string" ? query.queue_error : undefined;
	if (code === undefined) return undefined;
	return Object.hasOwn(ALERTS, code) ? ALERTS[code] : undefined;
}
