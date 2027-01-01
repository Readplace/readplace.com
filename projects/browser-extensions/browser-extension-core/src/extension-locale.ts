/// <reference lib="dom" />
import { bindTranslator } from "@packages/translations";
import { browserExtension } from "@packages/translations/browser-extension";
import { DEFAULT_LOCALE, matchSupportedLocale, type SupportedLocale } from "@packages/translations/locale";

export function resolveExtensionLocale(languages: readonly string[]): SupportedLocale {
	return matchSupportedLocale(languages) ?? DEFAULT_LOCALE;
}

export function extensionLocale(): SupportedLocale {
	return resolveExtensionLocale(navigator.languages);
}

export const extensionCopy = bindTranslator({ surface: browserExtension, localeOf: extensionLocale });
