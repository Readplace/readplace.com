import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { common } from "@packages/translations/common";
import { ADVERTISED_CLIENTS } from "@packages/supported-clients";
import type { AdvertisedClientNameInGroup } from "@packages/supported-clients";

const { t } = translator(common, DEFAULT_LOCALE);
const orList = new Intl.ListFormat(DEFAULT_LOCALE, { type: "disjunction" });
const andList = new Intl.ListFormat(DEFAULT_LOCALE, { type: "conjunction" });

const BROWSER_EXTENSION_NAMES = ADVERTISED_CLIENTS.flatMap((client) =>
	client.group === "browserExtension" ? [client.displayName] : [],
);

export const BROWSER_EXTENSIONS_AND = andList.format(BROWSER_EXTENSION_NAMES);
export const BROWSER_EXTENSIONS_OR = orList.format(BROWSER_EXTENSION_NAMES);
export const BROWSER_EXTENSION_KEYWORDS = BROWSER_EXTENSION_NAMES.map(
	(name) => `${name} extension`,
).join(", ");

const AI_ASSISTANT_NAMES = ADVERTISED_CLIENTS.flatMap((client) =>
	client.group === "aiAssistant" ? [client.displayName] : [],
);

export const AI_ASSISTANTS_LISTED = AI_ASSISTANT_NAMES.join(", ");
export const AI_ASSISTANT_SAVE_KEYWORDS = AI_ASSISTANT_NAMES.map(
	(name) => `save from ${name}`,
).join(", ");

/** "A, B, or C" — the assistants a reader can connect today, named from the
 * roster so a new one reaches every sentence without an edit there. */
export const AI_ASSISTANTS_OR = orList.format(AI_ASSISTANT_NAMES);

/** How the no-client card names each advertised phone app as a device the
 * visitor might also own, article included, so the sentence cannot pitch a
 * phone whose app nobody can install. */
const NATIVE_APP_DEVICES = {
	iphone: t("clients.nativeAppDevices.iphone"),
	android: t("clients.nativeAppDevices.android"),
} satisfies Record<AdvertisedClientNameInGroup<"nativeApp">, string>;

export const NATIVE_APP_DEVICES_OR = orList.format(Object.values(NATIVE_APP_DEVICES));
