import { emailDeliveryRowLabel } from "@packages/web-shell";
import {
	customEmailDeliveryMode,
	type EmailDeliveryMode,
	INBOX_ADDRESS_MAX_PER_USER,
	type InboxAddressEntry,
	isLiveAddress,
	isCappedAddress,
} from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";

const { t } = readerTranslator(inbox);

export interface InboxAddressRowViewModel {
	address: string;
	name: string;
	addressAriaLabel: string;
	copyAriaLabel: string;
	disableAriaLabel: string;
	editAriaLabel: string;
	delivery: { mode: EmailDeliveryMode; label: string } | undefined;
}

export type InboxAlertKey = "create-failed" | "limit";

export interface InboxAlertViewModel {
	key: InboxAlertKey;
	title: string;
	body: string;
}

export type InboxNameErrorKey = "name-invalid" | "name-taken";

export interface InboxNameErrorViewModel {
	key: InboxNameErrorKey;
	message: string;
}

export interface InboxAddressesViewModel {
	hasAddresses: boolean;
	/** Both the list and the empty line always render; this says which one the
	 * reader is looking at, so a test asserts the state rather than an absence. */
	addressesState: "list" | "empty";
	showsListing: boolean;
	activeAddresses: InboxAddressRowViewModel[];
	disabledAddresses: InboxAddressRowViewModel[];
	hasDisabled: boolean;
	disabledCount: number;
}

function alerts(): Record<InboxAlertKey, Omit<InboxAlertViewModel, "key">> {
	return {
		"create-failed": {
			title: t("customEmails.page.alerts.createFailed.title"),
			body: t("customEmails.page.alerts.createFailed.body"),
		},
		limit: {
			title: t("customEmails.page.alerts.limit.title"),
			body: t("customEmails.page.alerts.limit.body", { max: INBOX_ADDRESS_MAX_PER_USER }),
		},
	};
}

function nameErrorMessages(): Record<InboxNameErrorKey, string> {
	return {
		"name-invalid": t("customEmails.page.nameErrors.invalid"),
		"name-taken": t("customEmails.page.nameErrors.taken"),
	};
}

/** The alerts the page is showing, in the order they render. Built here rather
 * than branched in the template so adding one is a map entry and a push, and so
 * a test can assert the whole set a reader sees rather than probing for each. */
export function toInboxAlerts(input: {
	createFailed: boolean;
	limitReached: boolean;
}): InboxAlertViewModel[] {
	const keys: InboxAlertKey[] = [];
	if (input.createFailed) keys.push("create-failed");
	if (input.limitReached) keys.push("limit");
	return keys.map((key) => ({ key, ...alerts()[key] }));
}

export function toInboxNameErrors(input: {
	nameInvalid: boolean;
	nameTaken: boolean;
}): InboxNameErrorViewModel[] {
	const keys: InboxNameErrorKey[] = [];
	if (input.nameInvalid) keys.push("name-invalid");
	if (input.nameTaken) keys.push("name-taken");
	return keys.map((key) => ({ key, message: nameErrorMessages()[key] }));
}

export function toInboxAddressAriaLabels(name: string): {
	addressAriaLabel: string;
	copyAriaLabel: string;
} {
	return {
		addressAriaLabel: t("customEmails.page.addressAriaLabel", { name }),
		copyAriaLabel: t("customEmails.page.copyAriaLabel", { name }),
	};
}

function toRow(entry: InboxAddressEntry): InboxAddressRowViewModel {
	const mode = customEmailDeliveryMode(entry);
	return {
		address: entry.address,
		name: entry.name,
		...toInboxAddressAriaLabels(entry.name),
		disableAriaLabel: t("customEmails.page.disableAriaLabel", { name: entry.name }),
		editAriaLabel: t("customEmails.page.edit.ariaLabel", { name: entry.name }),
		delivery: mode === undefined ? undefined : { mode, label: emailDeliveryRowLabel(mode) },
	};
}

export function toInboxAddressesViewModel(entries: InboxAddressEntry[]): InboxAddressesViewModel {
	const aliases = entries.filter(isCappedAddress);
	const activeAddresses = aliases.filter(isLiveAddress).map(toRow);
	const disabledAddresses = aliases.filter((entry) => !isLiveAddress(entry)).map(toRow);
	return {
		hasAddresses: aliases.length > 0,
		addressesState: aliases.length > 0 ? "list" : "empty",
		showsListing: activeAddresses.length > 0 || aliases.length === 0,
		activeAddresses,
		disabledAddresses,
		hasDisabled: disabledAddresses.length > 0,
		disabledCount: disabledAddresses.length,
	};
}
