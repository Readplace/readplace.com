export const SUPPORTED_LOCALES = ["en-US", "en-AU"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE = "en-US" satisfies SupportedLocale;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
	return SUPPORTED_LOCALES.some((locale) => locale === value);
}

export function supportedLocaleOrDefault(tag: string | undefined): SupportedLocale {
	return tag !== undefined && isSupportedLocale(tag) ? tag : DEFAULT_LOCALE;
}

export function emailLocaleOf(recipient: { locale?: SupportedLocale; systemLocale?: SupportedLocale }): SupportedLocale {
	return recipient.locale ?? recipient.systemLocale ?? DEFAULT_LOCALE;
}
