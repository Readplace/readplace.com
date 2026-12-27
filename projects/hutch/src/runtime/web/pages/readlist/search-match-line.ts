import type { SearchMatch, SearchMatchPiece } from "@packages/domain/article";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchReadlist);

const LABELS: Record<SearchMatch["place"], () => readonly string[]> = {
	note: () => [t("searchMatch.note")],
	highlight: () => [t("searchMatch.highlight")],
	description: () => [],
};

export function searchMatchLine(match: SearchMatch): readonly SearchMatchPiece[] {
	const labels = LABELS[match.place]().map((label) => ({ text: `${label} `, matched: false }));
	return [...labels, ...match.pieces];
}

export function searchMatchText(match: SearchMatch): string {
	return searchMatchLine(match)
		.map((piece) => piece.text)
		.join("");
}
