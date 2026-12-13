import { hutchApi } from "@packages/translations/hutch-api";
import { readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchApi);

/**
 * The slogans every human-visible surface rotates through, served at
 * `/slogans` so a client can pick up an edit without shipping a new build.
 *
 * That round trip is the whole reason this list is server-owned: the iOS
 * login screen renders it, and an App Store release takes days, so a slogan
 * baked into the app is a slogan that cannot be changed. The web surfaces
 * read the same list to keep one source of truth rather than a second copy
 * that drifts.
 *
 * The first entry is canonical: it is what server-side rendering, a crawler,
 * and a client whose fetch failed all show.
 */
export function slogans() {
	return [
		t("slogans.dependablePlace"),
		t("slogans.pasteALink"),
		t("slogans.withoutTheNoise"),
		t("slogans.readingUniverse"),
		t("slogans.readWhatMatters"),
		t("slogans.itJustWorksQuote"),
	] as const satisfies readonly string[];
}

export function canonicalSlogan(): string {
	return slogans()[0];
}
