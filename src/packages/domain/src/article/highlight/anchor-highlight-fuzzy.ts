import { findFuzzyAnchor } from "./fuzzy-quote-match";
import type { AnchorState } from "./highlight";
import {
	type Anchor,
	type AnchorableHighlight,
	anchorHighlight,
	snapToWords,
} from "./text-anchoring";

export interface FuzzyAnchorableHighlight extends AnchorableHighlight {
	anchorState: AnchorState;
}

function atParagraphBoundary(text: string, highlight: FuzzyAnchorableHighlight): Anchor | undefined {
	const { start, end, exact, prefix, suffix } = highlight;
	const here = text.slice(start, end);
	if (here.trim() === exact.trim() || (prefix === "" && suffix === "")) return undefined;
	const flatten = (value: string) => value.replaceAll("\n", " ");
	if (flatten(here) !== flatten(exact)) return undefined;
	const from = start - prefix.length;
	const passage = flatten(prefix + exact + suffix);
	if (from < 0 || flatten(text.slice(from, end + suffix.length)) !== passage) return undefined;
	return { start, end, anchorState: "anchored" };
}

export function anchorHighlightFuzzy(params: {
	text: string;
	contentHash: string;
	highlight: FuzzyAnchorableHighlight;
}): Anchor {
	const { text, contentHash, highlight } = params;
	if (
		highlight.anchorState === "orphaned" &&
		highlight.anchoredContentHash === contentHash
	) {
		return {
			start: highlight.start,
			end: highlight.end,
			anchorState: "orphaned",
		};
	}
	const boundary = atParagraphBoundary(text, highlight);
	if (boundary) return boundary;
	const exact = anchorHighlight(params);
	if (exact.anchorState !== "orphaned") return exact;
	const fuzzy = findFuzzyAnchor({
		text,
		selector: highlight,
		hintStart: highlight.start,
	});
	if (fuzzy.state === "orphaned") return exact;
	const snapped = snapToWords({ text, range: fuzzy, exact: highlight.exact });
	return { start: snapped.start, end: snapped.end, anchorState: fuzzy.state };
}
