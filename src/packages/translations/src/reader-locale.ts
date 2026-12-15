import { AsyncLocalStorage } from "node:async_hooks";
import { bindTranslator, type Surface, type Translator } from "./define-surface";
import { DEFAULT_LOCALE, type SupportedLocale } from "./locale";
import type { MessageTree } from "./message.types";

const readerLocaleScope = new AsyncLocalStorage<SupportedLocale>();

export function withReaderLocale<T>(locale: SupportedLocale, run: () => T): T {
	return readerLocaleScope.run(locale, run);
}

export function currentReaderLocale(): SupportedLocale {
	return readerLocaleScope.getStore() ?? DEFAULT_LOCALE;
}

export function readerTranslator<M extends MessageTree>(surface: Surface<M>): Translator<M> {
	return bindTranslator({ surface, localeOf: currentReaderLocale });
}
