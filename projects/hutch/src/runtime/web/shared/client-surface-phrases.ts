import type {
	AdvertisedClientName,
	AdvertisedClientNameInGroup,
	ClientGroupInCategory,
	SavingClientCategory,
} from "@packages/supported-clients";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { common } from "@packages/translations/common";

const { t } = translator(common, DEFAULT_LOCALE);
const orList = new Intl.ListFormat(DEFAULT_LOCALE, { type: "disjunction" });
const andList = new Intl.ListFormat(DEFAULT_LOCALE, { type: "conjunction" });

/**
 * User-facing copy enumerates the client GROUPS that save, not individual
 * clients: a new client in an existing group needs no copy change, while a new
 * saving group is a compile error in every map below until its phrase is written.
 */
const POSSESSIVE_SURFACES = {
	browserExtension: t("clients.possessiveSurfaces.browserExtension"),
	nativeApp: t("clients.possessiveSurfaces.nativeApp"),
	aiAssistant: t("clients.possessiveSurfaces.aiAssistant"),
} satisfies Record<ClientGroupInCategory<SavingClientCategory>, string>;

export const SAVE_SURFACES_PHRASE = orList.format([
	POSSESSIVE_SURFACES.browserExtension,
	POSSESSIVE_SURFACES.nativeApp,
	POSSESSIVE_SURFACES.aiAssistant,
]);

const SHORT_SURFACES = {
	browserExtension: t("clients.shortSurfaces.browserExtension"),
	nativeApp: t("clients.shortSurfaces.nativeApp"),
	aiAssistant: t("clients.shortSurfaces.aiAssistant"),
} satisfies Record<ClientGroupInCategory<SavingClientCategory>, string>;

export const SAVE_SURFACES_SHORT_PHRASE = orList.format([
	SHORT_SURFACES.browserExtension,
	SHORT_SURFACES.nativeApp,
	SHORT_SURFACES.aiAssistant,
]);

/**
 * What each advertised content-capture client is called when a pitch names the
 * surfaces that save the full rendered page. Keyed per ADVERTISED client, not
 * per group, so a client starting or stopping being advertised is a compile
 * error here until this phrase is re-worded — a group-level noun once let
 * "phone apps" pitch an Android app nobody could install. Url-only clients
 * (MCP) cannot capture a page, which is why they are deliberately absent.
 */
const FULL_PAGE_CAPTURE_NOUNS = {
	firefox: t("clients.fullPageCaptureNouns.firefox"),
	chrome: t("clients.fullPageCaptureNouns.chrome"),
	iphone: t("clients.fullPageCaptureNouns.iphone"),
	android: t("clients.fullPageCaptureNouns.android"),
} satisfies Record<
	AdvertisedClientNameInGroup<"browserExtension"> | AdvertisedClientNameInGroup<"nativeApp">,
	string
>;

const FULL_PAGE_CAPTURE_UNIQUE = [...new Set(Object.values(FULL_PAGE_CAPTURE_NOUNS))];

export const FULL_PAGE_CAPTURE_PHRASE = andList.format(FULL_PAGE_CAPTURE_UNIQUE);

export const FULL_PAGE_CAPTURE_ALTERNATIVES_PHRASE = orList.format(FULL_PAGE_CAPTURE_UNIQUE);

const CONNECTED_APP_NOUNS = {
	firefox: t("clients.connectedAppNouns.firefox"),
	chrome: t("clients.connectedAppNouns.chrome"),
	iphone: t("clients.connectedAppNouns.iphone"),
	android: t("clients.connectedAppNouns.android"),
	chatgpt: t("clients.connectedAppNouns.chatgpt"),
	gemini: t("clients.connectedAppNouns.gemini"),
	claude: t("clients.connectedAppNouns.claude"),
	obsidian: t("clients.connectedAppNouns.obsidian"),
} satisfies Record<AdvertisedClientName, string>;

export const CONNECTED_APPS_PHRASE = andList.format([...new Set(Object.values(CONNECTED_APP_NOUNS))]);
