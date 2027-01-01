import { common } from "@packages/translations/common";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { ADVERTISED_CLIENTS } from "@packages/supported-clients";
import type { AdvertisedClientNameInGroup } from "@packages/supported-clients";

const { t } = readerTranslator(common);

function orList(items: readonly string[]): string {
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "disjunction" }).format(items);
}

function andList(items: readonly string[]): string {
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "conjunction" }).format(items);
}

const BROWSER_EXTENSION_NAMES = ADVERTISED_CLIENTS.flatMap((client) =>
	client.group === "browserExtension" ? [client.displayName] : [],
);

export function browserExtensionsAnd(): string {
	return andList(BROWSER_EXTENSION_NAMES);
}

export function browserExtensionsOr(): string {
	return orList(BROWSER_EXTENSION_NAMES);
}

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
export function aiAssistantsOr(): string {
	return orList(AI_ASSISTANT_NAMES);
}

/** How the no-client card names each advertised phone app as a device the
 * visitor might also own, article included, so the sentence cannot pitch a
 * phone whose app nobody can install. */
function nativeAppDevices() {
	return {
		iphone: t("clients.nativeAppDevices.iphone"),
		android: t("clients.nativeAppDevices.android"),
	} satisfies Record<AdvertisedClientNameInGroup<"nativeApp">, string>;
}

export function nativeAppDevicesOr(): string {
	return orList(Object.values(nativeAppDevices()));
}
