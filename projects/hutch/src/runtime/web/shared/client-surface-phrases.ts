import type {
	AdvertisedClientName,
	AdvertisedClientNameInGroup,
	ClientGroupInCategory,
	SavingClientCategory,
} from "@packages/supported-clients";
import { common } from "@packages/translations/common";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(common);

function orList(items: readonly string[]): string {
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "disjunction" }).format(items);
}

function andList(items: readonly string[]): string {
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "conjunction" }).format(items);
}

/**
 * User-facing copy enumerates the client GROUPS that save, not individual
 * clients: a new client in an existing group needs no copy change, while a new
 * saving group is a compile error in every map below until its phrase is written.
 */
function possessiveSurfaces() {
	return {
		browserExtension: t("clients.possessiveSurfaces.browserExtension"),
		nativeApp: t("clients.possessiveSurfaces.nativeApp"),
		aiAssistant: t("clients.possessiveSurfaces.aiAssistant"),
	} satisfies Record<ClientGroupInCategory<SavingClientCategory>, string>;
}

export function saveSurfacesPhrase(): string {
	const surfaces = possessiveSurfaces();
	return orList([surfaces.browserExtension, surfaces.nativeApp, surfaces.aiAssistant]);
}

function shortSurfaces() {
	return {
		browserExtension: t("clients.shortSurfaces.browserExtension"),
		nativeApp: t("clients.shortSurfaces.nativeApp"),
		aiAssistant: t("clients.shortSurfaces.aiAssistant"),
	} satisfies Record<ClientGroupInCategory<SavingClientCategory>, string>;
}

export function saveSurfacesShortPhrase(): string {
	const surfaces = shortSurfaces();
	return orList([surfaces.browserExtension, surfaces.nativeApp, surfaces.aiAssistant]);
}

/**
 * What each advertised content-capture client is called when a pitch names the
 * surfaces that save the full rendered page. Keyed per ADVERTISED client, not
 * per group, so a client starting or stopping being advertised is a compile
 * error here until this phrase is re-worded — a group-level noun once let
 * "phone apps" pitch an Android app nobody could install. Url-only clients
 * (MCP) cannot capture a page, which is why they are deliberately absent.
 */
function fullPageCaptureNouns() {
	return {
		firefox: t("clients.fullPageCaptureNouns.firefox"),
		chrome: t("clients.fullPageCaptureNouns.chrome"),
		iphone: t("clients.fullPageCaptureNouns.iphone"),
		android: t("clients.fullPageCaptureNouns.android"),
	} satisfies Record<
		AdvertisedClientNameInGroup<"browserExtension"> | AdvertisedClientNameInGroup<"nativeApp">,
		string
	>;
}

function fullPageCaptureUnique(): string[] {
	return [...new Set(Object.values(fullPageCaptureNouns()))];
}

export function fullPageCapturePhrase(): string {
	return andList(fullPageCaptureUnique());
}

export function fullPageCaptureAlternativesPhrase(): string {
	return orList(fullPageCaptureUnique());
}

function connectedAppNouns() {
	return {
		firefox: t("clients.connectedAppNouns.firefox"),
		chrome: t("clients.connectedAppNouns.chrome"),
		iphone: t("clients.connectedAppNouns.iphone"),
		android: t("clients.connectedAppNouns.android"),
		chatgpt: t("clients.connectedAppNouns.chatgpt"),
		gemini: t("clients.connectedAppNouns.gemini"),
		claude: t("clients.connectedAppNouns.claude"),
		obsidian: t("clients.connectedAppNouns.obsidian"),
	} satisfies Record<AdvertisedClientName, string>;
}

export function connectedAppsPhrase(): string {
	return andList([...new Set(Object.values(connectedAppNouns()))]);
}
