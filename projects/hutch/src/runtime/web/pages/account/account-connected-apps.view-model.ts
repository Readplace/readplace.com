import type { NativeClientPlatform } from "@packages/web-shell";
import assert from "node:assert";
import type { OAuthClient, OAuthSignIn, SignInBrowser, SignInOs } from "@packages/domain/oauth";
import {
	type BuiltInClientName,
	type ClientCategory,
	type ClientName,
	SUPPORTED_CLIENTS,
	clientCategoryOfGroup,
	clientNameForBuiltInOAuthClientId,
	isBuiltInOAuthClientId,
} from "@packages/supported-clients";
import { type LocalTime, toRelativePhrase, withInternalTracking } from "@packages/web-shell";
import { findRosterAssistant } from "../../shared/assistant-roster";
import { fullPageCaptureAlternativesPhrase } from "../../shared/client-surface-phrases";
import { buildConnectedAppDisconnectUrl } from "./account.url";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";

const ACCOUNT_SOURCE = "account";

const { t, tPlural } = readerTranslator(hutchAccount);

export type ConnectedAppLogo = ClientName | "plug";

export interface ConnectedAppDisconnect {
	href: string;
	popoverTarget: string;
	body: string;
}

export interface ConnectedAppLink {
	key: "see-ways-to-save";
	label: string;
	href: string;
}

export interface ConnectedAppSignIn {
	device?: string;
	location?: string;
	at: LocalTime;
}

export interface ConnectedAppRow {
	key: ClientName | "assistant" | "empty";
	clientId: string;
	logo: ConnectedAppLogo;
	title: string;
	description: string;
	signIn: ConnectedAppSignIn | undefined;
	disconnects: ConnectedAppDisconnect[];
	links: ConnectedAppLink[];
}

export interface ConnectedAppDialog {
	id: string;
	clientId: string;
	href: string;
	title: string;
	lead: string;
	body: string;
}

export interface ConnectedAppsSummary {
	title: string;
	description: string;
}

export type ConnectedAppsSectionViewModel =
	| { state: "listed"; summary: ConnectedAppsSummary; rows: ConnectedAppRow[]; dialogs: ConnectedAppDialog[] }
	| { state: "empty"; rows: ConnectedAppRow[]; dialogs: ConnectedAppDialog[] };

function builtInAppCopy(name: BuiltInClientName): { title: string; description: string } {
	const copy = {
		firefox: { title: t("connectedApps.builtIn.firefox.title"), description: t("connectedApps.builtIn.firefox.description") },
		chrome: { title: t("connectedApps.builtIn.chrome.title"), description: t("connectedApps.builtIn.chrome.description") },
		iphone: { title: t("connectedApps.builtIn.iphone.title"), description: t("connectedApps.builtIn.iphone.description") },
		android: { title: t("connectedApps.builtIn.android.title"), description: t("connectedApps.builtIn.android.description") },
		obsidian: { title: t("connectedApps.builtIn.obsidian.title"), description: t("connectedApps.builtIn.obsidian.description") },
	} satisfies Record<BuiltInClientName, { title: string; description: string }>;
	return copy[name];
}

function assistantDisconnectBody(): string {
	return t("connectedApps.disconnectBody.assistant");
}

function builtInDisconnectBody(category: ClientCategory): string {
	const bodies = {
		contentCapture: t("connectedApps.disconnectBody.contentCapture"),
		urlOnly: assistantDisconnectBody(),
		notesSync: t("connectedApps.disconnectBody.notesSync"),
	} satisfies Record<ClientCategory, string>;
	return bodies[category];
}

const BROWSER_LABEL = {
	chrome: "Chrome",
	safari: "Safari",
	firefox: "Firefox",
	edge: "Edge",
	samsung_internet: "Samsung Internet",
	opera: "Opera",
	other: undefined,
} satisfies Record<SignInBrowser, string | undefined>;

const OS_LABEL = {
	windows: "Windows",
	macos: "macOS",
	ios: "iOS",
	android: "Android",
	chromeos: "ChromeOS",
	linux: "Linux",
	other: undefined,
} satisfies Record<SignInOs, string | undefined>;

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]"]);

const UNRECOGNISED_RANK = SUPPORTED_CLIENTS.length;

function emptyRow(): ConnectedAppRow {
	return {
		key: "empty",
		clientId: "",
		logo: "plug",
		title: t("connectedApps.empty.title"),
		description: t("connectedApps.empty.description", { alternatives: fullPageCaptureAlternativesPhrase() }),
		signIn: undefined,
		disconnects: [],
		links: [
			{
				key: "see-ways-to-save",
				label: t("connectedApps.empty.seeWaysToSave"),
				href: withInternalTracking("/install", { source: ACCOUNT_SOURCE, content: "see-ways-to-save" }),
			},
		],
	};
}

interface ConnectedApp {
	client: OAuthClient;
	latestSignIn: OAuthSignIn | undefined;
	rank: number;
	host: string;
	key: ClientName | "assistant";
	logo: ConnectedAppLogo;
	title: string;
	description: string;
	body: string;
}

type AppIdentity = Omit<ConnectedApp, "latestSignIn">;

function rosterRank(name: ClientName): number {
	return SUPPORTED_CLIENTS.findIndex((client) => client.name === name);
}

function builtInApp(client: OAuthClient, name: BuiltInClientName): AppIdentity {
	const copy = builtInAppCopy(name);
	const rosterEntry = SUPPORTED_CLIENTS.find((candidate) => candidate.name === name);
	assert(rosterEntry, `Client missing from SUPPORTED_CLIENTS: ${name}`);
	return {
		client,
		rank: rosterRank(name),
		host: "",
		key: name,
		logo: name,
		title: copy.title,
		description: copy.description,
		body: builtInDisconnectBody(clientCategoryOfGroup(rosterEntry.group)),
	};
}

function assistantApp(client: OAuthClient): AppIdentity {
	const redirectUri = client.redirectUris[0];
	assert(redirectUri, "a registered client always carries at least one redirect URI");
	const redirect = new URL(redirectUri);
	const description = LOOPBACK_HOSTNAMES.has(redirect.hostname)
		? t("connectedApps.connectedFromComputer")
		: t("connectedApps.connectedFromHost", { host: redirect.host });
	const assistant = findRosterAssistant(client.name);
	const identity = assistant
		? { rank: rosterRank(assistant.name), key: assistant.name, logo: assistant.name, title: assistant.displayName }
		: { rank: UNRECOGNISED_RANK, key: "assistant" as const, logo: "plug" as const, title: t("connectedApps.unknownAssistant") };
	return { client, host: redirect.host, description, body: assistantDisconnectBody(), ...identity };
}

function appIdentity(client: OAuthClient): AppIdentity {
	if (isBuiltInOAuthClientId(client.id)) return builtInApp(client, clientNameForBuiltInOAuthClientId(client.id));
	return assistantApp(client);
}

function connectedApp(input: { client: OAuthClient; latestSignIn: OAuthSignIn | undefined }): ConnectedApp {
	return { ...appIdentity(input.client), latestSignIn: input.latestSignIn };
}

function deviceLabel(device: OAuthSignIn["device"]): string | undefined {
	if (device === undefined) return undefined;
	const browser = BROWSER_LABEL[device.browser];
	const os = OS_LABEL[device.os];
	if (browser !== undefined && os !== undefined) return t("connectedApps.browserOnOs", { browser, os });
	return browser ?? os;
}

function regionName(country: string): string {
	const name = new Intl.DisplayNames([formatTagOf(currentReaderLocale())], { type: "region" }).of(country);
	assert(name, `${country} must name a region`);
	return name;
}

function locationLabel(location: OAuthSignIn["location"]): string | undefined {
	if (location === undefined) return undefined;
	const parts = [location.city, location.country === undefined ? undefined : regionName(location.country)].filter((part) => part !== undefined);
	return parts.length === 0 ? undefined : parts.join(", ");
}

function signInLine(input: { signIn: OAuthSignIn | undefined; now: Date }): ConnectedAppSignIn | undefined {
	if (input.signIn === undefined) return undefined;
	const device = deviceLabel(input.signIn.device);
	const location = locationLabel(input.signIn.location);
	return {
		...(device === undefined ? {} : { device }),
		...(location === undefined ? {} : { location }),
		at: toRelativePhrase({ iso: new Date(input.signIn.at).toISOString(), now: input.now }),
	};
}

function byRosterThenHost(a: ConnectedApp, b: ConnectedApp): number {
	return a.rank - b.rank || a.host.localeCompare(b.host) || a.client.id.localeCompare(b.client.id);
}

export function buildConnectedAppsSection(input: {
	apps: readonly { client: OAuthClient; latestSignIn: OAuthSignIn | undefined }[];
	now: Date;
	appShell: boolean;
	platform: NativeClientPlatform | undefined;
}): ConnectedAppsSectionViewModel {
	const apps = input.apps.map(connectedApp).sort(byRosterThenHost);
	if (apps.length === 0) return { state: "empty", rows: [emptyRow()], dialogs: [] };
	const listed = apps.map((app, index) => {
		const id = `disconnect-app-${index + 1}`;
		const href = withInternalTracking(
			buildConnectedAppDisconnectUrl({ clientId: app.client.id, surfacePlatform: input.platform, appShell: input.appShell }),
			{ source: ACCOUNT_SOURCE, content: "disconnect-app" },
		);
		const row: ConnectedAppRow = {
			key: app.key,
			clientId: app.client.id,
			logo: app.logo,
			title: app.title,
			description: app.description,
			signIn: signInLine({ signIn: app.latestSignIn, now: input.now }),
			disconnects: [{ href, popoverTarget: id, body: app.body }],
			links: [],
		};
		const dialog: ConnectedAppDialog = {
			id,
			clientId: app.client.id,
			href,
			title: t("connectedApps.disconnectTitle", { app: app.title }),
			lead: app.description,
			body: app.body,
		};
		return { row, dialog };
	});
	return {
		state: "listed",
		summary: {
			title: tPlural("connectedApps.summary.title", { count: listed.length }),
			description: t("connectedApps.summary.description"),
		},
		rows: listed.map((entry) => entry.row), dialogs: listed.map((entry) => entry.dialog) };
}
