import { AsyncLocalStorage } from "node:async_hooks";
import {
	DEFAULT_LOCALE,
	type SupportedLocale,
} from "@packages/translations/locale";

const urlLocaleScope = new AsyncLocalStorage<SupportedLocale | undefined>();

export function withUrlLocale<T>(
	locale: SupportedLocale | undefined,
	run: () => T,
): T {
	return urlLocaleScope.run(locale, run);
}

export function currentUrlLocale(): SupportedLocale {
	return urlLocaleScope.getStore() ?? DEFAULT_LOCALE;
}
