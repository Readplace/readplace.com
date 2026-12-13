import { ACCOUNT_KINDLE_SECTION_HREF } from "../account/account.url";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { type AppSurface, surfaceFields, withInternalTracking, withSurface } from "@packages/web-shell";
import type { IconName } from "@packages/ui-icons";
import type { OAuthClientId } from "@packages/domain/oauth";
import { isBuiltInOAuthClientId } from "@packages/supported-clients";
import type { GmailConnection, GmailConnectionState } from "@packages/domain/gmail";
import { gmailConnectionState } from "@packages/domain/gmail";
import { CUSTOM_EMAILS_ORIGIN_PARAM, CUSTOM_EMAILS_PATH } from "@packages/domain/inbox";
import type { CustomEmailsOrigin } from "@packages/domain/inbox";
import { MCP_GUIDE_PATH } from "../../shared/assistant-roster";
import { MCP_GUIDE_ORIGIN_PARAM, type McpGuideOrigin } from "../mcp";
import { aiAssistantsOr } from "../../shared/client-enumerations";
import { GMAIL_CONNECT_PATH } from "./gmail-connect.url";
import { gmailNotIncludedMessage, gmailUpgradeMessage } from "./gmail-connection-access";
import { type UpgradeOffer, type UpgradeStanding, renderedLockFor, standingOf } from "../../shared/upgrade-offer/upgrade-offer";
import { GMAIL_PATH } from "./gmail.url";
import { DEVELOPERS_PATH } from "../developers/developers.url";

export interface IntegrationActionViewModel {
	key: string;
	method: "GET" | "POST";
	href: string;
	label: string;
	variant: "primary" | "secondary" | "neutral";
	fields: { name: string; value: string }[];
	boost: boolean;
	trackSource: string;
	trackContent: string;
	confirmPopoverId?: typeof GMAIL_CONNECT_DISCLAIMER_ID;
}

export const GMAIL_CONNECT_DISCLAIMER_ID = "gmail-connect-disclaimer";

const INTEGRATIONS_SOURCE = "integrations";

const { t } = readerTranslator(hutchIntegrations);

function trackedAction(
	action: Omit<IntegrationActionViewModel, "trackSource" | "trackContent">,
): IntegrationActionViewModel {
	return {
		...action,
		href: withInternalTracking(action.href, {
			source: INTEGRATIONS_SOURCE,
			content: action.key,
		}),
		trackSource: INTEGRATIONS_SOURCE,
		trackContent: action.key,
	};
}

type SetupState = "active" | "not-set-up";

export interface IntegrationRowViewModel {
	key: string;
	name: string;
	description: string;
	iconName: IconName;
	beta: boolean;
	accountEmail: string | undefined;
	statusKey: GmailConnectionState | SetupState | "none";
	statusLabel: string;
	statusModifier: string;
	actions: IntegrationActionViewModel[];
	locks: readonly string[];
}

export interface IntegrationsMessageViewModel {
	key: string;
	message: string;
}

export interface IntegrationsIndexViewModel {
	backLink: { href: string; label: string } | undefined;
	createReadlistHtml: string;
	services: IntegrationRowViewModel[];
	notices: IntegrationsMessageViewModel[];
	alerts: IntegrationsMessageViewModel[];
}

function statusLabels(): Record<GmailConnectionState, string> {
	return {
		disconnected: t("integrationsIndex.status.notSetUp"),
		disconnecting: t("integrationsIndex.status.disconnecting"),
		revoked: t("integrationsIndex.status.reconnectNeeded"),
		"filter-failed": t("integrationsIndex.status.needsAttention"),
		"confirm-failed": t("integrationsIndex.status.needsAttention"),
		"awaiting-confirmation": t("integrationsIndex.status.stepTwoOfTwo"),
		"ready-to-filter": t("integrationsIndex.status.notForwardingYet"),
		filtering: t("integrationsIndex.status.connected"),
	};
}

function finishSetupAction(): Omit<IntegrationActionViewModel, "trackSource" | "trackContent"> {
	return {
		key: "finish-setup",
		method: "GET",
		href: GMAIL_PATH,
		label: t("integrationsIndex.actions.finishSetup"),
		variant: "primary",
		fields: [],
		boost: true,
	};
}

function manageAction(): Omit<IntegrationActionViewModel, "trackSource" | "trackContent"> {
	return {
		key: "manage",
		method: "GET",
		href: GMAIL_PATH,
		label: t("integrationsIndex.actions.manage"),
		variant: "neutral",
		fields: [],
		boost: true,
	};
}

function gmailActions(): Record<
	GmailConnectionState,
	Omit<IntegrationActionViewModel, "trackSource" | "trackContent">[]
> {
	return {
		disconnected: [{
			key: "connect",
			method: "POST",
			href: GMAIL_CONNECT_PATH,
			label: t("integrationsIndex.actions.connectGmail"),
			variant: "primary",
			fields: [],
			boost: true,
			confirmPopoverId: GMAIL_CONNECT_DISCLAIMER_ID,
		}],
		disconnecting: [],
		"awaiting-confirmation": [finishSetupAction()],
		"confirm-failed": [finishSetupAction()],
		"ready-to-filter": [manageAction()],
		filtering: [manageAction()],
		"filter-failed": [{ ...manageAction(), variant: "primary" }],
		revoked: [{
			key: "reconnect",
			method: "POST",
			href: GMAIL_CONNECT_PATH,
			label: t("integrationsIndex.actions.reconnectGmail"),
			variant: "primary",
			fields: [],
			boost: true,
		}],
	};
}

export function gmailConnectErrors(): Record<string, string> {
	return {
		oauth_denied: t("integrationsIndex.connectErrors.denied"),
		oauth_state: t("integrationsIndex.connectErrors.state"),
		oauth_scope: t("integrationsIndex.connectErrors.scope"),
		oauth_metadata_scope: t("integrationsIndex.connectErrors.metadataScope"),
		oauth_metadata_scope_first_connect: t("integrationsIndex.connectErrors.metadataScopeFirstConnect"),
		oauth_account_changed: t("integrationsIndex.connectErrors.accountChanged"),
		oauth_exchange: t("integrationsIndex.connectErrors.exchange"),
		oauth_signed_out: t("integrationsIndex.connectErrors.signedOut"),
		oauth_other_reader: t("integrationsIndex.connectErrors.otherReader"),
		oauth_not_included: gmailNotIncludedMessage(),
	};
}

export function gmailNotices(): Record<string, string> {
	return {
		gmail_disconnected: t("integrationsIndex.gmailDisconnectedNotice"),
	};
}

function messagesFor(table: Record<string, string>, code: string | undefined): IntegrationsMessageViewModel[] {
	if (code === undefined) return [];
	const message = table[code];
	if (message === undefined) return [];
	return [{ key: code, message }];
}

function gmailRow(connection: GmailConnection | undefined): IntegrationRowViewModel {
	const state = gmailConnectionState(connection);
	return {
		key: "gmail",
		name: t("integrationsIndex.rows.gmail.name"),
		description: t("integrationsIndex.rows.gmail.description"),
		iconName: "mail",
		beta: true,
		accountEmail: connection?.accountEmail,
		statusKey: state,
		statusLabel: statusLabels()[state],
		statusModifier: `integrations__status--${state}`,
		locks: [],
		actions: gmailActions()[state].map(trackedAction),
	};
}

function gmailUpgradeDescriptions(): Record<UpgradeStanding, string> {
	return {
		open: gmailUpgradeMessage(),
		"needs-upgrade": gmailUpgradeMessage(),
		withheld: gmailNotIncludedMessage(),
	};
}

export function gmailLockLabels(): Record<GmailConnectionState, string> {
	return {
		disconnected: t("integrationsIndex.actions.connectGmail"),
		disconnecting: t("integrationsIndex.actions.connectGmail"),
		revoked: t("integrationsIndex.actions.connectGmail"),
		"awaiting-confirmation": t("integrationsIndex.actions.keepGmailConnected"),
		"confirm-failed": t("integrationsIndex.actions.keepGmailConnected"),
		"ready-to-filter": t("integrationsIndex.actions.keepGmailConnected"),
		"filter-failed": t("integrationsIndex.actions.keepGmailConnected"),
		filtering: t("integrationsIndex.actions.keepGmailConnected"),
	};
}

function gmailUpgradeRow(input: { connection: GmailConnection | undefined; offer: UpgradeOffer | undefined }): IntegrationRowViewModel {
	const row = gmailRow(input.connection);
	const locks = renderedLockFor({
		offer: input.offer,
		gated: true,
		key: "connect-gmail",
		label: gmailLockLabels()[gmailConnectionState(input.connection)],
		controlClass: "btn btn--primary btn--s",
		source: "connectors",
	});
	const managementActions = row.statusKey === "revoked"
		? gmailActions()["ready-to-filter"].map(trackedAction)
		: row.actions.filter((action) => action.method === "GET");
	return {
		...row,
		description: gmailUpgradeDescriptions()[standingOf({ gated: true, offer: input.offer })],
		locks,
		actions: [
			...managementActions.map((action): IntegrationActionViewModel => ({ ...action, variant: "secondary" })),
		],
	};
}

function customEmailsRow(activeCount: number): IntegrationRowViewModel {
	const state: SetupState = activeCount > 0 ? "active" : "not-set-up";
	return {
		key: "custom-emails",
		name: t("integrationsIndex.rows.customEmails.name"),
		description: t("integrationsIndex.rows.customEmails.description"),
		iconName: "inbox",
		beta: false,
		accountEmail: undefined,
		statusKey: state,
		statusLabel: state === "active" ? t("integrationsIndex.status.activeCount", { count: activeCount }) : t("integrationsIndex.status.notSetUp"),
		statusModifier: `integrations__status--${state}`,
		locks: [],
		actions: [trackedAction({
			key: "custom-emails",
			method: "GET",
			href: CUSTOM_EMAILS_PATH,
			label: t("integrationsIndex.actions.manage"),
			variant: "neutral",
			fields: [{ name: CUSTOM_EMAILS_ORIGIN_PARAM, value: "newsletters" satisfies CustomEmailsOrigin }],
			boost: false,
		})],
	};
}

function kindleRow(configured: boolean): IntegrationRowViewModel {
	const state: SetupState = configured ? "active" : "not-set-up";
	return {
		key: "kindle",
		name: t("integrationsIndex.rows.kindle.name"),
		description: t("integrationsIndex.rows.kindle.description"),
		iconName: "book",
		beta: false,
		accountEmail: undefined,
		statusKey: state,
		statusLabel: configured ? t("integrationsIndex.status.connected") : t("integrationsIndex.status.notSetUp"),
		statusModifier: `integrations__status--${state}`,
		locks: [],
		actions: [trackedAction({
			key: "kindle",
			method: "GET",
			href: ACCOUNT_KINDLE_SECTION_HREF,
			label: t("integrationsIndex.actions.manage"),
			variant: "neutral",
			fields: [],
			boost: false,
		})],
	};
}

function customEmailsUpgradeDescriptions(): Record<UpgradeStanding, string> {
	return {
		open: t("connectors.customEmails.locked"),
		"needs-upgrade": t("connectors.customEmails.locked"),
		withheld: t("connectors.customEmails.notIncluded"),
	};
}

function customEmailsUpgradeRow(input: { activeCount: number; offer: UpgradeOffer | undefined }): IntegrationRowViewModel {
	const row = customEmailsRow(input.activeCount);
	return {
		...row,
		description: customEmailsUpgradeDescriptions()[standingOf({ gated: true, offer: input.offer })],
		locks: renderedLockFor({
			offer: input.offer,
			gated: true,
			key: "custom-emails",
			label: t("connectors.customEmails.lock"),
			controlClass: "btn btn--primary btn--s",
			source: "connectors",
		}),
		actions: row.actions.map((action): IntegrationActionViewModel => ({ ...action, variant: "secondary" })),
	};
}

const MCP_GUIDE_FROM_CONNECTORS = { name: MCP_GUIDE_ORIGIN_PARAM, value: "connectors" satisfies McpGuideOrigin };

function aiAssistantActions(): Record<SetupState, Omit<IntegrationActionViewModel, "trackSource" | "trackContent">> {
	return {
		"not-set-up": {
			key: "ai-assistant-setup",
			method: "GET",
			href: MCP_GUIDE_PATH,
			label: t("integrationsIndex.actions.setUp"),
			variant: "primary",
			fields: [MCP_GUIDE_FROM_CONNECTORS],
			boost: false,
		},
		active: {
			key: "ai-assistant-guide",
			method: "GET",
			href: MCP_GUIDE_PATH,
			label: t("integrationsIndex.actions.seeGuide"),
			variant: "neutral",
			fields: [MCP_GUIDE_FROM_CONNECTORS],
			boost: false,
		},
	};
}

function aiAssistantRow(connectedClientIds: readonly OAuthClientId[]): IntegrationRowViewModel {
	const connectedCount = connectedClientIds.filter((id) => !isBuiltInOAuthClientId(id)).length;
	const state: SetupState = connectedCount > 0 ? "active" : "not-set-up";
	return {
		key: "ai-assistant",
		name: t("integrationsIndex.rows.aiAssistant.name"),
		description: t("integrationsIndex.rows.aiAssistant.description", { assistants: aiAssistantsOr() }),
		iconName: "sparkles",
		beta: false,
		accountEmail: undefined,
		statusKey: state,
		statusLabel: state === "active" ? t("integrationsIndex.status.connectedCount", { count: connectedCount }) : t("integrationsIndex.status.notSetUp"),
		statusModifier: `integrations__status--${state}`,
		locks: [],
		actions: [trackedAction(aiAssistantActions()[state])],
	};
}

function apiRow(): IntegrationRowViewModel {
	return {
		key: "api",
		name: t("connectors.api.name"),
		description: t("connectors.api.description"),
		iconName: "plug",
		beta: false,
		accountEmail: undefined,
		statusKey: "none",
		statusLabel: "",
		statusModifier: "",
		locks: [],
		actions: [trackedAction({
			key: "api-docs",
			method: "GET",
			href: DEVELOPERS_PATH,
			label: t("connectors.api.action"),
			variant: "neutral",
			fields: [],
			boost: false,
		})],
	};
}

export function toIntegrationsIndexViewModel(input: {
	offer: UpgradeOffer | undefined;
	connection: GmailConnection | undefined;
	activeCustomEmailCount: number;
	connectedClientIds: readonly OAuthClientId[];
	canConnectGmail: boolean;
	paidFeaturesLocked: boolean;
	error?: string;
	notice?: string;
	surface: AppSurface;
	backLink: { href: string; label: string } | undefined;
	createReadlistHtml: string;
	kindleConfigured: boolean;
}): IntegrationsIndexViewModel {
	const alerts = messagesFor(gmailConnectErrors(), input.error);
	const notices = messagesFor(gmailNotices(), input.notice);
	const surfaceRows = input.surface.appShell ? [kindleRow(input.kindleConfigured)] : [aiAssistantRow(input.connectedClientIds), apiRow()];
	const services = [
		input.canConnectGmail ? gmailRow(input.connection) : gmailUpgradeRow({ connection: input.connection, offer: input.offer }),
		input.paidFeaturesLocked
			? customEmailsUpgradeRow({ activeCount: input.activeCustomEmailCount, offer: input.offer })
			: customEmailsRow(input.activeCustomEmailCount),
		...surfaceRows,
	];
	return {
		backLink: input.backLink,
		createReadlistHtml: input.createReadlistHtml,
		services: services.map((row) => ({ ...row, actions: row.actions.map((action) => actionOnSurface(action, input.surface)) })),
		notices,
		alerts,
	};
}

function actionOnSurface(action: IntegrationActionViewModel, surface: AppSurface): IntegrationActionViewModel {
	return {
		...action,
		href: withSurface(action.href, surface),
		fields: action.method === "GET" ? [...action.fields, ...surfaceFields(surface)] : action.fields,
	};
}
