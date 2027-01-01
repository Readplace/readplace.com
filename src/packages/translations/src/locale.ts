export const SUPPORTED_LOCALES = ["en-US", "en-AU"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE = "en-US" satisfies SupportedLocale;

export const SPELLING_VARIANTS = ["en-AU"] as const;

export type SpellingVariant = (typeof SPELLING_VARIANTS)[number];

export type FullTranslationLocale = Exclude<SupportedLocale, typeof DEFAULT_LOCALE | SpellingVariant>;

export function isSpellingVariant(tag: string): tag is SpellingVariant {
	return SPELLING_VARIANTS.some((variant) => variant === tag);
}

export function readsEnglish(tag: string): boolean {
	return new Intl.Locale(tag).language === "en";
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
	for (const requested of input.requested) {
		const tag = requested.toLowerCase();
		const rules: ReadonlyArray<(supported: string) => boolean> = [
			(supported) => supported === tag,
			(supported) => supported === tag.split("-")[0],
			(supported) => supported.split("-")[0] === tag,
		];
		for (const matches of rules) {
			const found = input.supported.find((supported) => matches(supported.toLowerCase()));
			if (found !== undefined) return found;
		}
	}
	return undefined;
}

export function matchSupportedLocale(requested: readonly string[]): SupportedLocale | undefined {
	return matchLocale({ requested, supported: SUPPORTED_LOCALES });
}

export function emailLocaleOf(recipient: { locale?: SupportedLocale; systemLocale?: SupportedLocale }): SupportedLocale {
	return recipient.locale ?? recipient.systemLocale ?? DEFAULT_LOCALE;
}
