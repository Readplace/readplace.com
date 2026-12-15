import type { VerifiedTierSource } from "@packages/tier-source";
import { parseHTML } from "linkedom";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";

// A generated page label can be the only new text in a recrawl. Comparing it
// as prose sends the same garbled OCR to the judge twice, hiding the recovered
// image. Keep the label in the published HTML and its version hash.
export function addsPdfPageImages(params: {
	source: VerifiedTierSource;
	previous: VerifiedTierSource;
	canonicalHash: string | undefined;
}): boolean {
	const { source, previous, canonicalHash } = params;
	if (source.tier !== "tier-1" || previous.tier !== "tier-1" || source.metadata.sourceUrl !== previous.metadata.sourceUrl) return false;
	if (!source.html.includes("<figcaption>PDF · ") || /<(?:img|video|audio|iframe|table)\b/i.test(previous.html)) return false;

	const { document } = parseHTML(source.html);
	const captions = document.querySelectorAll('section > figure:first-child > img[src*="/images/attempts/"] + figcaption');
	for (const caption of captions) {
		const label = caption.textContent;
		if (/^PDF · [1-9]\d*$/.test(label) && caption.previousElementSibling?.getAttribute("alt") === label) caption.remove();
	}
	return computeCanonicalContentHash(document.toString()) === canonicalHash;
}
