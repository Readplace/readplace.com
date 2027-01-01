export const SUPPORTED_LOCALES = ["en-US", "en-AU"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE = "en-US" satisfies SupportedLocale;

export const SPELLING_VARIANTS = ["en-AU"] as const;

export type SpellingVariant = (typeof SPELLING_VARIANTS)[number];

export type FullTranslationLocale = Exclude<SupportedLocale, typeof DEFAULT_LOCALE | SpellingVariant>;

export function isSpellingVariant(tag: string): tag is SpellingVariant {
	return SPELLING_VARIANTS.some((variant) => variant === tag);
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
	return SUPPORTED_LOCALES.some((locale) => locale === value);
}

export function supportedLocaleOrDefault(tag: string | undefined): SupportedLocale {
	return tag !== undefined && isSupportedLocale(tag) ? tag : DEFAULT_LOCALE;
}

export function matchLocale<L extends string>(input: {
	requested: readonly string[];
	supported: readonly L[];
}): L | undefined {
	const supported = input.supported.map((locale) => ({ locale, tag: locale.toLowerCase() }));
	for (const requested of input.requested.map((tag) => tag.toLowerCase())) {
		const found =
			supported.find(({ tag }) => tag === requested) ??
			supported.find(({ tag }) => tag === requested.split("-")[0]) ??
			supported.find(({ tag }) => tag.split("-")[0] === requested);
		if (found !== undefined) return found.locale;
	}
	return undefined;
}

export function matchSupportedLocale(requested: readonly string[]): SupportedLocale | undefined {
	return matchLocale({ requested, supported: SUPPORTED_LOCALES });
}

export function readsEnglish(tag: string): boolean {
	return new Intl.Locale(tag).language === "en";
}

export function formatTagOf(locale: SupportedLocale): string {
	return `${locale}-u-nu-latn`;
}

export function emailLocaleOf(recipient: { locale?: SupportedLocale; systemLocale?: SupportedLocale }): SupportedLocale {
	return recipient.locale ?? recipient.systemLocale ?? DEFAULT_LOCALE;
}
