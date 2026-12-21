import {
	DEFAULT_LOCALE,
	SUPPORTED_LOCALES,
	type SupportedLocale,
} from "@packages/translations/locale";

export const LOCALE_QUERY_PARAMETER = "locale";

type LocaleAlternate = { hreflang: string; href: string };

export function localeVersionUrl(input: {
	canonicalUrl: string;
	locale: SupportedLocale;
}): string {
	if (input.locale === DEFAULT_LOCALE) {
		return input.canonicalUrl;
	}
	const url = new URL(input.canonicalUrl);
	url.searchParams.set(LOCALE_QUERY_PARAMETER, input.locale);
	return url.href;
}

export function localeAlternates(canonicalUrl: string): LocaleAlternate[] {
	return [
		...SUPPORTED_LOCALES.map((locale) => ({
			hreflang: locale,
			href: localeVersionUrl({ canonicalUrl, locale }),
		})),
		{
			hreflang: "x-default",
			href: localeVersionUrl({ canonicalUrl, locale: DEFAULT_LOCALE }),
		},
	];
}
