import type { SearchMatch, SearchMatchPiece } from "@packages/domain/article";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchReadlist);

const LABELS: Record<SearchMatch["place"], () => readonly string[]> = {
	note: () => [t("searchMatch.note")],
	highlight: () => [t("searchMatch.highlight")],
	summary: () => [t("searchMatch.summary")],
	description: () => [],
};

export interface SearchMatchLine {
	pieces: readonly SearchMatchPiece[];
	clamped: boolean;
}

function labelled(match: SearchMatch, pieces: readonly SearchMatchPiece[]): readonly SearchMatchPiece[] {
	const labels = LABELS[match.place]().map((label) => ({ text: `${label} `, matched: false }));
	return [...labels, ...pieces];
}

export function searchMatchLine(match: SearchMatch): SearchMatchLine {
	return match.place === "summary"
		? { pieces: labelled(match, match.sentence), clamped: false }
		: { pieces: labelled(match, match.pieces), clamped: true };
}

export function searchMatchText(match: SearchMatch): string {
	return labelled(match, match.pieces)
		.map((piece) => piece.text)
		.join("");
}
