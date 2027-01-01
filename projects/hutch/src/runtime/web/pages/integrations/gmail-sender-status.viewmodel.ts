import type { GmailDiscovery } from "@packages/domain/gmail";
import { gmailNotIncludedMessage, gmailUpgradeMessage } from "./gmail-connection-access";
import type { UpgradeOffer } from "../../shared/upgrade-offer/upgrade-offer";
import { buildLockableGmailConnectionPrompt } from "./gmail-connection-prompt";
import type { GmailFormAction } from "./gmail-form-fields";
import { GMAIL_DISCOVERY_FAST_POLLS, GMAIL_DISCOVERY_MAX_POLLS } from "./gmail.url";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const { t, tPlural } = readerTranslator(hutchIntegrations);

export interface GmailSenderStatusViewModel {
	discoveryState: string;
	discoveryAfter: string | undefined;
	statusLead: string;
	checkedLabel: string | undefined;
	loadButtonLabel: string;
	reconnectActions: GmailFormAction[];
	reconnectLocks: readonly string[];
	refreshActions: { label: string }[];
	pollUrl: string | undefined;
	pollTrigger: string | undefined;
}

export interface GmailSenderDiscoveryProgress {
	state: "idle" | GmailDiscovery["state"];
	mode: GmailDiscovery["mode"];
	checkedMessageCount: number;
	requiresReconnect?: boolean;
}

export interface GmailSenderStatusInput {
	canConnectGmail: boolean;
	offer: UpgradeOffer | undefined;
	discovery: GmailSenderDiscoveryProgress;
	discoveredCount: number;
	discoveryStarted: boolean;
	discoveryPending: boolean;
	discoveryAfter: string | undefined;
	pollCount: number;
	listed: number | undefined;
	knownCount: number;
	pollUrl: (nextPoll: number) => string;
	track: (link: { href: string; content: string }) => string;
}

function refusalOf(offer: UpgradeOffer | undefined): string {
	return offer === undefined ? gmailNotIncludedMessage() : gmailUpgradeMessage();
}

function checkedLabel(count: number, key: "gmailSenderStatus.checked" | "gmailSenderStatus.checkedSoFar"): string {
	return tPlural(key, { count, formatted: count.toLocaleString(formatTagOf(currentReaderLocale())) });
}

function checkingForNewMessages(input: GmailSenderStatusInput): boolean {
	return input.discovery.mode === "history" || (input.discoveryPending && input.discovery.state === "complete");
}

function discoveryStatus(input: GmailSenderStatusInput, discovering: boolean): { lead: string; checked: string | undefined } {
	const count = input.discovery.checkedMessageCount;
	if (input.discovery.requiresReconnect) {
		return { lead: input.canConnectGmail ? t("gmailSenderStatus.reconnectToContinue") : refusalOf(input.offer), checked: undefined };
	}
	if (discovering && input.pollCount >= GMAIL_DISCOVERY_MAX_POLLS) {
		return { lead: `${t("gmailSenderStatus.stillChecking")} `, checked: checkedLabel(count, "gmailSenderStatus.checkedSoFar") };
	}
	if (discovering) {
		return { lead: checkingForNewMessages(input) ? `${t("gmailSenderStatus.checkingForNewMessages")} · ` : `${t("gmailSenderStatus.checking")} `, checked: checkedLabel(count, "gmailSenderStatus.checked") };
	}
	if (input.discovery.state === "idle") return { lead: t("gmailSenderStatus.idle"), checked: undefined };
	if (input.discovery.state === "failed") {
		return {
			lead: t("gmailSenderStatus.failed"),
			checked: undefined,
		};
	}
	const discovered = input.discoveredCount;
	return { lead: `${tPlural("gmailSenderStatus.discovered", { count: discovered, formatted: discovered.toLocaleString(formatTagOf(currentReaderLocale())) })} · `, checked: checkedLabel(count, "gmailSenderStatus.checked") };
}

function discoveryPollTrigger(nextPoll: number): "every 3s" | "every 15s" {
	return nextPoll <= GMAIL_DISCOVERY_FAST_POLLS ? "every 3s" : "every 15s";
}

function refreshActions(input: { listed: number | undefined; knownCount: number }): { label: string }[] {
	if (input.listed === undefined || input.knownCount <= input.listed) return [];
	const found = input.knownCount - input.listed;
	return [{ label: tPlural("gmailSenderStatus.showNewlyFound", { count: found, formatted: found.toLocaleString(formatTagOf(currentReaderLocale())) }) }];
}

export function toGmailSenderStatus(input: GmailSenderStatusInput): GmailSenderStatusViewModel {
	const discovering = input.discoveryPending || input.discovery.state === "running" || (input.discoveryStarted && input.discovery.state === "idle");
	const polling = discovering && input.pollCount < GMAIL_DISCOVERY_MAX_POLLS;
	const status = discoveryStatus(input, discovering);
	const reconnect = input.discovery.requiresReconnect ? buildLockableGmailConnectionPrompt({
		canConnectGmail: input.canConnectGmail,
		message: status.lead,
		content: "reconnect-sender-access", label: t("gmailSenderStatus.reconnect"), variant: "neutral", fields: [],
		track: input.track,
		lock: { offer: input.offer, controlClass: "btn btn--neutral" },
	}) : { actions: [], locks: [] };
	return {
		discoveryState: input.discovery.state,
		discoveryAfter: input.discoveryAfter,
		statusLead: status.lead,
		checkedLabel: status.checked,
		loadButtonLabel: polling ? (checkingForNewMessages(input) ? t("gmailSenderStatus.checkingForNewMessagesEllipsis") : t("gmailSenderStatus.checking")) : t("gmailSenderStatus.loadSenders"),
		reconnectActions: reconnect.actions,
		reconnectLocks: reconnect.locks,
		refreshActions: refreshActions({ listed: input.listed, knownCount: input.knownCount }),
		pollUrl: polling ? input.pollUrl(input.pollCount + 1) : undefined,
		pollTrigger: polling ? discoveryPollTrigger(input.pollCount + 1) : undefined,
	};
}
