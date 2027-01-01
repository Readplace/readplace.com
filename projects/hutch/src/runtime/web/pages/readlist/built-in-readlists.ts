import { DEFAULT_READLIST_SLUG, HAND_PICKED_SCOPE, type ReaderReadlist, type ReadlistRef, type ReadlistSlug } from "@packages/domain/readlist";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import type { ReadlistUrlState } from "./readlist.url";

const { t } = readerTranslator(hutchReadlist);

export { HandPickedScopeSchema, HAND_PICKED_SCOPE } from "@packages/domain/readlist";
export function handPicked(): ReaderReadlist {
	return { slug: HAND_PICKED_SCOPE, label: t("handPicked.label"), closing: false };
}
export const HAND_PICKED_HREF = "/queue?scope=hand-picked";
export const READER_HOME_HREF = "/queue?scope=home";

export function shownReadlistName(readlist: { slug: string; label: string }): string {
	return readlist.slug === DEFAULT_READLIST_SLUG ? t("defaultReadlist.name") : readlist.label;
}

export const BUILT_IN_READLIST_SLUGS: readonly ReadlistSlug[] = [HAND_PICKED_SCOPE, DEFAULT_READLIST_SLUG];

export const isBuiltInReadlist = (slug: ReadlistSlug) => BUILT_IN_READLIST_SLUGS.includes(slug);

export const builtInCaption = (slug: ReadlistSlug) =>
	slug === HAND_PICKED_SCOPE ? t("handPicked.caption") : slug === DEFAULT_READLIST_SLUG ? t("handPicked.allCaption") : undefined;

export const bulkPickOffered = (place: Pick<ReadlistUrlState, "readlist" | "managedSource">) =>
	place.readlist === DEFAULT_READLIST_SLUG && place.managedSource !== "picked";

export const withHandPicked = (readlists: readonly ReadlistRef[]): readonly ReadlistRef[] => [...readlists, handPicked()];

export const withHandPickedHolding = <Save extends { readlist?: ReadlistSlug }>(
	saves: readonly Save[],
	picked: boolean,
): readonly { readlist?: ReadlistSlug }[] => (picked ? [...saves, { readlist: HAND_PICKED_SCOPE }] : saves);
